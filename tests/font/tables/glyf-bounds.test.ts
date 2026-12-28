import { expect, test } from "bun:test";
import { Reader } from "../../../src/font/binary/reader.ts";
import { parseGlyf, parseGlyph } from "../../../src/font/tables/glyf.ts";
import {
	getGlyphLocation,
	hasGlyphOutline,
	parseLoca,
} from "../../../src/font/tables/loca.ts";

function readSimpleGlyph(contours: number, ...body: number[]) {
	const data = Uint8Array.of(0, contours, 0, 0, 0, 0, 0, 0, 0, 0, ...body);
	return parseGlyph(
		parseGlyf(new Reader(data.buffer)),
		{ isShort: false, offsets: [0, data.length] },
		0,
	);
}

test("zero-contour glyphs can contain phantom-point instructions", () => {
	const glyph = readSimpleGlyph(0, 0, 2, 0xb0, 1);
	expect(glyph.type === "simple" && [...glyph.instructions]).toEqual([0xb0, 1]);
});

test("reject a repeated flag that exceeds the glyph point count", () => {
	expect(() => readSimpleGlyph(1, 0, 0, 0, 0, 0x39, 1)).toThrow(RangeError);
});

test("contour end indices must increase", () => {
	expect(() => readSimpleGlyph(2, 0, 0, 0, 0, 0, 0, 0x31)).toThrow(RangeError);
});

test("a descending loca span cannot identify a glyph outline", () => {
	const bytes = Uint8Array.of(0, 0, 0, 5, 0, 4, 0, 10);
	const loca = parseLoca(new Reader(bytes.buffer), 3, 0);
	expect(getGlyphLocation(loca, 1)).toBeNull();
	expect(hasGlyphOutline(loca, 1)).toBe(false);
	expect(getGlyphLocation(loca, 2)).toEqual({ offset: 8, length: 12 });
});
