import type { GlyphId, int16, uint16, uint32 } from "../../types.ts";
import type { Reader } from "../binary/reader.ts";
import { parseLookupTable } from "./morx.ts";

/**
 * Extended Kerning table (kerx)
 * Apple Advanced Typography kerning
 */
export interface KerxTable {
	version: uint16;
	nTables: uint32;
	subtables: KerxSubtable[];
}

/**
 * kerx subtable types
 */
export enum KerxSubtableType {
	OrderedList = 0,
	StateTable = 1,
	SimpleArray = 2,
	ControlPoint = 4,
	Format6 = 6,
}

/**
 * Coverage flags
 */
export interface KerxCoverage {
	vertical: boolean;
	crossStream: boolean;
	variation: boolean;
}

/**
 * Base subtable
 */
export interface KerxSubtableBase {
	length: uint32;
	coverage: KerxCoverage;
	tupleCount: uint32;
}

export type KerxSubtable =
	| KerxOrderedListSubtable
	| KerxStateTableSubtable
	| KerxSimpleArraySubtable
	| KerxControlPointSubtable
	| KerxFormat6Subtable;

/**
 * Format 0: Ordered list of kerning pairs
 */
export interface KerxOrderedListSubtable extends KerxSubtableBase {
	format: KerxSubtableType.OrderedList;
	nPairs: uint32;
	pairs: KerxPair[];
}

export interface KerxPair {
	left: GlyphId;
	right: GlyphId;
	value: int16;
}

/**
 * Format 1: State table
 */
export interface KerxStateTableSubtable extends KerxSubtableBase {
	format: KerxSubtableType.StateTable;
	stateHeader: KerxStateHeader;
	// State machine data
}

export interface KerxStateHeader {
	nClasses: uint32;
	classTableOffset: uint32;
	stateArrayOffset: uint32;
	entryTableOffset: uint32;
	valueTableOffset: uint32;
}

/**
 * Format 2: Simple array
 */
export interface KerxSimpleArraySubtable extends KerxSubtableBase {
	format: KerxSubtableType.SimpleArray;
	rowWidth: uint32;
	leftClassTable: KerxClassTable;
	rightClassTable: KerxClassTable;
	kerningArray: Int16Array;
}

export interface KerxClassTable {
	firstGlyph: GlyphId;
	nGlyphs: uint16;
	classes: Uint8Array;
	/** High bytes for class indices above 255. */
	highBytes?: Uint8Array;
}

/**
 * Format 4: Control point actions
 */
export interface KerxControlPointSubtable extends KerxSubtableBase {
	format: KerxSubtableType.ControlPoint;
	flags: uint32;
	// Control point data
}

/**
 * Format 6: Extended kerning pairs
 */
export interface KerxFormat6Subtable extends KerxSubtableBase {
	format: KerxSubtableType.Format6;
	flags: uint32;
	rowCount: uint16;
	columnCount: uint16;
	rowIndexTableOffset: uint32;
	columnIndexTableOffset: uint32;
	kerningArrayOffset: uint32;
	kerningVectorOffset: uint32;
	rows?: Map<GlyphId, number>;
	columns?: Map<GlyphId, number>;
	values?: Int16Array | Int32Array;
}

/**
 * Parse kerx table
 */
export function parseKerx(reader: Reader): KerxTable {
	const version = reader.uint16();
	reader.skip(2); // padding
	const nTables = reader.uint32();

	const subtables: KerxSubtable[] = [];

	for (let i = 0; i < nTables; i++) {
		const start = reader.offset;
		const length = reader.uint32();
		if (length < 12) throw new Error("Invalid kerx subtable length");
		const subtable = parseKerxSubtable(reader.slice(start, length), version);
		reader.seek(start + length);
		if (subtable) subtables.push(subtable);
	}

	return { version, nTables, subtables };
}

function parseKerxSubtable(
	reader: Reader,
	version: number,
): KerxSubtable | null {
	const length = reader.uint32();
	const coverageAndFormat = reader.uint32();
	const storedCount = reader.uint32();
	const tupleCount = version >= 4 ? storedCount : 0;

	const format = coverageAndFormat & 0xff;
	const coverage: KerxCoverage = {
		vertical: (coverageAndFormat & 0x80000000) !== 0,
		crossStream: (coverageAndFormat & 0x40000000) !== 0,
		variation: (coverageAndFormat & 0x20000000) !== 0,
	};

	const base: KerxSubtableBase = { length, coverage, tupleCount };
	switch (format) {
		case KerxSubtableType.OrderedList:
			return parseKerxFormat0(reader, base);
		case KerxSubtableType.StateTable:
			return parseKerxFormat1(reader, base);
		case KerxSubtableType.SimpleArray:
			return parseKerxFormat2(reader, base);
		case KerxSubtableType.Format6:
			return parseKerxFormat6(reader, base);
		default:
			return null;
	}
}

// With variation tuples, the first vector element is the default adjustment.
function defaultValue(reader: Reader, offset: number, count: number): number {
	if (offset + count * 2 > reader.length) return 0;
	return reader.slice(offset, 2).int16();
}

function parseKerxFormat0(
	reader: Reader,
	base: KerxSubtableBase,
): KerxOrderedListSubtable {
	const nPairs = reader.uint32();
	reader.skip(12); // searchRange, entrySelector, rangeShift

	const pairs: KerxPair[] = [];
	for (let i = 0; i < nPairs; i++) {
		pairs.push({
			left: reader.uint16(),
			right: reader.uint16(),
			value: base.tupleCount
				? defaultValue(reader, reader.uint16(), base.tupleCount)
				: reader.int16(),
		});
	}

	return {
		...base,
		format: KerxSubtableType.OrderedList,
		nPairs,
		pairs,
	};
}

function parseKerxFormat1(
	reader: Reader,
	base: KerxSubtableBase,
): KerxStateTableSubtable {
	const stateHeader: KerxStateHeader = {
		nClasses: reader.uint32(),
		classTableOffset: reader.offset32(),
		stateArrayOffset: reader.offset32(),
		entryTableOffset: reader.offset32(),
		valueTableOffset: reader.offset32(),
	};

	return {
		...base,
		format: KerxSubtableType.StateTable,
		stateHeader,
	};
}

// The components can be stored in any order. In particular, an AAT format
// 0 lookup has no count, so its end must come from the adjacent offsets.
function component(
	reader: Reader,
	start: number,
	...offsets: number[]
): Reader {
	let end = reader.length;
	for (const offset of offsets)
		if (offset > start && offset < end) end = offset;
	return reader.slice(start, end - start);
}

function parseKerxFormat2(
	reader: Reader,
	base: KerxSubtableBase,
): KerxSimpleArraySubtable {
	const rowWidth = reader.uint32();
	if (!rowWidth || rowWidth % 2) throw new Error("Invalid kerx row width");
	const left = reader.offset32();
	const right = reader.offset32();
	const array = reader.offset32();
	const leftClassTable = parseKerxClassTable(
		component(reader, left, right, array),
		rowWidth,
	);
	const rightClassTable = parseKerxClassTable(
		component(reader, right, left, array),
		2,
	);
	const data = component(reader, array, left, right);
	let rows = 0;
	for (let i = 0; i < leftClassTable.nGlyphs; i++)
		rows = Math.max(rows, classIndex(leftClassTable, i) + 1);
	const count = Math.min((rows * rowWidth) / 2, Math.floor(data.length / 2));
	const kerningArray = data.int16Array(count);
	if (base.tupleCount) {
		for (let i = 0; i < count; i++)
			kerningArray[i] = defaultValue(
				reader,
				kerningArray[i]! & 0xffff,
				base.tupleCount,
			);
	}
	return {
		...base,
		format: KerxSubtableType.SimpleArray,
		rowWidth,
		leftClassTable,
		rightClassTable,
		kerningArray,
	};
}

function parseKerxClassTable(reader: Reader, stride: number): KerxClassTable {
	const { mapping } = parseLookupTable(reader, 2, true);
	let firstGlyph = 0xffff;
	let last = -1;
	for (const glyph of mapping.keys()) {
		firstGlyph = Math.min(firstGlyph, glyph);
		last = Math.max(last, glyph);
	}
	const nGlyphs = Math.max(0, last - firstGlyph + 1);
	const table: KerxClassTable = {
		firstGlyph,
		nGlyphs,
		classes: new Uint8Array(nGlyphs),
	};
	for (const [glyph, offset] of mapping) {
		const index = offset / stride;
		if (offset > 0xffff || !Number.isInteger(index)) continue;
		const i = glyph - firstGlyph;
		table.classes[i] = index;
		if (index > 0xff) {
			table.highBytes ??= new Uint8Array(nGlyphs);
			table.highBytes[i] = index >>> 8;
		}
	}
	return table;
}

function classIndex(table: KerxClassTable, i: number): number {
	return table.classes[i]! + ((table.highBytes?.[i] ?? 0) << 8);
}

function parseKerxFormat6(
	reader: Reader,
	base: KerxSubtableBase,
): KerxFormat6Subtable {
	const flags = reader.uint32();
	const rowCount = reader.uint16();
	const columnCount = reader.uint16();
	const rowIndexTableOffset = reader.offset32();
	const columnIndexTableOffset = reader.offset32();
	const kerningArrayOffset = reader.offset32();
	const kerningVectorOffset = base.tupleCount ? reader.offset32() : 0;
	const width = flags & 1 ? 4 : 2;
	const offsets = [
		rowIndexTableOffset,
		columnIndexTableOffset,
		kerningArrayOffset,
		kerningVectorOffset,
	];
	const rows = parseLookupTable(
		component(reader, rowIndexTableOffset, ...offsets),
		width,
		true,
	).mapping;
	const columns = parseLookupTable(
		component(reader, columnIndexTableOffset, ...offsets),
		width,
		true,
	).mapping;
	const data = component(reader, kerningArrayOffset, ...offsets);
	const count = rowCount * columnCount;
	if (!data.hasRemaining(count * width))
		throw new Error("Incomplete kerx index array");
	const values = width === 4 ? new Int32Array(count) : new Int16Array(count);
	for (let i = 0; i < count; i++) {
		if (base.tupleCount) {
			const offset = width === 4 ? data.uint32() : data.uint16();
			values[i] = defaultValue(
				reader,
				kerningVectorOffset + offset,
				base.tupleCount,
			);
		} else values[i] = width === 4 ? data.int32() : data.int16();
	}

	return {
		...base,
		format: KerxSubtableType.Format6,
		flags,
		rowCount,
		columnCount,
		rowIndexTableOffset,
		columnIndexTableOffset,
		kerningArrayOffset,
		kerningVectorOffset,
		rows,
		columns,
		values,
	};
}

/**
 * Get kerning value from kerx table
 */
export function getKerxValue(
	kerx: KerxTable,
	left: GlyphId,
	right: GlyphId,
): number {
	if ((left & 0xffff) !== left || (right & 0xffff) !== right) return 0;
	let total = 0;
	for (const subtable of kerx.subtables) {
		if (subtable.coverage.vertical || subtable.coverage.crossStream) continue;
		switch (subtable.format) {
			case KerxSubtableType.OrderedList: {
				const { pairs } = subtable;
				const target = left * 65536 + right;
				let lo = 0;
				let hi = pairs.length - 1;
				while (lo <= hi) {
					const mid = (lo + hi) >>> 1;
					const pair = pairs[mid]!;
					const key = pair.left * 65536 + pair.right;
					if (key === target) {
						total += pair.value;
						break;
					}
					if (key < target) lo = mid + 1;
					else hi = mid - 1;
				}
				break;
			}
			case KerxSubtableType.SimpleArray: {
				const { leftClassTable: l, rightClassTable: r } = subtable;
				const i = left - l.firstGlyph;
				const j = right - r.firstGlyph;
				if (i < 0 || i >= l.nGlyphs || j < 0 || j >= r.nGlyphs) continue;
				const cols = subtable.rowWidth / 2;
				const col = classIndex(r, j);
				if (col < cols)
					total += subtable.kerningArray[classIndex(l, i) * cols + col] ?? 0;
				break;
			}
			case KerxSubtableType.Format6: {
				const row = subtable.rows?.get(left);
				const col = subtable.columns?.get(right);
				if (
					row !== undefined &&
					col !== undefined &&
					col < subtable.columnCount &&
					row % subtable.columnCount === 0
				)
					total += subtable.values?.[row + col] ?? 0;
				break;
			}
		}
	}
	return total;
}
