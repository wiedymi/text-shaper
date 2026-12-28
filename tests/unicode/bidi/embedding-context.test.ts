import { expect, test } from "bun:test";
import {
	Direction,
	getEmbeddings,
	getVisualOrder,
} from "../../../src/index.ts";

test("compatibility forms of parentheses are not canonical bidi pairs", () => {
	for (const text of ["א（א)a", "א(א）a", "א⁽א)a", "א(א₎a"]) {
		expect([...getEmbeddings(text).levels]).toEqual([1, 1, 1, 0, 0]);
	}
	// The two angle-bracket pairs are canonically equivalent under BD16.
	for (const text of ["א〈א〉a", "א〈א〉a", "א（א）a"]) {
		expect([...getEmbeddings(text).levels]).toEqual([1, 1, 1, 1, 0]);
	}
});

test("BD16 discards earlier pairs in the same sequence on the 64th unmatched opener", () => {
	const first = "א(א)a";
	expect(getEmbeddings(first + "(".repeat(63)).levels[3]).toBe(1);
	expect(getEmbeddings(first + "(".repeat(64)).levels[3]).toBe(0);
	expect(getEmbeddings(first + "\n" + "(".repeat(64)).levels[3]).toBe(1);
});

test("N0 assigns the bracket direction to every following nonspacing mark", () => {
	const marks = "\u0300\u0301";
	expect([...getEmbeddings(`א(א)${marks}a`).levels]).toEqual([
		1, 1, 1, 1, 1, 1, 0,
	]);
	// A boundary neutral is removed by X9 and does not interrupt the run.
	const levels = getEmbeddings("א(א)\u0300\u00ad\u0301a").levels;
	expect(levels[6]).toBe(1);
	expect([...getEmbeddings(`א(א)\u0300a${marks}`).levels]).toEqual([
		1, 1, 1, 1, 1, 0, 0, 0,
	]);
});

test("adjacent explicit embeddings keep a single visual run across formatting controls", () => {
	for (const [text, direction, expected] of [
		["a\u202b(\u202c\u202bb\u202c", Direction.RTL, [0, 5, 2]],
		["\u202aא(\u202c\u202aאc\u202c", Direction.LTR, [5, 2, 1, 6]],
	] as const) {
		const indices = getVisualOrder(text, getEmbeddings(text, direction));
		// X9 omits the controls when comparing visible characters.
		expect(indices.filter((i) => !/[\u202a-\u202c]/.test(text[i]!))).toEqual([
			...expected,
		]);
	}
});
