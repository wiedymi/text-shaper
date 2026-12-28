import { expect, test } from "bun:test";
import {
	type ColrTable,
	getClipBox,
	getSvgDocument,
	getSvgGlyphIds,
	hasSvgGlyph,
	type SvgTable,
} from "../../../src/index.ts";

const documents: SvgTable = {
	version: 0,
	documentRecords: [
		{
			startGlyphID: 7,
			endGlyphID: 9,
			svgDoc:
				'<svg xmlns="http://www.w3.org/2000/svg"><rect id="glyph7" width="10" height="10"/><rect id="glyph8" width="20" height="10"/><rect id="glyph9" width="30" height="10"/></svg>',
		},
	],
};
const clipBox = { format: 1 as const, xMin: -10, yMin: 0, xMax: 30, yMax: 40 };
const color: ColrTable = {
	version: 1,
	baseGlyphRecords: [],
	layerRecords: [],
	clipList: [{ startGlyphId: 7, endGlyphId: 9, clipBox }],
};

test("color glyph range lookups include both integer endpoints", () => {
	expect(getSvgGlyphIds(documents)).toEqual([7, 8, 9]);
	for (const id of [7, 8, 9]) {
		expect(getSvgDocument(documents, id)).toBe(
			documents.documentRecords[0]!.svgDoc,
		);
		expect(hasSvgGlyph(documents, id)).toBe(true);
		expect(getClipBox(color, id)).toEqual(clipBox);
	}
	for (const id of [-1, 6, 10, 65536, Number.NaN, Infinity]) {
		expect(getSvgDocument(documents, id)).toBeNull();
		expect(hasSvgGlyph(documents, id)).toBe(false);
		expect(getClipBox(color, id)).toBeNull();
	}
});

test("SVG document lookups reject a fractional glyph ID inside a range", () => {
	expect(getSvgDocument(documents, 7.5)).toBeNull();
	expect(hasSvgGlyph(documents, 8.5)).toBe(false);
});

test("COLR clip box lookups reject a fractional glyph ID inside a range", () => {
	expect(getClipBox(color, 7.5)).toBeNull();
	expect(getClipBox(color, 8.5)).toBeNull();
});
