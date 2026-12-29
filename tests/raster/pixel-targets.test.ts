import { expect, test } from "bun:test";
import { BitmapBuilder } from "../../src/fluent/bitmap-builder.ts";
import {
	expandToFit,
	padBitmap,
	resizeBitmap,
	resizeBitmapBilinear,
} from "../../src/raster/bitmap-utils.ts";
import {
	createGradientBitmap,
	type LinearGradient,
	rasterizePathWithGradient,
} from "../../src/raster/gradient.ts";
import { LcdMode, rasterizeLcd } from "../../src/raster/lcd-filter.ts";
import { renderMsdf } from "../../src/raster/msdf.ts";
import { bitmapToGray, rasterizePath } from "../../src/raster/rasterize.ts";
import { renderSdf } from "../../src/raster/sdf.ts";
import { createBitmap, PixelMode } from "../../src/raster/types.ts";
import type { GlyphPath } from "../../src/render/path.ts";

const square: GlyphPath = {
	commands: [
		{ type: "M", x: 0, y: 0 },
		{ type: "L", x: 3, y: 0 },
		{ type: "L", x: 3, y: 2 },
		{ type: "L", x: 0, y: 2 },
		{ type: "Z" },
	],
	bounds: null,
};
const fraction = { width: 2.25, height: 2.25, scale: 1, flipY: false };
const whole = { ...fraction, width: 3, height: 3 };
const gradient: LinearGradient = {
	type: "linear",
	x0: 0,
	y0: 0,
	x1: 2,
	y1: 0,
	stops: [{ offset: 0, color: [10, 20, 30, 255] }],
};

for (const mode of [
	PixelMode.Gray,
	PixelMode.Mono,
	PixelMode.LCD,
	PixelMode.LCD_V,
	PixelMode.RGBA,
]) {
	test(`fractional ${PixelMode[mode]} extents use whole rows`, () => {
		const expected = createBitmap(3, 3, mode);
		expect(createBitmap(2.25, 2.25, mode)).toEqual(expected);
		const out = expected.buffer;
		const drawn = rasterizePath(square, { ...fraction, pixelMode: mode, out });
		expect(drawn.buffer).toBe(out);
		expect(drawn).toEqual(rasterizePath(square, { ...whole, pixelMode: mode }));
	});

	test(`nearest ${PixelMode[mode]} enlargement copies each pixel to a 49×49 block`, () => {
		const source = createBitmap(2, 2, mode);
		if (mode === PixelMode.Mono) source.buffer[1] = 0x40;
		else source.buffer.fill(255, (3 * source.pitch) / 2);
		const pixels = bitmapToGray(resizeBitmap(source, 98, 98));
		expect(pixels[49 * 98 + 49]).toBe(255);
		expect(pixels.filter(Boolean).length).toBe(49 * 49);
	});

	if (mode !== PixelMode.Mono) {
		test(`bilinear ${PixelMode[mode]} enlargement rounds half coverage up on both axes`, () => {
			const source = createBitmap(2, 2, mode);
			source.buffer.fill(255, (3 * source.pitch) / 2);
			const pixels = bitmapToGray(resizeBitmapBilinear(source, 99, 99));
			expect([pixels[49 * 99 + 98], pixels[98 * 99 + 49]]).toEqual([128, 128]);
		});
	}
}

test("bilinear interpolation rounds after weighting the source pixels", () => {
	const source = createBitmap(3, 1);
	source.buffer[2] = 255;
	// Column 11 is five sixths of the way from 0 to 255.
	expect(resizeBitmapBilinear(source, 13, 1).buffer[11]).toBe(213);
});

for (const mode of [LcdMode.RGB, LcdMode.RGB_V]) {
	test(`filtered ${LcdMode[mode]} rounds the target before tripling it`, () => {
		const draw = (size: number) =>
			rasterizeLcd(square, size, size, 1, 0, 1.75, mode);
		expect(draw(2.25)).toEqual(draw(3));
	});
}

for (const draw of [renderSdf, renderMsdf]) {
	test(`${draw.name} covers the last partial column`, () => {
		expect(draw(square, fraction)).toEqual(draw(square, whole));
	});
}

test("gradient rows use the allocated pitch with fractional extents", () => {
	expect(createGradientBitmap(2.25, 2.25, gradient)).toEqual(
		createGradientBitmap(3, 3, gradient),
	);
	const out = new Uint8Array(3 * 3 * 4);
	const drawn = rasterizePathWithGradient(square, gradient, {
		...fraction,
		out,
	});
	expect(drawn.buffer).toBe(out);
	expect(drawn).toEqual(rasterizePathWithGradient(square, gradient, whole));
});

for (const mode of [PixelMode.Mono, PixelMode.Gray, PixelMode.RGBA]) {
	test(`expanding a ${PixelMode[mode]} bitmap keeps the destination on its pixel grid`, () => {
		const bitmap = createBitmap(2, 1, mode);
		bitmap.buffer.fill(255);
		const result = expandToFit(bitmap, bitmap, -0.25, -0.25);
		expect(result.expanded).toEqual(padBitmap(bitmap, 1, 1, 0, 0));
		expect([result.dstOffsetX, result.dstOffsetY]).toEqual([1, 1]);
		expect([result.srcOffsetX, result.srcOffsetY]).toEqual([0.75, 0.75]);
	});

	test(`padding a ${PixelMode[mode]} bitmap keeps whole source pixels and their bearings`, () => {
		const bitmap = createBitmap(2, 1, mode);
		bitmap.buffer.fill(255);
		const padded = padBitmap(bitmap, 0.25, 0.25, 0.25, 0.25);
		expect(padded).toEqual(padBitmap(bitmap, 1, 1, 1, 1));
		const builder = BitmapBuilder.fromBitmapWithBearing(bitmap, 2, 4);
		const result = builder.pad(0.25);
		expect(result.toBitmap()).toEqual(padded);
		expect([result.bearingX, result.bearingY]).toEqual([1, 5]);
		expect(result.measure()).toEqual(builder.measure());
	});
}

test("fractional shadow offsets reserve enough whole pixels on each side", () => {
	const source = BitmapBuilder.create(3, 1);
	const metrics = source.expandMetrics({ shadowX: -0.25, shadowY: 0.5 });
	const padded = source.pad(
		metrics.padLeft,
		metrics.padTop,
		metrics.padRight,
		metrics.padBottom,
	);
	expect([metrics.width, metrics.height]).toEqual([4, 2]);
	expect([
		padded.width,
		padded.height,
		padded.bearingX,
		padded.bearingY,
	]).toEqual([4, 2, -1, 0]);
});

for (const resize of [resizeBitmap, resizeBitmapBilinear]) {
	test(`${resize.name} samples the allocated dimensions`, () => {
		const source = createBitmap(4, 1);
		source.buffer.set([255, 128, 64, 32]);
		expect(resize(source, 2.25, 1)).toEqual(resize(source, 3, 1));
	});
}
