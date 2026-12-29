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

const nominal = {
	glyphId: (codepoint: number) => codepoint,
	advanceWidth: () => 100,
} as unknown as Font;
const circle = 0x25cc;
const origin = 0x100000005;

for (const { script, letter, digit, vowel, aboveVowel, medials } of [
	{
		script: "Javanese",
		letter: 0xa98f,
		digit: 0xa9d0,
		vowel: 0xa9ba,
		aboveVowel: 0xa9b6,
		medials: [[0xa9bd, 0xa9bf], [0xa9be]],
	},
	{
		script: "Cham",
		letter: 0xaa06,
		digit: 0xaa50,
		vowel: 0xaa2f,
		aboveVowel: 0xaa2a,
		medials: [[0xaa34], [0xaa35], [0xaa36], [0xaa33]],
	},
]) {
	test(`${script} syllables allow only one medial per position in order`, () => {
		const output = new GlyphBuffer();
		const cases = medials.flatMap((firstGroup, firstOrder) =>
			firstGroup.flatMap((first) =>
				medials.flatMap((secondGroup, secondOrder) =>
					secondGroup.map((second) => ({
						first,
						second,
						broken: secondOrder <= firstOrder,
					})),
				),
			),
		);
		for (const level of [0, 1, 2] as const) {
			for (const base of [letter, digit]) {
				for (const { first, second, broken } of cases) {
					const points = [base, first, second, letter];
					const clusters = [origin, origin + 1, origin + 2, origin + 3];
					const input = new UnicodeBuffer()
						.addCodepoints(points, origin)
						.setClusterLevel(level);
					const graphemes = level === ClusterLevel.MonotoneGraphemes;
					const firstCluster = graphemes ? origin : origin + 1;
					const secondCluster = graphemes ? origin : origin + 2;
					for (const flags of [0, BufferFlags.DoNotInsertDottedCircle]) {
						input.setFlags(flags);
						const insert = broken && flags === 0;
						shapeInto(nominal, input, output);
						expect(output.glyphIds()).toEqual(
							insert ? [base, first, circle, second, letter] : points,
						);
						expect(output.clusters()).toEqual([
							origin,
							firstCluster,
							...(insert ? [secondCluster] : []),
							secondCluster,
							origin + 3,
						]);
						const fresh = shape(nominal, input);
						expect(output.infos).toEqual(fresh.infos);
						expect(output.positions).toEqual(fresh.positions);
						expect(input.codepoints).toEqual(points);
						expect(input.clusters).toEqual(clusters);
					}
				}
			}
		}
	});

	test(`${script} medials after a vowel start a new syllable`, () => {
		for (const medial of medials.flat()) {
			for (const [first, second, expected] of [
				[vowel, medial, [vowel, letter, circle, medial, digit]],
				[medial, vowel, [vowel, letter, medial, digit]],
				[aboveVowel, medial, [letter, aboveVowel, circle, medial, digit]],
				[medial, aboveVowel, [letter, medial, aboveVowel, digit]],
			] satisfies [number, number, number[]][]) {
				const input = new UnicodeBuffer()
					.addCodepoints([letter, first, second, digit], origin)
					.setClusterLevel(ClusterLevel.Characters);
				expect(shape(nominal, input).glyphIds()).toEqual(expected);
			}
		}
	});
}

for (const { name, points, expected } of [
	{
		name: "NotoSansJavanese-Regular.otf",
		points: [0xa98f, 0xa9bd, 0xa9bf, 0xa98f],
		expected: (first: number, second: number) =>
			`[24=17+1221|98=${first}@-1,0+0|8=${second}+594|109=${second}+238|24=20+1221]`,
	},
	{
		name: "NotoSansCham-Regular.ttf",
		points: [0xaa06, 0xaa35, 0xaa34, 0xaa06],
		expected: (first: number, second: number) =>
			`[23=17+855|78=${first}@-27,0+0|127=${second}+400|5=${second}+594|23=20+855]`,
	},
]) {
	const path = `/System/Library/Fonts/Supplemental/${name}`;
	test.skipIf(!(await Bun.file(path).exists()))(
		`${name} applies substitutions and mark positioning at the medial boundary`,
		async () => {
			const font = await Font.fromFile(path);
			for (const level of [0, 1, 2] as const) {
				const input = new UnicodeBuffer()
					.addCodepoints(points, 17)
					.setClusterLevel(level);
				const graphemes = level === ClusterLevel.MonotoneGraphemes;
				expect(shape(font, input).serialize()).toBe(
					expected(graphemes ? 17 : 18, graphemes ? 17 : 19),
				);
			}
		},
	);
}
