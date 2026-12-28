import { expect, test } from "bun:test";
import {
	bitmapToGray,
	FillRule,
	type GlyphPath,
	PixelMode,
	rasterizePath,
} from "../../src/index.ts";

const quadratic: GlyphPath["commands"] = [
	{ type: "M", x: 0, y: 0 },
	{ type: "Q", x1: 3, y1: 3, x: 6, y: 0 },
	{ type: "Z" },
];

const reverseElevated: GlyphPath["commands"] = [
	{ type: "M", x: 6, y: 0 },
	{ type: "C", x1: 4, y1: 2, x2: 2, y2: 2, x: 0, y: 0 },
	{ type: "Z" },
];

const reverseSubdivided: GlyphPath["commands"] = [
	{ type: "M", x: 6, y: 0 },
	{ type: "Q", x1: 4.875, y1: 1.125, x: 3.75, y: 1.40625 },
	{ type: "Q", x1: 1.875, y1: 1.875, x: 0, y: 0 },
	{ type: "Z" },
];

const cubic: GlyphPath["commands"] = [
	{ type: "M", x: 0, y: 0 },
	{ type: "C", x1: 0, y1: 4, x2: 6, y2: 4, x: 6, y: 0 },
	{ type: "Z" },
];

const reverseSplitCubic: GlyphPath["commands"] = [
	{ type: "M", x: 6, y: 0 },
	{
		type: "C",
		x1: 6,
		y1: 1.5,
		x2: 5.15625,
		y2: 2.4375,
		x: 4.1015625,
		y: 2.8125,
	},
	{ type: "C", x1: 2.34375, y1: 3.4375, x2: 0, y2: 2.5, x: 0, y: 0 },
	{ type: "Z" },
];

for (const [caseName, forward, reversed] of [
	["degree-elevated", quadratic, reverseElevated],
	["subdivided quadratic", quadratic, reverseSubdivided],
	["subdivided cubic", cubic, reverseSplitCubic],
] as const) {
	for (const rasterizer of ["freetype", "libass"] as const) {
		test(`opposite ${caseName} curves cancel with the ${rasterizer} converter`, () => {
			const path: GlyphPath = {
				bounds: null,
				commands: [...forward, ...reversed],
			};
			for (const fillRule of [FillRule.NonZero, FillRule.EvenOdd]) {
				for (const offsetX of [-0.625, 1.125]) {
					for (const pixelMode of [
						PixelMode.Gray,
						PixelMode.Mono,
						PixelMode.RGBA,
						PixelMode.LCD,
						PixelMode.LCD_V,
					]) {
						const bitmap = rasterizePath(path, {
							width: 8,
							height: 4,
							scale: 1,
							flipY: false,
							offsetX,
							offsetY: 1.125,
							rasterizer,
							fillRule,
							pixelMode,
						});
						expect(Math.max(...bitmapToGray(bitmap))).toBeLessThanOrEqual(2);
					}
				}
			}
		});
	}
}

test("a split retrace replaces a libass edge outside the shared control box", () => {
	// Split one quadratic at 1/8 and its reversed degree elevation at 1/16.
	const path: GlyphPath = {
		bounds: null,
		commands: [
			{ type: "M", x: 7, y: 6 },
			{ type: "Q", x1: 9, y1: 6, x: 10.8125, y: 5.9375 },
			{ type: "Q", x1: 23.5, y1: 5.5, x: 27, y: 2 },
			{ type: "Z" },
			{ type: "M", x: 27, y: 2 },
			{
				type: "C",
				x1: 161 / 6,
				y1: 13 / 6,
				x2: 10234 / 384,
				y2: 2.328125,
				x: 26.453125,
				y: 2.484375,
			},
			{ type: "C", x1: 23.484375, y1: 4.828125, x2: 17, y2: 6, x: 7, y: 6 },
			{ type: "Z" },
		],
	};
	const bitmap = rasterizePath(path, {
		width: 24,
		height: 15,
		scale: 0.6875,
		offsetX: 0.6875,
		offsetY: 7.9375,
		flipY: false,
		rasterizer: "libass",
	});
	expect(bitmap.buffer).toEqual(new Uint8Array(24 * 15));
});
