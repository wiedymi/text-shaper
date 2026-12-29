import { expect, test } from "bun:test";
import {
	BitmapBuilder,
	PixelMode,
	createBitmap,
	rasterizePathWithGradient,
	resizeBitmapBilinear,
	transformBitmap2D,
	transformBitmap3D,
} from "../../src/index.ts";

test("fractional translation preserves a glyph's edge color", () => {
	const bitmap = createBitmap(1, 1, PixelMode.RGBA);
	bitmap.buffer.set([255, 0, 0, 255]);
	const result = transformBitmap2D(bitmap, [1, 0, 0, 1, 0, 0], {
		offsetX26: 32,
	});
	expect([result.bearingX, result.bearingY]).toEqual([0, 0]);
	expect([result.bitmap.width, result.bitmap.rows]).toEqual([2, 1]);
	expect(result.bitmap.buffer).toEqual(
		Uint8Array.of(255, 0, 0, 128, 255, 0, 0, 128),
	);
});

test("perspective resampling gives transparent texels no color weight", () => {
	const bitmap = createBitmap(2, 1, PixelMode.RGBA);
	bitmap.buffer.set([255, 0, 0, 255, 0, 0, 255, 0]);
	const result = transformBitmap3D(bitmap, [
		[1.75, 0, 0.5],
		[-0.25, 1, 0],
		[0.5, 0, 1],
	]);
	expect([result.bearingX, result.bearingY]).toEqual([0, 0]);
	expect([result.bitmap.width, result.bitmap.rows]).toEqual([2, 1]);
	// The second destination center projects back to (1, -0.5).
	expect(result.bitmap.buffer.subarray(4)).toEqual(
		Uint8Array.of(255, 0, 0, 128),
	);
});

test("RGBA resize weights each color by its original alpha", () => {
	const bitmap = createBitmap(2, 1, PixelMode.RGBA);
	bitmap.buffer.set([255, 0, 0, 192, 0, 0, 255, 64]);
	const expected = Uint8Array.of(255, 0, 0, 192, 191, 0, 64, 128, 0, 0, 255, 64);
	expect(resizeBitmapBilinear(bitmap, 3, 1).buffer).toEqual(expected);
	expect(BitmapBuilder.fromBitmap(bitmap).resizeBilinear(3, 1).toRGBA()).toEqual(
		expected,
	);
});

test("RGBA exact sampling preserves stored colors even with zero alpha", () => {
	const bitmap = createBitmap(2, 1, PixelMode.RGBA);
	bitmap.buffer.set([255, 0, 0, 255, 0, 0, 255, 0]);
	expect(resizeBitmapBilinear(bitmap, 2, 1).buffer).toEqual(bitmap.buffer);
	expect(transformBitmap2D(bitmap, [1, 0, 0, 1, 0, 0]).bitmap.buffer).toEqual(
		bitmap.buffer,
	);
});

test("bilinear resize keeps the color at a gradient outline edge", () => {
	const bitmap = rasterizePathWithGradient(
		{
			commands: [
				{ type: "M", x: 0, y: 0 },
				{ type: "L", x: 1, y: 0 },
				{ type: "L", x: 1, y: 1 },
				{ type: "L", x: 0, y: 1 },
				{ type: "Z" },
			],
			bounds: null,
		},
		{
			type: "linear",
			x0: 0,
			y0: 0,
			x1: 1,
			y1: 0,
			stops: [{ offset: 0, color: [255, 0, 0, 255] }],
		},
		{ width: 2, height: 1, scale: 1 },
	);
	expect(resizeBitmapBilinear(bitmap, 3, 1).buffer).toEqual(
		Uint8Array.of(255, 0, 0, 255, 255, 0, 0, 128, 0, 0, 0, 0),
	);
});
