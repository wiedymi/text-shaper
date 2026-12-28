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
const base = 0x1c00;
const circle = 0x25cc;
const origin = 0x100000005;
const leftVowel = 0x1c27;
const belowVowel = 0x1c2c;
const rightVowel = 0x1c26;
const vowelModifier = 0x1c34;
const finalConsonant = 0x1c2d;
const finalModifier = 0x1c36;

test("Lepcha starts a new syllable when an earlier mark group follows a later group", () => {
	const output = new GlyphBuffer();
	for (const level of [
		ClusterLevel.MonotoneGraphemes,
		ClusterLevel.MonotoneCharacters,
		ClusterLevel.Characters,
	]) {
		for (const [first, second, reordered] of [
			[rightVowel, leftVowel, true],
			[rightVowel, belowVowel, false],
			[vowelModifier, leftVowel, true],
			[finalConsonant, vowelModifier, true],
			[finalModifier, finalConsonant, false],
		] as const) {
			const points = [base, first, second, base];
			const prior = first === vowelModifier ? [first, base] : [base, first];
			const next = reordered ? [second, circle] : [circle, second];
			const input = new UnicodeBuffer()
				.addCodepoints(points, origin)
				.setClusterLevel(level);
			shapeInto(nominal, input, output);
			const fresh = shape(nominal, input);
			expect(output.glyphIds()).toEqual([...prior, ...next, base]);
			expect(output.clusters()).toEqual([
				level === ClusterLevel.Characters && first === vowelModifier
					? origin + 1
					: origin,
				level === ClusterLevel.MonotoneGraphemes || first === vowelModifier
					? origin
					: origin + 1,
				level === ClusterLevel.MonotoneGraphemes ? origin : origin + 2,
				level === ClusterLevel.MonotoneGraphemes ? origin : origin + 2,
				origin + 3,
			]);
			expect(output.infos).toEqual(fresh.infos);
			expect(output.positions).toEqual(fresh.positions);
			expect(input.codepoints).toEqual(points);
			expect(input.clusters).toEqual([
				origin,
				origin + 1,
				origin + 2,
				origin + 3,
			]);

			input.setFlags(BufferFlags.DoNotInsertDottedCircle);
			shapeInto(nominal, input, output);
			expect(output.glyphIds()).toEqual([...prior, second, base]);
		}
	}
});

test("Lepcha keeps an ordered mark sequence and splits reversed orphan vowels", () => {
	const input = new UnicodeBuffer().setClusterLevel(ClusterLevel.Characters);
	const ordered = [
		base,
		0x1c24,
		0x1c37,
		leftVowel,
		belowVowel,
		rightVowel,
		vowelModifier,
		finalConsonant,
		finalModifier,
		finalModifier,
	];
	input.addCodepoints(ordered, origin);
	expect(shape(nominal, input).glyphIds()).toEqual([
		vowelModifier,
		leftVowel,
		base,
		0x1c24,
		0x1c37,
		belowVowel,
		rightVowel,
		finalConsonant,
		finalModifier,
		finalModifier,
	]);

	input.clear().addCodepoints([rightVowel, leftVowel, base], origin);
	const orphan = shape(nominal, input);
	expect(orphan.glyphIds()).toEqual([
		circle,
		rightVowel,
		leftVowel,
		circle,
		base,
	]);
	expect(orphan.clusters()).toEqual([
		origin,
		origin,
		origin + 1,
		origin + 1,
		origin + 2,
	]);
});

test("Noto Sans Lepcha positions separated signs on a new dotted circle", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansLepcha-Regular.ttf");
	const input = new UnicodeBuffer().setClusterLevel(ClusterLevel.Characters);
	for (const [points, expected] of [
		[
			[base, rightVowel, leftVowel],
			"[46=17+956|106=18+0|99=19+353|127=19+510]",
		],
		[
			[base, rightVowel, belowVowel],
			"[46=17+956|106=18+0|127=19+510|137=19@-257,0+0]",
		],
		[
			[base, finalConsonant, vowelModifier],
			"[46=17+602|128=18@-272,0+0|95=19+385|127=19+510]",
		],
		[
			[base, finalModifier, finalConsonant],
			"[46=17+602|136=18@-272,0+0|127=19+510|128=19@-257,0+0]",
		],
		[[base, finalConsonant, finalModifier], "[46=17+602|15=18@-272,0+0]"],
		[
			[base, rightVowel, 0x200c, leftVowel],
			"[46=17+956|106=18+0|3=19+0|99=20+353|127=20+510]",
		],
	] as const) {
		input.clear().addCodepoints([...points], 17);
		expect(shape(font, input).serialize()).toBe(expected);
	}

	input.setFlags(BufferFlags.RemoveDefaultIgnorables);
	expect(shape(font, input).serialize()).toBe(
		"[46=17+956|106=18+0|99=20+353|127=20+510]",
	);
});

test("Lepcha digits act as bases for pre-base vowels and modifiers", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansLepcha-Regular.ttf");
	const output = new GlyphBuffer();
	for (const level of [
		ClusterLevel.MonotoneGraphemes,
		ClusterLevel.MonotoneCharacters,
		ClusterLevel.Characters,
	]) {
		for (let digit = 0x1c40; digit <= 0x1c49; digit++) {
			const points = [digit, leftVowel, vowelModifier, base];
			const input = new UnicodeBuffer()
				.addCodepoints(points, origin)
				.setClusterLevel(level);
			shapeInto(font, input, output);
			expect(output.glyphIds()).toEqual(
				[vowelModifier, leftVowel, digit, base].map((cp) => font.glyphId(cp)),
			);
			expect(output.clusters()).toEqual(
				level === ClusterLevel.Characters
					? [origin + 2, origin + 1, origin, origin + 3]
					: [origin, origin, origin, origin + 3],
			);
			expect(output.infos).toEqual(shape(font, input).infos);
			expect(input.codepoints).toEqual(points);
		}
	}

	const input = new UnicodeBuffer()
		.addCodepoints([0x1c40, leftVowel, base], 17)
		.setClusterLevel(ClusterLevel.Characters);
	expect(shape(font, input).serialize()).toBe(
		"[99=18+353|112=17+490|46=19+602]",
	);
});
