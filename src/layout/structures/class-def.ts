import type { Reader } from "../../font/binary/reader.ts";
import type { GlyphId, uint16 } from "../../types.ts";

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
		private readonly ranges: ClassRangeRecord[] | null,
	) {}

	/**
	 * Create an empty ClassDef
	 * @returns Empty ClassDef instance where all glyphs return class 0
	 */
	static empty(): ClassDef {
		return new ClassDef(0, null, []);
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
		if (!ranges.length) return ClassDef.empty();
		const first = ranges[0]!.startGlyphId;
		let end = first - 1,
			covered = 0;
		for (const range of ranges) {
			if (range.startGlyphId <= end || range.endGlyphId < range.startGlyphId)
				throw new Error("Invalid ClassDef range order");
			end = range.endGlyphId;
			covered += end - range.startGlyphId + 1;
		}
		// Keep the index at most 20 KB and 24 bytes per covered glyph.
		// Retain the original ranges for enumerating explicit class-zero entries.
		const span = end - first + 1;
		if (span > 10000 || span > covered * 12)
			return new ClassDef(0, null, ranges);
		const values = new Uint16Array(span);
		// These ranges are disjoint, so the loop writes at most span entries.
		for (const range of ranges) {
			const last = range.endGlyphId - first;
			for (let glyph = range.startGlyphId - first; glyph <= last; glyph++)
				values[glyph] = range.classValue;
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
		let low = 0;
		let high = ranges.length - 1;

		while (low <= high) {
			const mid = (low + high) >>> 1;
			const range = ranges[mid]!;

			if (glyphId > range.endGlyphId) {
				low = mid + 1;
			} else if (glyphId < range.startGlyphId) {
				high = mid - 1;
			} else {
				return range.classValue;
			}
		}

		return 0;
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

		// Format 2
		const result: GlyphId[] = [];
		const ranges = this.ranges!;
		for (let i = 0; i < ranges.length; i++) {
			const range = ranges[i]!;
			if (range.classValue === classValue) {
				for (let g = range.startGlyphId; g <= range.endGlyphId; g++) {
					result.push(g);
				}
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
		const classRangeCount = reader.uint16();
		reader.ensureRemaining(classRangeCount * 6);
		const ranges: ClassRangeRecord[] = new Array(classRangeCount);

		for (let i = 0; i < classRangeCount; i++) {
			ranges[i] = {
				startGlyphId: reader.uint16(),
				endGlyphId: reader.uint16(),
				classValue: reader.uint16(),
			};
		}

		return ClassDef.format2(ranges);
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
