import { expect, test } from "bun:test";
import { PathBuilder } from "../../src/fluent/path-builder.ts";
import {
	strokeAsymmetric,
	strokeAsymmetricCombined,
} from "../../src/raster/asymmetric-stroke.ts";
import { rasterizePath } from "../../src/raster/rasterize.ts";
import { strokePath } from "../../src/raster/stroker.ts";
import { emboldenPath } from "../../src/raster/synth.ts";
import { FillRule } from "../../src/raster/types.ts";
import type { GlyphPath } from "../../src/render/path.ts";

const area = (path: GlyphPath) => {
	const options = { width: 120, height: 80, scale: 1, flipY: false };
	const bitmap = rasterizePath(path, options);
	return bitmap.buffer.reduce((sum, pixel) => sum + pixel, 0) / 255;
};

test("round end caps together cover a disk with the specified radius", () => {
	const line: GlyphPath = {
		commands: [
			{ type: "M", x: 40, y: 40 },
			{ type: "L", x: 80, y: 40 },
		],
		bounds: null,
	};
	const width = 64;
	const body = area(strokePath(line, { width, lineCap: "butt" }));
	const rounded = area(strokePath(line, { width, lineCap: "round" }));
	expect(body).toBe(40 * width);
	const expected = Math.PI * (width / 2) ** 2;
	expect(Math.abs((rounded - body) / expected - 1)).toBeLessThan(0.01);
});

for (const closed of [false, true]) {
	test(`automatic bounds contain the full ${closed ? "closed round stroke" : "round caps"}`, () => {
		const path: GlyphPath = {
			commands: [
				{ type: "M", x: 0, y: 0 },
				{ type: "L", x: 15, y: 6 },
			],
			bounds: { xMin: 0, yMin: 0, xMax: 15, yMax: 6 },
		};
		if (closed) path.commands.push({ type: "Z" });
		const stroke = PathBuilder.fromPath(path).translate(8, 7).stroke({
			width: 64,
			lineCap: closed ? "butt" : "round",
			lineJoin: closed ? "round" : "miter",
		});

		const expected = rasterizePath(stroke.toPath(), {
			width: 81,
			height: 72,
			offsetX: 25,
			offsetY: 26,
			scale: 1,
			flipY: false,
		});
		// The quadratic arcs reach beyond the nominal 32 px radius.
		expect(expected.buffer.subarray(0, expected.pitch).some(Boolean)).toBe(
			true,
		);
		const { bitmap, bearingX, bearingY } = stroke
			.rasterizeAuto({ padding: 0, flipY: false })
			.toRasterizedGlyph();
		expect([bitmap.width, bitmap.rows, bearingX, bearingY]).toEqual([
			81, 72, -25, 26,
		]);
		expect(bitmap.buffer).toEqual(expected.buffer);
	});
}

test("automatic bounds contain the full round join", () => {
	const path: GlyphPath = {
		commands: [
			{ type: "M", x: 0, y: 6 },
			{ type: "L", x: 15, y: 0 },
			{ type: "L", x: 30, y: 6 },
		],
		bounds: { xMin: 0, yMin: 0, xMax: 30, yMax: 6 },
	};
	const stroke = PathBuilder.fromPath(path).stroke({
		width: 64,
		lineJoin: "round",
	});
	const expected = rasterizePath(stroke.toPath(), {
		width: 94,
		height: 71,
		offsetX: 32,
		offsetY: 33,
		scale: 1,
		flipY: false,
	});
	expect(expected.buffer.subarray(0, expected.pitch).some(Boolean)).toBe(true);
	const { bitmap, bearingX, bearingY } = stroke
		.rasterizeAuto({ padding: 0, flipY: false })
		.toRasterizedGlyph();
	expect([bitmap.width, bitmap.rows, bearingX, bearingY]).toEqual([
		94, 71, -32, 33,
	]);
	expect(bitmap.buffer).toEqual(expected.buffer);
});

test("a right-angle round join covers a quarter disk outside the segments", () => {
	const path: GlyphPath = {
		commands: [
			{ type: "M", x: 20, y: 40 },
			{ type: "L", x: 40, y: 40 },
			{ type: "L", x: 40, y: 60 },
		],
		bounds: null,
	};
	// The two rectangles overlap by radius². The round join adds a quarter disk.
	const expected = 2 * 20 * 24 - 144 + 36 * Math.PI;
	const actual = area(strokePath(path, { width: 24, lineJoin: "round" }));
	expect(Math.abs(actual - expected)).toBeLessThan(2);
});

function rectangle(
	width: number,
	height: number,
	reversed: boolean,
): GlyphPath {
	const line = (x: number, y: number) => ({ type: "L" as const, x, y });
	const corners = [
		line(12 + width, 12),
		line(12 + width, 12 + height),
		line(12, 12 + height),
	];
	return {
		commands: [
			{ type: "M", x: 12, y: 12 },
			...(reversed ? corners.reverse() : corners),
			{ type: "Z" },
		],
		bounds: null,
	};
}

for (const segment of [
	[
		{ type: "L", x: 20, y: 12 },
		{ type: "L", x: 22, y: 12 },
	],
	[{ type: "Q", x1: 20, y1: 12, x: 22, y: 12 }],
	[{ type: "C", x1: 20, y1: 12, x2: 20, y2: 12, x: 22, y: 12 }],
] as const) {
	test(`retracing the incoming edge with ${segment[0].type} keeps a square stroke hollow`, () => {
		const square = rectangle(10, 10, false);
		square.commands.splice(2, 0, ...segment);
		expect(area(strokePath(square, { width: 2 }))).toBeCloseTo(80, 1);
	});
}

test("a closed stroke includes both ends of a reversing edge", () => {
	const square = rectangle(10, 10, false);
	square.commands.splice(
		2,
		0,
		{ type: "L", x: 24, y: 12 },
		{ type: "L", x: 22, y: 12 },
	);
	// One pixel of the two-pixel extension already lies inside the border.
	expect(area(strokePath(square, { width: 2 }))).toBe(82);
});

for (const lineJoin of ["miter", "bevel"] as const) {
	test(`a closed ${lineJoin} stroke rounds a turnaround inside a curve`, () => {
		const path: GlyphPath = {
			commands: [
				{ type: "M", x: 48, y: 48 },
				{ type: "L", x: 60, y: 48 },
				{ type: "L", x: 48, y: 48 },
				{ type: "L", x: 48, y: 64 },
				{ type: "L", x: 36, y: 64 },
				{ type: "L", x: 36, y: 48 },
				{ type: "Z" },
			],
			bounds: null,
		};
		const options = { width: 8, lineJoin };
		const sharp = area(strokePath(path, options));
		for (const curve of [
			{ type: "Q", x1: 72, y1: 48, x: 48, y: 48 },
			{ type: "C", x1: 64, y1: 48, x2: 64, y2: 48, x: 48, y: 48 },
		] as const) {
			const commands = [path.commands[0]!, curve, ...path.commands.slice(3)];
			const round = area(strokePath({ ...path, commands }, options));
			const fraction = (round - sharp) / (Math.PI * 8);
			expect(fraction).toBeGreaterThan(0.9);
			expect(fraction).toBeLessThan(1.1);
		}
	});
}

for (const reverse of [false, true]) {
	test(`a short retrace cannot cut into the next closed stroke side (reversed ${reverse})`, () => {
		const points = [
			[48, 48], [58, 48], [48, 48], [48, 64], [36, 64], [36, 48],
		];
		if (reverse) points.reverse();
		const path: GlyphPath = {
			commands: [
				...points.map(([x, y], i): GlyphPath["commands"][number] => ({
					type: i ? "L" : "M", x, y,
				})),
				{ type: "Z" },
			],
			bounds: null,
		};
		const stroke = strokePath(path, { width: 24, lineJoin: "miter" });
		expect(area(stroke)).toBe(1416);
	});
}

test("a closed round stroke covers the side after a short retrace", () => {
	const points = [
		[30, 30],
		[42, 30],
		[45, 30],
		[42, 30],
		[42, 42],
		[30, 42],
	];
	for (const reversed of [false, true]) {
		const ordered = reversed ? points.slice().reverse() : points;
		for (const seam of [0, 2, 5]) {
			const commands: GlyphPath["commands"] = ordered
				.slice(seam)
				.concat(ordered.slice(0, seam))
				.map(([x, y], i) => ({ type: i ? "L" : "M", x, y }));
			commands.push({ type: "Z" });
			const stroke = strokePath(
				{ commands, bounds: null },
				{ width: 24, lineJoin: "round" },
			);
			const bitmap = rasterizePath(stroke, {
				width: 70,
				height: 70,
				scale: 1,
				flipY: false,
			});
			// This pixel is fully within the 12 px radius of the vertical side.
			expect(bitmap.buffer[41 * bitmap.pitch + 52]).toBe(255);
		}
	}
});

for (const lineJoin of ["miter", "round", "bevel"] as const) {
	test(`closed ${lineJoin} joins cannot remove pixels inside their segments`, () => {
		for (const delta of [-2, 0.125]) {
			const points = [
				[30, 30],
				[42, 30],
				[45, 30],
				[42, 30 + delta],
				[42, 42],
				[30, 42],
			];
			for (const reverse of [false, true]) {
				const ordered = reverse ? points.slice().reverse() : points;
				for (const seam of [0, 2, 4]) {
					const commands: GlyphPath["commands"] = ordered
						.slice(seam)
						.concat(ordered.slice(0, seam))
						.map(([x, y], i) => ({ type: i ? "L" : "M", x, y }));
					commands.push({ type: "Z" });
					const outline = strokePath(
						{ commands, bounds: null },
						{ width: 24, lineJoin },
					);
					const bitmap = rasterizePath(outline, {
						width: 68,
						height: 68,
						scale: 1,
						flipY: false,
					});
					// The horizontal and vertical edge rectangles cover these cells.
					expect([
						bitmap.buffer[19 * bitmap.pitch + 36],
						bitmap.buffer[31 * bitmap.pitch + 47],
						bitmap.buffer[41 * bitmap.pitch + 52],
					]).toEqual([255, 255, 255]);
				}
			}
		}
	});
}

test("a closed near-retrace keeps an ordinary inside corner under either fill rule", () => {
	const commands: GlyphPath["commands"] = [
		{ type: "M", x: 30, y: 30 },
		{ type: "L", x: 42, y: 30 },
		{ type: "L", x: 45, y: 30 },
		{ type: "L", x: 42, y: 30.125 },
		{ type: "L", x: 42, y: 42 },
		{ type: "L", x: 30, y: 42 },
		{ type: "Z" },
	];
	const outline = strokePath(
		{ commands, bounds: null },
		{ width: 4, lineJoin: "round" },
	);
	for (const fillRule of [FillRule.NonZero, FillRule.EvenOdd]) {
		const bitmap = rasterizePath(outline, {
			width: 60,
			height: 60,
			scale: 1,
			flipY: false,
			fillRule,
		});
		expect(bitmap.buffer[30 * bitmap.pitch + 30]).toBe(255);
	}
});

test("a thin closed stroke leaves the spaces between crossing sides empty", () => {
	const points = [
		[76, 47], [23, 59], [65, 25], [42, 74], [42, 20], [65, 69], [23, 35],
	];
	for (const reverse of [false, true]) {
		const ordered = reverse ? points.slice().reverse() : points;
		const commands: GlyphPath["commands"] = ordered.map(([x, y], i) => ({
			type: i ? "L" : "M",
			x,
			y,
		}));
		commands.push({ type: "Z" });
		for (const lineJoin of ["miter", "round", "bevel"] as const) {
			const outline = strokePath({ commands, bounds: null }, { width: 2, lineJoin });
			const bitmap = rasterizePath(outline, {
				width: 96,
				height: 96,
				scale: 1,
				flipY: false,
			});
			// Its center is more than 3 px from every side of the star.
			expect(bitmap.buffer[38 * bitmap.pitch + 54]).toBe(0);
			// The vertical side passes through these two rows.
			expect(bitmap.buffer[36 * bitmap.pitch + 42]).toBe(255);
			expect(bitmap.buffer[59 * bitmap.pitch + 42]).toBe(255);
		}
	}
});

for (const lineJoin of ["miter", "bevel"] as const) {
	test(`moving the ${lineJoin} stroke seam keeps single coverage on each side`, () => {
		const points = [
			[12, 12],
			[32, 12],
			[32, 32],
			[12, 32],
			[12, 42],
			[12, 32],
		];
		for (const rotated of [false, true]) {
			for (const seam of [0, 1, 4]) {
				const path: GlyphPath = {
					commands: [
						...points
							.slice(seam)
							.concat(points.slice(0, seam))
							.map(([x, y], i): GlyphPath["commands"][number] => ({
								type: i ? "L" : "M",
								x: rotated ? 48 - y : x,
								y: rotated ? x : y,
							})),
						{ type: "Z" },
					],
					bounds: null,
				};
				const stroke = strokePath(path, { width: 6, lineJoin });
				for (const fillRule of [FillRule.NonZero, FillRule.EvenOdd]) {
					const bitmap = rasterizePath(stroke, {
						width: 50,
						height: 50,
						scale: 1,
						flipY: false,
						fillRule,
					});
					const sample = (x: number, y: number) =>
						rotated
							? bitmap.buffer[x * bitmap.pitch + 47 - y]
							: bitmap.buffer[y * bitmap.pitch + x];
					expect([
						sample(22, 12), sample(32, 22), sample(22, 32), sample(12, 22), sample(22, 22),
					]).toEqual([255, 255, 255, 255, 0]);
				}
			}
		}
	});
}

test("an open reversal has a round tip on a diagonal", () => {
	const path: GlyphPath = {
		commands: [
			{ type: "M", x: 25, y: 25 },
			{ type: "L", x: 33, y: 31 },
			{ type: "L", x: 25, y: 25 },
		],
		bounds: null,
	};
	// Project each endpoint onto the unit tangent of the outgoing line.
	const reach = (lineJoin: "round" | "bevel") => {
		const { commands } = strokePath(path, { width: 4, lineJoin });
		return Math.max(
			...commands.map((p) =>
				p.type === "Z" ? 0 : (p.x - 33) * 0.8 + (p.y - 31) * 0.6,
			),
		);
	};
	expect(reach("bevel")).toBeCloseTo(0);
	expect(reach("round")).toBeCloseTo(2);
});

for (const reversed of [false, true]) {
	for (const height of [4, 12]) {
		const shape = rectangle(4, height, reversed);
		test(`the inner stroke cannot grow back after collapse (4×${height}, reversed ${reversed})`, () => {
			const draw = (width: number) => area(strokePath(shape, { width }));
			expect(draw(2)).toBe(6 * (height + 2) - 2 * (height - 2));
			expect(draw(4)).toBe(8 * (height + 4));
			expect(draw(6)).toBe(10 * (height + 6));
		});
		test(`asymmetric strokes drop collapsed holes (4×${height}, reversed ${reversed})`, () => {
			const options = {
				xBorder: 3,
				yBorder: 1,
				lineJoin: "miter" as const,
			};
			const outline = strokeAsymmetricCombined(shape, options);
			expect(area(outline)).toBe(10 * (height + 2));
			expect(area(strokeAsymmetric(shape, options).inner)).toBe(0);
		});
		test(`thinning past the center stays empty (4×${height}, reversed ${reversed})`, () => {
			expect(area(emboldenPath(shape, -2))).toBe(0);
			expect(area(emboldenPath(shape, -3))).toBe(0);
		});
	}
}

for (const [shape, corners] of [
	[
		"diamond",
		[
			[10, 6],
			[14, 10],
			[10, 14],
			[6, 10],
		],
	],
	[
		"triangle",
		[
			[6, 6],
			[14, 6],
			[10, 13],
		],
	],
	[
		"rotated rectangle",
		[
			[10, 10],
			[14, 13],
			[5, 25],
			[1, 22],
		],
	],
] as const) {
	test(`a ${shape} with an inradius between two and three collapses only once`, () => {
		const path: GlyphPath = {
			commands: [
				...corners.map(([x, y], i) => ({
					type: i ? ("L" as const) : ("M" as const),
					x,
					y,
				})),
				{ type: "Z" },
			],
			bounds: null,
		};
		expect(area(emboldenPath(path, -2))).toBeGreaterThan(0);
		expect(emboldenPath(path, -3).bounds).toBeNull();
		expect(
			strokeAsymmetric(path, { xBorder: 3, yBorder: 3 }).inner.commands,
		).toHaveLength(0);
	});
}

test("a one-axis pen can span the short side of a rotated rectangle", () => {
	const path: GlyphPath = {
		commands: [
			{ type: "M", x: 10, y: 10 },
			{ type: "L", x: 14, y: 13 },
			{ type: "L", x: 5, y: 25 },
			{ type: "L", x: 1, y: 22 },
			{ type: "Z" },
		],
		bounds: null,
	};
	// The short side is 5. The pen spans 8 * 4/5 or 10 * 3/5 along it.
	for (const options of [
		{ xBorder: 4, yBorder: 0 },
		{ xBorder: 0, yBorder: 5 },
	]) {
		const { inner } = strokeAsymmetric(path, options);
		expect(inner.commands).toHaveLength(0);
	}
});

for (const reversed of [false, true]) {
	const ends = [
		{ type: "L" as const, x: 105, y: 15 },
		{ type: "L" as const, x: 5, y: 25 },
	];
	const triangle: GlyphPath = {
		commands: [
			{ type: "M", x: 5, y: 5 },
			...(reversed ? ends.reverse() : ends),
			{ type: "Z" },
		],
		bounds: null,
	};
	test(`the outer miter limit cannot bevel an acute inset (reversed ${reversed})`, () => {
		// The sides have slopes ±1/10. Their offset lines meet on y = 15.
		const tipX = 105 - 5 * Math.sqrt(101);
		expect(emboldenPath(triangle, -5).bounds?.xMax).toBeCloseTo(tipX, 9);
		for (const lineJoin of ["miter", "round", "bevel"] as const) {
			const { inner } = strokeAsymmetric(triangle, {
				xBorder: 5,
				yBorder: 5,
				lineJoin,
				miterLimit: 2,
			});
			expect(inner.bounds?.xMax).toBeCloseTo(tipX, 9);
		}
	});
	test(`an acute triangle vanishes past its inradius (reversed ${reversed})`, () => {
		// Its inradius is 100/(1+√101), about 9.05.
		expect(emboldenPath(triangle, -9.5).bounds).toBeNull();
	});
}

test("a short corner that vanishes on inset leaves no reversed edge", () => {
	const clipped: GlyphPath = {
		commands: [
			{ type: "M", x: 5, y: 5 },
			{ type: "L", x: 105, y: 5 },
			{ type: "L", x: 105, y: 45 },
			{ type: "L", x: 104, y: 46 },
			{ type: "L", x: 5, y: 46 },
			{ type: "Z" },
		],
		bounds: null,
	};
	const inset = emboldenPath(clipped, -5);
	expect(area(inset)).toBe(90 * 31);
	expect(inset.bounds).toEqual({ xMin: 10, yMin: 10, xMax: 100, yMax: 41 });
});

for (const [lineJoin, lineCap] of [
	["round", "butt"],
	["miter", "square"],
	["bevel", "round"],
] as const) {
	test(`a closed two-point contour uses ${lineJoin} joins with ${lineCap} caps`, () => {
		const commands: GlyphPath["commands"] = [
			{ type: "M", x: 12, y: 12 },
			{ type: "L", x: 22, y: 12 },
		];
		// Closing the line creates two reversals. Only a round join
		// extends beyond either endpoint, by one semicircle at each end.
		const expected = area(
			strokePath(
				{ commands, bounds: null },
				{ width: 4, lineCap: lineJoin === "round" ? "round" : "butt" },
			),
		);
		for (const explicit of [false, true]) {
			const closed: GlyphPath = {
				commands: [...commands, { type: "Z" }],
				bounds: null,
			};
			if (explicit) closed.commands.splice(2, 0, { type: "L", x: 12, y: 12 });
			expect(area(strokePath(closed, { width: 4, lineJoin, lineCap }))).toBe(
				expected,
			);
		}
	});
}

for (const curve of [
	{ type: "Q", x1: 40, y1: 24, x: 20, y: 24 },
	{ type: "C", x1: 100 / 3, y1: 24, x2: 100 / 3, y2: 24, x: 20, y: 24 },
] as const) {
	test(`a closed ${curve.type} retrace keeps its smooth round tip`, () => {
		const path: GlyphPath = {
			commands: [{ type: "M", x: 20, y: 24 }, curve, { type: "Z" }],
			bounds: null,
		};
		for (const lineJoin of ["miter", "bevel", "round"] as const) {
			const stroke = strokePath(path, { width: 8, lineJoin, lineCap: "square" });
			const ink = rasterizePath(stroke, {
				width: 40,
				height: 32,
				scale: 1,
				flipY: false,
			});
			// The turnaround at x = 30 is smooth. Only the seam at x = 20
			// uses the specified join.
			expect(ink.buffer[24 * ink.pitch + 32]).toBe(255);
			expect(ink.buffer[24 * ink.pitch + 18]).toBe(lineJoin === "round" ? 255 : 0);
		}
	});
}

for (const lineJoin of ["miter", "round", "bevel"] as const) {
	test(`a shallow ${lineJoin} turn preserves a wide butt stroke`, () => {
		const ends = [
			{ x: 4, y: -500 },
			{ x: 101, y: -500 + 9 / 1024 },
		];
		for (const reverse of [false, true]) {
			const path: GlyphPath = {
				commands: [
					{ type: "M", ...ends[reverse ? 1 : 0]! },
					{ type: "L", x: 100, y: -500 },
					{ type: "L", ...ends[reverse ? 0 : 1]! },
				],
				bounds: null,
			};
			const stroke = strokePath(path, { width: 2000, lineJoin });
			const ink = rasterizePath(stroke, {
				width: 104,
				height: 4,
				scale: 1,
				flipY: false,
			});
			// The horizontal segment alone covers all three pixels. The
			// short segment's rotated cap must not cut into its neighbor.
			expect(ink.buffer.slice(97, 101)).toEqual(
				Uint8Array.of(255, 255, 255, 0),
			);
		}
	});

	test(`short open sides stay filled up to their butt caps at a ${lineJoin} join`, () => {
		const p: GlyphPath = {
			commands: [
				{ type: "M", x: 6, y: 6 },
				{ type: "L", x: 8, y: 6 },
				{ type: "L", x: 8, y: 8 },
			],
			bounds: null,
		};
		const border = strokePath(p, { width: 8, lineJoin });
		const ink = rasterizePath(border, {
			width: 16,
			height: 12,
			scale: 1,
			flipY: false,
		});
		// Each 2 px segment is shorter than the 4 px pen radius.
		// The inner 4×4 corner contains two crossing 2×4 strips.
		for (let y = 6; y < 10; y++) {
			for (let x = 4; x < 8; x++)
				expect(ink.buffer[y * ink.pitch + x]).toBe(
					y < 8 || x >= 6 ? 255 : 0,
				);
		}
	});
}

for (const curve of [
	{ type: "Q", x1: 30, y1: 32, x: 20, y: 32 },
	{ type: "C", x1: 28, y1: 32, x2: 28, y2: 32, x: 20, y: 32 },
] as const) {
	test(`a turnaround inside a ${curve.type} curve is independent of the join style`, () => {
		const path: GlyphPath = {
			commands: [{ type: "M", x: 20, y: 32 }, curve],
			bounds: null,
		};
		const span = curve.type === "Q" ? 5 : 6;
		// The two halves overlap and the pen sweeps a semicircle at the tip.
		const expected = 8 * span + 8 * Math.PI;
		for (const lineJoin of ["miter", "bevel", "round"] as const) {
			const stroke = strokePath(path, { width: 8, lineJoin });
			expect(Math.abs(area(stroke) - expected)).toBeLessThan(0.5);
		}
	});
}

test("equal samples around a quadratic turnaround keep the pen tip", () => {
	const p: GlyphPath = {
		commands: [
			{ type: "M", x: 20, y: 32 },
			{ type: "Q", x1: 29, y1: 32, x: 22, y: 32 },
		],
		bounds: null,
	};
	// The maximum is at t = 9/16. Both neighboring samples have x = 25.
	const stroke = strokePath(p, { width: 8 });
	const ink = rasterizePath(stroke, {
		width: 32,
		height: 40,
		scale: 1,
		flipY: false,
	});
	expect(ink.buffer[32 * ink.pitch + 28]).toBeGreaterThan(200);
});

for (const curve of [
	{ type: "Q", x1: 148, y1: 30, x: -2348, y: 30 },
	{
		type: "C",
		x1: 116,
		y1: 30,
		x2: -684,
		y2: 30,
		x: -2348,
		y: 30,
	},
] as const) {
	test(`a ${curve.type} stroke keeps a turnaround before its first sample`, () => {
		for (const closed of [false, true]) {
			const commands: GlyphPath["commands"] = [
				{ type: "M", x: 52, y: 30 },
				curve,
			];
			if (closed) {
				commands.push(
					{ type: "L", x: -2348, y: 50 },
					{ type: "L", x: 52, y: 50 },
					{ type: "Z" },
				);
			}
			const options = { width: 64, height: 64, scale: 1, flipY: false };
			for (const lineJoin of ["miter", "round", "bevel"] as const) {
				const stroke = strokePath(
					{ commands, bounds: null },
					{ width: 8, lineJoin },
				);
				const bitmap = rasterizePath(stroke, options);
				// Both curves turn at x = 52 + 96/27. The round tip spans
				// this pixel, which is outside a join made at x = 52.
				expect(bitmap.buffer[30 * bitmap.pitch + 58]).toBe(255);
				expect(bitmap.buffer[30 * bitmap.pitch + 60]).toBe(0);
			}
		}
	});
}
