import { expect, test } from "bun:test";
import { Font } from "../../src/font/font.ts";
import {
	bitmapToGray,
	PixelMode,
	rasterizeText,
} from "../../src/raster/rasterize.ts";

const inter = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");

for (const pixelMode of [
	PixelMode.Gray,
	PixelMode.RGBA,
	PixelMode.LCD,
	PixelMode.LCD_V,
	PixelMode.Mono,
]) {
	test(`an overlapping slash preserves opaque Inter ink in ${PixelMode[pixelMode]}`, () => {
		const plain = rasterizeText(inter, "f", 16, { pixelMode })!;
		const marked = rasterizeText(inter, "f\u0338", 16, { pixelMode })!;
		// The slash extends four pixels to the left of the f origin.
		expect(bitmapToGray(plain)[2 * plain.width + 2]).toBe(255);
		expect(bitmapToGray(marked)[2 * marked.width + 6]).toBe(255);
	});

	test(`two half-covered strokes composite once in ${PixelMode[pixelMode]}`, () => {
		const font = {
			unitsPerEm: 1000,
			glyphId: () => 1,
			advanceWidth: () => 0,
			getGlyphContoursAndBounds: () => ({
				bounds: { xMin: 0, xMax: 400, yMin: 0, yMax: 50 },
				contours: [
					[
						{ x: 0, y: 0, onCurve: true },
						{ x: 400, y: 0, onCurve: true },
						{ x: 400, y: 50, onCurve: true },
						{ x: 0, y: 50, onCurve: true },
					],
				],
			}),
		} as unknown as Font;
		const row = (s: string) =>
			bitmapToGray(rasterizeText(font, s, 10, { pixelMode })!);
		const mono = pixelMode === PixelMode.Mono;
		expect(row("-")).toEqual(new Uint8Array(4).fill(mono ? 255 : 128));
		expect(row("--")).toEqual(new Uint8Array(4).fill(mono ? 255 : 192));
	});
}
