import { beforeAll, expect, test } from "bun:test";
import {
	BufferFlags,
	ClusterLevel,
	Direction,
	Font,
	feature,
	GlyphBuffer,
	shape,
	shapeInto,
	UnicodeBuffer,
} from "../../src/index.ts";

const origin = 2 ** 32 + 17;
const directions = [Direction.LTR, Direction.RTL, Direction.TTB, Direction.BTT];
const levels = [
	ClusterLevel.MonotoneGraphemes,
	ClusterLevel.MonotoneCharacters,
	ClusterLevel.Characters,
];
const flags = [
	BufferFlags.Default,
	BufferFlags.PreserveDefaultIgnorables,
	BufferFlags.RemoveDefaultIgnorables,
];
let font: Font;

beforeAll(async () => {
	font = await Font.fromFile("tests/fixtures/variation-normalization.ttf");
});

function glyphMetrics(output: GlyphBuffer) {
	return output.infos.map(({ glyphId, cluster, codepoint }, i) => {
		const { xAdvance, yAdvance, xOffset, yOffset } = output.positions[i]!;
		return [glyphId, cluster, codepoint, xAdvance, yAdvance, xOffset, yOffset];
	});
}

function expectedGlyph(
	glyphId: number,
	cluster: number,
	codepoint: number,
	width: number,
	direction: Direction,
) {
	return direction === Direction.TTB || direction === Direction.BTT
		? [
				glyphId,
				cluster,
				codepoint,
				0,
				-(900 + glyphId * 15),
				-Math.trunc(width / 2),
				-450,
			]
		: [glyphId, cluster, codepoint, width, 0, 0, 0];
}

for (const [selector, glyph, width] of [
	["\ufe00", 7, 625],
	["\u{e0100}", 8, 640],
] as const) {
	test(`retains cmap variants for a decomposable base with ${selector.codePointAt(0)!.toString(16)}`, () => {
		expect(font.glyphId(0x00c5)).toBe(0);
		const reused = new GlyphBuffer();
		for (const direction of directions) {
			const vertical =
				direction === Direction.TTB || direction === Direction.BTT;
			const reversed =
				direction === Direction.RTL || direction === Direction.BTT;
			for (const level of levels) {
				for (const visibility of flags) {
					const input = new UnicodeBuffer()
						.addStr(`Å${selector}B`, origin)
						.setDirection(direction)
						.setClusterLevel(level)
						.setFlags(visibility);
					for (const script of ["latn", "Latn", "grek", "DFLT"]) {
						input.setScript(script);
						for (const useContext of [false, true]) {
							const options = useContext
								? {}
								: { features: [feature("calt", false)] };
							const selected = useContext && !vertical;
							const expected = [
								expectedGlyph(
									selected ? 11 : glyph,
									origin,
									0x00c5,
									selected ? 670 : width,
									direction,
								),
								expectedGlyph(3, origin + 2, 0x42, 400, direction),
							];
							if (reversed) expected.reverse();
							const fresh = shape(font, input, options);
							expect(glyphMetrics(fresh)).toEqual(expected);
							shapeInto(font, input, reused, options);
							expect(glyphMetrics(reused)).toEqual(expected);
							expect(input.codepoints).toEqual([
								0x00c5,
								selector.codePointAt(0)!,
								0x42,
							]);
							expect(input.clusters).toEqual([origin, origin + 1, origin + 2]);
						}
					}
				}
			}
		}
	});
}

test("the same normalization preserves ordinary decomposition and already mapped variants", () => {
	const output = new GlyphBuffer();
	for (const direction of directions) {
		for (const level of levels) {
			for (const visibility of flags) {
				const reversed =
					direction === Direction.RTL || direction === Direction.BTT;
				const input = new UnicodeBuffer()
					.setDirection(direction)
					.setClusterLevel(level)
					.setFlags(visibility)
					.setScript("latn");
				for (const [text, ids, codepoints, clusters] of [
					["ÅB", [2, 4, 3], [0x41, 0x030a, 0x42], [0, 0, 1]],
					["Å\ufe02B", [2, 4, 3], [0x41, 0x030a, 0x42], [0, 0, 2]],
					["A\u030a\ufe00B", [2, 9, 3], [0x41, 0x030a, 0x42], [0, 1, 3]],
					["A\u0344\ufe00B", [2, 9, 3], [0x41, 0x0344, 0x42], [0, 1, 3]],
					["Á\ufe01B", [6, 3], [0x00c1, 0x42], [0, 2]],
				] as const) {
					const expected = ids.map((glyph, index) => [
						glyph,
						codepoints[index],
						origin +
							((level === ClusterLevel.MonotoneGraphemes ||
								(direction === Direction.BTT &&
									level === ClusterLevel.MonotoneCharacters)) &&
							index === 1 &&
							ids.length === 3
								? 0
								: clusters[index]!),
					]);
					if (direction === Direction.RTL) expected.reverse();
					else if (direction === Direction.BTT)
						expected.unshift(expected.pop()!);
					input.clear().addStr(text, origin);
					shapeInto(font, input, output);
					expect(
						output.infos.map(({ glyphId, codepoint, cluster }) => [
							glyphId,
							codepoint,
							cluster,
						]),
					).toEqual(expected);
				}

				// Cmap still uses the mirrored or vertical presentation character.
				input.clear().addStr("（\ufe00B", origin);
				shapeInto(font, input, output);
				const offset = directions.indexOf(direction);
				const expected = [
					expectedGlyph(
						17 + offset,
						origin,
						0xff08,
						500 + offset * 10,
						direction,
					),
					expectedGlyph(3, origin + 2, 0x42, 400, direction),
				];
				if (reversed) expected.reverse();
				expect(glyphMetrics(output)).toEqual(expected);
			}
		}
	}
});
