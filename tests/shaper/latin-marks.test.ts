import { expect, test } from "bun:test";
import {
	ClusterLevel,
	Font,
	feature,
	GlyphBuffer,
	shape,
	shapeInto,
	tag,
	UnicodeBuffer,
} from "../../src/index.ts";

const path = "tests/fixtures/Inter-Regular.woff2";
test("compose Latin accents and order combining marks without shifting source indices", async () => {
	const font = await Font.fromFile(path);
	const input = new UnicodeBuffer().addStr("e\u0301q\u0301\u0323!", 17);
	const out = new GlyphBuffer();
	for (const script of ["latn", "Latn", "Zyyy"]) {
		const result = shape(font, input, { script });
		expect(result.infos.map((g) => g.glyphId)).toEqual(
			[0xe9, 113, 0x323, 0x301, 33].map((cp) => font.glyphId(cp)),
		);
		expect(result.infos.map((g) => g.cluster)).toEqual([17, 19, 19, 19, 22]);
		shapeInto(font, input, out, { script });
		expect(out.infos).toEqual(result.infos);
		expect(out.positions).toEqual(result.positions);
	}
	expect(input.codepoints).toEqual([101, 0x301, 113, 0x301, 0x323, 33]);
	expect(input.clusters).toEqual([17, 18, 19, 20, 21, 22]);
});

test("keep separate accents when the font lacks the composed glyph", async () => {
	const font = await Font.fromFile(path);
	const original = font.glyphId.bind(font);
	font.glyphId = (cp) => (cp === 0xe9 ? 0 : original(cp));
	const input = new UnicodeBuffer()
		.addCodepoint(101, 5)
		.addCodepoint(0x301, 9)
		.addCodepoint(33, 15);
	const opts = { features: [{ tag: tag("ccmp"), enabled: false }] };
	const result = shape(font, input, opts);
	expect(result.infos.map((g) => g.glyphId)).toEqual([
		original(101),
		original(0x301),
		original(33),
	]);
	expect(result.infos.map((g) => g.cluster)).toEqual([5, 5, 15]);
	for (const level of [
		ClusterLevel.MonotoneCharacters,
		ClusterLevel.Characters,
	]) {
		expect(
			shape(font, input.setClusterLevel(level), opts).infos.map(
				(g) => g.cluster,
			),
		).toEqual([5, 9, 15]);
	}
});

test("leading marks and variation selectors keep their source boundaries", async () => {
	const font = await Font.fromFile(path);
	const input = new UnicodeBuffer().addStr("\u0301\u0323e\ufe0f\u0301!");
	const composed = shape(font, input);
	expect(composed.glyphIds()).toEqual([1775, 1770, 618, 1427]);
	expect(composed.clusters()).toEqual([0, 0, 2, 5]);
	// Inspect the original source boundaries without the font's e + acute ligature.
	const out = shape(font, input, { features: [feature("ccmp", false)] });
	expect(out.infos.map((g) => g.codepoint)).toEqual([
		0x323, 0x301, 101, 0x301, 33,
	]);
	expect(out.infos.map((g) => g.cluster)).toEqual([0, 0, 2, 2, 5]);
});

test("bound mark reordering after canonical decomposition", async () => {
	const font = await Font.fromFile(path);
	const accents = Array(30).fill(0x301);
	for (const tail of [[0x301], [0x301, 0x301], [0x344]]) {
		const input = new UnicodeBuffer().addCodepoints([
			113,
			...accents,
			...tail,
			0x323,
		]);
		const out = shape(font, input);
		expect(out.infos[1].codepoint).toBe(
			tail.length === 1 && tail[0] === 0x301 ? 0x323 : 0x301,
		);
		expect(out.infos.every((g) => g.cluster === 0)).toBe(true);
	}
});

test("long mark runs can still compose a letter through a lower class mark", async () => {
	const font = await Font.fromFile(path);
	const input = new UnicodeBuffer().addCodepoints([
		101,
		0x338,
		0x300,
		...Array(32).fill(0x301),
	]);
	const out = shape(font, input);
	expect(out.infos[0].codepoint).toBe(0xe8);
	expect(out.infos[1].codepoint).toBe(0x338);
	expect(out.length).toBe(34);
});

test("fresh and reused buffers respect a custom character mapping", async () => {
	const font = await Font.fromFile(path);
	const original = font.glyphId.bind(font);
	const input = new UnicodeBuffer().addStr("AB");
	const output = new GlyphBuffer();
	font.glyphId = (cp) => (cp === 65 ? original(67) : original(cp));
	const fresh = shape(font, input);
	shapeInto(font, input, output);
	expect(fresh.infos.map((info) => info.glyphId)).toEqual([
		original(67),
		original(66),
	]);
	expect(output.infos).toEqual(fresh.infos);
	expect(output.positions).toEqual(fresh.positions);
});

test("shaping respects a replacement lookup on a warmed cmap", async () => {
	const font = await Font.fromFile(path);
	const table = font.cmap.bestSubtable!;
	const input = new UnicodeBuffer().addStr("A");
	const original = shape(font, input).infos[0]!.glyphId;
	const lookup = table.lookup;
	const replacement = font.glyphId(67);
	expect(replacement).not.toBe(original);
	table.lookup = function (cp) {
		expect(this).toBe(table);
		return cp === 65 ? replacement : lookup(cp);
	};
	expect(shape(font, input).infos[0]!.glyphId).toBe(replacement);
	const output = new GlyphBuffer();
	shapeInto(font, input, output);
	expect(output.infos[0]!.glyphId).toBe(replacement);
	table.lookup = lookup;
	expect(shape(font, input).infos[0]!.glyphId).toBe(original);
});
