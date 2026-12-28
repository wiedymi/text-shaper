import { expect, test } from "bun:test";
import {
	ClusterLevel,
	Direction,
	Font,
	feature,
	GlyphBuffer,
	shape,
	shapeInto,
	UnicodeBuffer,
} from "../../src/index.ts";

const fixture = "tests/fixtures/vertical-position-routing.ttf";
const font = await Font.fromFile(fixture);
const origin = 2 ** 32 + 5;
const text = "、。";
const nominal = [
	[3, origin, 0, -1030, -203, -286],
	[4, origin + 1, 0, -1040, -204, -288],
];
const encoded = [
	[5, origin, 0, -1050, -205, -290],
	[6, origin + 1, 0, -1060, -206, -292],
];
const defaultKana = [
	[3, origin, 0, -1091, -174, -323],
	[4, origin + 1, 0, -1123, -237, -247],
];
const japaneseKana = [
	[3, origin, 0, -1019, -144, -249],
	[4, origin + 1, 0, -1027, -267, -329],
];

function records(output: GlyphBuffer) {
	return output.infos.map(({ glyphId, cluster }, i) => {
		const { xAdvance, yAdvance, xOffset, yOffset } = output.positions[i]!;
		return [glyphId, cluster, xAdvance, yAdvance, xOffset, yOffset];
	});
}

for (const [script, language, expected] of [
	["kana", null, defaultKana],
	["kana", "JAN", japaneseKana],
	["latn", null, japaneseKana],
	["hani", null, japaneseKana],
] as const) {
	test(`vertical positioning uses the font's vert feature for ${script} ${language ?? "default"}`, () => {
		const output = new GlyphBuffer();
		const input = new UnicodeBuffer().addStr(text, origin);
		for (const direction of [Direction.TTB, Direction.BTT]) {
			const want =
				direction === Direction.TTB ? expected : [...expected].reverse();
			for (const level of [
				ClusterLevel.MonotoneGraphemes,
				ClusterLevel.MonotoneCharacters,
				ClusterLevel.Characters,
			]) {
				input.setDirection(direction).setClusterLevel(level);
				const options = { script, language };
				expect(records(shape(font, input, options))).toEqual(want);
				shapeInto(font, input, output, options);
				expect(records(output)).toEqual(want);
			}
		}
		expect(input.clusters).toEqual([origin, origin + 1]);
	});
}

test("explicitly disabling vert keeps the nominal glyphs and positions", () => {
	const input = new UnicodeBuffer()
		.addStr(text, origin)
		.setDirection(Direction.TTB);
	expect(
		records(
			shape(font, input, {
				script: "kana",
				features: [feature("vert", false)],
			}),
		),
	).toEqual(nominal);
});

test("a font without a vert feature uses its encoded vertical forms", async () => {
	const withoutGpos = await Font.fromFile(fixture);
	Object.defineProperty(withoutGpos, "gpos", { value: null });
	const input = new UnicodeBuffer()
		.addStr(text, origin)
		.setDirection(Direction.TTB);
	expect(records(shape(withoutGpos, input))).toEqual(encoded);
});

test("vertical feature selection does not replace horizontal defaults", () => {
	const input = new UnicodeBuffer().addStr(`AA${text}`, origin);
	expect(records(shape(font, input, { script: "latn" }))).toEqual([
		[2, origin, 392, 0, 0, 0],
		[2, origin + 1, 404, 0, 0, 0],
		[3, origin + 2, 406, 0, 0, 0],
		[4, origin + 3, 408, 0, 0, 0],
	]);
});
