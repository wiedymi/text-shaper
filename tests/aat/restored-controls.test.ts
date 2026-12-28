import { expect, test } from "bun:test";
import {
	BufferFlags,
	ClusterLevel,
	Direction,
	Font,
	GlyphBuffer,
	shape,
	shapeInto,
	UnicodeBuffer,
} from "../../src/index.ts";

const font = await Font.fromFile("tests/fixtures/aat-restored-controls.ttf");
const origin = 2 ** 32 + 23;
const flags = [
	BufferFlags.PreserveDefaultIgnorables,
	BufferFlags.Default,
	BufferFlags.RemoveDefaultIgnorables,
];

for (const [control, id, width] of [
	[0xfe0f, 4, 125],
	[0x2060, 10, 145],
] as const) {
	test(`AAT keeps U+${control.toString(16)} visible after restoring its original glyph ID`, () => {
		const output = new GlyphBuffer();
		const input = new UnicodeBuffer().addCodepoints(
			[0x41, control, 0x42, 0xfe0f],
			origin,
		);
		expect(font.glyphId(control)).toBe(id);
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
				for (const flag of flags) {
					input.setDirection(direction).setClusterLevel(level).setFlags(flag);
					const vertical =
						direction === Direction.TTB || direction === Direction.BTT;
					const g = {
						id,
						width,
						source:
							origin +
							(control === 0xfe0f &&
							(level === ClusterLevel.MonotoneGraphemes ||
								(direction === Direction.BTT &&
									level === ClusterLevel.MonotoneCharacters))
								? 0
								: 1),
						top: 500,
					};
					const a = { id: 2, width: 330, source: origin, top: 500 };
					const b = { id: 6, width: 510, source: origin + 2, top: 500 };
					const expected =
						direction === Direction.RTL ||
						(direction === Direction.BTT && control !== 0xfe0f)
							? [b, g, a]
							: direction === Direction.BTT
								? [b, a, g]
								: [a, g, b];
					const fresh = shape(font, input);
					shapeInto(font, input, output);
					expect(output.glyphIds()).toEqual(expected.map(({ id }) => id));
					expect(output.clusters()).toEqual(
						expected.map(({ source }) => source),
					);
					expect(output.positions).toEqual(
						expected.map(({ width, top }) => ({
							xAdvance: vertical ? 0 : width,
							yAdvance: vertical ? -1000 : 0,
							xOffset: vertical ? -Math.trunc(width / 2) : 0,
							yOffset: vertical ? -Math.floor((1000 + top) / 2) : 0,
						})),
					);
					expect(fresh.infos).toEqual(output.infos);
					expect(fresh.positions).toEqual(output.positions);
				}
	});
}
