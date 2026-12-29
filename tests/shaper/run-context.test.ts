import { expect, test } from "bun:test";
import {
	BufferFlags,
	ClusterLevel,
	Font,
	GlyphBuffer,
	shape,
	shapeInto,
	UnicodeBuffer,
} from "../../src/index.ts";
import { feature } from "../../src/shaper/features.ts";

// Reference glyphs and advances from hb-shape on the same Noto fixtures.
const syriac = await Font.fromFile("tests/fixtures/NotoSansSyriac-Regular.ttf");
const arabic = await Font.fromFile("tests/fixtures/NotoNaskhArabic[wght].ttf");
for (const [before, after, form] of [
	["ب", "", 15],
	["", "ب", 19],
	["ا\u064eب\u064e", "\u064eب", 16],
	["ب ", " ب", 14],
] as const) {
	test(`Arabic run uses adjacent context for form ${form} without emitting it`, () => {
		const input = new UnicodeBuffer()
			.addStr("ب", 42)
			.setPreContext(before)
			.setPostContext(after);
		const result = new GlyphBuffer();
		shapeInto(arabic, input, result, { direction: "rtl" });
		expect(result.glyphIds()).toEqual([321, form]);
		expect(result.infos.map((g) => g.cluster)).toEqual([42, 42]);
		expect(shape(arabic, input, { direction: "rtl" }).infos).toEqual(
			result.infos,
		);
	});
}
test("Syriac context distinguishes Alaph after Dalath", () => {
	const input = new UnicodeBuffer().addStr("ܐ").setPreContext("ܕ");
	expect(shape(syriac, input, { direction: "rtl" }).glyphIds()).toEqual([10]);
});
test("an inherited accent outside the Syriac block is transparent to joining", () => {
	const input = new UnicodeBuffer().addStr("ܒ\u0301ܒ");
	expect(shape(syriac, input, { direction: "rtl" }).glyphIds()).toEqual([
		16, 0, 18,
	]);
});
test("direction marks allow joining and then become invisible", () => {
	const input = new UnicodeBuffer().addStr("ܒ\u200eܒ");
	expect(shape(syriac, input, { direction: "rtl" }).glyphIds()).toEqual([
		16, 3, 18,
	]);
});
const inter = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
const controls =
	"\u00ad\u034f\u061c\u200e\u200f\u202a\u202e\u2060\u2069\ufeff\u{1d173}\u{e007f}";
for (const flags of [
	BufferFlags.Default,
	BufferFlags.RemoveDefaultIgnorables,
	BufferFlags.PreserveDefaultIgnorables,
]) {
	test(`invisible controls honor buffer flag ${flags}`, () => {
		const input = new UnicodeBuffer()
			.addStr(controls)
			.setFlags(flags)
			.setScript("latn");
		const result = shape(inter, input);
		if (flags === BufferFlags.RemoveDefaultIgnorables)
			expect(result.length).toBe(0);
		else if (flags === BufferFlags.PreserveDefaultIgnorables)
			expect(result.glyphIds()).toEqual(
				input.codepoints.map((cp) => inter.glyphId(cp)),
			);
		else {
			expect(result.glyphIds()).toEqual(
				Array(input.length).fill(inter.glyphId(32)),
			);
			expect(result.positions.every((p) => p.xAdvance === 0)).toBe(true);
		}
	});
}
test("Coptic accent clusters follow the requested cluster level", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansCoptic-Regular.ttf");
	const input = new UnicodeBuffer()
		.addStr("ⲁ\u0305Ϣ\u0305", 7)
		.setScript("copt");
	expect(shape(font, input).infos.map((g) => g.cluster)).toEqual([7, 7, 9, 9]);
	input.setClusterLevel(ClusterLevel.Characters);
	expect(shape(font, input).infos.map((g) => g.cluster)).toEqual([7, 8, 9, 10]);
});
const lepcha = await Font.fromFile("tests/fixtures/NotoSansLepcha-Regular.ttf");
test("inferred Lepcha uses the font's composition lookup", () => {
	expect(
		shape(lepcha, new UnicodeBuffer().addStr("ᰀ\u1c24")).glyphIds(),
	).toEqual([49]);
});
test("Lepcha selects above-base forms and distances unless explicitly disabled", () => {
	const input = new UnicodeBuffer().addStr("ᰀ\u1c24\u1c2a").setScript("lepc");
	const result = shape(lepcha, input);
	expect(result.glyphIds()).toEqual([49, 107]);
	expect(result.positions.map((p) => p.xAdvance)).toEqual([1083, 0]);
	expect(
		shape(lepcha, input, { features: [feature("dist", false)] }).positions.map(
			(p) => p.xAdvance,
		),
	).toEqual([804, 0]);
	expect(
		shape(lepcha, input, { features: [feature("abvs", false)] }).glyphIds(),
	).toEqual([49, 102]);
});
const newa = await Font.fromFile("tests/fixtures/NotoSansNewa-Regular.ttf");
test("Newa vowel I moves before its base within the cluster", () => {
	const input = new UnicodeBuffer().addStr("𑐎\u{11436}").setScript("newa");
	const result = shape(newa, input, { features: [feature("curs", false)] });
	expect(result.infos.map((g) => [g.glyphId, g.cluster])).toEqual([
		[61, 0],
		[21, 0],
	]);
	expect(result.positions.map((p) => p.xAdvance)).toEqual([211, 680]);
});
test("Newa cursive attachment aligns the entry with the preceding exit", () => {
	const input = new UnicodeBuffer().addStr("𑐎\u{11436}").setScript("newa");
	expect(
		shape(newa, input).positions.map((p) => [p.xAdvance, p.xOffset]),
	).toEqual([
		[585, 0],
		[305, -375],
	]);
});

for (const cp of [0xad, 0x34f, 0x61c, 0x200b, 0x200e, 0x2060, 0xfeff]) {
	test(`kerning crosses invisible U+${cp.toString(16)}`, () => {
		const pair = shape(inter, new UnicodeBuffer().addStr("AV"));
		const spaced = shape(
			inter,
			new UnicodeBuffer().addCodepoints([65, cp, 86]),
		);
		expect(spaced.positions[0]).toEqual(pair.positions[0]);
	});
}

test("a Latin zero-width joiner shares its preceding grapheme cluster", () => {
	expect(
		shape(inter, new UnicodeBuffer().addStr("A\u200dV")).clusters(),
	).toEqual([0, 0, 2]);
});

for (const [text, ids] of [
	["ᰀ\u1c24\u1c28", [100, 49]],
	["ᰀ\u1c28\u1c29", [101, 100, 46]],
	["ᰀ\u1c34", [95, 46]],
	["ᰀ\u1c35", [94, 46]],
] as const) {
	test(`Lepcha reorders ${text} after composition without duplicating the base`, () => {
		const input = new UnicodeBuffer().addStr(text);
		expect(shape(lepcha, input).glyphIds()).toEqual([...ids]);
		input.setClusterLevel(ClusterLevel.MonotoneCharacters);
		expect(shape(lepcha, input).clusters()).toEqual(Array(ids.length).fill(0));
	});
}
for (const [cp, ids] of [
	[0x1143e, [142, 23]],
	[0x1143f, [142, 23, 331]],
	[0x11440, [142, 23, 138]],
	[0x11441, [142, 23, 332]],
] as const) {
	test(`Newa U+${cp.toString(16)} moves only its pre-base component`, () => {
		const input = new UnicodeBuffer().addCodepoints([0x11410, cp]);
		const result = shape(newa, input);
		expect(result.glyphIds()).toEqual([...ids]);
		expect(result.clusters()).toEqual(Array(ids.length).fill(0));
		const output = new GlyphBuffer();
		shapeInto(newa, input, output);
		expect(output.infos).toEqual(result.infos);
		expect(output.positions).toEqual(result.positions);
	});
}
for (const [prefix, first] of [
	["\ufeff", 3],
	["\u060c", 0],
] as const) {
	test(`a common prefix U+${prefix.codePointAt(0)!.toString(16)} does not override the first script`, () => {
		const input = new UnicodeBuffer().addStr(prefix + "ᰀ\u1c24");
		expect(shape(lepcha, input).glyphIds()).toEqual([first, 49]);
	});
}
