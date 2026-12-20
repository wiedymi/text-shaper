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
