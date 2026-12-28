import { expect, test } from "bun:test";
import {
	type Bitmap,
	bitmapToGray,
	Font,
	PixelMode,
	rasterizeGlyph,
	rasterizeGlyphWithVariation,
	rasterizeText,
} from "../../src/index.ts";

const fixture = await Bun.file(
	new URL("./fixtures/glyph-fill-coverage.ttf", import.meta.url),
).arrayBuffer();
const font = Font.load(fixture);

function expectMask(
	bitmap: Bitmap,
	width: number,
	values: readonly number[],
): void {
	expect(bitmap.width).toBe(width);
	expect(bitmap.rows).toBe(values.length / width);
	const mono = bitmap.pixelMode === PixelMode.Mono;
	expect(bitmapToGray(bitmap)).toEqual(
		Uint8Array.from(values, (coverage) =>
			mono ? (coverage >= 128 ? 255 : 0) : coverage,
		),
	);
	if (
		bitmap.pixelMode === PixelMode.RGBA ||
		bitmap.pixelMode === PixelMode.LCD ||
		bitmap.pixelMode === PixelMode.LCD_V
	) {
		const expected =
			bitmap.pixelMode === PixelMode.RGBA
				? values.flatMap((alpha) => [0, 0, 0, alpha])
				: values.flatMap((alpha) => [alpha, alpha, alpha]);
		expect(bitmap.buffer).toEqual(Uint8Array.from(expected));
	}
}

for (const pixelMode of [
	PixelMode.Gray,
	PixelMode.RGBA,
	PixelMode.Mono,
	PixelMode.LCD,
	PixelMode.LCD_V,
]) {
	test(`direct TrueType glyphs resolve winding in ${PixelMode[pixelMode]}`, () => {
		for (const [letter, width, pixels] of [
			["A", 2, [255, 255, 96, 96]],
			["B", 1, [192, 192]],
			["C", 2, [255, 255, 128, 128]],
			["U", 2, [255, 255, 128, 128]],
		] as const) {
			const id = font.glyphId(letter.charCodeAt(0))!;
			for (const hinting of [false, true]) {
				const options = { hinting, pixelMode };
				const glyph = rasterizeGlyph(font, id, 8, options)!;
				expect([glyph.bearingX, glyph.bearingY]).toEqual([0, 2]);
				expectMask(glyph.bitmap, width, pixels);
				expect(rasterizeGlyphWithVariation(font, id, 8, [0], options)).toEqual(
					glyph,
				);
			}
		}
	});

	test(`winding correction uses the fitted points in ${PixelMode[pixelMode]}`, () => {
		const id = font.glyphId(72)!;
		const plain = rasterizeGlyph(font, id, 8, { pixelMode })!;
		// The hint moves both contours' lower edge from y=40/64 to y=48/64.
		const hinted = rasterizeGlyph(font, id, 8, { pixelMode, hinting: true })!;
		expectMask(hinted.bitmap, 2, [255, 255, 64, 64]);
		expectMask(plain.bitmap, 2, [255, 255, 96, 96]);
	});

	test(`text resolves each glyph before it composites in ${PixelMode[pixelMode]}`, () => {
		const options = { pixelMode };
		expectMask(rasterizeText(font, "A", 8, options)!, 2, [255, 255, 96, 96]);
		expectMask(rasterizeText(font, "B", 8, options)!, 1, [192, 192]);
		expectMask(rasterizeText(font, "AU", 8, options)!, 2, [255, 255, 176, 176]);
		expectMask(rasterizeText(font, "UA", 8, options)!, 2, [255, 255, 176, 176]);
		expectMask(rasterizeText(font, "UB", 8, options)!, 2, [255, 255, 224, 128]);
		expectMask(rasterizeText(font, "BA", 8, options)!, 2, [255, 255, 216, 96]);
		if (pixelMode === PixelMode.Mono) {
			// Coverage from separate letters is thresholded separately.
			expectMask(rasterizeText(font, "AA", 8, options)!, 2, [255, 255, 0, 0]);
		} else {
			expectMask(
				rasterizeText(font, "AA", 8, options)!,
				2,
				[255, 255, 156, 156],
			);
		}
	});
}

test("direct glyph coverage checks reused geometry after a contour edit", () => {
	const mutableFont = Font.load(fixture);
	const id = mutableFont.glyphId(66)!;
	const glyph = mutableFont.getGlyph(id);
	if (glyph?.type !== "simple") throw new Error("Expected a simple glyph");
	const right = glyph.contours[1]!;
	// Warm the ordinary coverage check with two bars of the same winding.
	right.reverse();
	for (const size of [8, 8.5, 8]) {
		const bitmap = rasterizeGlyph(mutableFont, id, size)!.bitmap;
		if (size === 8) expectMask(bitmap, 1, [192, 192]);
	}
	right.reverse();
	expectMask(rasterizeGlyph(mutableFont, id, 8)!.bitmap, 1, [192, 192]);
});
