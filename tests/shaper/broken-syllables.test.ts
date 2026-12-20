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

const font = await Font.fromFile("tests/fixtures/khmer-sinhala.ttf");

test("a leading Khmer subscript gets its own base at the original cluster", () => {
	const input = new UnicodeBuffer().addCodepoints([0x17d2, 0x1789], 17);
	const output = new GlyphBuffer();
	shapeInto(font, input, output, { script: "khmr" });
	expect(output.infos.map((g) => [g.glyphId, g.cluster])).toEqual([
		[6, 17],
		[3, 17],
	]);
	expect(input.codepoints).toEqual([0x17d2, 0x1789]);
	expect(input.clusters).toEqual([17, 18]);
});

test("respect the dotted circle flag and an explicit base", () => {
	const buffer = new UnicodeBuffer()
		.addCodepoint(0x17d2)
		.setScript("khmr")
		.setFlags(
			BufferFlags.DoNotInsertDottedCircle | BufferFlags.BeginningOfText,
		);
	expect(shape(font, buffer).infos.map((g) => g.glyphId)).toEqual([2]);
	const explicit = new UnicodeBuffer()
		.addCodepoints([0x25cc, 0x17d2])
		.setScript("khmr");
	expect(shape(font, explicit).infos.map((g) => g.glyphId)).toEqual([6, 2]);
});

test("beginning-of-text marks respect preceding context and caller clusters", () => {
	const buffer = new UnicodeBuffer()
		.addCodepoint(0x301, 9)
		.setScript("latn")
		.setClusterLevel(ClusterLevel.Characters);
	expect(shape(font, buffer).infos).toHaveLength(1);
	buffer.setFlags(BufferFlags.BeginningOfText);
	expect(
		shape(font, buffer).infos.map((g) => [g.codepoint, g.cluster]),
	).toEqual([
		[0x25cc, 9],
		[0x301, 9],
	]);
	buffer.setPreContext("e");
	expect(shape(font, buffer).infos).toHaveLength(1);
});

for (const [script, name, text, ids] of [
	["deva", "Devanagari", [0x93f], [67, 134]],
	["mymr", "Myanmar", [0x103d, 0x103e, 0x1031], [372, 386, 362]],
	["khmr", "Khmer", [0x17d2, 0x179a], [220, 384]],
	["deva", "Devanagari", [0x94d, 0x200d, 0x91f, 0x93f], [67, 134, 81, 3, 35]],
	["mymr", "Myanmar", [0x1004, 0x103a, 0x1039], [386, 189]],
	[
		"mymr",
		"Myanmar",
		[0x103a, 0x1039, 0x1018, 0x1031],
		[386, 381, 372, 386, 271],
	],
	["mymr", "Myanmar", [0x1000, 0x1039, 0x1018, 0x1031], [372, 4, 271]],
	["deva", "Devanagari", [0x915, 0x94d, 0x93f], [25, 81, 67, 134]],
	["deva", "Devanagari", [0x915, 0x902, 0x93e], [25, 6, 134, 66]],
	["mymr", "Myanmar", [0x1000, 0x1039, 0x1031], [4, 380, 372, 386]],
	["mymr", "Myanmar", [0x1000, 0x1031, 0x103c], [372, 4, 47, 386]],
	["khmr", "Khmer", [0x1780, 0x17c1, 0x17c1], [131, 49, 131, 384]],
	["khmr", "Khmer", [0x1780, 0x17d2, 0x17d2], [49, 159, 384, 159]],
] as const) {
	const path = `reference/rustybuzz/benches/fonts/NotoSans${name}-Regular.ttf`;
	test.skipIf(!(await Bun.file(path).exists()))(
		`${name} reorders syllable ${text.map((cp) => cp.toString(16)).join(" ")}`,
		async () => {
			const f = await Font.fromFile(path);
			const input = new UnicodeBuffer().addCodepoints([...text], 23);
			const out = shape(f, input, { script });
			expect(out.infos.map((g) => g.glyphId)).toEqual([...ids]);
			expect(out.infos.every((g) => g.cluster === 23)).toBe(true);
			const reused = new GlyphBuffer();
			shapeInto(f, input, reused, { script });
			expect(reused.infos).toEqual(out.infos);
			expect(reused.positions).toEqual(out.positions);
		},
	);
}

test("never insert a missing dotted-circle glyph", async () => {
	const f = await Font.fromFile("tests/fixtures/test_glyphs-glyf_colr_1.ttf");
	expect(f.glyphId(0x25cc)).toBe(0);
	for (const [script, mark] of [
		["deva", 0x93e],
		["mymr", 0x1031],
		["khmr", 0x17d2],
	] as const) {
		const input = new UnicodeBuffer()
			.addCodepoint(mark)
			.setFlags(BufferFlags.BeginningOfText);
		expect(shape(f, input, { script }).infos.map((g) => g.codepoint)).toEqual([
			mark,
		]);
	}
});

test("do not move Myanmar stack clusters in character mode", () => {
	const input = new UnicodeBuffer()
		.addCodepoints([0x1000, 0x1039, 0x1018, 0x1031], 12)
		.setClusterLevel(ClusterLevel.Characters);
	expect(
		shape(font, input, { script: "mymr" }).infos.map((g) => g.cluster),
	).toEqual([15, 12, 13, 14]);
});

test("a suppressed circle stays absent after an incomplete kinzi prefix", () => {
	const input = new UnicodeBuffer()
		.addCodepoints([0x1004, 0x103a, 0x1039])
		.setFlags(BufferFlags.DoNotInsertDottedCircle);
	expect(
		shape(font, input, { script: "mymr" }).infos.map((g) => g.codepoint),
	).toEqual(input.codepoints);
});

test("Myanmar pre-base movement keeps monotone character clusters ordered", () => {
	const input = new UnicodeBuffer()
		.addCodepoints([0x1000, 0x1031, 0x1001], 15)
		.setClusterLevel(ClusterLevel.MonotoneCharacters);
	expect(
		shape(font, input, { script: "mymr" }).infos.map((g) => g.cluster),
	).toEqual([15, 15, 17]);
});

test("a mark after a space needs its own base, a mark after a hyphen does not", () => {
	for (const [script, mark] of [
		["deva", 0x93e],
		["mymr", 0x102c],
		["khmr", 0x17c6],
	] as const) {
		const input = new UnicodeBuffer().addCodepoints(
			[0x20, mark, 0x2d, mark],
			7,
		);
		expect(
			shape(font, input, { script }).infos.map((g) => [g.codepoint, g.cluster]),
		).toEqual([
			[0x20, 7],
			[0x25cc, 7],
			[mark, 7],
			[0x2d, 9],
			[mark, 9],
		]);
	}
});

test("a leading accent does not truncate the rest of the run", () => {
	const input = new UnicodeBuffer()
		.addCodepoints([0x301, 0x41, 0x42])
		.setFlags(BufferFlags.BeginningOfText);
	expect(
		shape(font, input, { script: "latn" }).infos.map((g) => g.codepoint),
	).toEqual([0x25cc, 0x301, 0x41, 0x42]);
});
