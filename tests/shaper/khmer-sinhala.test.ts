import { expect, test } from "bun:test";
import {
	BufferFlags,
	ClusterLevel,
	Font,
	shape,
	tag,
	UnicodeBuffer,
} from "../../src/index.ts";

// Original synthetic font with empty outlines. Khmer blwf combines COENG
// and NYO, blws changes both forms, and blwm anchors the subscript.
const font = await Font.fromFile("tests/fixtures/khmer-sinhala.ttf");
const syllable = [0x1789, 0x17d2, 0x1789];

test("Khmer subscripts attach to their own base and keep its cluster", () => {
	const text = new UnicodeBuffer().addCodepoints([...syllable, ...syllable], 7);
	const out = shape(font, text, { script: "khmr" });
	expect(out.infos.map((g) => [g.glyphId, g.cluster])).toEqual([
		[4, 7],
		[5, 7],
		[4, 10],
		[5, 10],
	]);
	expect(out.getTotalAdvance().x).toBe(1200);
	for (const i of [1, 3]) {
		expect(out.positions[i]).toEqual({
			xOffset: -30,
			yOffset: -35,
			xAdvance: 0,
			yAdvance: 0,
		});
	}
});

test("Khmer below-base substitutions respect feature overrides", () => {
	const text = new UnicodeBuffer().addCodepoints(syllable).setScript("khmr");
	const out = shape(font, text, {
		features: [{ tag: tag("blwf"), enabled: false }],
	});
	expect(out.infos.map((g) => g.glyphId)).toEqual([1, 2, 1]);
});

test("Sinhala inserts a dotted circle for the invalid pairs in IndicShapingInvalidCluster.txt", () => {
	const pairs = [
		[0xd85, 0xdcf],
		[0xd85, 0xdd0],
		[0xd85, 0xdd1],
		[0xd8b, 0xddf],
		[0xd8d, 0xdd8],
		[0xd8f, 0xddf],
		[0xd91, 0xdca],
		[0xd91, 0xdd9],
		[0xd91, 0xdda],
		[0xd91, 0xddc],
		[0xd91, 0xddd],
		[0xd91, 0xdde],
		[0xd94, 0xddf],
	];
	const text = new UnicodeBuffer()
		.addCodepoints(pairs.flat(), 8)
		.setScript("sinh");
	const out = shape(font, text);
	expect(out.infos.map((g) => g.codepoint)).toEqual(
		pairs.flatMap(([a, b]) => [a, 0x25cc, b]),
	);
	expect(out.infos.map((g) => g.cluster)).toEqual(
		pairs.flatMap((_, i) => Array(3).fill(8 + 2 * i)),
	);
	expect(out.infos.slice(0, 3).map((g) => g.glyphId)).toEqual([7, 6, 8]);
	expect(out.positions.length).toBe(out.length);
	expect(text.codepoints).toEqual(pairs.flat());
});

test("Sinhala leaves valid, incomplete and already separated sequences alone", () => {
	const cps = [0xd9a, 0xdcf, 0xd91, 0xddb, 0xd85, 0x25cc, 0xdcf, 0xd85];
	const out = shape(font, new UnicodeBuffer().addCodepoints(cps), {
		script: "sinh",
	});
	expect(out.infos.map((g) => g.codepoint)).toEqual(cps);
});

test("Sinhala respects the flag to suppress dotted circles", () => {
	const text = new UnicodeBuffer()
		.addCodepoints([0xd85, 0xdcf])
		.setFlags(
			BufferFlags.DoNotInsertDottedCircle | BufferFlags.BeginningOfText,
		);
	expect(
		shape(font, text, { script: "sinh" }).infos.map((g) => g.glyphId),
	).toEqual([7, 8]);
});

test("character clusters keep the sign and COENG indices", () => {
	const sinhala = new UnicodeBuffer()
		.addCodepoints([0xd85, 0xdcf], 11)
		.setClusterLevel(ClusterLevel.Characters);
	const khmer = new UnicodeBuffer()
		.addCodepoints(syllable, 17)
		.setClusterLevel(ClusterLevel.MonotoneCharacters);
	expect(shape(font, sinhala).infos.map((g) => g.cluster)).toEqual([
		11, 12, 12,
	]);
	expect(shape(font, khmer).infos.map((g) => g.cluster)).toEqual([17, 18]);
});

test("COENG RO moves as a pair before the base, after a pre-base vowel", () => {
	const text = new UnicodeBuffer().addCodepoints([
		0x1789, 0x1789, 0x17d2, 0x179a, 0x17c1,
	]);
	const out = shape(font, text, { script: "Khmr" });
	expect(out.infos.map((g) => g.codepoint)).toEqual([
		0x1789, 0x17c1, 0x17d2, 0x179a, 0x1789,
	]);
	expect(out.infos.map((g) => g.cluster)).toEqual([0, 1, 1, 1, 1]);
});
