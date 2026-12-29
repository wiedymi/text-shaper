import type { GlyphId, int16, uint16 } from "../../types.ts";
import type { Reader } from "../binary/reader.ts";

/**
 * Legacy kern table for kerning pairs
 * Used when GPOS kerning is not available
 */
export interface KernTable {
	version: number;
	subtables: KernSubtable[];
}

export type KernSubtable = KernFormat0 | KernFormat2;

/**
 * Format 0: Ordered list of kerning pairs
 */
export interface KernFormat0 {
	format: 0;
	coverage: KernCoverage;
	pairs: Map<number, int16>; // key = (left << 16) | right, value = kerning
}

/**
 * Format 2: Class-based kerning (two-dimensional array)
 */
export interface KernFormat2 {
	format: 2;
	coverage: KernCoverage;
	rowWidth: uint16;
	leftClassTable: Map<GlyphId, uint16>;
	rightClassTable: Map<GlyphId, uint16>;
	kerningValues: int16[][];
}

export interface KernCoverage {
	horizontal: boolean;
	minimum: boolean;
	crossStream: boolean;
	override: boolean;
	variation?: boolean;
}

/**
 * Parse kern table
 */
export function parseKern(reader: Reader): KernTable {
	const version = reader.uint16();
	const subtables: KernSubtable[] = [];

	if (version > 1) return { version, subtables };

	const apple = version === 1;
	if (apple) reader.skip(2);
	const nTables = apple ? reader.uint32() : reader.uint16();
	const headerSize = apple ? 8 : 6;
	for (let i = 0; i < nTables; i++) {
		const start = reader.offset;
		if (!apple) reader.skip(2);
		let length = apple ? reader.uint32() : reader.uint16();
		const bits = reader.uint16();
		const format = apple ? bits & 0xff : bits >>> 8;
		// Some large, single Microsoft pair tables wrap their 16-bit length.
		if (
			!apple &&
			nTables === 1 &&
			format === 0 &&
			reader.length - start > 0xffff
		)
			length = reader.length - start;
		if (length < headerSize) throw new Error("Invalid kern subtable length");
		const data = reader.slice(start, length);
		data.seek(headerSize);
		reader.seek(start + length);
		const coverage: KernCoverage = apple
			? {
					horizontal: (bits & 0x8000) === 0,
					minimum: false,
					crossStream: (bits & 0x4000) !== 0,
					override: false,
					variation: (bits & 0x2000) !== 0,
				}
			: {
					horizontal: (bits & 1) !== 0,
					minimum: (bits & 2) !== 0,
					crossStream: (bits & 4) !== 0,
					override: (bits & 8) !== 0,
				};
		if (format === 0) subtables.push(parseKernFormat0(data, coverage));
		if (format === 2) subtables.push(parseKernFormat2(data, coverage, apple));
	}
	return { version, subtables };
}

function parseKernFormat0(reader: Reader, coverage: KernCoverage): KernFormat0 {
	const nPairs = reader.uint16();
	reader.skip(6); // searchRange, entrySelector, rangeShift

	const pairs = new Map<number, int16>();

	for (let i = 0; i < nPairs; i++) {
		const left = reader.uint16();
		const right = reader.uint16();
		const value = reader.int16();
		const key = (left << 16) | right;
		pairs.set(key, value);
	}

	return { format: 0, coverage, pairs };
}

function parseKernFormat2(
	reader: Reader,
	coverage: KernCoverage,
	apple: boolean,
): KernFormat2 {
	const rowWidth = reader.uint16();
	const leftClassOffset = reader.uint16();
	const rightClassOffset = reader.uint16();
	const arrayOffset = reader.uint16();

	if (!rowWidth || rowWidth % 2) throw new Error("Invalid kern row width");
	const end = Math.min(
		leftClassOffset > arrayOffset ? leftClassOffset : reader.length,
		rightClassOffset > arrayOffset ? rightClassOffset : reader.length,
	);
	const rowCount = Math.floor((end - arrayOffset) / rowWidth);
	const leftClassTable = new Map<GlyphId, uint16>();
	reader.seek(leftClassOffset);
	const firstLeft = reader.uint16();
	const offsets = reader.uint16Array(reader.uint16());
	// OpenType describes row offsets from the array. Apple and some legacy
	// writers include the subtable-relative array offset in the left classes.
	const base =
		apple || offsets.some((v) => v % rowWidth || v >= rowCount * rowWidth)
			? arrayOffset
			: 0;
	let numRows = 0;
	for (let i = 0; i < offsets.length; i++) {
		const row = (offsets[i]! - base) / rowWidth;
		if (row > 0 && row < rowCount && Number.isInteger(row)) {
			// Keep the class map in the same two-byte units as the right map.
			leftClassTable.set(firstLeft + i, row * 2);
			numRows = Math.max(numRows, row + 1);
		}
	}

	const rightClassTable = new Map<GlyphId, uint16>();
	reader.seek(rightClassOffset);
	const firstRight = reader.uint16();
	const rightCount = reader.uint16();
	for (let i = 0; i < rightCount; i++) {
		const offset = reader.uint16();
		if (offset > 0 && offset < rowWidth && !(offset & 1))
			rightClassTable.set(firstRight + i, offset);
	}

	reader.seek(arrayOffset);
	const kerningValues: int16[][] = [];
	for (let row = 0; row < numRows; row++)
		kerningValues.push(Array.from(reader.int16Array(rowWidth / 2)));

	return {
		format: 2,
		coverage,
		rowWidth,
		leftClassTable,
		rightClassTable,
		kerningValues,
	};
}

/**
 * Get kerning value from kern table
 */
export function getKernValue(
	kern: KernTable,
	left: GlyphId,
	right: GlyphId,
): number {
	if ((left & 0xffff) !== left || (right & 0xffff) !== right) return 0;
	let total = 0;
	for (const subtable of kern.subtables) {
		const { coverage } = subtable;
		if (
			!coverage.horizontal ||
			coverage.crossStream ||
			coverage.minimum ||
			coverage.variation
		)
			continue;
		let value: number | undefined;
		if (subtable.format === 0) {
			value = subtable.pairs.get((left << 16) | right);
		} else {
			const row = subtable.leftClassTable.get(left);
			const col = subtable.rightClassTable.get(right);
			if (row && col) value = subtable.kerningValues[row / 2]?.[col / 2];
		}
		if (value !== undefined) total = coverage.override ? value : total + value;
	}
	return total;
}
