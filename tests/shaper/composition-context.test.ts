import { expect, test } from "bun:test";
import {
	ClusterLevel,
	feature,
	Font,
	GlyphBuffer,
	shape,
	shapeInto,
	UnicodeBuffer,
} from "../../src/index.ts";

const font = await Font.fromFile(
	"tests/fixtures/local-composition-context.ttf",
);

for (const [script, base, vowel, virama] of [
	["Deva", "क", "\u093f", "\u094d"],
	["Beng", "ক", "\u09bf", "\u09cd"],
	["Mymr", "က", "\u1031", "\u1039"],
] as const) {
	test(`${script} runs ccmp within a syllable and presentation lookups across it`, () => {
		const input = new UnicodeBuffer()
			.addStr(`${base} ${base}`, 2 ** 32 + 1)
			.setClusterLevel(ClusterLevel.Characters);
		const output = new GlyphBuffer();
		shapeInto(font, input, output);
		expect(output.glyphIds()).toEqual([2, 1, 2]);
		expect(output.positions[0]?.xAdvance).toBe(240);
		shapeInto(font, input, output, { script, features: [feature("ss01")] });
		expect(output.glyphIds()).toEqual([4, 1, 2]);
	});

	test(`${script} applies ccmp before moving the pre-base vowel`, () => {
		const input = new UnicodeBuffer().setClusterLevel(ClusterLevel.Characters);
		const output = new GlyphBuffer();
		for (const [text, ids, index] of [
			[`${base}${vowel}${base}`, [14, 5, 2], 1],
			[`${base}${virama}${base}`, [5, 7, 2], 0],
		] as const) {
			input.clear().addStr(text);
			const result = shape(font, input, { script });
			expect(result.glyphIds()).toEqual([...ids]);
			expect(result.positions[index]).toMatchObject({
				xAdvance: 291,
				xOffset: 11,
				yOffset: 17,
			});
			shapeInto(font, input, output, { script });
			expect(output.infos).toEqual(result.infos);
			expect(output.positions).toEqual(result.positions);
			const disabled = shape(font, input, {
				script,
				features: [feature("ccmp", false)],
			});
			expect(disabled.infos[index]?.glyphId).toBe(2);
		}
	});
}
