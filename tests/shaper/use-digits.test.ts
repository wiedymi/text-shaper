import { expect, test } from "bun:test";
import {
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
const origin = 0x100000005;
const clusterLevels = [
	ClusterLevel.MonotoneGraphemes,
	ClusterLevel.MonotoneCharacters,
	ClusterLevel.Characters,
] as const;

for (const [script, digitZero, vowel, letter] of [
	["bali", 0x1b50, 0x1b3e, 0x1b13],
	["sund", 0x1bb0, 0x1ba6, 0x1b8a],
	["java", 0xa9d0, 0xa9ba, 0xa98f],
	["cham", 0xaa50, 0xaa2f, 0xaa06],
	["mtei", 0xabf0, 0xaaee, 0xabc0],
	["cakm", 0x11136, 0x1112c, 0x11107],
	["shrd", 0x111d0, 0x111b4, 0x11191],
	["sind", 0x112f0, 0x112e1, 0x112ba],
	["newa", 0x11450, 0x11436, 0x11415],
	["tirh", 0x114d0, 0x114b9, 0x1148f],
	["takr", 0x116c0, 0x116ae, 0x1168a],
] as const) {
	test(`${script} treats each digit as a base for a pre-base vowel`, () => {
		const output = new GlyphBuffer();
		for (const level of clusterLevels) {
			for (let offset = 0; offset < 10; offset++) {
				const digit = digitZero + offset;
				const nextDigit = digitZero + ((offset + 1) % 10);
				const points = [letter, digit, vowel, nextDigit, letter];
				const input = new UnicodeBuffer()
					.addCodepoints(points, origin)
					.setScript(script)
					.setClusterLevel(level);
				shapeInto(nominal, input, output);

				expect(output.glyphIds()).toEqual([
					letter,
					vowel,
					digit,
					nextDigit,
					letter,
				]);
				expect(output.clusters()).toEqual([
					origin,
					level === ClusterLevel.Characters ? origin + 2 : origin + 1,
					origin + 1,
					origin + 3,
					origin + 4,
				]);
				const fresh = shape(nominal, input);
				expect(output.infos).toEqual(fresh.infos);
				expect(output.positions).toEqual(fresh.positions);
				expect(input.codepoints).toEqual(points);
				expect(input.clusters).toEqual(points.map((_, i) => origin + i));
			}
		}
	});
}

test("Noto Sans Newa keeps the following consonant outside the digit's vowel positioning", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansNewa-Regular.ttf");
	for (const level of clusterLevels) {
		const input = new UnicodeBuffer()
			.addCodepoints([0x11450, 0x11436, 0x11415], 17)
			.setClusterLevel(level);
		const vowelCluster = level === ClusterLevel.Characters ? 18 : 17;
		expect(shape(font, input).serialize()).toBe(
			`[61=${vowelCluster}+211|87=17+546|28=19+717]`,
		);
	}
});
