import { expect, test } from "bun:test";
import {
	applyMirroring,
	detectDirection,
	Direction,
	getEmbeddings,
	getVisualOrder,
	processBidi,
	reorderGlyphs,
	UnicodeBuffer,
} from "../../../src/index.ts";
import { getReorderedString } from "../../../src/unicode/bidi/reordering.ts";

test("string offsets stay in UTF-16 while supplementary characters resolve as a unit", () => {
	const text = "א😀ב\n𞤀1";
	const result = getEmbeddings(text, Direction.Invalid);
	expect([...result.levels]).toEqual([1, 1, 1, 1, 1, 1, 1, 2]);
	expect(result.paragraphs).toEqual([
		{ start: 0, end: 4, level: 1 },
		{ start: 5, end: 7, level: 1 },
	]);
	expect(getVisualOrder(text, result)).toEqual([4, 3, 1, 2, 0, 7, 5, 6]);
	expect(getReorderedString(text, result)).toBe("\nב😀א1𞤀");
});

test("glyph reordering and mirroring stay aligned after supplementary characters", () => {
	const text = "😀(אב)";
	const infos = new UnicodeBuffer().addStr(text).toGlyphInfos();
	const result = getEmbeddings(text, Direction.RTL);
	applyMirroring(infos, result.levels);
	expect(reorderGlyphs(infos, result).map((i) => i.cluster)).toEqual([
		4, 3, 2, 1, 0,
	]);
	const mixed = new UnicodeBuffer().addStr("😀אב").toGlyphInfos();
	const bidi = processBidi(mixed);
	expect([...bidi.levels]).toEqual([0, 1, 1]);
	expect(bidi.infos.map((i) => i.cluster)).toEqual([0, 2, 1]);
});

test("mirroring uses the correct level across a direction change", () => {
	const text = "😀(אב)";
	const infos = new UnicodeBuffer().addStr(text).toGlyphInfos();
	applyMirroring(infos, getEmbeddings(text).levels);
	expect(infos[4]?.codepoint).toBe(0x29);
});

test("the previous paragraph cannot affect the next one or lose its separator level", () => {
	for (const second of ["1a", "\n", "\u202aA"]) {
		const both = getEmbeddings(`א\n${second}`, Direction.Invalid);
		const alone = getEmbeddings(second, Direction.Invalid);
		expect([...both.levels]).toEqual([1, 1, ...alone.levels]);
	}
});

test("base direction skips isolated text and stops at the paragraph boundary", () => {
	expect(detectDirection("\u2067אב\u2069a")).toBe(Direction.LTR);
	expect(detectDirection("\u2066x\u2067y\u2069\u2069א")).toBe(Direction.RTL);
	expect(detectDirection("1\nא")).toBe(Direction.LTR);
	expect(detectDirection("\u2068א")).toBe(Direction.LTR);
});

test("a wrapped line resets whitespace before a supplementary formatting control", () => {
	for (const control of ["\u{E007F}", "\u{1D173}"]) {
		const text = `אב ${control}ג`;
		const result = getEmbeddings(text);
		expect(getVisualOrder(text, result, 0, 4)).toEqual([1, 0, 2, 3, 4, 5]);
		expect(getVisualOrder(text, result)).toEqual([5, 3, 4, 2, 1, 0]);
	}
});

for (const [start, end, order] of [
	[0, 2, [1, 0, 2, 3, 4, 5]],
	[3, 5, [0, 1, 2, 3, 5, 4]],
	[0, 3, [2, 3, 1, 0, 4, 5]],
	[2, 5, [0, 1, 5, 4, 2, 3]],
] as const) {
	test(`visual order keeps whole characters in the UTF-16 range ${start}–${end}`, () => {
		const text = "אב😀גד";
		const result = getEmbeddings(text, Direction.RTL);
		expect(getVisualOrder(text, result, start, end)).toEqual([...order]);
	});
}
