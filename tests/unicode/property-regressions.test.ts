import { expect, test } from "bun:test";
import {
	BidiType,
	getCharType,
	getCombiningClass,
	getMirror,
	getScript,
	getScriptRuns,
	reorderMarks,
	Script,
	UnicodeBuffer,
} from "../../src/index.ts";
import {
	closingToOpeningBracket,
	openingToClosingBracket,
} from "../../src/unicode/bidi/brackets.ts";

test("combining class order crosses Cyrillic and supplementary marks", () => {
	const infos = new UnicodeBuffer().addStr("а\u0483\u0323").toGlyphInfos();
	reorderMarks(infos);
	expect(infos.map((i) => i.cluster)).toEqual([0, 2, 1]);
	expect(getCombiningClass(0x1e944)).toBe(230);
	expect(getCombiningClass(0x0655)).toBe(220);
	expect(getCombiningClass(0x061a)).toBe(32);
});

test("script runs respect inherited marks, currency signs and supplementary Han", () => {
	expect(getScript(0x00a3)).toBe(Script.Common);
	expect(getScript(0x2ebf0)).toBe(Script.Han);
	expect(getScript(0x3099)).toBe(Script.Inherited);
	expect(getScriptRuns("ニ\u3099£")).toEqual([
		{ start: 0, end: 3, script: Script.Katakana, text: "ニ\u3099£" },
	]);
});

test("invalid or fractional code points do not match an arbitrary script", () => {
	expect(getScript(Number.NaN)).toBe(Script.Unknown);
	expect(getScript(0x03b1 + 0.5)).toBe(Script.Unknown);
});

test("Unicode 17 bidi classes include outlined digits and Garay letters", () => {
	expect(getCharType("\u{1ccf0}")).toBe(BidiType.EN);
	expect(getCharType("\u{10d50}")).toBe(BidiType.R);
});

test("new supplemental punctuation pairs participate in matching and mirroring", () => {
	for (let cp = 0x2e55; cp <= 0x2e5b; cp += 2) {
		const open = String.fromCodePoint(cp);
		const close = String.fromCodePoint(cp + 1);
		expect(openingToClosingBracket(open)).toBe(close);
		expect(closingToOpeningBracket(close)).toBe(open);
		expect(getMirror(cp)).toBe(cp + 1);
		expect(getMirror(cp + 1)).toBe(cp);
	}
});
