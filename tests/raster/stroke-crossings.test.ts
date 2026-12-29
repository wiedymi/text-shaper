import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import {
	FillRule,
	Font,
	getGlyphPath,
	PixelMode,
	path,
	rasterizePath,
	strokePath,
} from "../../src/index.ts";
import type { GlyphPath, PathCommand } from "../../src/render/path.ts";

type Segment = readonly [number, number, number, number];

const horizontal = [8, 18, 34, 18] as const;
const vertical = [20, 6, 20, 35] as const;

function lines(segments: Segment[], reverse = false): GlyphPath {
	const commands = segments.flatMap<PathCommand>(([ax, ay, bx, by]) => [
		{ type: "M", x: reverse ? bx : ax, y: reverse ? by : ay },
		{ type: "L", x: reverse ? ax : bx, y: reverse ? ay : by },
	]);
	return { commands, bounds: null };
}

const sample = {
	width: 1,
	height: 1,
	scale: 1,
	offsetX: 0.25 - 21,
	offsetY: 0.625 - 19,
	flipY: false,
};

test.each([
	[PixelMode.Gray, [183]],
	[PixelMode.RGBA, [0, 0, 0, 183]],
	[PixelMode.LCD, [183, 183, 183]],
	[PixelMode.LCD_V, [183, 183, 183]],
] as const)("crossing subpaths cover their shared area once in mode %s", (pixelMode, expected) => {
	for (const lineCap of ["butt", "round", "square"] as const) {
		for (const reverse of [false, true]) {
			const stroke = strokePath(lines([horizontal, vertical], reverse), {
				width: 2,
				lineCap,
			});
			const guarded = new Uint8Array(expected.length + 2).fill(97);
			const out = guarded.subarray(1, -1);
			out.fill(0);
			const bitmap = rasterizePath(stroke, { ...sample, pixelMode, out });
			// The two strips cover 5/8 and 1/4, with 5/32 in common.
			expect(Array.from(bitmap.buffer)).toEqual(Array.from(expected));
			expect(bitmap.buffer).toBe(out);
			expect([guarded[0], guarded.at(-1)]).toEqual([97, 97]);
		}
	}
});

test.each([
	"freetype",
	"libass",
] as const)("crossed strokes keep ordinary edge coverage with %s", (rasterizer) => {
	const stroke = strokePath(lines([horizontal, vertical]), { width: 2 });
	const ordinaryStroke = { commands: stroke.commands, bounds: stroke.bounds };
	const ordinaryEdge = { ...sample, offsetX: 0.25 - 12, rasterizer };
	const translated = path(stroke).translate(3, -2).toPath();
	expect(
		rasterizePath(translated, {
			...sample,
			rasterizer,
			offsetX: sample.offsetX - 3,
			offsetY: sample.offsetY + 2,
		}).buffer[0],
	).toBe(183);
	expect(rasterizePath(stroke, ordinaryEdge).buffer).toEqual(
		rasterizePath(ordinaryStroke, ordinaryEdge).buffer,
	);
	expect(
		rasterizePath(stroke, {
			...sample,
			offsetX: 0.25 - 20,
			offsetY: 0.625 - 18,
			fillRule: FillRule.EvenOdd,
			rasterizer,
		}).buffer[0],
	).toBe(0);
});

test("square caps can overlap even where their centerlines are disjoint", () => {
	const source = lines([
		[8, 18, 19.75, 18],
		[21, 18.5, 34, 18.5],
	]);
	const offset = { ...sample, offsetX: 0.25 - 20 };
	const square = strokePath(source, { width: 2, lineCap: "square" });
	const butt = strokePath(source, { width: 2, lineCap: "butt" });
	// The left strip covers 5/8. The right strip covers 3/4 of the rest.
	expect(rasterizePath(square, offset).buffer[0]).toBe(231);
	expect(rasterizePath(butt, offset).buffer[0]).toBe(0);
});

test("crossing closed subpaths also cover their shared area once", () => {
	const rectangle = (
		left: number,
		top: number,
		right: number,
		bottom: number,
	): PathCommand[] => [
		{ type: "M", x: left, y: top },
		{ type: "L", x: right, y: top },
		{ type: "L", x: right, y: bottom },
		{ type: "L", x: left, y: bottom },
		{ type: "Z" },
	];
	const source = {
		bounds: null,
		commands: [...rectangle(8, 18, 34, 39), ...rectangle(20, 6, 27, 35)],
	};
	const outline = strokePath(source, { width: 2 });
	for (const rasterizer of ["freetype", "libass"] as const) {
		expect(rasterizePath(outline, { ...sample, rasterizer }).buffer[0]).toBe(
			183,
		);
	}
});

test.each([
	[PixelMode.Gray, [183]],
	[PixelMode.RGBA, [0, 0, 0, 183]],
	[PixelMode.LCD, [183, 183, 183]],
	[PixelMode.LCD_V, [183, 183, 183]],
] as const)("a connected stroke covers its crossing once in mode %s", (pixelMode, expected) => {
	for (const rasterizer of ["freetype", "libass"] as const) {
		for (const lineJoin of ["miter", "bevel", "round"] as const) {
			const points = [
				[8, 18],
				[34, 18],
				[34, 6],
				[20, 6],
				[20, 35],
			];
			for (const reverse of [false, true]) {
				if (reverse) points.reverse();
				const commands = points.map<PathCommand>(([x, y], i) => ({
					type: i ? "L" : "M",
					x,
					y,
				}));
				const outline = strokePath(
					{ commands, bounds: null },
					{ width: 2, lineCap: "round", lineJoin },
				);
				const bitmap = rasterizePath(outline, {
					...sample,
					rasterizer,
					pixelMode,
				});
				expect(Array.from(bitmap.buffer)).toEqual(Array.from(expected));

				const ordinaryEdge = {
					...sample,
					offsetX: 0.25 - 12,
					rasterizer,
					pixelMode,
				};
				const unmarked = { commands: outline.commands, bounds: outline.bounds };
				expect(rasterizePath(outline, ordinaryEdge).buffer).toEqual(
					rasterizePath(unmarked, ordinaryEdge).buffer,
				);
			}
		}
	}
});

test("a crossing in one closed stroke covers its shared area once", () => {
	const points = [
		[8, 18],
		[34, 18],
		[34, 6],
		[20, 6],
		[20, 35],
		[4, 35],
		[4, 18],
	];
	for (const rasterizer of ["freetype", "libass"] as const) {
		for (const reverse of [false, true]) {
			const ordered = reverse ? [...points].reverse() : points;
			for (const seam of [0, 4]) {
				const commands = [
					...ordered.slice(seam),
					...ordered.slice(0, seam),
				].map<PathCommand>(([x, y], i) => ({ type: i ? "L" : "M", x, y }));
				commands.push({ type: "Z" });
				const outline = strokePath({ commands, bounds: null }, { width: 2 });
				expect(
					rasterizePath(outline, { ...sample, rasterizer }).buffer[0],
				).toBe(183);
			}
		}
	}
});

test("disjoint diagonal strokes skip the overlap coverage scan", () => {
	const source = lines(
		Array.from({ length: 12 }, (_, i) => [4, 4 + i * 4, 48, 48 + i * 4]),
	);
	const outline = strokePath(source, { width: 2 });
	// The pen is 2 units wide. Parallel centerlines are 4/sqrt(2) apart.
	expect(outline.flags ?? 0).toBe(0);
	const options = {
		width: 96,
		height: 96,
		scale: 1,
		flipY: false,
		offsetX: 0.25,
		offsetY: 0.625,
	};
	const rawOutline = { commands: outline.commands, bounds: outline.bounds };
	expect(rasterizePath(outline, options).buffer).toEqual(
		rasterizePath(rawOutline, options).buffer,
	);
});

function parallelReturn(gap: number, reverse = false): GlyphPath {
	const points = [
		[8, 18],
		[34, 18],
		[34, 18 + gap],
		[8, 18 + gap],
	];
	if (reverse) points.reverse();
	const commands = points.map<PathCommand>(([x, y], i) => ({
		type: i ? "L" : "M",
		x,
		y,
	}));
	return { commands, bounds: null };
}

test.each([
	[PixelMode.Gray, [96]],
	[PixelMode.RGBA, [0, 0, 0, 96]],
	[PixelMode.LCD, [96, 96, 96]],
	[PixelMode.LCD_V, [96, 96, 96]],
] as const)("a close parallel return covers its shared area once in mode %s", (pixelMode, expected) => {
	for (const rasterizer of ["freetype", "libass"] as const) {
		for (const lineCap of ["butt", "round", "square"] as const) {
			for (const lineJoin of ["bevel", "miter", "round"] as const) {
				for (const reverse of [false, true]) {
					const outline = strokePath(parallelReturn(0.3, reverse), {
						width: 2,
						lineCap,
						lineJoin,
					});
					const guarded = new Uint8Array(expected.length + 2).fill(97);
					const out = guarded.subarray(1, -1);
					out.fill(0);
					const bitmap = rasterizePath(outline, {
						...sample,
						offsetY: 0.625 - 17,
						rasterizer,
						pixelMode,
						out,
					});
					// The first strip covers 0.375. The second covers 0.075
					// inside that same band, so the area stays at 0.375.
					expect(Array.from(bitmap.buffer)).toEqual(Array.from(expected));
					expect(bitmap.buffer).toBe(out);
					expect([guarded[0], guarded.at(-1)]).toEqual([97, 97]);
				}
			}
		}
	}
});

test("a slightly angled return respects the fill rule", () => {
	const source = parallelReturn(0.2);
	source.commands[3] = { type: "L", x: 8, y: 18.35 };
	const outline = strokePath(source, {
		width: 2,
		lineCap: "round",
		lineJoin: "round",
	});
	const unmarked = { commands: outline.commands, bounds: outline.bounds };
	for (const rasterizer of ["freetype", "libass"] as const) {
		const options = { ...sample, offsetY: 0.625 - 17, rasterizer };
		expect(rasterizePath(outline, options).buffer[0]).toBe(96);
		const evenOdd = { ...options, fillRule: FillRule.EvenOdd };
		expect(rasterizePath(outline, evenOdd).buffer).toEqual(
			rasterizePath(unmarked, evenOdd).buffer,
		);
	}
});

test("touching and separated parallel returns skip the overlap scan", () => {
	const separated = path(parallelReturn(2.5)).rotate(Math.atan2(4, 3)).toPath();
	for (const source of [parallelReturn(2), parallelReturn(2.5), separated]) {
		const outline = strokePath(source, {
			width: 2,
			lineCap: "round",
			lineJoin: "round",
		});
		expect(outline.flags ?? 0).toBe(0);
	}
});

test.each([
	"freetype",
	"libass",
] as const)("overlapping segments in the same direction count their shared ink once with %s", (rasterizer) => {
	const points = [
		[8, 18],
		[34, 18],
		[34, 8],
		[8, 8],
		[8, 18.25],
		[34, 18.25],
	];
	for (const ordered of [points, [...points].reverse()]) {
		const commands = ordered.map<PathCommand>(([x, y], i) => ({
			type: i ? "L" : "M",
			x,
			y,
		}));
		const outline = strokePath(
			{ commands, bounds: { xMin: 8, yMin: 8, xMax: 34, yMax: 18.25 } },
			{ width: 2, lineCap: "round", lineJoin: "round" },
		);
		const guarded = new Uint8Array([91, 0, 0, 0, 91]);
		const out = guarded.subarray(1, 4);
		const bitmap = rasterizePath(outline, {
			...sample,
			height: 3,
			offsetY: 0.625 - 17,
			rasterizer,
			out,
		});
		// The strokes cover 0.375 and 0.875 on the first and last rows.
		expect(guarded).toEqual(new Uint8Array([91, 96, 255, 223, 91]));
		expect(bitmap.buffer).toBe(out);
	}
});

test.each([
	"freetype",
	"libass",
] as const)("a perpendicular butt cap can meet a strip before their centerlines cross with %s", (rasterizer) => {
	const outline = strokePath(
		{
			bounds: null,
			commands: [
				{ type: "M", x: 8, y: 18 },
				{ type: "L", x: 34, y: 18 },
				{ type: "L", x: 34, y: 8 },
				{ type: "L", x: 20.5, y: 8 },
				{ type: "L", x: 20.5, y: 17.75 },
			],
		},
		{ width: 2, lineCap: "butt", lineJoin: "round" },
	);
	// The vertical strip covers 3/4. The horizontal strip adds 3/8 of
	// the remaining 1/4. The union covers 27/32 of the pixel.
	expect(
		rasterizePath(outline, {
			...sample,
			offsetY: 0.625 - 17,
			rasterizer,
		}).buffer[0],
	).toBe(215);
});

const notch = [
	[8, 18],
	[34, 18],
	[34, 8],
	[20, 8],
	[20, 17.75],
	[14, 17.75],
	[14, 8],
	[8, 8],
];

test.each([
	[PixelMode.Gray, [159]],
	[PixelMode.RGBA, [0, 0, 0, 159]],
	[PixelMode.LCD, [159, 159, 159]],
	[PixelMode.LCD_V, [159, 159, 159]],
] as const)("nearby sides of a closed stroke cover their shared area once in mode %s", (pixelMode, expected) => {
	for (const ordered of [notch, [...notch].reverse()]) {
		for (const seam of [0, 4]) {
			const commands = [
				...ordered.slice(seam),
				...ordered.slice(0, seam),
			].map<PathCommand>(([x, y], i) => ({ type: i ? "L" : "M", x, y }));
			commands.push({ type: "Z" });
			for (const lineJoin of ["miter", "bevel", "round"] as const) {
				const outline = strokePath(
					{ commands, bounds: null },
					{ width: 2, lineJoin },
				);
				for (const rasterizer of ["freetype", "libass"] as const) {
					const guarded = new Uint8Array(expected.length + 2).fill(97);
					const out = guarded.subarray(1, -1);
					out.fill(0);
					const options = {
						...sample,
						offsetX: 0.25 - 17,
						offsetY: 0.625 - 17,
						pixelMode,
						rasterizer,
					};
					const bitmap = rasterizePath(outline, { ...options, out });
					// The bottom side covers 3/8 of the pixel. The notch
					// covers 5/8, including all of the first side's ink.
					expect(Array.from(bitmap.buffer)).toEqual(Array.from(expected));
					expect(bitmap.buffer).toBe(out);
					expect([guarded[0], guarded.at(-1)]).toEqual([97, 97]);
					const evenOdd = { ...options, fillRule: FillRule.EvenOdd };
					const unmarked = {
						commands: outline.commands,
						bounds: outline.bounds,
					};
					expect(rasterizePath(outline, evenOdd).buffer).toEqual(
						rasterizePath(unmarked, evenOdd).buffer,
					);
				}
			}
		}
	}
});

test("a thin convex closed stroke skips the overlap scan after its hole collapses", () => {
	const outline = strokePath(
		{
			commands: [
				{ type: "M", x: 8, y: 18 },
				{ type: "L", x: 34, y: 18 },
				{ type: "L", x: 34, y: 18.25 },
				{ type: "L", x: 8, y: 18.25 },
				{ type: "Z" },
			],
			bounds: null,
		},
		{ width: 2 },
	);
	expect(outline.flags ?? 0).toBe(0);
	expect(
		rasterizePath(outline, {
			...sample,
			offsetY: 0.625 - 17,
		}).buffer[0],
	).toBe(96);
});

test("a short join on a closed contour keeps its distant overlap marked", () => {
	const points = [...notch.slice(0, -1), [8.25, 8], [8.25, 8.25], [8, 8.25]];
	const commands = points.map<PathCommand>(([x, y], i) => ({
		type: i ? "L" : "M",
		x,
		y,
	}));
	commands.push({ type: "Z" });
	for (const lineJoin of ["miter", "bevel", "round"] as const) {
		const outline = strokePath(
			{ commands, bounds: null },
			{ width: 2, lineJoin },
		);
		for (const rasterizer of ["freetype", "libass"] as const) {
			const bitmap = rasterizePath(outline, {
				...sample,
				offsetX: 0.25 - 17,
				offsetY: 0.625 - 17,
				rasterizer,
			});
			expect(bitmap.buffer[0]).toBe(159);
		}
	}
});

test.each([
	["M", 100, 12, 21, 155],
	["w", 50, 16, 45, 168],
] as const)("a round stroke of Inter %s counts close curved sides once", async (char, width, x, y, expected) => {
	const font = await Font.fromFile(
		fileURLToPath(new URL("../fixtures/Inter-Regular.woff2", import.meta.url)),
	);
	const source = getGlyphPath(font, font.glyphId(char.codePointAt(0)!));
	expect(source).not.toBeNull();
	const outline = strokePath(source!, { width, lineJoin: "round" });
	for (const rasterizer of ["freetype", "libass"] as const) {
		const bitmap = rasterizePath(outline, {
			width: 1,
			height: 1,
			scale: 48 / font.unitsPerEm,
			offsetX: 5.25 - x,
			offsetY: 50.625 - y,
			flipY: true,
			rasterizer,
		});
		expect(bitmap.buffer[0]).toBe(expected);
	}
});

const capReturn = [
	[20, 18],
	[8, 18],
	[8, 8],
	[34, 8],
	[34, 18],
	[20.5, 18],
] as const;

function openPath(
	points: readonly (readonly [number, number])[],
	reverse = false,
): GlyphPath {
	return {
		commands: (reverse ? [...points].reverse() : points).map<PathCommand>(
			([x, y], index) => ({ type: index ? "L" : "M", x, y }),
		),
		bounds: null,
	};
}

test.each([
	["square", PixelMode.Gray, [96]],
	["square", PixelMode.RGBA, [0, 0, 0, 96]],
	["square", PixelMode.LCD, [96, 96, 96]],
	["square", PixelMode.LCD_V, [96, 96, 96]],
	["round", PixelMode.Gray, [94]],
	["round", PixelMode.RGBA, [0, 0, 0, 94]],
	["round", PixelMode.LCD, [94, 94, 94]],
	["round", PixelMode.LCD_V, [94, 94, 94]],
] as const)("overlapping %s caps of one subpath count shared ink once in mode %s", (lineCap, pixelMode, expected) => {
	for (const reverse of [false, true]) {
		const outline = strokePath(openPath(capReturn, reverse), {
			width: 2,
			lineCap,
			lineJoin: "round",
		});
		for (const rasterizer of ["freetype", "libass"] as const) {
			const guarded = new Uint8Array(expected.length + 2).fill(97);
			const out = guarded.subarray(1, -1);
			out.fill(0);
			const options = {
				...sample,
				offsetX: 0.25 - 20,
				offsetY: 0.625 - 17,
				pixelMode,
				rasterizer,
			};
			const bitmap = rasterizePath(outline, { ...options, out });
			// The square caps both cover 3/8 of the pixel. Their rounded
			// counterparts lose a small area at the outside of that band.
			expect(Array.from(bitmap.buffer)).toEqual(Array.from(expected));
			expect(bitmap.buffer).toBe(out);
			expect([guarded[0], guarded.at(-1)]).toEqual([97, 97]);
			const evenOdd = { ...options, fillRule: FillRule.EvenOdd };
			const unmarked = { commands: outline.commands, bounds: outline.bounds };
			expect(rasterizePath(outline, evenOdd).buffer).toEqual(
				rasterizePath(unmarked, evenOdd).buffer,
			);
		}
	}
});

test.each([
	"freetype",
	"libass",
] as const)("a square cap counts shared ink with a distant strip once with %s", (rasterizer) => {
	const points = [
		[8, 18],
		[34, 18],
		[34, 8],
		[20.5, 8],
		[20.5, 16.75],
	] as const;
	for (const reverse of [false, true]) {
		const outline = strokePath(openPath(points, reverse), {
			width: 2,
			lineCap: "square",
			lineJoin: "round",
		});
		// The cap and its strip cover 3/4 across the pixel. The
		// horizontal strip covers 3/8 of the remaining quarter.
		expect(
			rasterizePath(outline, {
				...sample,
				offsetY: 0.625 - 17,
				rasterizer,
			}).buffer[0],
		).toBe(215);
	}
});

test("butt caps and touching or separated extended caps skip the overlap scan", () => {
	const butt = strokePath(openPath(capReturn), { width: 2, lineCap: "butt" });
	expect(butt.flags ?? 0).toBe(0);
	expect(
		rasterizePath(butt, {
			...sample,
			offsetX: 0.25 - 20,
			offsetY: 0.625 - 17,
		}).buffer[0],
	).toBe(48);
	for (const endX of [22, 23]) {
		const points = [...capReturn.slice(0, -1), [endX, 18]] as const;
		for (const lineCap of ["round", "square"] as const) {
			const outline = strokePath(openPath(points), { width: 2, lineCap });
			expect(outline.flags ?? 0).toBe(0);
		}
	}
});

test.each([
	"round",
	"square",
] as const)("a %s cap can overlap a distant quadratic side", (lineCap) => {
	const points = [
		[8, 18],
		[34, 18],
		[34, 8],
		[20.5, 8],
		[20.5, 17],
	] as const;
	for (const reverse of [false, true]) {
		const source = openPath(points, reverse);
		source.commands[reverse ? 4 : 1] = {
			type: "Q",
			x1: 21,
			y1: 18.5,
			x: reverse ? 8 : 34,
			y: 18,
		};
		const outline = strokePath(source, {
			width: 2,
			lineCap,
			lineJoin: "round",
		});
		for (const rasterizer of ["freetype", "libass"] as const) {
			expect(
				rasterizePath(outline, {
					...sample,
					offsetY: 0.625 - 17,
					rasterizer,
				}).buffer[0],
			).toBe(199);
		}
	}
});
