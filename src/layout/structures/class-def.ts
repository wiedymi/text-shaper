import type { Reader } from "../../font/binary/reader.ts";
import type { GlyphId, uint16 } from "../../types.ts";

import { findRange, fromRanges } from "./glyph-ranges.ts";

/** Class range record for Format 2 */
interface ClassRangeRecord {
	startGlyphId: GlyphId;
	endGlyphId: GlyphId;
	classValue: uint16;
}

/**
 * Class Definition table - maps glyph IDs to class values.
 *
 * IMPORTANT: This is a unified class (not interface + implementations) to ensure
 * monomorphic call sites in V8. Polymorphic calls can be 7-8x slower!
 */
export class ClassDef {
	private constructor(
		private readonly startGlyphId: GlyphId,
		private readonly classValueArray: Uint16Array | null,
		private readonly ranges: ArrayLike<number> | null,
	) {}

	/**
	 * Create an empty ClassDef
	 * @returns Empty ClassDef instance where all glyphs return class 0
	 */
	static empty(): ClassDef {
		return new ClassDef(0, new Uint16Array(0), null);
	}

	/**
	 * Create Format 1 ClassDef (array of class values)
	 * @param startGlyphId - First glyph ID in the range
	 * @param classValueArray - Array of class values indexed by (glyphId - startGlyphId)
	 * @returns ClassDef instance using array lookup
	 */
	static format1(
		startGlyphId: GlyphId,
		classValueArray: Uint16Array,
	): ClassDef {
		return new ClassDef(startGlyphId, classValueArray, null);
	}

	/**
	 * Create Format 2 ClassDef (ranges)
	 * @param ranges - Array of range records mapping glyph ranges to class values
	 * @returns ClassDef instance using direct indexing for dense ranges and binary search otherwise
	 */
	static format2(ranges: ClassRangeRecord[]): ClassDef {
		const words: number[] = [];
		for (const range of ranges)
			words.push(range.startGlyphId, range.endGlyphId, range.classValue);
		return ClassDef[fromRanges](words);
	}

	// Format 2 stores triples of first glyph, last glyph and class. Keep these
	// words for sparse lookups and for enumerating explicit class-zero entries.
	static [fromRanges](ranges: ArrayLike<number>): ClassDef {
		if (!ranges.length) return ClassDef.empty();
		const first = ranges[0]!;
		const last = ranges[ranges.length - 2]!;
		const span = last - first + 1;
		// Every valid range covers at least one glyph. If that lower bound
		// already guarantees a dense index, fill it during validation.
		const limit = 10000;
		const maxExpansion = 12;
		let values =
			span > 0 && span <= limit && span <= (ranges.length / 3) * maxExpansion
				? new Uint16Array(span)
				: null;
		let end = first - 1,
			covered = 0;
		for (let i = 0; i < ranges.length; i += 3) {
			const start = ranges[i]!;
			const stop = ranges[i + 1]!;
			if (start <= end || stop < start || stop > last)
				throw new Error("Invalid ClassDef range order");
			end = stop;
			if (!values) {
				covered += stop - start + 1;
				continue;
			}
			const value = ranges[i + 2]!;
			for (let glyph = start - first; glyph <= stop - first; glyph++)
				values[glyph] = value;
		}
		if (!values) {
			if (span > limit || span > covered * maxExpansion)
				return new ClassDef(0, null, ranges);
			values = new Uint16Array(span);
			for (let i = 0; i < ranges.length; i += 3) {
				const stop = ranges[i + 1]! - first;
				const value = ranges[i + 2]!;
				for (let glyph = ranges[i]! - first; glyph <= stop; glyph++)
					values[glyph] = value;
			}
		}
		return new ClassDef(first, values, ranges);
	}

	/**
	 * Get class for a glyph ID
	 * @param glyphId - The glyph ID to look up
	 * @returns Class value for the glyph, or 0 if not defined
	 */
	get(glyphId: GlyphId): number {
		if (this.classValueArray) {
			const index = glyphId - this.startGlyphId;
			return index >= 0 && index < this.classValueArray.length
				? this.classValueArray[index]!
				: 0;
		}

		// Binary search for large tables
		const ranges = this.ranges!;
		const offset = findRange(ranges, glyphId);
		return offset < 0 ? 0 : ranges[offset + 2]!;
	}

	/**
	 * Get all glyphs in a specific class
	 * @param classValue - The class value to search for
	 * @returns Array of all glyph IDs assigned to this class
	 */
	glyphsInClass(classValue: number): GlyphId[] {
		if (!this.ranges) {
			const values = this.classValueArray!;
			const result: GlyphId[] = [];
			for (let i = 0; i < values.length; i++)
				if (values[i] === classValue) result.push(this.startGlyphId + i);
			return result;
		}

		const result: GlyphId[] = [];
		const ranges = this.ranges;
		for (let i = 0; i < ranges.length; i += 3) {
			if (ranges[i + 2] === classValue) {
				for (let g = ranges[i]!; g <= ranges[i + 1]!; g++) result.push(g);
			}
		}
		return result;
	}
}

/** Singleton empty ClassDef for external use */
export const EMPTY_CLASS_DEF: ClassDef = ClassDef.empty();

/**
 * Parse a Class Definition table from binary data
 * @param reader - Binary reader positioned at class definition table start
 * @returns Parsed ClassDef instance (Format 1 or Format 2)
 */
export function parseClassDef(reader: Reader): ClassDef {
	reader.ensureRemaining(4);
	const format = reader.uint16();

	if (format === 1) {
		reader.ensureRemaining(4);
		const startGlyphId = reader.uint16();
		const glyphCount = reader.uint16();
		reader.ensureRemaining(glyphCount * 2);
		const classValueArray = reader.uint16Array(glyphCount);
		return ClassDef.format1(startGlyphId, classValueArray);
	}

	if (format === 2) {
		const count = reader.uint16();
		reader.ensureRemaining(count * 6);
		return ClassDef[fromRanges](reader.uint16Array(count * 3));
	}

	throw new Error(`Unknown ClassDef format: ${format}`);
}

/**
 * Parse ClassDef from offset, or return empty if offset is 0
 * @param reader - Binary reader positioned at parent table
 * @param offset - Offset from the start of the parent table
 * @returns Parsed ClassDef instance, or empty ClassDef if offset is 0
 */
export function parseClassDefAt(reader: Reader, offset: number): ClassDef {
	if (offset === 0) {
		return EMPTY_CLASS_DEF;
	}
	return reader.readAt(offset, parseClassDef);
}
