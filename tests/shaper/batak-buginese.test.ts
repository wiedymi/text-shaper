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

const font = {
	glyphId: (codepoint: number) => codepoint,
	advanceWidth: () => 100,
} as unknown as Font;
const supplemental = "/System/Library/Fonts/Supplemental/";
const levels = [
	ClusterLevel.MonotoneGraphemes,
	ClusterLevel.MonotoneCharacters,
	ClusterLevel.Characters,
];
const origin = 0x100000005;

test("Batak vowels cannot continue a syllable after a final consonant sign", () => {
	const base = 0x1bc0;
	const circle = 0x25cc;
	const output = new GlyphBuffer();
	for (const level of levels) {
		for (const final of [0x1bf0, 0x1bf1]) {
			for (const vowel of [0x1be7, 0x1be8]) {
				const input = new UnicodeBuffer()
					.addCodepoints([base, final, vowel], origin)
					.setClusterLevel(level);
				const fresh = shape(font, input);
				const merged = level === ClusterLevel.MonotoneGraphemes;
				expect(fresh.glyphIds()).toEqual([base, final, circle, vowel]);
				expect(fresh.clusters()).toEqual(
					merged
						? [origin, origin, origin, origin]
						: [origin, origin + 1, origin + 2, origin + 2],
				);

				shapeInto(font, input, output);
				expect(output.infos).toEqual(fresh.infos);
				expect(output.positions).toEqual(fresh.positions);
				expect(input.clusters).toEqual([origin, origin + 1, origin + 2]);
				input.setFlags(BufferFlags.DoNotInsertDottedCircle);
				expect(shape(font, input).glyphIds()).toEqual([base, final, vowel]);

				input
					.clear()
					.setFlags(BufferFlags.Default)
					.addCodepoints([base, vowel, final]);
				expect(shape(font, input).glyphIds()).toEqual([base, vowel, final]);

				input.clear().addCodepoints([base, 0x200b, final, vowel]);
				expect(shape(font, input).glyphIds()).toEqual([
					base,
					0x20,
					circle,
					final,
					circle,
					vowel,
				]);

				input.setFlags(BufferFlags.RemoveDefaultIgnorables);
				expect(shape(font, input).glyphIds()).toEqual([
					base,
					circle,
					final,
					circle,
					vowel,
				]);
			}
		}
	}
	expect(
		shape(
			font,
			new UnicodeBuffer().addCodepoints([0x1bf0, 0x1bf1, 0x1be8]),
		).glyphIds(),
	).toEqual([circle, 0x1bf0, 0x1bf1, circle, 0x1be8]);
});

const batakPath = supplemental + "NotoSansBatak-Regular.ttf";
test.skipIf(!(await Bun.file(batakPath).exists()))(
	"Noto Sans Batak attaches a vowel after a final to its own circle",
	async () => {
		const batak = await Font.fromFile(batakPath);
		const input = new UnicodeBuffer()
			.setClusterLevel(ClusterLevel.Characters)
			.addCodepoints([0x1bc0, 0x1bf0, 0x1be8], 17);
		expect(shape(batak, input).serialize()).toBe(
			"[9=17+1126|82=18+0|8=19+594|72=19@166,49+0]",
		);

		input.clear().addCodepoints([0x1bc0, 0x1be8, 0x1bf0], 17);
		expect(shape(batak, input).serialize()).toBe(
			"[9=17+1126|72=18+0|82=19@-170,420+0]",
		);
	},
);

test("Buginese orders adjacent vowel signs canonically before layout", () => {
	const [base, vowelI, vowelU] = [0x1a00, 0x1a17, 0x1a18];
	const output = new GlyphBuffer();
	for (const level of levels) {
		const input = new UnicodeBuffer()
			.addCodepoints([base, vowelI, vowelU], origin)
			.setClusterLevel(level);
		const fresh = shape(font, input);
		expect(fresh.glyphIds()).toEqual([base, vowelU, vowelI]);
		expect(fresh.clusters()).toEqual([
			origin,
			level === ClusterLevel.MonotoneGraphemes
				? origin
				: level === ClusterLevel.MonotoneCharacters
					? origin + 1
					: origin + 2,
			level === ClusterLevel.MonotoneGraphemes ? origin : origin + 1,
		]);

		shapeInto(font, input, output);
		expect(output.infos).toEqual(fresh.infos);
		expect(output.positions).toEqual(fresh.positions);
		expect(input.codepoints).toEqual([base, vowelI, vowelU]);
		expect(input.clusters).toEqual([origin, origin + 1, origin + 2]);

		input.clear().addCodepoints([base, vowelI, base, vowelU], origin);
		expect(shape(font, input).glyphIds()).toEqual([base, vowelI, base, vowelU]);
	}
});

const buginesePath = supplemental + "NotoSansBuginese-Regular.ttf";
test.skipIf(!(await Bun.file(buginesePath).exists()))(
	"Noto Sans Buginese gives canonically equivalent vowels the same order",
	async () => {
		const buginese = await Font.fromFile(buginesePath);
		const input = new UnicodeBuffer()
			.setClusterLevel(ClusterLevel.Characters)
			.addCodepoints([0x1a00, 0x1a17, 0x1a18], 17);
		expect(shape(buginese, input).serialize()).toBe(
			"[5=17+677|29=19@104,0+0|28=18@-18,-20+0]",
		);
		input.clear().addCodepoints([0x1a00, 0x1a18, 0x1a17], 17);
		expect(shape(buginese, input).serialize()).toBe(
			"[5=17+677|29=18@104,0+0|28=19@-18,-20+0]",
		);
	},
);

function expectUseSyllables(
	level: ClusterLevel,
	output: GlyphBuffer,
	points: readonly number[],
	glyphs: readonly number[],
	clusters: readonly number[],
): void {
	const input = new UnicodeBuffer()
		.addCodepoints([...points], origin)
		.setClusterLevel(level);
	const fresh = shape(font, input);
	expect(fresh.glyphIds()).toEqual([...glyphs]);
	expect(fresh.clusters()).toEqual(
		clusters.map((index) =>
			level === ClusterLevel.MonotoneGraphemes ? origin : origin + index,
		),
	);
	shapeInto(font, input, output);
	expect(output.infos).toEqual(fresh.infos);
	expect(output.positions).toEqual(fresh.positions);
	expect(input.codepoints).toEqual([...points]);
	input.setFlags(BufferFlags.DoNotInsertDottedCircle);
	expect(shape(font, input).glyphIds()).toEqual(
		glyphs.filter((id) => id !== 0x25cc),
	);
}

test("Batak vowel killers stay with the consonant group they terminate", () => {
	const [base, tompi, vowel, final, circle] = [
		0x1bc0, 0x1be6, 0x1be8, 0x1bf0, 0x25cc,
	];
	const output = new GlyphBuffer();
	for (const level of levels) {
		for (const killer of [0x1bf2, 0x1bf3]) {
			const cases = [
				[[base, killer, vowel], [base, killer, circle, vowel], [0, 1, 2, 2]],
				[[base, vowel, killer], [base, vowel, circle, killer], [0, 1, 2, 2]],
				[[base, final, killer], [base, final, circle, killer], [0, 1, 2, 2]],
				[[base, killer, killer], [base, killer, circle, killer], [0, 1, 2, 2]],
				[[base, tompi, killer], [base, tompi, killer], [0, 1, 2]],
				[
					[base, killer, tompi],
					[base, tompi, killer],
					level === ClusterLevel.Characters ? [0, 2, 1] : [0, 1, 1],
				],
			] as const;
			for (const [points, glyphs, clusters] of cases)
				expectUseSyllables(level, output, points, glyphs, clusters);
			const input = new UnicodeBuffer()
				.addCodepoints([base, killer, 0x200c, vowel], origin)
				.setClusterLevel(level)
				.setFlags(BufferFlags.RemoveDefaultIgnorables);
			expect(shape(font, input).glyphIds()).toEqual([base, killer, circle, vowel]);
		}
	}
});

test.skipIf(!(await Bun.file(batakPath).exists()))(
	"Noto Sans Batak positions a vowel on its own circle after a vowel killer",
	async () => {
		const batak = await Font.fromFile(batakPath);
		const input = new UnicodeBuffer().setClusterLevel(ClusterLevel.Characters);
		input.addCodepoints([0x1bc0, 0x1bf2, 0x1be8], 17);
		expect(shape(batak, input).serialize()).toBe(
			"[9=17+1126|84=18+549|8=19+594|72=19@166,49+0]",
		);
		input.clear().addCodepoints([0x1bc0, 0x1be8, 0x1bf3], 17);
		expect(shape(batak, input).serialize()).toBe(
			"[9=17+1126|72=18+0|8=19+594|85=19+444]",
		);
		input.clear().addCodepoints([0x1bc0, 0x1bf3, 0x1be6], 17);
		expect(shape(batak, input).serialize()).toBe(
			"[9=17+1126|70=19+0|85=18+444]",
		);
	},
);

test("Buginese limits pre-base and post-base vowels to their own syllables", () => {
	const [base, left, right, circle] = [0x1a00, 0x1a19, 0x1a1a, 0x25cc];
	const output = new GlyphBuffer();
	for (const level of levels) {
		for (const mark of [0x1a17, 0x1a18, 0x1a1b]) {
			const cases = [
				[[base, mark, left], [base, mark, left, circle], [0, 1, 2, 2]],
				[[base, right, mark], [base, right, circle, mark], [0, 1, 2, 2]],
				[[base, right, left], [base, right, left, circle], [0, 1, 2, 2]],
				[[base, mark, right], [base, mark, right], [0, 1, 2]],
				[
					[base, left, mark],
					[left, base, mark],
					level === ClusterLevel.Characters ? [1, 0, 2] : [0, 0, 2],
				],
			] as const;
			for (const [points, glyphs, clusters] of cases)
				expectUseSyllables(level, output, points, glyphs, clusters);
			const input = new UnicodeBuffer()
				.addCodepoints([base, mark, 0x200d, left], origin)
				.setClusterLevel(level)
				.setFlags(BufferFlags.RemoveDefaultIgnorables);
			expect(shape(font, input).glyphIds()).toEqual([base, mark, left, circle]);
		}
	}
});

test.skipIf(!(await Bun.file(buginesePath).exists()))(
	"Noto Sans Buginese attaches marks to the circle after a right vowel",
	async () => {
		const buginese = await Font.fromFile(buginesePath);
		const input = new UnicodeBuffer().setClusterLevel(ClusterLevel.Characters);
		input.addCodepoints([0x1a00, 0x1a17, 0x1a19], 17);
		expect(shape(buginese, input).serialize()).toBe(
			"[5=17+677|28=18@-18,-20+0|30=19+357|40=19+594]",
		);
		input.clear().addCodepoints([0x1a00, 0x1a1a, 0x1a18], 17);
		expect(shape(buginese, input).serialize()).toBe(
			"[5=17+677|31=18+540|40=19+594|29=19@218,0+0]",
		);
	},
);
