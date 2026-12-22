import type { Reader } from "../../font/binary/reader.ts";
import type { GlyphId, uint16 } from "../../types.ts";

import { findRange, fromRanges } from "./glyph-ranges.ts";

export const classStart = Symbol("classStart");
const dense = Symbol("dense");

// A single word often touches only a few classes in a large font.
const indexAfter = 16;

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
		private classValueArray: Uint16Array | null,
		private readonly ranges: ArrayLike<number> | null,
		private readsBeforeIndex = 0,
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
		let end = first - 1,
			covered = 0;
		for (let i = 0; i < ranges.length; i += 3) {
			const start = ranges[i]!,
				stop = ranges[i + 1]!;
			if (start <= end || stop < start || stop > last)
				throw new Error("Invalid ClassDef range order");
			end = stop;
			covered += stop - start + 1;
		}
		// Limit each direct index to 20 KB and at most 12 slots per covered glyph.
		if (span > 10000 || span > covered * 12)
			return new ClassDef(0, null, ranges);
		const table = new ClassDef(first, null, ranges, indexAfter);
		// The public factory accepts number arrays. Keep its Uint16 conversion.
		if (!(ranges instanceof Uint16Array)) table.buildIndex();
		return table;
	}

	get [classStart]() {
		return this.startGlyphId;
	}

	private buildIndex(): Uint16Array {
		const ranges = this.ranges!,
			first = ranges[0]!;
		const values = new Uint16Array(ranges[ranges.length - 2]! - first + 1);
		for (let i = 0; i < ranges.length; i += 3) {
			const stop = ranges[i + 1]! - first,
				value = ranges[i + 2]!;
			for (let g = ranges[i]! - first; g <= stop; g++) values[g] = value;
		}
		this.classValueArray = values;
		return this.classValueArray;
	}

	// A long run can use the index from its first glyph. Repeated short runs
	// reach the same threshold through individual reads.
	[dense](length: number) {
		if (
			!this.classValueArray &&
			this.readsBeforeIndex &&
			length >= this.readsBeforeIndex &&
			!Object.isFrozen(this)
		)
			return this.buildIndex();
		return this.classValueArray;
	}

	/** Get class for a glyph ID. Unassigned glyphs belong to class zero. */
	get(glyphId: GlyphId): number {
		if (this.classValueArray) {
			const index = glyphId - this.startGlyphId;
			return index >= 0 && index < this.classValueArray.length
				? this.classValueArray[index]!
				: 0;
		}
		return this.lookupRange(glyphId);
	}

	private lookupRange(glyphId: GlyphId): number {
		// A frozen table must stay on the range path. Most tables are
		// extensible, so skip the property checks in isFrozen for them.
		if (
			this.readsBeforeIndex &&
			(Object.isExtensible(this) || !Object.isFrozen(this)) &&
			(!Number.isInteger(glyphId) || --this.readsBeforeIndex === 0)
		) {
			const values = this.buildIndex();
			const slot = glyphId - this.startGlyphId;
			return slot >= 0 && slot < values.length ? values[slot]! : 0;
		}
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
			const first = this.startGlyphId,
				values = this.classValueArray!;
			const result: GlyphId[] = [];
			for (let i = 0; i < values.length; i++)
				if (values[i] === classValue) result.push(first + i);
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

const defaultGet = ClassDef.prototype.get;

// Read the current index once per loop. Custom class lookups must still run.
export function classIndex(table: ClassDef | undefined, length: number) {
	return table?.get === defaultGet ? table[dense](length) : null;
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
