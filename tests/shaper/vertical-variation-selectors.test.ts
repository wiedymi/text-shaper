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

const origin = 2 ** 32 + 5;
const output = new GlyphBuffer();

function records(buffer: GlyphBuffer) {
	return buffer.infos.map(({ codepoint, cluster, glyphId }, i) => {
		const { xAdvance, yAdvance, xOffset, yOffset } = buffer.positions[i]!;
		return [codepoint, cluster, glyphId, xAdvance, yAdvance, xOffset, yOffset];
	});
}

for (const [name, hasVerticalVariants] of [
	["vertical-variation-selectors.ttf", false],
	["vertical-variation-forms.ttf", true],
] as const) {
	const font = await Font.fromFile(`tests/fixtures/${name}`);
	test(`vertical punctuation applies variation selectors to the selected form in ${name}`, () => {
		const text = "、\ufe00、\ufe01\u0301🔥";
		const input = new UnicodeBuffer();
		for (const direction of [Direction.TTB, Direction.BTT]) {
			for (const level of [
				ClusterLevel.MonotoneGraphemes,
				ClusterLevel.MonotoneCharacters,
				ClusterLevel.Characters,
			]) {
				for (const flags of [
					BufferFlags.Default,
					BufferFlags.PreserveDefaultIgnorables,
					BufferFlags.RemoveDefaultIgnorables,
				]) {
					input.clear().addStr(text, origin);
					input.setDirection(direction).setClusterLevel(level).setFlags(flags);
					const defaultForm = [0x3001, origin, 14, 0, -942, -214, -478];
					const alternateForm = hasVerticalVariants
						? [0x3001, origin + 2, 24, 0, -972, -224, -498]
						: [0x3001, origin + 2, 14, 0, -942, -214, -478];
					const markCluster =
						level === ClusterLevel.Characters ||
						(direction === Direction.TTB &&
							level === ClusterLevel.MonotoneCharacters)
							? origin + 4
							: origin + 2;
					const mark = hasVerticalVariants
						? [0x301, markCluster, 6, 0, 0, -84, 959]
						: [0x301, markCluster, 6, 0, 0, -114, 909];
					const fire = [0x1f525, origin + 5, 15, 0, -945, -215, -480];
					const expected =
						direction === Direction.BTT
							? [fire, alternateForm, mark, defaultForm]
							: [defaultForm, alternateForm, mark, fire];
					shapeInto(font, input, output);
					expect(records(output)).toEqual(expected);
					expect(records(shape(font, input))).toEqual(expected);
					expect(input.codepoints).toEqual([
						0x3001, 0xfe00, 0x3001, 0xfe01, 0x301, 0x1f525,
					]);
					expect(input.clusters).toEqual(Array.from({ length: 6 }, (_, i) => origin + i));
				}
			}
		}
	});

	test(`mirroring precedes the vertical variation lookup in ${name}`, () => {
		const input = new UnicodeBuffer()
			.addStr("（\ufe01A\ufe0eA\ufe0f", origin)
			.setDirection(Direction.BTT);
		shapeInto(font, input, output);
		expect(output.glyphIds()).toEqual([31, 2, hasVerticalVariants ? 30 : 28]);
		expect(output.infos.map((info) => info.codepoint)).toEqual([0x41, 0x41, 0xff08]);
		expect(output.clusters()).toEqual([origin + 4, origin + 2, origin]);
	});

	test(`horizontal runs and disabled vert retain nominal variation lookup in ${name}`, () => {
		const input = new UnicodeBuffer().addStr("、\ufe00、\ufe01", origin);
		const horizontal = shape(font, input);
		expect(horizontal.glyphIds()).toEqual([10, 23]);
		input.setDirection(Direction.BTT);
		shapeInto(font, input, output, { direction: "ltr" });
		expect(records(output)).toEqual(records(horizontal));
		shapeInto(font, input, output, { features: [feature("vert", false)] });
		expect(output.glyphIds()).toEqual([23, 10]);
	});
}
