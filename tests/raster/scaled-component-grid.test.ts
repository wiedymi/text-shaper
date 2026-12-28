import { expect, test } from "bun:test";
import {
	Font,
	getGlyphPathAtSize,
	rasterizeGlyph,
	rasterizeGlyphWithVariation,
} from "../../src/index.ts";

const font = await Font.fromFile("tests/fixtures/scaled-component-grid.ttf");

for (const [letter, base, varied] of [
	["A", 3, 4],
	["B", 1, 0],
	["C", 4, 6],
	["D", 0, -2],
] as const) {
	const id = font.glyphIdForChar(letter);

	test(`the sized outline rounds the component offset in design units for ${letter}`, () => {
		expect(getGlyphPathAtSize(font, id, 64)?.bounds).toEqual({
			xMin: base,
			yMin: base,
			xMax: base + 8,
			yMax: base + 8,
		});
	});

	for (const [hinting, coord, origin] of [
		[false, 0, base],
		[false, 1, varied],
		[true, 0, base],
		[true, 1, varied],
	] as const) {
		test(`the component produces a pixel-aligned square for ${letter} (hinting ${hinting}, axis ${coord})`, () => {
			const options = { hinting, hintTarget: "normal" } as const;
			const glyph = coord
				? rasterizeGlyphWithVariation(font, id, 64, [coord], options)!
				: rasterizeGlyph(font, id, 64, options)!;
			expect([glyph.bearingX, glyph.bearingY]).toEqual([origin, origin + 8]);
			expect([glyph.bitmap.width, glyph.bitmap.rows]).toEqual([8, 8]);
			expect(glyph.bitmap.buffer).toEqual(new Uint8Array(64).fill(255));
		});
	}
}

test("an inactive axis range leaves an unhinted composite unchanged", () => {
	const id = font.glyphIdForChar("B");
	// B's offset tuple only applies at positive coordinates.
	expect(font.getGlyphContoursWithVariation(id, [-1])).toEqual(
		font.getGlyphContoursWithVariation(id, [0]),
	);
	for (const size of [63, 64]) {
		expect(rasterizeGlyphWithVariation(font, id, size, [-1])).toEqual(
			rasterizeGlyph(font, id, size),
		);
	}
});

test("an unscaled parent keeps its child's scaled offset at a nondefault weight", () => {
	const id = font.glyphIdForChar("E");
	const glyph = rasterizeGlyphWithVariation(font, id, 64, [1])!;
	// E places B another 2 px to the right and 1 px down.
	expect([glyph.bearingX, glyph.bearingY]).toEqual([2, 7]);
	expect([glyph.bitmap.width, glyph.bitmap.rows]).toEqual([8, 8]);
	expect(glyph.bitmap.buffer).toEqual(new Uint8Array(64).fill(255));
});
