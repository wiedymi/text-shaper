import { expect, test } from "bun:test";
import {
	analyzeLineBreaks,
	canBreakAt,
	findNextBreak,
	getAllBreakOpportunities,
} from "../../src/unicode/line-break.ts";

const opportunities = (text: string) => getAllBreakOpportunities(analyzeLineBreaks(text));

test("line breaks separate flags, never their two regional indicators", () => {
	expect(opportunities("🇭🇰🇨🇳")).toEqual([2, 4]);
	expect(opportunities("🇦\u0308🇧🇨")).toEqual([3, 4]);
});

test("emoji modifiers attach to their base, including after a variation selector", () => {
	expect(opportunities("👦🏻✊️🏽")).toEqual([2, 5]);
	expect(opportunities("😀🏽")).toEqual([1, 2]);
});

test("combining marks preserve the preceding base class and ZWJ blocks a break", () => {
	expect(opportunities("一\u0308a")).toEqual([2, 3]);
	expect(opportunities("一\u200d二")).toEqual([3]);
	expect(opportunities("\u2060\u0308一")).toEqual([3]);
});

test("opening punctuation, paired dashes and zero width spaces span intervening spaces", () => {
	expect(opportunities("(  A")).toEqual([4]);
	expect(opportunities("— —")).toEqual([3]);
	expect(opportunities("\u200b  !")).toEqual([3, 4]);
});

test("breaks use numeric context, including punctuation and prefixes", () => {
	expect(opportunities("A .35")).toEqual([2, 5]);
	expect(opportunities("$(25)%")).toEqual([6]);
	expect(opportunities("12/3")).toEqual([4]);
	expect(opportunities("x/3")).toEqual([2, 3]);
});

test("resolve East Asian punctuation, quotes, word-initial and Hebrew hyphens", () => {
	expect(opportunities("A（字）")).toEqual([1, 4]);
	expect(opportunities("« A »")).toEqual([5]);
	expect(opportunities("-ab")).toEqual([3]);
	expect(opportunities("א-ab")).toEqual([4]);
});

test("Balinese letters allow breaks between syllables but keep virama pairs together", () => {
	expect(opportunities("\u1b05\u1b05")).toEqual([1, 2]);
	expect(opportunities("\u1b05\u1b44\u1b05")).toEqual([3]);
});

test("invalid offsets cannot create a nonexistent line break", () => {
	const breaks = analyzeLineBreaks("ab cd");
	expect(canBreakAt(breaks, 0.5)).toBe(false);
	expect(canBreakAt(breaks, Number.NaN)).toBe(false);
	expect(findNextBreak(breaks, -3)).toBe(3);
});

test("an unassigned pictograph accepts a modifier and a break-after space permits a break before glue", () => {
	expect(opportunities("\u{1f8ff}🏻")).toEqual([2]);
	expect(opportunities("\u3000\u00a0")).toEqual([1, 2]);
});

test("an unattached wide mark has the line-breaking properties of Latin A", () => {
	for (const before of ["", "\n", " ", "\u200b"]) {
		expect(opportunities(`${before}\u3099“漢`)).toEqual(
			opportunities(`${before}A“漢`),
		);
	}
	// A mark attached to a wide base keeps that base's width.
	expect(opportunities("字\u3099“漢")).toEqual([2, 4]);
});
