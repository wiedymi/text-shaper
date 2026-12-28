import { expect, test } from "bun:test";
import { Font } from "../../src/font/font.ts";
import { GrayRaster } from "../../src/raster/gray-raster.ts";
import { LcdMode, rasterizeLcd } from "../../src/raster/lcd-filter.ts";
import { decomposePath } from "../../src/raster/outline-decompose.ts";
import {
	bitmapToGray,
	rasterizeGlyphWithVariation,
	rasterizePath,
	rasterizeText,
} from "../../src/raster/rasterize.ts";
import { createBitmap, FillRule, PixelMode } from "../../src/raster/types.ts";
import { type GlyphPath, getGlyphPath } from "../../src/render/path.ts";

// 96 edges × 200 rows exceed the 16,384-cell pool in a single band.
const width = 144;
const height = 200;
const contours = Array.from({ length: 48 }, (_, i) => [
	{ x: 3 * i, y: 0, onCurve: true },
	{ x: 3 * i + 1, y: 0, onCurve: true },
	{ x: 3 * i + 1, y: height, onCurve: true },
	{ x: 3 * i, y: height, onCurve: true },
]);
const bounds = { xMin: 0, xMax: width, yMin: 0, yMax: height };
const font = {
	unitsPerEm: 1000,
	getGlyphContoursAndBounds: () => ({ contours, bounds }),
	getGlyphContoursWithVariation: () => contours,
} as unknown as Font;
const stripes = getGlyphPath(font, 1)!;
const expected = Uint8Array.from({ length: width * height }, (_, i) =>
	i % 3 === 0 ? 255 : 0,
);

for (const pixelMode of [PixelMode.Gray, PixelMode.RGBA]) {
	test(`dense ${PixelMode[pixelMode]} path fills a pooled output after subdivision`, () => {
		const out = new Uint8Array(
			width * height * (pixelMode === PixelMode.Gray ? 1 : 4),
		);
		const bitmap = rasterizePath(stripes, {
			width,
			height,
			scale: 1,
			flipY: false,
			pixelMode,
			out,
		});
		expect(bitmap.buffer).toBe(out);
		expect(bitmapToGray(bitmap)).toEqual(expected);
	});
}

for (const mode of [LcdMode.RGB, LcdMode.RGB_V]) {
	test(`dense LCD drawing renders all stripes in ${LcdMode[mode]}`, () => {
		const bitmap = rasterizeLcd(
			stripes,
			width,
			height,
			1,
			0,
			height,
			mode,
			[0, 0, 1, 0, 0],
		);
		expect(bitmapToGray(bitmap)).toEqual(expected);
	});
}

test("dense variation outlines produce complete coverage", () => {
	const result = rasterizeGlyphWithVariation(font, 1, 1000, [1], {
		padding: 1,
	})!;
	expect(result.bitmap.width).toBe(width);
	const firstRow = result.bitmap.buffer.slice(width + 1, width * 2 - 1);
	expect(firstRow).toEqual(expected.slice(0, width - 2));
});

test("high-resolution Inter text fits the raster pool", async () => {
	const inter = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	const bitmap = rasterizeText(inter, "@", 1800)!;
	const path = getGlyphPath(inter, inter.glyphId(64))!;
	const scale = 1800 / inter.unitsPerEm;
	const reference = rasterizePath(path, {
		width: bitmap.width,
		height: bitmap.rows,
		scale,
		offsetY: path.bounds!.yMax * scale,
	});
	expect(bitmap.buffer.some(Boolean)).toBe(true);
	expect(bitmap.buffer).toEqual(reference.buffer);
});

test("a crowded single row retries in narrower horizontal regions", () => {
	const bitmap = createBitmap(width, 1);
	const raster = new GrayRaster(8);
	raster.renderWithBands(
		bitmap,
		() => decomposePath(raster, stripes, 1, 0, 0, false),
		{ minY: 0, maxY: 1 },
	);
	expect(bitmap.buffer).toEqual(expected.slice(0, width));
});

test("band rendering respects both horizontal clip limits", () => {
	const bitmap = createBitmap(8, 1);
	const raster = new GrayRaster();
	const box: GlyphPath = {
		bounds: null,
		commands: [
			{ type: "M", x: 0, y: 0 },
			{ type: "L", x: 8, y: 0 },
			{ type: "L", x: 8, y: 1 },
			{ type: "L", x: 0, y: 1 },
			{ type: "Z" },
		],
	};
	raster.renderWithBands(
		bitmap,
		() => decomposePath(raster, box, 1, 0, 0, false),
		{ minY: 0, maxY: 1, minX: 2, maxX: 5 },
	);
	expect(bitmap.buffer).toEqual(Uint8Array.of(0, 0, 255, 255, 255, 0, 0, 0));
});

test("interrupted gray command recording cannot erase the next color draw", () => {
	const unavailable: GlyphPath = {
		bounds: null,
		commands: [
			{
				type: "M",
				get x(): number {
					throw new Error("point unavailable");
				},
				y: 0,
			},
		],
	};
	const options = { width: 4, height: 1, scale: 1, flipY: false };
	expect(() => rasterizePath(unavailable, options)).toThrow(
		"point unavailable",
	);
	const next = rasterizePath(stripes, {
		...options,
		pixelMode: PixelMode.RGBA,
	});
	expect(bitmapToGray(next)).toEqual(Uint8Array.of(255, 0, 0, 255));
});

function repeatedStrip(times: number, start: number): GlyphPath {
	const strip = [
		{ type: "M", x: start, y: 0 },
		{ type: "L", x: start + 2, y: 0 },
		{ type: "L", x: start + 2, y: 1 },
		{ type: "L", x: start, y: 1 },
		{ type: "Z" },
	] as const;
	return { bounds: null, commands: Array(times).fill(strip).flat() };
}

for (const pixelMode of [PixelMode.Gray, PixelMode.RGBA]) {
	test(`a high winding count keeps the ${PixelMode[pixelMode]} span opaque`, () => {
		const path = repeatedStrip(32768, 0);
		const options = { width: 3, height: 1, scale: 1, flipY: false, pixelMode };
		expect(bitmapToGray(rasterizePath(path, options))).toEqual(
			Uint8Array.of(255, 255, 0),
		);
		const evenOdd = rasterizePath(path, {
			...options,
			fillRule: FillRule.EvenOdd,
		});
		expect(bitmapToGray(evenOdd)).toEqual(new Uint8Array(3));
	});
}

test("a high winding count keeps partial edge coverage and cancels in reverse", () => {
	const raster = new GrayRaster();
	raster.setClip(0, 0, 4, 1);
	raster.setBandBounds(0, 1);
	const strip = repeatedStrip(65536, 0.5);
	decomposePath(raster, strip, 1, 0, 0, false);
	const pixels = () => {
		const bitmap = createBitmap(4, 1);
		raster.sweep(bitmap);
		return bitmap.buffer;
	};
	const expected = Uint8Array.of(255, 255, 255, 0);
	expect(pixels()).toEqual(expected);
	for (const sweep of ["sweepSpans", "sweepDirect"] as const) {
		const spans = new Uint8Array(4);
		raster[sweep]((_, row) => {
			for (const { x, coverage, len } of row) spans.fill(coverage, x, x + len);
		});
		expect(spans).toEqual(expected);
	}
	// Flip around y = 0.5. Opposite signed sums must still cancel exactly.
	decomposePath(raster, strip, 1, 0, 1, true);
	expect(pixels()).toEqual(new Uint8Array(4));
});
