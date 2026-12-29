import { expect, test } from "bun:test";
import type { GlyphPath } from "../../src/render/path.ts";
import {
	bitmapToGray,
	rasterizePath,
	rasterizePathWithGradient,
	type RasterizeOptions,
} from "../../src/raster/rasterize.ts";

const options = { width: 2, height: 2, scale: 1, flipY: false };
const rasterizers = [
	["gray", rasterizePath],
	[
		"libass",
		(path: GlyphPath, options: RasterizeOptions) =>
			rasterizePath(path, { ...options, rasterizer: "libass" }),
	],
	[
		"gradient",
		(path: GlyphPath, options: RasterizeOptions) =>
			rasterizePathWithGradient(
				path,
				{
					type: "linear",
					x0: 0,
					y0: 0,
					x1: 1,
					y1: 0,
					stops: [{ offset: 0, color: [255, 255, 255, 255] }],
				},
				options,
			),
	],
] as const;

const invalidOptions = [
	["missing scale", { width: 2, height: 2 } as RasterizeOptions],
	["NaN scale", { ...options, scale: NaN }],
	["infinite scale", { ...options, scale: -Infinity }],
	["infinite X offset", { ...options, offsetX: Infinity }],
	["NaN Y offset", { ...options, offsetY: NaN }],
	["NaN width", { ...options, width: NaN }],
	["NaN height", { ...options, height: NaN }],
] as const;

const rectangle: GlyphPath = {
	commands: [
		{ type: "M", x: -2, y: -2 },
		{ type: "L", x: 0, y: -2 },
		{ type: "L", x: 0, y: -1 },
		{ type: "L", x: -2, y: -1 },
		{ type: "Z" },
	],
	bounds: { xMin: -2, yMin: -2, xMax: 0, yMax: -1 },
};

for (const [name, rasterize] of rasterizers) {
	for (const [label, input] of invalidOptions) {
		test(`${name} rejects ${label} before reading the outline`, () => {
			const path: GlyphPath = {
				get commands(): never {
					throw new Error("Outline read");
				},
				bounds: null,
			};
			expect(() => rasterize(path, input)).toThrow(RangeError);
		});
	}

	test(`${name} accepts finite signed transforms and fractional dimensions`, () => {
		const bitmap = rasterize(rectangle, {
			...options,
			width: 2.5,
			height: 1.5,
			scale: -1,
			offsetX: -1,
			offsetY: -1,
		});
		expect([bitmap.width, bitmap.rows]).toEqual([3, 2]);
		const pixels = bitmapToGray(bitmap);
		// The libass converter can differ slightly at the rectangle edges.
		const expected = [255, 0, 0, 0, 0, 0];
		const tolerance = name === "libass" ? 2 : 0;
		for (let i = 0; i < expected.length; i++) {
			expect(Math.abs(pixels[i]! - expected[i]!)).toBeLessThanOrEqual(tolerance);
		}
	});

	test(`${name} accepts zero scale and zero dimensions`, () => {
		const collapsed = rasterize(rectangle, { ...options, scale: 0 });
		expect(bitmapToGray(collapsed)).toEqual(new Uint8Array(4));
		const empty = rasterize(rectangle, { ...options, width: 0, height: 0 });
		expect([empty.width, empty.rows, empty.buffer.length]).toEqual([0, 0, 0]);
	});
}
