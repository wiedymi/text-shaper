import type { Reader } from "../../font/binary/reader.ts";
import type { GlyphId, uint16 } from "../../types.ts";

/** Range record for Format 2 */
interface RangeRecord {
	startGlyphId: GlyphId;
	endGlyphId: GlyphId;
	startCoverageIndex: uint16;
}

/**
 * Coverage table - maps glyph IDs to coverage indices.
 *
 * IMPORTANT: This is a unified class (not interface + implementations) to ensure
 * monomorphic call sites in V8. Polymorphic calls can be 7-8x slower!
 */
export class Coverage {
	// Format 1: direct index for dense spans, hash map for sparse lists.
	private readonly glyphMap: Map<GlyphId, number> | null;
	// Format 2: retain ranges for enumeration and sparse binary search.
	private readonly ranges: RangeRecord[] | null;
	// Glyph array for Format 1 (used by glyphs())
	private readonly glyphArray: Uint16Array | null;
	// Cached size
	readonly size: number;

	private constructor(
		glyphMap: Map<GlyphId, number> | null,
		ranges: RangeRecord[] | null,
		glyphArray: Uint16Array | null,
		size: number,
		private readonly first = 0,
		private readonly indices: Uint8Array | Uint16Array | null = null,
	) {
		this.glyphMap = glyphMap;
		this.ranges = ranges;
		this.glyphArray = glyphArray;
		this.size = size;
	}

	/**
	 * Create Format 1 coverage (individual glyphs)
	 * @param glyphArray - Array of glyph IDs to cover
	 * @returns Coverage instance with O(1) lookup
	 */
	static format1(glyphArray: Uint16Array): Coverage {
		// Reserve zero for gaps. A 16-bit index can store up to 65,535
		// entries with this encoding. Bound each index to 8 KiB and at
		// most 16 bytes per glyph for byte indices or 32 for word indices.
		const size = glyphArray.length;
		if (size && size <= 0xffff) {
			const first = glyphArray[0]!;
			const span = glyphArray[size - 1]! - first + 1;
			if (span > 0 && span <= 4096 && span <= size * 16) {
				const indices =
					size <= 255 ? new Uint8Array(span) : new Uint16Array(span);
				let i = 0;
				for (; i < size; i++) {
					const offset = glyphArray[i]! - first;
					// The public factory also accepts unsorted input.
					if (offset < 0 || offset >= span) break;
					indices[offset] = i + 1;
				}
				if (i === size)
					return new Coverage(null, null, glyphArray, size, first, indices);
			}
		}
		const glyphMap = new Map<GlyphId, number>();
		for (let i = 0; i < glyphArray.length; i++) {
			glyphMap.set(glyphArray[i]!, i);
		}
		return new Coverage(glyphMap, null, glyphArray, glyphArray.length);
	}

	/**
	 * Create Format 2 coverage (ranges)
	 * @param ranges - Array of range records defining covered glyph ranges
	 * @returns Coverage with a bounded direct index or binary search
	 */
	static format2(ranges: RangeRecord[]): Coverage {
		const last = ranges[ranges.length - 1];
		if (!last) return new Coverage(null, ranges, null, 0);
		const size =
			last.startCoverageIndex + (last.endGlyphId - last.startGlyphId + 1);
		const first = ranges[0]!.startGlyphId;
		const span = last.endGlyphId - first + 1;
		// Bound work by the encoded record count, even for a range covering
		// the entire font. Fall back for nonconsecutive or overlapping records.
		if (
			ranges.length > 1 &&
			first >= 0 &&
			last.endGlyphId <= 0xffff &&
			span > 0 &&
			span <= 4096 &&
			span <= ranges.length * 16
		) {
			const indices = new Uint16Array(span);
			let end = first - 1,
				index = 0;
			for (const range of ranges) {
				if (
					!Number.isInteger(range.startGlyphId) ||
					!Number.isInteger(range.endGlyphId) ||
					range.startGlyphId <= end ||
					range.startGlyphId > range.endGlyphId ||
					range.endGlyphId > last.endGlyphId ||
					range.startCoverageIndex !== index
				)
					return new Coverage(null, ranges, null, size);
				end = range.endGlyphId;
				for (let g = range.startGlyphId; g <= end; g++)
					indices[g - first] = ++index;
			}
			return new Coverage(null, ranges, null, size, first, indices);
		}
		return new Coverage(null, ranges, null, size);
	}

	/**
	 * Get coverage index for a glyph ID
	 * @param glyphId - The glyph ID to look up
	 * @returns Coverage index (0-based) if glyph is covered, null otherwise
	 */
	get(glyphId: GlyphId): number | null {
		if (this.indices) {
			const index = this.indices[glyphId - this.first];
			return index ? index - 1 : null;
		}

		if (this.glyphMap) {
			return this.glyphMap.get(glyphId) ?? null;
		}

		// Format 2: Binary search through ranges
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
				return range.startCoverageIndex + (glyphId - range.startGlyphId);
			}
		}

		return null;
	}

	/**
	 * Check if glyph is covered
	 * @param glyphId - The glyph ID to check
	 * @returns True if the glyph is in this coverage table
	 */
	covers(glyphId: GlyphId): boolean {
		return this.get(glyphId) !== null;
	}

	/**
	 * Get all covered glyph IDs
	 * @returns Array of all glyph IDs in this coverage table
	 */
	glyphs(): GlyphId[] {
		// Format 1 - manual copy is faster than Array.from
		if (this.glyphArray) {
			const arr = this.glyphArray;
			const result = new Array<GlyphId>(arr.length);
			for (let i = 0; i < arr.length; i++) {
				result[i] = arr[i]!;
			}
			return result;
		}

		// Format 2
		const result: GlyphId[] = [];
		const ranges = this.ranges!;
		for (let i = 0; i < ranges.length; i++) {
			const range = ranges[i]!;
			for (let g = range.startGlyphId; g <= range.endGlyphId; g++) {
				result.push(g);
			}
		}
		return result;
	}
}

/**
 * Parse a Coverage table from binary data
 * @param reader - Binary reader positioned at coverage table start
 * @returns Parsed coverage instance (Format 1 or Format 2)
 */
export function parseCoverage(reader: Reader): Coverage {
	reader.ensureRemaining(4);
	const format = reader.uint16();

	if (format === 1) {
		const glyphCount = reader.uint16();
		reader.ensureRemaining(glyphCount * 2);
		const glyphArray = reader.uint16Array(glyphCount);
		return Coverage.format1(glyphArray);
	}

	if (format === 2) {
		const rangeCount = reader.uint16();
		reader.ensureRemaining(rangeCount * 6);
		const ranges: RangeRecord[] = new Array(rangeCount);

		for (let i = 0; i < rangeCount; i++) {
			ranges[i] = {
				startGlyphId: reader.uint16(),
				endGlyphId: reader.uint16(),
				startCoverageIndex: reader.uint16(),
			};
		}

		return Coverage.format2(ranges);
	}

	throw new Error(`Unknown Coverage format: ${format}`);
}

/**
 * Parse Coverage at a table-relative offset and restore the cursor.
 * @param reader - Binary reader positioned at parent table
 * @param offset - Offset from the start of the parent table
 * @returns Parsed coverage instance
 */
export function parseCoverageAt(reader: Reader, offset: number): Coverage {
	return reader.readAt(offset, parseCoverage);
}
