import { expect, test } from "bun:test";
import { Reader } from "../../../src/font/binary/reader.ts";
import {
	attachmentRows,
	getMarkRecord,
	parseMarkBasePos,
	parseMarkLigaturePos,
	parseMarkMarkPos,
} from "../../../src/font/tables/gpos-mark.ts";

// Two mark records, one base and a shared origin for the anchor offsets.
// The empty second matrix is valid for all three attachment types.
function table(last = 16, length = 50) {
	const words = [
		1, 12, 20, 1, 28, 26, 1, 2, 5, 6, 1, 1, 7, 0, 2, 0, 10, 0, last, 1,
		-25, 80, 1, 30, -40,
	];
	const data = new DataView(new ArrayBuffer(51));
	words.forEach((word, i) => data.setUint16(1 + 2 * i, word));
	return new Reader(data, 1, length);
}

for (const parse of [parseMarkBasePos, parseMarkMarkPos, parseMarkLigaturePos]) {
	function marks(reader: Reader) {
		const subtable = parse(reader, [0])[0]!;
		return "mark1Array" in subtable ? subtable.mark1Array : subtable.markArray;
	}

	test(parse.name + " bounds the mark directory and defers unrelated anchors", () => {
		expect(() => marks(table(16, 37))).toThrow();
		const array = marks(table(16, 49));
		const rows = array[attachmentRows]!;
		expect(rows.read(0)?.markAnchor).toEqual({ xCoordinate: -25, yCoordinate: 80 });
		expect(rows.read(2)).toBeUndefined();
		expect(() => rows.read(1)).toThrow();
		expect(() => array.markRecords).toThrow();
		expect(() => array.markRecords).toThrow();
		array.markRecords = [];
		expect(array.markRecords).toEqual([]);
	});

	test(parse.name + " keeps mark edits and separates records sharing an anchor", () => {
		const array = marks(table(10));
		const rows = array[attachmentRows]!;
		const second = rows.read(1)!;
		expect(rows.rows[0]).toBeUndefined();
		second.markAnchor.xCoordinate = 27;
		Object.freeze(array);
		const records = array.markRecords;
		expect(records[1]).toBe(second);
		expect(records[0]?.markAnchor.xCoordinate).toBe(-25);
		expect(array.markRecords).toBe(records);
		const copy = { ...array, markRecords: [] };
		expect(getMarkRecord(copy, 0)).toBeUndefined();
		records.pop();
		expect(array.markRecords).toHaveLength(1);
	});

	test(parse.name + " reads marks first through an inherited frozen array", () => {
		const array = Object.freeze(marks(table()));
		const receiver: typeof array = Object.create(array);
		const records = receiver.markRecords;
		expect(records).toBe(array.markRecords);
		expect(Object.hasOwn(receiver, "markRecords")).toBe(false);
		expect(records[0]?.markAnchor.xCoordinate).toBe(-25);
		records[0]!.markAnchor.xCoordinate = 31;
		expect(getMarkRecord(array, 0)?.markAnchor.xCoordinate).toBe(31);
	});
}
