import {
	parseMarkBasePos,
	parseMarkLigaturePos,
	parseMarkMarkPos,
	parseMarkArray,
	parseAnchor,
	parseCursivePos,
} from "../../../src/font/tables/gpos-mark.ts";
import { parseChainingContextSubst } from "../../../src/font/tables/gsub-contextual.ts";
import { parseChainingContextPos } from "../../../src/font/tables/gpos-contextual.ts";
import { parseGdef } from "../../../src/font/tables/gdef.ts";
import { expect, test } from "bun:test";
import { Reader } from "../../../src/font/binary/reader.ts";
import { __testing } from "../../../src/font/tables/gpos.ts";

function words(values: number[], length = values.length * 2): Reader {
	const bytes = new ArrayBuffer(values.length * 2);
	const view = new DataView(bytes);
	values.forEach((word, index) => view.setUint16(index * 2, word));
	return new Reader(bytes, 0, length);
}

test("GPOS value arrays stop at the table boundary even when more font bytes follow", () => {
	// Coverage precedes the pair set. The final advance lies outside the table.
	const pair = words([1, 12, 4, 0, 1, 18, 1, 1, 5, 1, 6, -12], 22);
	expect(() => __testing.parsePairPos(pair, [0])).toThrow();
	// One two-field adjustment, with only the first field inside the table.
	const single = words([2, 12, 5, 1, 7, -12, 1, 1, 5], 10);
	expect(() => __testing.parseSinglePos(single, [0])).toThrow();
	const matrix = words([2, 18, 4, 0, 0, 0, 1, 1, -12, 1, 1, 5], 16);
	expect(() => __testing.parsePairPos(matrix, [0])).toThrow();
});

test("device offsets in pair records stay relative to the pair set", () => {
	// A nonzero subtable offset, followed by a pair set and a variation index.
	const reader = words([
		0, 1, 12, 0x44, 0, 1, 18, 1, 1, 5, 1, 6, -12, 8, 3, 9, 0x8000,
	]);
	const pair = __testing.parsePairPos(reader, [2])[0];
	if (pair?.format !== 1) throw new Error("expected a format 1 pair");
	expect(pair.pairSets[0]!.pairValueRecords[0]).toEqual({
		secondGlyph: 6,
		value1: {
			xAdvance: -12,
			xAdvDevice: { deltaSetOuterIndex: 3, deltaSetInnerIndex: 9 },
		},
		value2: {},
	});
});

test("mark anchors and arrays stay within the declared table", () => {
	// The backing buffer contains the rest of each truncated record.
	expect(() => parseMarkArray(words([1, 0, 6, 1, 25, 45], 10))).toThrow();
	expect(() => parseMarkArray(words([1, 0, 6, 1, 25, 45], 4))).toThrow();
	expect(() => parseAnchor(words([2, 25, 45, 1], 6))).toThrow();
	expect(() => parseAnchor(words([3, 25, 45, 8, 10], 8))).toThrow();
	expect(() =>
		parseCursivePos(words([1, 10, 1, 0, 0, 1, 1, 12], 8), [0]),
	).toThrow();
});

test("anchor matrices keep null cells and reject a truncated final row", () => {
	// Header, two coverage tables, a mark array, then two rows of two offsets.
	const data = [
		1, 12, 18, 2, 24, 36, 1, 1, 5, 1, 1, 6, 1, 0, 6, 1, 10, -10, 2, 0, 10, 10,
		0, 1, 25, -25,
	];
	for (const parse of [parseMarkBasePos, parseMarkMarkPos]) {
		expect(() => parse(words(data, 44), [0])).toThrow();
	}
	// The offset array fits, but the anchor itself is incomplete.
	const incomplete = parseMarkBasePos(words(data, 50), [0])[0]!;
	expect(() => incomplete.baseArray).toThrow();
	expect(() => incomplete.baseArray).toThrow();
	const base = parseMarkBasePos(words(data), [0])[0]!;
	expect(base.baseArray).toBe(base.baseArray);
	const marks = parseMarkMarkPos(words(data), [0])[0]!;
	expect(marks.mark2Array).toBe(marks.mark2Array);
	const anchor = { xCoordinate: 25, yCoordinate: -25 };
	expect(base.baseArray).toEqual([
		{ baseAnchors: [null, anchor] },
		{ baseAnchors: [anchor, null] },
	]);
	expect(marks.mark2Array).toEqual([
		{ mark2Anchors: [null, anchor] },
		{ mark2Anchors: [anchor, null] },
	]);
	const ligature = [...data.slice(0, 18), 1, 4, ...data.slice(18)];
	const incompleteLigature = parseMarkLigaturePos(words(ligature, 54), [0])[0]!;
	expect(() => incompleteLigature.ligatureArray).toThrow();
	expect(() => incompleteLigature.ligatureArray).toThrow();
	const table = parseMarkLigaturePos(words(ligature), [0])[0]!;
	expect(table.ligatureArray).toBe(table.ligatureArray);
	expect(table.ligatureArray[0]!.componentRecords).toEqual([
		{ ligatureAnchors: [null, anchor] },
		{ ligatureAnchors: [anchor, null] },
	]);
	expect(() => parseMarkLigaturePos(words(ligature, 48), [0])).toThrow();
});

test("chaining rules share coverage by file position, not local offset", () => {
	// The first two rules point to byte 36. The third uses the same
	// relative offset as the second but points to byte 48.
	const data = [
		3, 0, 1, 36, 0, 0, 3, 0, 1, 24, 0, 0, 3, 0, 1, 24, 0, 0, 1, 1, 7, 0, 0, 0,
		1, 1, 8,
	];
	for (const parse of [parseChainingContextSubst, parseChainingContextPos]) {
		const lists = parse(words(data), [0, 12, 24]).map((rule) => {
			if (rule.format !== 3) throw new Error("expected a format 3 rule");
			return rule.inputCoverages[0]!;
		});
		expect(lists[0]).toBe(lists[1]);
		expect(lists.map((list) => list.get(7))).toEqual([0, 0, null]);
		expect(lists[2]!.get(8)).toBe(0);
	}
});

test("GDEF caret and attachment lists load independently and remain writable", () => {
	// Valid attachment list and a truncated caret list.
	const table = parseGdef(words([1, 0, 0, 12, 20, 0, 4, 0, 1, 0]));
	expect(table.attachList).toBeInstanceOf(Map);
	expect(table.attachList).toBe(table.attachList);
	expect(() => table.ligCaretList).toThrow();
	table.ligCaretList = new Map();
	table.attachList = null;
	expect(table.ligCaretList.size).toBe(0);
	expect(table.attachList).toBeNull();
});
