import { expect, test } from "bun:test";
import { Font, getGlyphPath, getGlyphPathAtSize } from "../../src/index.ts";

test("path caches limit retained glyphs and sizes without changing outlines", async () => {
	const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	const id = font.glyphIdForChar("A");
	const design = getGlyphPath(font, id);
	const sized = getGlyphPathAtSize(font, id, 24);
	expect(design).not.toBeNull();
	expect(sized).not.toBeNull();
	expect(getGlyphPath(font, id)).toBe(design);
	expect(getGlyphPathAtSize(font, id, 24)).toBe(sized);

	// Both paths can retain raster coverage as long as the font is live.
	for (let i = 1; i <= 1100; i++) {
		getGlyphPath(font, id + i);
		getGlyphPathAtSize(font, id, 24 + i / 16);
	}
	const rebuilt = getGlyphPath(font, id);
	const resized = getGlyphPathAtSize(font, id, 24);
	expect(rebuilt).not.toBe(design);
	expect(resized).not.toBe(sized);
	expect(rebuilt).toEqual(design);
	expect(resized).toEqual(sized);
});
