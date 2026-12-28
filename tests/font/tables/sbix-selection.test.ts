import { expect, test } from "bun:test";
import {
	getGlyphBitmap,
	hasGlyphBitmap,
	resolveDupeGlyph,
	type SbixGlyph,
	type SbixStrike,
	type SbixTable,
} from "../../../src/font/tables/sbix.ts";

function image(id: number): SbixGlyph {
	return {
		originOffsetX: 0,
		originOffsetY: 0,
		graphicType: "png ",
		data: Uint8Array.of(id),
	};
}

test("a missing bitmap in the nearest strike uses the next available size", () => {
	const small = image(1);
	const large = image(2);
	const table: SbixTable = {
		version: 1,
		flags: 1,
		strikes: [
			{ ppem: 12, ppi: 72, glyphData: new Map([[9, small]]) },
			{ ppem: 32, ppi: 72, glyphData: new Map([[8, image(3)]]) },
			{ ppem: 40, ppi: 72, glyphData: new Map([[9, large]]) },
		],
	};
	expect(getGlyphBitmap(table, 9, 32)).toBe(large);
	expect(getGlyphBitmap(table, 9, 23)).toBe(small);
	expect(getGlyphBitmap(table, 7, 32)).toBeNull();
});

test("exact-size coverage checks all strikes with the same ppem", () => {
	const first = image(1);
	const second = image(2);
	const table: SbixTable = {
		version: 1,
		flags: 1,
		strikes: [
			{ ppem: 16, ppi: 72, glyphData: new Map([[1, first]]) },
			{ ppem: 16, ppi: 144, glyphData: new Map([[2, second]]) },
			{ ppem: 32, ppi: 72, glyphData: new Map([[3, image(3)]]) },
		],
	};
	for (const [glyphId, bitmap] of [[1, first], [2, second]] as const) {
		expect(getGlyphBitmap(table, glyphId, 16)).toBe(bitmap);
		expect(hasGlyphBitmap(table, glyphId)).toBe(true);
		expect(hasGlyphBitmap(table, glyphId, 16)).toBe(true);
	}
	expect(hasGlyphBitmap(table, 3, 16)).toBe(false);
	expect(hasGlyphBitmap(table, 3, 32)).toBe(true);
});

test("a duplicate chain with no actual bitmap resolves to null", () => {
	const first = { ...image(1), graphicType: "dupe", data: Uint8Array.of(0, 2) };
	const second = {
		...image(2),
		graphicType: "dupe",
		data: Uint8Array.of(0, 1),
	};
	const strike: SbixStrike = {
		ppem: 16,
		ppi: 72,
		glyphData: new Map([
			[1, first],
			[2, second],
		]),
	};
	// Fail fast if the original loop ever returns.
	const read = strike.glyphData.get.bind(strike.glyphData);
	let visits = 0;
	strike.glyphData.get = (id) => {
		if (++visits > 6) throw new Error("Duplicate cycle revisited");
		return read(id);
	};
	const table = { version: 1, flags: 1, strikes: [strike] };
	expect(resolveDupeGlyph(table, strike, first)).toBeNull();
	strike.glyphData.set(2, image(3));
	expect(resolveDupeGlyph(table, strike, first)).toBe(strike.glyphData.get(2)!);
});
