import { expect, test } from "bun:test";
import {
	BufferFlags,
	ClusterLevel,
	Direction,
	feature,
	Font,
	GlyphBuffer,
	shape,
	shapeInto,
	UnicodeBuffer,
} from "../../src/index.ts";

const font = await Font.fromFile("tests/fixtures/script-variation-pairs.ttf");
const origin = 2 ** 32 + 13;
const modes = [
	BufferFlags.Default,
	BufferFlags.PreserveDefaultIgnorables,
	BufferFlags.RemoveDefaultIgnorables,
];

for (const [script, letter, selector, next, target, following] of [
	["arab", 0x622, 0xfe00, 0x628, [15, 610], [4, 400]],
	["hebr", 0xfb2a, 0xe0100, 0x5d1, [16, 620], [7, 420]],
] as const) {
	test(`${script} selects an encoded variant before decomposing its letter`, () => {
		const reused = new GlyphBuffer();
		const input = new UnicodeBuffer()
			.setScript(script)
			.addCodepoints([letter, selector, next], origin);
		for (const direction of [
			Direction.LTR,
			Direction.RTL,
			Direction.TTB,
			Direction.BTT,
		])
			for (const level of [
				ClusterLevel.MonotoneGraphemes,
				ClusterLevel.MonotoneCharacters,
				ClusterLevel.Characters,
			])
				for (const flag of modes) {
					input.setDirection(direction).setClusterLevel(level).setFlags(flag);
					const expected = [
						{ glyph: target, source: origin, codepoint: letter },
						{ glyph: following, source: origin + 2, codepoint: next },
					];
					if (direction === Direction.RTL || direction === Direction.BTT)
						expected.reverse();
					const vertical =
						direction === Direction.TTB || direction === Direction.BTT;
					const fresh = shape(font, input);
					shapeInto(font, input, reused);
					expect(
						reused.infos.map(({ glyphId, cluster, codepoint }) => [
							glyphId,
							cluster,
							codepoint,
						]),
					).toEqual(
						expected.map(({ glyph, source, codepoint }) => [
							glyph[0],
							source,
							codepoint,
						]),
					);
					expect(reused.positions).toEqual(
						expected.map(({ glyph: [id, width] }) => ({
							xAdvance: vertical ? 0 : width,
							yAdvance: vertical ? -(900 + id * 15) : 0,
							xOffset: vertical ? -Math.trunc(width / 2) : 0,
							yOffset: vertical ? -450 : 0,
						})),
					);
					expect(fresh.infos).toEqual(reused.infos);
					expect(fresh.positions).toEqual(reused.positions);
				}
		expect(input.codepoints).toEqual([letter, selector, next]);
		expect(input.clusters).toEqual([origin, origin + 1, origin + 2]);
	});
}

test("script normalization keeps ordinary fallback and Arabic recomposition", () => {
	for (const [script, values, ids] of [
		["arab", [0x622, 0x628], [4, 3, 2]],
		["arab", [0x622, 0xfe01, 0x628], [4, 3, 2]],
		["arab", [0x627, 0x654, 0xfe00, 0x628], [4, 8]],
		["arab", [0x623, 0xfe01, 0x628], [4, 8]],
		["hebr", [0x5e9, 0xe0100, 0x5d1], [7, 16]],
		["hebr", [0xfb2a, 0x5d1], [7, 6, 5]],
		["hebr", [0xfb2a, 0xfe01, 0x5d1], [7, 6, 5]],
	] as const) {
		const input = new UnicodeBuffer()
			.setDirection(Direction.RTL)
			.setScript(script)
			.addCodepoints([...values], origin);
		const result = shape(font, input, { features: [feature("mark", false)] });
		expect(result.glyphIds()).toEqual([...ids]);
		expect(result.clusters()).toEqual(
			ids.map((_, i) => (i === 0 ? origin + values.length - 1 : origin)),
		);
	}
});

test("Hebrew reordering keeps a selector with its original mark", () => {
	const input = new UnicodeBuffer()
		.setScript("hebr")
		.setClusterLevel(ClusterLevel.Characters);
	const reused = new GlyphBuffer();
	for (const [selector, selected] of [
		[0xfe00, 18],
		[0xfe01, 11],
	] as const) {
		for (const direction of [
			Direction.LTR,
			Direction.RTL,
			Direction.TTB,
			Direction.BTT,
		]) {
			for (const flag of modes) {
				input
					.clear()
					.setDirection(direction)
					.setFlags(flag)
					.addCodepoints([0x5e9, 0x5b8, 0x5bc, selector, 0x5d1], origin);
				const expected = [
					[5, 0],
					[selected, 2],
					[10, 1],
					[7, 4],
				];
				if (direction === Direction.RTL) expected.reverse();
				if (direction === Direction.BTT) expected.unshift(expected.pop()!);
				shapeInto(font, input, reused);
				expect(
					reused.infos.map(({ glyphId, cluster }) => [
						glyphId,
						cluster - origin,
					]),
				).toEqual(expected);
				expect(reused.infos).toEqual(shape(font, input).infos);
				if (direction === Direction.LTR || direction === Direction.RTL) {
					let pen = 0;
					const positions = new Map();
					for (const { info, position } of reused) {
						positions.set(info.glyphId, [
							pen + position.xOffset,
							position.yOffset,
						]);
						pen += position.xAdvance;
					}
					const [x, y] = positions.get(5);
					expect(positions.get(selected)).toEqual([x + 195, y + 30]);
					expect(positions.get(10)).toEqual([x + 170, y - 40]);
				}
			}
		}
	}
});

test("a reordered selector does not block composition with the base", () => {
	const input = new UnicodeBuffer()
		.setDirection(Direction.RTL)
		.setScript("hebr")
		.setClusterLevel(ClusterLevel.Characters)
		.addCodepoints([0x5d9, 0x5b4, 0x5bc, 0xfe00, 0x5d1], origin);
	const result = shape(font, input, { features: [feature("mark", false)] });
	expect(result.glyphIds()).toEqual([7, 18, 22]);
	expect(result.clusters()).toEqual([origin + 4, origin + 2, origin]);
});
