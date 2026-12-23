import { expect, test } from "bun:test";
import {
	splitUnicodeWords,
	countGraphemes,
	splitGraphemes,
} from "../../src/index.ts";
test("Unicode words omit whitespace even outside the word space category", () => {
	expect(splitUnicodeWords("a\tb\u00a0c\u2007d")).toEqual(["a", "b", "c", "d"]);
});
test("ASCII counting and splitting preserve CRLF and literal escapes", () => {
	for (const text of [
		"hello world",
		"\r\n",
		"x\r\ny",
		"\\r\\n",
		"\\x00",
		"\u0000\u007f",
		"x\u0301",
	]) {
		const expected = Array.from(
			new Intl.Segmenter("en").segment(text),
			(v) => v.segment,
		);
		expect(countGraphemes(text)).toBe(expected.length);
		expect(splitGraphemes(text)).toEqual(expected);
	}
});
