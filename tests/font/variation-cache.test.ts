import { expect, test } from "bun:test";
import { Face, Font } from "../../src/index.ts";

test("variation contours share a cache limit across weights", async () => {
	const file = Bun.file("docs/public/fonts/Inter-Variable.ttf");
	const font = Font.load(await file.arrayBuffer());
	const face = new Face(font, { wght: 450 });
	const id = font.glyphIdForChar("A");
	const outline = () =>
		font.getGlyphContoursWithVariation(id, face.normalizedCoords);
	const first = outline();
	expect(first?.length).toBeGreaterThan(0);
	expect(outline()).toBe(first);

	// Each weight visits only one glyph. A per-weight limit never evicts it.
	for (let wght = 451; wght <= 750; wght++) {
		face.setVariations({ wght });
		outline();
	}
	expect(outline()).not.toEqual(first);
	face.setVariations({ wght: 450 });
	const rebuilt = outline();
	expect(rebuilt).not.toBe(first);
	expect(rebuilt).toEqual(first);
});
