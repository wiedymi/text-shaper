import { expect, test } from "bun:test";
import { Reader } from "../../../src/font/binary/reader.ts";
import { parseStat } from "../../../src/font/tables/stat.ts";
import { tag } from "../../../src/types.ts";

function positionedStat() {
	const start = 7;
	const backingOffset = 3;
	const length = 78;
	const bytes = new ArrayBuffer(backingOffset + start + length + 4);
	const reader = new Reader(new DataView(bytes, backingOffset, start + length));
	reader.seek(start);
	const table = new DataView(bytes, backingOffset + start, length);
	table.setUint16(0, 1);
	table.setUint16(2, 2);
	table.setUint16(4, 10);
	table.setUint16(6, 2);
	table.setUint32(8, 24);
	table.setUint16(12, 2);
	table.setUint32(14, 48);
	table.setUint16(18, 2);
	table.setUint32(24, tag("wght"));
	table.setUint16(28, 256);
	table.setUint16(30, 1);
	table.setUint16(32, 0x1234);
	table.setUint32(34, tag("wdth"));
	table.setUint16(38, 257);
	table.setUint16(40, 0);
	table.setUint16(42, 0x5678);
	// Offsets can list the records in a different order than their bytes.
	table.setUint16(48, 18);
	table.setUint16(50, 4);
	table.setUint16(52, 1);
	table.setUint16(58, 258);
	table.setInt32(60, 500 * 65536);
	table.setUint16(66, 1);
	table.setUint16(68, 1);
	table.setUint16(72, 259);
	table.setInt32(74, 75.5 * 65536);
	return { table, reader };
}

test("a positioned STAT table follows extended strides and preserves offset-list order", () => {
	const { reader } = positionedStat();
	const stat = parseStat(reader);
	expect(stat.elidedFallbackNameID).toBe(2);
	expect(stat.designAxes).toEqual([
		{ axisTag: tag("wght"), axisNameID: 256, axisOrdering: 1 },
		{ axisTag: tag("wdth"), axisNameID: 257, axisOrdering: 0 },
	]);
	expect(stat.axisValues).toMatchObject([
		{ format: 1, axisIndex: 1, valueNameID: 259, value: 75.5 },
		{ format: 1, axisIndex: 0, valueNameID: 258, value: 500 },
	]);
	expect(reader.offset).toBe(27);
});

test("a STAT axis record must fit inside its declared stride", () => {
	const { table, reader } = positionedStat();
	table.setUint16(4, 7);
	expect(() => parseStat(reader)).toThrow(RangeError);
});

test("a STAT design axis array cannot start inside its header", () => {
	const { table, reader } = positionedStat();
	table.setUint32(8, 18);
	expect(() => parseStat(reader)).toThrow(RangeError);
});

test("a STAT design axis array must include the complete last stride", () => {
	const { table, reader } = positionedStat();
	table.setUint32(8, 60);
	table.setUint16(12, 0);
	table.setUint32(14, 0);
	expect(() => parseStat(reader)).toThrow(RangeError);
});

test("a STAT design axis array cannot overlap the axis value offset list", () => {
	const { table, reader } = positionedStat();
	table.setUint16(4, 13);
	expect(() => parseStat(reader)).toThrow(RangeError);
});

test("a STAT value offset must follow the complete offset list", () => {
	const { table, reader } = positionedStat();
	table.setUint16(50, 0);
	expect(() => parseStat(reader)).toThrow(RangeError);
});

test("a STAT value record must fit before the next record in file order", () => {
	const { table, reader } = positionedStat();
	table.setUint16(52, 2);
	expect(() => parseStat(reader)).toThrow(RangeError);
});

test("shared STAT offsets preserve both entries and their independent records", () => {
	const { table, reader } = positionedStat();
	table.setUint16(48, 4);
	const { axisValues } = parseStat(reader);
	expect(axisValues).toHaveLength(2);
	expect(axisValues[0]).toEqual(axisValues[1]);
	expect(axisValues[0]).not.toBe(axisValues[1]);
});

function statWithAxesAfterValues() {
	const { table, reader } = positionedStat();
	const bytes = new Uint8Array(table.buffer, table.byteOffset, table.byteLength);
	const axes = bytes.slice(24, 44);
	bytes.copyWithin(24, 52, 64);
	bytes.copyWithin(36, 66, 78);
	bytes.set(axes, 54);
	table.setUint32(8, 54);
	table.setUint32(14, 20);
	table.setUint16(20, 16);
	table.setUint16(22, 4);
	return { table, reader };
}

test("STAT uses explicit offsets when the design axis array follows its values", () => {
	const { reader } = statWithAxesAfterValues();
	const { designAxes, axisValues } = parseStat(reader);
	expect(designAxes.map((axis) => axis.axisTag)).toEqual([
		tag("wght"),
		tag("wdth"),
	]);
	expect(axisValues.map((value) => value.valueNameID)).toEqual([259, 258]);
});

test("a STAT value record cannot read a later design axis array", () => {
	const { table, reader } = statWithAxesAfterValues();
	table.setUint16(36, 2);
	expect(() => parseStat(reader)).toThrow(RangeError);
});
