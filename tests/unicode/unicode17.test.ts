import { expect, test } from "bun:test";
import * as api from "../../src/unicode/segmentation.ts";

async function* cases(name: string) {
	const file = Bun.file(new URL(`../fixtures/unicode-17/${name}BreakTest.txt`, import.meta.url));
	for (const line of (await file.text()).split("\n")) {
		if (!line || line.startsWith("#")) continue;
		const codepoints: number[] = [];
		const boundaries: number[] = [];
		for (const token of line.split(/\s+/)) {
			if (token === "÷") boundaries.push(codepoints.length);
			else if (token !== "×") codepoints.push(Number.parseInt(token, 16));
		}
		yield { line, codepoints, boundaries };
	}
}

test("Unicode 17 grapheme boundaries, UTF-16 slicing and counts agree", async () => {
	let count = 0;
	for await (const { line, codepoints, boundaries } of cases("Grapheme")) {
		const text = String.fromCodePoint(...codepoints);
		const ends = boundaries.slice(1);
		expect(api.findGraphemeBoundaries(codepoints).boundaries, line).toEqual(ends);
		expect(api.countGraphemes(text), line).toBe(ends.length);
		expect(api.splitGraphemes(text), line).toEqual(
			ends.map((end, i) => String.fromCodePoint(...codepoints.slice(boundaries[i], end))),
		);
		count++;
	}
	expect(count).toBe(766);
});

test("Unicode 17 word boundaries are opt-in", async () => {
	let count = 0;
	for await (const { line, codepoints, boundaries } of cases("Word")) {
		expect(api.findUnicodeWordBoundaries(codepoints).boundaries, line).toEqual(boundaries);
		count++;
	}
	expect(count).toBe(1944);
	expect(api.splitWords("A:B")).toEqual(["A:", "B"]);
	expect(api.splitUnicodeWords("A:B 3.14 🇹🇭")).toEqual(["A:B", "3.14", "🇹🇭"]);
});
