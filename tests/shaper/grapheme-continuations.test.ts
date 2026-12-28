import { expect, test } from "bun:test";
import {
	ClusterLevel,
	Font,
	GlyphBuffer,
	UnicodeBuffer,
	breakIntoLines,
	shape,
	shapeInto,
} from "../../src/index.ts";

// This font has no emoji ligatures, so every input remains observable.
const font = await Font.fromFile("tests/fixtures/NotoSansCoptic-Regular.ttf");
const reused = new GlyphBuffer();

for (const [text, clusters] of [
	["🇭🇰🇨🇳🇹", [0, 0, 2, 2, 4]],
	["👍🏽👍", [0, 0, 2]],
	["👩🏽‍💻🔥", [0, 0, 0, 0, 4]],
	["🏴\u{e0067}\u{e0062}\u{e007f}!", [0, 0, 0, 0, 4]],
	["ｶﾞﾊﾟ", [0, 0, 2, 2]],
	["A\u200cB", [0, 1, 2]],
] as const) {
	test(`shaping keeps the source boundaries of ${text}`, () => {
		const input = new UnicodeBuffer().addStr(text, 7);
		const expected = clusters.map((c) => c + 7);
		expect(shape(font, input).clusters()).toEqual(expected);
		shapeInto(font, input, reused, { direction: "rtl", script: "arab" });
		expect(reused.clusters()).toEqual([...expected].reverse());
		for (const level of [ClusterLevel.MonotoneCharacters, ClusterLevel.Characters]) {
			input.setClusterLevel(level);
			shapeInto(font, input, reused);
			expect(reused.clusters()).toEqual(clusters.map((_, i) => i + 7));
		}
	});
}

test("a line cannot split the two regional indicators of a flag", () => {
	const run = shape(font, new UnicodeBuffer().addStr("🇭🇰🇨🇳"));
	expect(breakIntoLines(run, 600).breakPoints).toEqual([2]);
});

for (const selector of [0xfe00, 0xfe0f, 0xe0100]) {
	test(`a U+${selector.toString(16)} selector does not interrupt a GSUB ligature`, async () => {
		const inter = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
		const text = new UnicodeBuffer().addCodepoints([0x2d, selector, 0x3e]);
		const run = shape(inter, text);
		expect(run.glyphIds()).toEqual([1805]);
		expect(run.clusters()).toEqual([0]);
	});
}

const noto = "reference/opentype.js/test/fonts/noto-emoji.ttf";
test.skipIf(!(await Bun.file(noto).exists()))(
	"a multi-glyph emoji stays together in a font that supports both characters",
	async () => {
		const emoji = await Font.fromFile(noto);
		const run = shape(emoji, new UnicodeBuffer().addStr("🐦‍🔥"));
		expect(run.glyphIds()).toEqual([530, 3, 783]);
		expect(breakIntoLines(run, 2600).lines).toHaveLength(1);
	},
);

test.skipIf(!(await Bun.file(noto).exists()))(
	"optional presentation selectors do not interrupt a requested emoji ligature",
	async () => {
		const emoji = await Font.fromFile(noto);
		for (const [text, id] of [
			["❤️‍🔥", 1410],
			["🏳️‍🌈", 1847],
			["👁️‍🗨️", 1409],
		] as const) {
			const run = shape(emoji, new UnicodeBuffer().addStr(text));
			expect(run.glyphIds()).toEqual([id]);
			expect(run.getTotalAdvance().x).toBe(2600);
		}
	},
);
