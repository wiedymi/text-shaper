import { expect, test } from "bun:test";
import {
	feature,
	Font,
	GlyphBuffer,
	shape,
	shapeInto,
	UnicodeBuffer,
} from "../../src/index.ts";

const font = await Font.fromFile("tests/fixtures/composition-stage-order.ttf");

for (const [script, text] of [
	["Deva", "क ख ग"],
	["Beng", "ক খ গ"],
	["Mymr", "က ခ ဂ"],
] as const) {
	test(`${script} runs composition and localization in font lookup order`, () => {
		const input = new UnicodeBuffer().addStr(text, 2 ** 32 + 1);
		const result = shape(font, input);
		// The earlier ccmp lookup cannot see the output of the later locl
		// lookup on the first glyph. The middle glyph takes both forms.
		expect(result.glyphIds()).toEqual([3, 1, 7, 1, 9]);
		expect(result.positions.map((position) => position.xAdvance)).toEqual([
			260, 220, 331, 220, 380,
		]);
		expect(result.positions[2]).toMatchObject({ xOffset: 11, yOffset: 17 });
		expect(result.clusters()).toEqual(
			[0, 1, 2, 3, 4].map((i) => 2 ** 32 + 1 + i),
		);
		const output = new GlyphBuffer();
		shapeInto(font, input, output, {
			script,
			features: [feature("locl", false)],
		});
		expect(output.glyphIds()).toEqual([2, 1, 6, 1, 9]);
		shapeInto(font, input, output, { script });
		expect(output.infos).toEqual(result.infos);
		expect(output.positions).toEqual(result.positions);
	});
}
