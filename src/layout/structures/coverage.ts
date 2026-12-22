import type { Reader } from "../../font/binary/reader.ts";
import type { GlyphId, uint16 } from "../../types.ts";

import { findRange, fromRanges } from "./glyph-ranges.ts";

// A one-glyph list needs only its first ID. Share its immutable index.
const singleGlyph = Symbol("singleGlyph");
const singleIndex = new Uint8Array([1]);

function blockIndex(blocks: Uint32Array, offset: number): number | null {
	if (offset < 0 || offset >= blocks.length * 16 || !Number.isInteger(offset))
		return null;
	const word = blocks[offset >>> 4]!;
	const bit = 1 << (offset & 15);
	if (!(word & bit)) return null;
	// Count only the set bits before this glyph. Sum pairs, then
	// nibbles, then bytes to get its index within the block.
	let x = word & (bit - 1);
	x -= (x >>> 1) & 0x5555;
	x = (x & 0x3333) + ((x >>> 2) & 0x3333);
	x = (x + (x >>> 4)) & 0x0f0f;
	return (word >>> 16) + ((x + (x >>> 8)) & 31);
}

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
	// Format 1: direct indices, ranked bitmaps or a sparse map.
	private readonly glyphMap: Map<GlyphId, number> | null;
	// Format 2: retain ranges for enumeration and sparse binary search.
	private readonly ranges: ArrayLike<number> | null;
	// Glyph array for Format 1 (used by glyphs())
	private readonly glyphArray: Uint16Array | null;
	// Cached size
	readonly size: number;

	private constructor(
		glyphMap: Map<GlyphId, number> | null,
		ranges: ArrayLike<number> | null,
		glyphArray: Uint16Array | null,
		size: number,
		private readonly first = 0,
		private readonly indices: Uint8Array | Uint16Array | null = null,
		private readonly blocks: Uint32Array | null = null,
	) {
		this.glyphMap = glyphMap;
		this.ranges = ranges;
		this.glyphArray = glyphArray;
		this.size = size;
	}

	static [singleGlyph](id: number, glyphs: Uint16Array | null = null) {
		return new Coverage(null, null, glyphs, 1, id, singleIndex);
	}

	/**
	 * Create Format 1 coverage (individual glyphs)
	 * @param glyphArray - Array of glyph IDs to cover
	 * @returns Coverage instance with O(1) lookup
	 */
	static format1(glyphArray: Uint16Array): Coverage {
		// Reserve zero for gaps. A 16-bit index can store up to 65,535
		// entries with this encoding. Bound each index to 8 KiB and at
		// most 32 bytes per glyph. Word indices start at 256 glyphs, so the
		// 4,096-slot limit already bounds them to 16 slots per glyph.
		const size = glyphArray.length;
		if (size === 1) return Coverage[singleGlyph](glyphArray[0]!, glyphArray);
		if (size && size <= 0xffff) {
			const first = glyphArray[0]!;
			const span = glyphArray[size - 1]! - first + 1;
			// For short lists, allocating a sparse byte array can cost more
			// than building a small map when a font is first used.
			if (span > 0 && span <= 4096 && span <= size * (size < 16 ? 16 : 32)) {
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
			// Sorted lists can share the range bitmap layout. Cap the bitmap
			// at 2 KiB and 16 bytes per glyph. A block stores the rank of its
			// first glyph, so duplicates and unordered lists need the map.
			if (span > 0 && span <= Math.min(8192, size * 64)) {
				const blocks = new Uint32Array(Math.ceil(span / 16));
				let previous = first - 1,
					i = 0;
				for (; i < size; i++) {
					const glyph = glyphArray[i]!;
					const offset = glyph - first;
					if (glyph <= previous || offset >= span) break;
					const block = offset >>> 4;
					blocks[block] = (blocks[block] || i << 16) | (1 << (offset & 15));
					previous = glyph;
				}
				if (i === size)
					return new Coverage(
						null,
						null,
						glyphArray,
						size,
						first,
						null,
						blocks,
					);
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
	 * @returns Coverage with a bounded bitmap index or binary search
	 */
	static format2(ranges: RangeRecord[]): Coverage {
		const words: number[] = [];
		for (const range of ranges)
			words.push(
				range.startGlyphId,
				range.endGlyphId,
				range.startCoverageIndex,
			);
		return Coverage[fromRanges](words);
	}

	static [fromRanges](ranges: ArrayLike<number>): Coverage {
		const count = ranges.length / 3;
		if (!count) return new Coverage(null, ranges, null, 0);
		const last = ranges.length - 3;
		const end = ranges[last + 1]!;
		const size = ranges[last + 2]! + (end - ranges[last]! + 1);
		const first = ranges[0]!;
		const span = end - first + 1;
		// Limit the index to 2 KiB and 32 bytes per encoded range. Keep the
		// binary search for wider spans or nonconsecutive coverage indices.
		const budget = Math.min(count * 32, 2048);
		if (
			count > 1 &&
			first >= 0 &&
			end <= 0xffff &&
			span > 0 &&
			span <= budget * 4
		) {
			// Small dense ranges fit the same direct index as a glyph list.
			const Index = size <= 255 ? Uint8Array : Uint16Array;
			const indices =
				span * Index.BYTES_PER_ELEMENT <= budget ? new Index(span) : null;
			// Each word stores the number of preceding glyphs in its high half
			// and a membership bit for each of the next 16 glyph IDs in its low half.
			const blocks = indices ? null : new Uint32Array(Math.ceil(span / 16));
			let previous = first - 1,
				index = 0;
			for (let i = 0; i < ranges.length; i += 3) {
				const start = ranges[i]!,
					stop = ranges[i + 1]!;
				if (
					!Number.isInteger(start) ||
					!Number.isInteger(stop) ||
					start <= previous ||
					start > stop ||
					stop > end ||
					ranges[i + 2] !== index
				)
					return new Coverage(null, ranges, null, size);
				previous = stop;
				if (indices) {
					for (let g = start; g <= stop; g++) indices[g - first] = ++index;
					continue;
				}
				for (let g = start - first; g <= stop - first; ) {
					const bit = g & 15;
					const length = Math.min(16 - bit, stop - first - g + 1);
					const block = g >>> 4;
					// Separate ranges can share a block. Keep its original base index.
					const base = blocks![block] || index << 16;
					blocks![block] = base | (((1 << length) - 1) << bit);
					g += length;
					index += length;
				}
			}
			return new Coverage(null, ranges, null, size, first, indices, blocks);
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

		if (this.blocks) return blockIndex(this.blocks, glyphId - this.first);

		// Format 2: Binary search through ranges
		const ranges = this.ranges!;
		const offset = findRange(ranges, glyphId);
		return offset < 0
			? null
			: ranges[offset + 2]! + (glyphId - ranges[offset]!);
	}

	/**
	 * Check if glyph is covered
	 * @param glyphId - The glyph ID to check
	 * @returns True if the glyph is in this coverage table
	 */
	covers(glyphId: GlyphId): boolean {
		if (this.indices) return !!this.indices[glyphId - this.first];
		if (this.glyphMap) return this.glyphMap.has(glyphId);
		if (this.blocks) {
			const offset = glyphId - this.first;
			return (
				offset >= 0 &&
				offset < 16 * this.blocks.length &&
				Number.isInteger(offset) &&
				!!(this.blocks[offset >>> 4]! & (1 << (offset & 15)))
			);
		}
		return findRange(this.ranges!, glyphId) >= 0;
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

		if (!this.ranges) return [this.first];

		// Format 2
		const result: GlyphId[] = [];
		const ranges = this.ranges;
		for (let i = 0; i < ranges.length; i += 3) {
			for (let g = ranges[i]!; g <= ranges[i + 1]!; g++) result.push(g);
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
	const header = reader.uint32();
	const format = header >>> 16,
		count = header & 0xffff;

	if (format === 1) {
		if (count === 1) {
			reader.ensureRemaining(2);
			return Coverage[singleGlyph](reader.uint16());
		}
		return Coverage.format1(reader.uint16Array(count));
	}

	if (format === 2) return Coverage[fromRanges](reader.uint16Array(count * 3));

	// An unknown format has no defined count field.
	reader.skip(-2);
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
