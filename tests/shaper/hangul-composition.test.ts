import { expect, test } from "bun:test";
import { Font, GlyphBuffer, shape, shapeInto, UnicodeBuffer } from "../../src/index.ts";

test("map composed Hangul to the syllable glyph and keep source clusters", async () => {
	const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	const lookup = font.glyphId.bind(font);
	const ga = lookup(65);
	const gak = lookup(66);
	font.glyphId = (cp) => cp === 0xac00 ? ga : cp === 0xac01 ? gak : lookup(cp);
	const input = new UnicodeBuffer().addStr("가각각!", 4);
	const out = new GlyphBuffer();
	for (const script of ["hang", "kore"]) {
		const result = shape(font, input, { script });
		expect(result.infos.map(g => g.glyphId)).toEqual([ga, gak, gak, lookup(33)]);
		expect(result.infos.map(g => g.cluster)).toEqual([4, 6, 9, 11]);
		expect(result.positions[1]!.xAdvance).toBe(font.advanceWidth(gak));
		shapeInto(font, input, out, { script });
		expect(out.infos).toEqual(result.infos);
		expect(out.positions).toEqual(result.positions);
	}
});

test("keep Jamo glyphs when the font lacks the syllable", async () => {
	const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	const lookup = font.glyphId.bind(font);
	font.glyphId = (cp) => cp === 0x1100 ? lookup(65) : cp === 0x1161 ? lookup(66) : lookup(cp);
	const result = shape(font, new UnicodeBuffer().addStr("가"), { script: "hang" });
	expect(result.infos.map(g => g.glyphId)).toEqual([lookup(65), lookup(66)]);
});
