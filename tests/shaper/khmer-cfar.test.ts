import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
	ClusterLevel,
	Font,
	GlyphBuffer,
	shape,
	shapeInto,
	UnicodeBuffer,
	feature,
} from "../../src/index.ts";

function loadFixture(name: string) {
	return Font.load(
		Uint8Array.from(
			readFileSync(new URL(name, new URL("../fixtures/", import.meta.url))),
		).buffer,
	);
}

const font = loadFixture("khmer-cfar.ttf");
const ngo = "\u1784";
const coeng = "\u17d2";
const ro = "\u179a";
const kho = "\u1782";
const roThenKho = ngo + coeng + ro + coeng + kho;
const khoThenRo = ngo + coeng + kho + coeng + ro;

function records(out: GlyphBuffer) {
	return out.infos.map(({ glyphId, cluster }, i) => [
		glyphId,
		cluster,
		out.positions[i]!.xAdvance,
	]);
}

test("Khmer chooses a different subscript only after logical COENG RO", () => {
	const origin = 2 ** 32 + 17;
	const input = new UnicodeBuffer()
		.addStr(roThenKho + " " + khoThenRo, origin)
		.setClusterLevel(ClusterLevel.Characters);
	const actual = shape(font, input);
	const expected = [
		[10, origin + 1, 400],
		[2, origin, 243],
		[16, origin + 3, 520],
		[1, origin + 5, 220],
		[10, origin + 9, 400],
		[2, origin + 6, 243],
		[11, origin + 7, 420],
	];
	expect(records(actual)).toEqual(expected);

	const reused = new GlyphBuffer();
	shapeInto(font, input, reused, { features: [feature("cfar", false)] });
	expect(records(reused)).toEqual(
		expected.map((entry, i) => (i === 2 ? [11, origin + 3, 420] : entry)),
	);
	shapeInto(font, input, reused);
	expect(records(reused)).toEqual(expected);
	expect(records(actual)).toEqual(expected);
});

test("Khmer presentation lookups consume cfar output in a later stage", () => {
	const input = new UnicodeBuffer().addStr(khoThenRo).setScript("Khmr");
	expect(records(shape(font, input, { features: [feature("cfar")] }))).toEqual([
		[10, 0, 400],
		[2, 0, 243],
		[16, 0, 520],
	]);
});

test("Khmer cfar cannot use context outside its syllable", () => {
	const contextFont = loadFixture("khmer-cfar-context.ttf");
	const followedBySpace = new UnicodeBuffer().addStr(roThenKho + " " + ngo);
	const followedByVowel = new UnicodeBuffer().addStr(roThenKho + "\u17c4");
	const reused = new GlyphBuffer();
	for (const features of [[], [feature("cfar")]]) {
		shapeInto(contextFont, followedBySpace, reused, { features });
		expect(records(reused).map(([glyph]) => glyph)).toEqual([10, 2, 11, 1, 2]);
		shapeInto(contextFont, followedByVowel, reused, { features });
		expect(records(reused).map(([glyph]) => glyph)).toEqual([8, 10, 2, 16, 7]);
	}
});

test("Khmer basic forms precede presentation forms when a font lacks cfar", () => {
	const font = loadFixture("khmer-feature-order.ttf");
	const input = new UnicodeBuffer().addStr(roThenKho);
	expect(records(shape(font, input))).toEqual([
		[10, 0, 400],
		[2, 0, 243],
		[16, 0, 520],
	]);
});

test("Khmer contextual basic forms match only inside a syllable", () => {
	const font = loadFixture("khmer-basic-context.ttf");
	const followedBySpace = new UnicodeBuffer().addStr(roThenKho + " " + ngo);
	const followedByVowel = new UnicodeBuffer().addStr(roThenKho + "\u17c4");
	const glyphs = (input: UnicodeBuffer) =>
		records(shape(font, input)).map(([glyph]) => glyph);
	expect(glyphs(followedBySpace)).toEqual([10, 2, 11, 1, 2]);
	expect(glyphs(followedByVowel)).toEqual([8, 10, 2, 16, 7]);
});

test("Khmer cfar covers a subscript independent vowel after COENG RO", () => {
	const font = loadFixture("khmer-coeng-vowel.ttf");
	const input = new UnicodeBuffer()
		.addStr(ngo + coeng + ro + coeng + "\u17a5")
		.setClusterLevel(ClusterLevel.Characters);
	expect(records(shape(font, input))).toEqual([
		[10, 1, 400],
		[2, 0, 243],
		[17, 3, 540],
	]);
});
