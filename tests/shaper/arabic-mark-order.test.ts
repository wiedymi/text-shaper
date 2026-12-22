import { expect, test } from "bun:test";
import {
	BufferFlags,
	ClusterLevel,
	Face,
	Font,
	UnicodeBuffer,
	shape,
} from "../../src/index.ts";

const font = Font.load(
	await Bun.file(
		new URL(
			"../../docs/public/fonts/NotoSansArabic-Variable.ttf",
			import.meta.url,
		),
	).arrayBuffer(),
);
const face = new Face(font, { wght: 300 });
const options = { script: "arab", direction: "rtl" } as const;

test("Arabic shadda precedes kasra for substitution without changing the input", () => {
	for (const [level, cluster] of [
		[ClusterLevel.MonotoneGraphemes, 0],
		[ClusterLevel.MonotoneCharacters, 1],
		[ClusterLevel.Characters, 2],
	] as const) {
		const input = new UnicodeBuffer()
			.addStr("\u0628\u0650\u0651")
			.setClusterLevel(level);
		const result = shape(face, input, options);
		expect(result.infos.map((g) => [g.glyphId, g.cluster])).toEqual([
			[368, cluster],
			[316, 0],
			[14, 0],
		]);
		expect(result.positions.map((p) => p.yOffset)).toEqual([-360, -24, 0]);
		expect(input.codepoints).toEqual([0x628, 0x650, 0x651]);
		expect(input.clusters).toEqual([0, 1, 2]);
	}
});

test("a contextual exception consumes both shaddas before the next mark", async () => {
	const naskh = Font.load(
		await Bun.file(
			new URL("../fixtures/NotoNaskhArabic[wght].ttf", import.meta.url),
		).arrayBuffer(),
	);
	const input = new UnicodeBuffer().addStr("\u0628\u0651\u0651\u064b");
	expect(shape(naskh, input, options).infos.map((g) => g.glyphId)).toEqual([
		382, 372, 372, 321, 14,
	]);
});

test("monotone clusters merge only the marks that cross", () => {
	const input = new UnicodeBuffer()
		.addStr("\u0628\u0650\u064b\u0652")
		.setClusterLevel(ClusterLevel.MonotoneCharacters);
	const output = shape(face, input, options);
	expect(output.infos.map((g) => g.cluster)).toEqual([3, 1, 1, 0, 0]);
});

test("Arabic mark sorting stops at the 32-mark limit", () => {
	for (const count of [32, 33]) {
		const input = new UnicodeBuffer().addStr(
			"\u0628" + "\u0652".repeat(count - 1) + "\u064b",
		);
		expect(shape(face, input, options).infos[0]?.glyphId).toBe(
			count === 32 ? 378 : 374,
		);
	}
});

test("leading Arabic marks still get a dotted circle after reordering", () => {
	const input = new UnicodeBuffer()
		.addStr("\u0650\u0651")
		.setFlags(BufferFlags.BeginningOfText);
	expect(shape(face, input, options).infos.map((g) => g.glyphId)).toEqual([
		368, 232,
	]);
});
