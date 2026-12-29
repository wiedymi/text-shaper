import { expect, test } from "bun:test";
import {
	FillRule,
	type GlyphPath,
	isAssRasterWasmEnabled,
	isFillWasmEnabled,
	LcdMode,
	PixelMode,
	rasterizeLcd,
	rasterizePath,
	setAssRasterWasmEnabled,
	setFillWasmEnabled,
} from "../../src/index.ts";

type Point = readonly [number, number];

function path(...contours: Point[][]): GlyphPath {
	return {
		bounds: null,
		commands: contours.flatMap((points) => [
			...points.map(([x, y], i) => ({
				type: i === 0 ? ("M" as const) : ("L" as const),
				x,
				y,
			})),
			{ type: "Z" as const },
		]),
	};
}

const box: Point[] = [
	[0, 0],
	[2, 0],
	[2, 2],
	[0, 2],
];
const neighbor: Point[] = [
	[2.25, 0],
	[3.25, 0],
	[3.25, 2],
	[2.25, 2],
];

for (const rasterizer of ["freetype", "libass"] as const) {
	for (const wasm of [false, true]) {
		test(`${rasterizer} resolves repeated contours before integrating each pixel (WASM ${wasm})`, () => {
			const oldFill = isFillWasmEnabled();
			const oldAss = isAssRasterWasmEnabled();
			setFillWasmEnabled(wasm);
			setAssRasterWasmEnabled(wasm);
			try {
				for (const [outline, winding, parity] of [
					[path(box, neighbor), 96, 96],
					[path(box, box, neighbor), 96, 0],
					[path(box, box, box, neighbor), 96, 96],
					[path([...box, ...box], neighbor), 96, 0],
					[path(box, box.toReversed(), neighbor), 0, 0],
					[
						path(
							[
								[-0.25, 0],
								[0.75, 0],
								[0.75, 2],
								[-0.25, 2],
							],
							[
								[0.25, 0],
								[1.25, 0],
								[1.25, 2],
								[0.25, 2],
							],
							neighbor,
						),
						96,
						48,
					],
				] as const) {
					for (const [fillRule, alpha] of [
						[FillRule.NonZero, winding],
						[FillRule.EvenOdd, parity],
					] as const) {
						for (const [pixelMode, channels] of [
							[PixelMode.Mono, 0],
							[PixelMode.Gray, 1],
							[PixelMode.LCD, 3],
							[PixelMode.LCD_V, 3],
							[PixelMode.RGBA, 4],
						] as const) {
							const n = channels * 4 || 1;
							const guarded = new Uint8Array(n + 2);
							guarded[0] = 91;
							guarded[n + 1] = 149;
							const out = guarded.subarray(1, -1);
							const options = {
								width: 4,
								height: 1,
								scale: 1,
								offsetY: 0.625,
								flipY: false,
								rasterizer,
								pixelMode,
								fillRule,
							};
							const actual = rasterizePath(outline, { ...options, out });
							const single = rasterizePath(path(neighbor), options);
							expect(actual.buffer).toBe(out);
							expect(guarded[0]).toBe(91);
							expect(guarded[n + 1]).toBe(149);
							if (pixelMode === PixelMode.Mono) {
								expect(out[0]! & 128).toBe(0);
								expect(out[0]! & 0x30).toBe(single.buffer[0]! & 0x30);
							} else {
								const offset = pixelMode === PixelMode.RGBA ? 3 : 0;
								expect(out.slice(offset, channels)).toEqual(
									new Uint8Array(channels - offset).fill(alpha),
								);
								expect(out.slice(channels * 2)).toEqual(
									single.buffer.slice(channels * 2),
								);
							}
						}
					}
				}
			} finally {
				setFillWasmEnabled(oldFill);
				setAssRasterWasmEnabled(oldAss);
			}
		});
	}
}

test("both winding signs contribute across and within a scanline", () => {
	const cases = [
		[
			path(
				[
					[0, 0],
					[0.375, 0],
					[0.375, 1],
					[0, 1],
				],
				[
					[0.625, 1],
					[1, 1],
					[1, 0],
					[0.625, 0],
				],
			),
			192,
		],
		[
			path(
				[
					[0, 0],
					[1, 0],
					[1, 0.375],
					[0, 0.375],
				],
				[
					[0, 1],
					[1, 1],
					[1, 0.625],
					[0, 0.625],
				],
			),
			192,
		],
		[
			path([
				[0, 0],
				[1, 1],
				[0, 1],
				[1, 0],
			]),
			128,
		],
	] as const;
	for (const rasterizer of ["freetype", "libass"] as const) {
		for (const fillRule of [FillRule.NonZero, FillRule.EvenOdd]) {
			for (const [outline, alpha] of cases) {
				const options = {
					width: 1,
					height: 1,
					scale: 1,
					flipY: false,
					rasterizer,
					fillRule,
				};
				expect(rasterizePath(outline, options).buffer[0]).toBe(alpha);
				expect(
					rasterizePath(outline, { ...options, pixelMode: PixelMode.Mono })
						.buffer[0],
				).toBe(128);
			}
		}
	}
});

test("slivers between subrow midpoints contribute their full area", () => {
	const triangles: Point[][] = [];
	for (let i = 0; i < 256; i++) {
		const triangle: Point[] = [
			[-1, i / 256],
			[1, i / 256],
			[5, (i + 1) / 256],
		];
		triangles.push(triangle, triangle);
	}
	const outline = path(...triangles);
	const options = { width: 1, height: 1, scale: 1, flipY: false };
	// The upper boundary runs from height 1/6 to 1/3 across the pixel.
	expect(rasterizePath(outline, options).buffer[0]).toBe(64);
	expect(
		rasterizePath(outline, { ...options, fillRule: FillRule.EvenOdd })
			.buffer[0],
	).toBe(0);
});

test("filtered LCD resolves winding before both horizontal and vertical filtering", () => {
	const contour: Point[] = box.map(([x, y]) => [x, -y]);
	for (const lcd of [LcdMode.RGB, LcdMode.BGR, LcdMode.RGB_V, LcdMode.BGR_V]) {
		const single = rasterizeLcd(path(contour), 4, 3, 1, 0, 0.625, lcd);
		const repeated = path(contour, contour);
		expect(rasterizeLcd(repeated, 4, 3, 1, 0, 0.625, lcd).buffer).toEqual(
			single.buffer,
		);
		repeated.flags = 1;
		expect(rasterizeLcd(repeated, 4, 3, 1, 0, 0.625, lcd).buffer).toEqual(
			new Uint8Array(single.buffer.length),
		);
	}
});

test("draws reflect edits to a reused path and a change of frame", () => {
	const shape = path(
		box,
		box.map(([x, y]) => [x + 4, y]),
	);
	const options = {
		width: 2,
		height: 1,
		scale: 1,
		offsetY: 0.625,
		flipY: false,
	};
	for (let i = 0; i < 2; i++) {
		expect(rasterizePath(shape, options).buffer).toEqual(Uint8Array.of(96, 96));
	}
	// Mutate two coordinates without changing the path or command identities.
	for (const i of [5, 8]) {
		const point = shape.commands[i]!;
		if (point.type === "M" || point.type === "L") point.x -= 4;
	}
	expect(
		rasterizePath(shape, { ...options, rasterizer: "libass" }).buffer,
	).toEqual(Uint8Array.of(96, 96));
	// Replace two commands in place, then change scale and the pixel mode.
	shape.commands[6] = { type: "L", x: 2, y: 0 };
	shape.commands[7] = { type: "L", x: 2, y: 2 };
	const output = rasterizePath(shape, {
		...options,
		scale: 0.5,
		pixelMode: PixelMode.RGBA,
		fillRule: FillRule.EvenOdd,
	});
	expect(output.buffer.every((value) => value === 0)).toBe(true);
});

test("coverage is corrected on both sides of a band boundary", () => {
	const strip: Point[] = [
		[0, 255.625],
		[1, 255.625],
		[1, 256.375],
		[0, 256.375],
	];
	const draw = { width: 1, height: 258, scale: 1, flipY: false };
	const shape = path(strip, strip);
	expect(rasterizePath(shape, draw).buffer.slice(255)).toEqual(
		Uint8Array.of(96, 96, 0),
	);
	expect(
		rasterizePath(shape, { ...draw, fillRule: FillRule.EvenOdd }).buffer.every(
			(value) => value === 0,
		),
	).toBe(true);
});

test("equal-length command replacement rechecks a previously ordinary frame", () => {
	const separated = box.map(([x, y]) => [x + 4, y] as const);
	const shape = path(box, separated);
	const options = {
		width: 2,
		height: 1,
		scale: 1,
		offsetY: 0.625,
		flipY: false,
	};
	expect(rasterizePath(shape, options).buffer).toEqual(Uint8Array.of(96, 96));
	shape.commands.splice(5, 5, ...path(box).commands);
	const optionsWithParity = { ...options, fillRule: FillRule.EvenOdd };
	expect(rasterizePath(shape, optionsWithParity).buffer).toEqual(
		Uint8Array.of(0, 0),
	);
});

test("repeated quadratic and cubic curves fill their area once", () => {
	for (const [curve, area] of [
		[{ type: "Q", x1: 0.5, y1: 1, x: 0, y: 0 }, 85],
		[{ type: "C", x1: 2 / 3, y1: 0.75, x2: 1 / 3, y2: 0.75, x: 0, y: 0 }, 96],
	] as const) {
		const single: GlyphPath["commands"] = [
			{ type: "M", x: 0, y: 0 },
			{ type: "L", x: 1, y: 0 },
			curve,
			{ type: "Z" },
		];
		const outline = { commands: [...single, ...single], bounds: null };
		for (const rasterizer of ["freetype", "libass"] as const) {
			const draw = { width: 1, height: 1, scale: 1, flipY: false, rasterizer };
			expect(
				Math.abs(rasterizePath(outline, draw).buffer[0]! - area),
			).toBeLessThanOrEqual(1);
			expect(
				rasterizePath(outline, { ...draw, fillRule: FillRule.EvenOdd })
					.buffer[0],
			).toBe(0);
		}
	}
});
