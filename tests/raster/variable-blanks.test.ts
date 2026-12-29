import { expect, test } from "bun:test";
import { Face } from "../../src/font/face.ts";
import { Font } from "../../src/font/font.ts";
import {
	rasterizeGlyph,
	rasterizeGlyphWithVariation,
} from "../../src/raster/rasterize.ts";
import { createBitmap, PixelMode } from "../../src/raster/types.ts";

for (const [file, pixelMode] of [
	["NotoSansSyriac-Regular.ttf", PixelMode.Gray],
	["AdobeVFPrototype.otf", PixelMode.RGBA],
] as const) {
	test(`a nondefault weight preserves the blank space raster in ${file}`, async () => {
		const font = await Font.fromFile(`tests/fixtures/${file}`);
		const space = font.glyphId(0x20);
		const coords = new Face(font, { wght: 900 }).normalizedCoords;
		const options = { hinting: true, padding: 2, pixelMode };
		const blank = {
			bitmap: createBitmap(1, 1, pixelMode),
			bearingX: 0,
			bearingY: 0,
		};
		expect(space).toBeGreaterThan(0);
		expect(coords.some(Boolean)).toBe(true);
		expect(rasterizeGlyph(font, space, 24, options)).toEqual(blank);
		expect(rasterizeGlyphWithVariation(font, space, 24, coords, options)).toEqual(
			blank,
		);
	});
}

test("an unresolved CFF2 outline still returns null at a nondefault weight", async () => {
	const font = await Font.fromFile("tests/fixtures/AdobeVFPrototype.otf");
	const coords = new Face(font, { wght: 900 }).normalizedCoords;
	expect(rasterizeGlyphWithVariation(font, font.numGlyphs, 24, coords)).toBeNull();
});
