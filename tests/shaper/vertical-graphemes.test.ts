import { expect, test } from "bun:test";
import {
	BufferFlags,
	ClusterLevel,
	Direction,
	Font,
	GlyphBuffer,
	UnicodeBuffer,
	shape,
	shapeInto,
	splitGraphemes,
} from "../../src/index.ts";

const inter = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
const origin = 2 ** 32 + 5;
const output = new GlyphBuffer();

for (const [text, groups, visual, indices, characters] of [
	["A\u200d🔥", ["A\u200d", "🔥"], "🔥A\u200d", [2, 0, 0], [2, 0, 1]],
	[
		"e\u0301\u200d🔥\u200d🔥",
		["e\u0301\u200d", "🔥\u200d🔥"],
		"🔥\u200d🔥é\u200d",
		[3, 3, 3, 0, 0],
		[3, 4, 5, 0, 2],
	],
	[
		"\u2067\u200d🔥\u2069",
		["\u2067", "\u200d", "🔥", "\u2069"],
		"\u2069🔥\u200d\u2067",
		[3, 2, 1, 0],
		[3, 2, 1, 0],
	],
	[
		"A\u200b\u0301🔥",
		["A", "\u200b", "\u0301", "🔥"],
		"🔥\u0301\u200bA",
		[3, 2, 1, 0],
		[3, 2, 1, 0],
	],
	[
		"👩\u{1f3fd}\u200d🔥A",
		["👩\u{1f3fd}\u200d🔥", "A"],
		"A👩\u{1f3fd}\u200d🔥",
		[4, 0, 0, 0, 0],
		[4, 0, 1, 2, 3],
	],
] as const) {
	test(`BTT reverses the graphemes of ${JSON.stringify(text)}`, () => {
		expect(splitGraphemes(text)).toEqual([...groups]);
		const input = new UnicodeBuffer()
			.addStr(text, origin)
			.setDirection(Direction.BTT)
			.setFlags(BufferFlags.PreserveDefaultIgnorables);
		for (const level of [
			ClusterLevel.MonotoneGraphemes,
			ClusterLevel.Characters,
			ClusterLevel.MonotoneCharacters,
			ClusterLevel.MonotoneGraphemes,
		]) {
			shapeInto(inter, input.setClusterLevel(level), output);
			expect(
				String.fromCodePoint(...output.infos.map((g) => g.codepoint)),
			).toBe(visual);
			const expected = level === ClusterLevel.Characters ? characters : indices;
			expect(output.clusters()).toEqual(
				expected.map((index) => origin + index),
			);
			const fresh = shape(inter, input);
			expect(fresh.infos).toEqual(output.infos);
			expect(fresh.positions).toEqual(output.positions);
		}
		expect(input.codepoints).toEqual([...text].map((c) => c.codePointAt(0)!));
		expect(input.clusters).toEqual([...text].map((_, i) => origin + i));
	});
}

test("BTT keeps both parts of a Thai SARA AM with its base", () => {
	const font = {
		glyphId: (cp: number) => cp,
		advanceWidth: () => 500,
		ascender: 800,
		descender: -200,
		getGlyphBounds: () => null,
	} as unknown as Font;
	const input = new UnicodeBuffer()
		.addStr("\u0e01\u0e33🔥", origin)
		.setDirection(Direction.BTT);
	const result = shape(font, input);
	expect(result.glyphIds()).toEqual([0x1f525, 0xe01, 0xe4d, 0xe32]);
	expect(result.clusters()).toEqual([origin + 2, origin, origin, origin]);
});

test("other directions retain their joiner cluster policy", () => {
	const input = new UnicodeBuffer()
		.addStr("A\u200d🔥", origin)
		.setFlags(BufferFlags.PreserveDefaultIgnorables);
	for (const direction of [Direction.LTR, Direction.RTL, Direction.TTB]) {
		const result = shape(inter, input.setDirection(direction));
		expect(result.clusters()).toEqual([origin, origin, origin]);
	}
});

test("horizontal direction options override BTT before accent clustering", () => {
	const input = new UnicodeBuffer()
		.addStr("A\u200b\u0301🔥", origin)
		.setFlags(BufferFlags.PreserveDefaultIgnorables);
	for (const [direction, horizontal] of [
		["ltr", Direction.LTR],
		["rtl", Direction.RTL],
	] as const) {
		const expected = shape(inter, input.setDirection(horizontal));
		shapeInto(inter, input.setDirection(Direction.BTT), output, { direction });
		expect(output.infos).toEqual(expected.infos);
		expect(output.positions).toEqual(expected.positions);
	}
});

test("BTT keeps glyph order when hiding or removing the joiner", () => {
	const input = new UnicodeBuffer()
		.addStr("A\u200d🔥", origin)
		.setDirection(Direction.BTT);
	for (const flags of [
		BufferFlags.Default,
		BufferFlags.RemoveDefaultIgnorables,
	]) {
		shapeInto(inter, input.setFlags(flags), output);
		const keep = flags === BufferFlags.Default;
		expect(output.infos.map((info) => info.codepoint)).toEqual(
			keep ? [0x1f525, 0x41, 0x200d] : [0x1f525, 0x41],
		);
		expect(output.clusters()).toEqual(
			keep ? [origin + 2, origin, origin] : [origin + 2, origin],
		);
	}
});
