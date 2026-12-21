import type { GlyphId, uint16, uint32 } from "../../types.ts";
import type { Reader } from "../binary/reader.ts";

/** Platform IDs */
export enum PlatformId {
	Unicode = 0,
	Macintosh = 1,
	ISO = 2, // deprecated
	Windows = 3,
	Custom = 4,
}

/** Encoding record in cmap header */
export interface EncodingRecord {
	platformId: uint16;
	encodingId: uint16;
	offset: uint32;
}

/** Base interface for cmap subtables */
interface CmapSubtableBase {
	format: number;
	lookup(codepoint: number): GlyphId | undefined;
}

/** Format 0: Byte encoding table (legacy, 256 entries) */
interface CmapFormat0 extends CmapSubtableBase {
	format: 0;
	glyphIdArray: Uint8Array;
}

/** Format 4: Segment mapping to delta values (BMP characters) */
interface CmapFormat4 extends CmapSubtableBase {
	format: 4;
	segCount: number;
	endCodes: Uint16Array;
	startCodes: Uint16Array;
	idDeltas: Int16Array;
	idRangeOffsets: Uint16Array;
	glyphIdArray: Uint16Array;
}

/** Format 12: Segmented coverage (full Unicode) */
interface CmapFormat12 extends CmapSubtableBase {
	format: 12;
	groups: Array<{
		startCharCode: uint32;
		endCharCode: uint32;
		startGlyphId: uint32;
	}>;
}

/** Variation selector record */
interface VariationSelectorRecord {
	varSelector: number;
	defaultUVS: Array<{
		startUnicodeValue: number;
		additionalCount: number;
	}> | null;
	nonDefaultUVS: Array<{ unicodeValue: number; glyphId: GlyphId }> | null;
}

/** Format 14: Unicode Variation Sequences */
interface CmapFormat14 extends CmapSubtableBase {
	format: 14;
	varSelectorRecords: VariationSelectorRecord[];
	lookupVariation(
		codepoint: number,
		variationSelector: number,
	): GlyphId | undefined | "default";
}

export type CmapSubtable =
	| CmapFormat0
	| CmapFormat4
	| CmapFormat12
	| CmapFormat14;

/** Character to glyph index mapping table */
export interface CmapTable {
	version: uint16;
	numTables: uint16;
	encodingRecords: EncodingRecord[];
	subtables: Map<string, CmapSubtable>;
	/** Best subtable for Unicode lookup */
	bestSubtable: CmapSubtable | null;
}

export function parseCmap(reader: Reader, tableLength: number): CmapTable {
	reader = reader.slice(0, Math.min(tableLength, reader.length));
	reader.ensureRemaining(4);
	const version = reader.uint16();
	const numTables = reader.uint16();

	reader.ensureRemaining(numTables * 8);
	const encodingRecords: EncodingRecord[] = [];
	for (let i = 0; i < numTables; i++) {
		encodingRecords.push({
			platformId: reader.uint16(),
			encodingId: reader.uint16(),
			offset: reader.uint32(),
		});
	}

	// Parse subtables
	const subtables = new Map<string, CmapSubtable>();
	// Different platforms can share one physical subtable. Keep each alias
	// for preference selection without decoding its data twice.
	const byOffset = new Map<number, CmapSubtable | null>();
	for (const record of encodingRecords) {
		let subtable = byOffset.get(record.offset);
		if (subtable === undefined) {
			subtable = parseCmapSubtable(reader.sliceFrom(record.offset));
			byOffset.set(record.offset, subtable);
		}
		if (subtable)
			subtables.set(`${record.platformId}-${record.encodingId}`, subtable);
	}

	// Find best subtable for Unicode lookup
	// Prefer: Windows Unicode full (3-10), Unicode full (0-4), Windows BMP (3-1), Unicode BMP (0-3)
	const preferredKeys = ["3-10", "0-4", "3-1", "0-3", "0-6", "1-0"];
	let bestSubtable: CmapSubtable | null = null;

	for (let i = 0; i < preferredKeys.length; i++) {
		const key = preferredKeys[i]!;
		const subtable = subtables.get(key);
		if (subtable && subtable.format !== 14) {
			bestSubtable = subtable;
			break;
		}
	}

	// Fallback to first non-format-14 subtable
	if (!bestSubtable) {
		const subtablesValues = [...subtables.values()];
		for (let i = 0; i < subtablesValues.length; i++) {
			const subtable = subtablesValues[i]!;
			if (subtable.format !== 14) {
				bestSubtable = subtable;
				break;
			}
		}
	}

	return {
		version,
		numTables,
		encodingRecords,
		subtables,
		bestSubtable,
	};
}

function parseCmapSubtable(reader: Reader): CmapSubtable | null {
	reader.ensureRemaining(2);
	const format = reader.uint16();

	switch (format) {
		case 0:
			return parseCmapFormat0(reader);
		case 4:
			return parseCmapFormat4(reader);
		case 12:
			return parseCmapFormat12(reader);
		case 14:
			return parseCmapFormat14(reader);
		default:
			// Unsupported format - skip
			return null;
	}
}

function parseCmapFormat0(reader: Reader): CmapFormat0 {
	reader.ensureRemaining(4);
	const length = reader.uint16();
	if (length < 262) throw new RangeError("Truncated cmap format 0");
	const _language = reader.uint16();
	const glyphIdArray = reader.uint8Array(256);

	return {
		format: 0,
		glyphIdArray,
		lookup(codepoint: number): GlyphId | undefined {
			if (codepoint >= 0 && codepoint < 256) {
				return glyphIdArray[codepoint];
			}
			return undefined;
		},
	};
}

// The low nine bits select a slot. Store the remaining code point bits
// and glyph + 1 together. A zero key is empty and a zero value is missing.
function cacheLookup(search: (cp: number) => GlyphId | undefined) {
	const entries = new Uint32Array(512);
	return (cp: number): GlyphId | undefined => {
		const slot = cp & 511;
		const entry = entries[slot]!;
		// Rebuild the full key so a fractional or oversized input cannot
		// alias a cached code point. An empty slot decodes to a negative key.
		const cachedKey = (entry >>> 17) - 1;
		if (((cachedKey << 9) | slot) === cp) {
			const stored = entry & 0x1ffff;
			return stored === 0 ? undefined : stored - 1;
		}
		if (!Number.isInteger(cp) || cp > 0x10ffff) return search(cp);
		const key = (cp >>> 9) + 1;
		const glyph = search(cp);
		// Format 12 may produce a value outside the 16-bit glyph space.
		if (glyph === undefined || (glyph >= 0 && glyph <= 0xffff))
			entries[slot] = (key << 17) | (glyph === undefined ? 0 : glyph + 1);
		return glyph;
	};
}

function parseCmapFormat4(reader: Reader): CmapFormat4 {
	reader.ensureRemaining(6);
	const length = reader.uint16();
	const _language = reader.uint16();
	const segCountX2 = reader.uint16();
	if (segCountX2 & 1 || 16 + 4 * segCountX2 > length)
		throw new RangeError("Invalid cmap format 4 segment count");
	const segCount = segCountX2 / 2;

	reader.skip(6); // searchRange, entrySelector, rangeShift

	const endCodes = reader.uint16Array(segCount);
	reader.skip(2); // reservedPad
	const startCodes = reader.uint16Array(segCount);
	const idDeltas = reader.int16Array(segCount);

	const idRangeOffsets = reader.uint16Array(segCount);

	// Offsets in a format 4 segment cannot refer to the next subtable.
	const remainingBytes = Math.min(length, reader.length) - reader.offset;
	const glyphIdCount = Math.max(0, Math.floor(remainingBytes / 2));
	const glyphIdArray = reader.uint16Array(glyphIdCount);

	function glyphInSegment(i: number, cp: number): GlyphId {
		const offset = idRangeOffsets[i]!;
		const delta = idDeltas[i]!;
		if (!offset) return (cp + delta) & 0xffff;
		const index = offset / 2 - (segCount - i) + (cp - startCodes[i]!);
		const glyph = glyphIdArray[index];
		return glyph ? (glyph + delta) & 0xffff : 0;
	}

	const binarySearchLookup = (cp: number): GlyphId | undefined => {
		let low = 0;
		let high = segCount - 1;
		while (low <= high) {
			const mid = (low + high) >>> 1;
			if (cp > endCodes[mid]!) low = mid + 1;
			else if (cp < startCodes[mid]!) high = mid - 1;
			else return glyphInSegment(mid, cp);
		}
		return undefined;
	};

	// Visit only mapped ranges. Glyph + 1 reserves zero for missing entries
	// and needs 17 bits to represent the full unsigned 16-bit range.
	const asciiCache = new Uint32Array(256);
	for (let i = 0; i < segCount && startCodes[i]! < asciiCache.length; i++) {
		const end = Math.min(endCodes[i]!, asciiCache.length - 1);
		for (let cp = startCodes[i]!; cp <= end; cp++)
			asciiCache[cp] = glyphInSegment(i, cp) + 1;
	}

	const lookupNonAscii = cacheLookup(binarySearchLookup);
	return {
		format: 4,
		segCount,
		endCodes,
		startCodes,
		idDeltas,
		idRangeOffsets,
		glyphIdArray,
		lookup(codepoint: number): GlyphId | undefined {
			// FAST PATH: O(1) direct lookup for ASCII/Latin-1 (0-255)
			if (codepoint < 256) {
				const cached = asciiCache[codepoint]!;
				return cached === 0 ? undefined : cached - 1;
			}

			if (codepoint > 0xffff) return undefined;

			return lookupNonAscii(codepoint);
		},
	};
}

function parseCmapFormat12(reader: Reader): CmapFormat12 {
	reader.ensureRemaining(14);
	reader.skip(2); // reserved
	const length = reader.uint32();
	reader.skip(4); // language
	const count = reader.uint32();
	if (16 + 12 * count > length)
		throw new RangeError("Truncated cmap format 12 groups");

	// Preserve the original bytes in case the caller reuses the font buffer.
	// Search the packed groups until the public mutable array is requested.
	let data: DataView | CmapFormat12["groups"] = new DataView(
		reader.bytes(count * 12).slice().buffer,
	);
	const asciiCache = new Uint32Array(128);
	for (let i = 0; i < count; i++) {
		const offset = i * 12,
			start = data.getUint32(offset);
		if (start >= asciiCache.length) break;
		const end = Math.min(data.getUint32(offset + 4), asciiCache.length - 1);
		const glyph = data.getUint32(offset + 8);
		for (let cp = start; cp <= end; cp++)
			asciiCache[cp] = glyph + cp - start + 1;
	}
	function search(cp: number): GlyphId | undefined {
		let low = 0;
		let high = (Array.isArray(data) ? data.length : count) - 1;
		while (low <= high) {
			const mid = (low + high) >>> 1;
			if (Array.isArray(data)) {
				const row = data[mid];
				if (!row) break;
				if (cp < row.startCharCode) high = mid - 1;
				else if (cp > row.endCharCode) low = mid + 1;
				else return row.startGlyphId + cp - row.startCharCode;
			} else {
				const offset = mid * 12;
				const start = data.getUint32(offset);
				if (cp < start) high = mid - 1;
				else if (cp > data.getUint32(offset + 4)) low = mid + 1;
				else return data.getUint32(offset + 8) + cp - start;
			}
		}
		return undefined;
	}
	const lookupNonAscii = cacheLookup(search);
	return {
		format: 12,
		get groups() {
			if (!Array.isArray(data)) {
				const rows: CmapFormat12["groups"] = new Array(count);
				for (let i = 0; i < count; i++) {
					const offset = i * 12;
					rows[i] = {
						startCharCode: data.getUint32(offset),
						endCharCode: data.getUint32(offset + 4),
						startGlyphId: data.getUint32(offset + 8),
					};
				}
				data = rows;
			}
			return data;
		},
		set groups(value) {
			data = value;
		},
		lookup(codepoint: number) {
			// Once exposed, the caller can edit or replace any group. Cached hits
			// and misses both describe the original packed data.
			if (Array.isArray(data)) return search(codepoint);
			if (codepoint < 128) {
				const cached = asciiCache[codepoint]!;
				return cached === 0 ? undefined : cached - 1;
			}
			return lookupNonAscii(codepoint);
		},
	};
}

function parseCmapFormat14(reader: Reader): CmapFormat14 {
	reader.ensureRemaining(8);
	const length = Math.min(reader.uint32(), reader.length);
	const numVarSelectorRecords = reader.uint32();
	if (10 + 11 * numVarSelectorRecords > length)
		throw new RangeError("Truncated cmap format 14 selectors");
	const table = reader.slice(0, length);

	// First pass: read all variation selector records
	const rawRecords: Array<{
		varSelector: number;
		defaultUVSOffset: number;
		nonDefaultUVSOffset: number;
	}> = [];

	for (let i = 0; i < numVarSelectorRecords; i++) {
		rawRecords.push({
			varSelector: reader.uint24(),
			defaultUVSOffset: reader.uint32(),
			nonDefaultUVSOffset: reader.uint32(),
		});
	}

	// Second pass: parse the UVS tables
	const varSelectorRecords: VariationSelectorRecord[] = [];

	for (let i = 0; i < rawRecords.length; i++) {
		const raw = rawRecords[i]!;
		let defaultUVS: VariationSelectorRecord["defaultUVS"] = null;
		let nonDefaultUVS: VariationSelectorRecord["nonDefaultUVS"] = null;

		// Parse default UVS table (ranges where default glyph is used)
		if (raw.defaultUVSOffset !== 0) {
			const uvsReader = table.sliceFrom(raw.defaultUVSOffset);
			uvsReader.ensureRemaining(4);
			const numUnicodeValueRanges = uvsReader.uint32();
			uvsReader.ensureRemaining(numUnicodeValueRanges * 4);
			defaultUVS = [];

			for (let j = 0; j < numUnicodeValueRanges; j++) {
				defaultUVS.push({
					startUnicodeValue: uvsReader.uint24(),
					additionalCount: uvsReader.uint8(),
				});
			}
		}

		// Parse non-default UVS table (specific glyph mappings)
		if (raw.nonDefaultUVSOffset !== 0) {
			const uvsReader = table.sliceFrom(raw.nonDefaultUVSOffset);
			uvsReader.ensureRemaining(4);
			const numUVSMappings = uvsReader.uint32();
			uvsReader.ensureRemaining(numUVSMappings * 5);
			nonDefaultUVS = [];

			for (let j = 0; j < numUVSMappings; j++) {
				nonDefaultUVS.push({
					unicodeValue: uvsReader.uint24(),
					glyphId: uvsReader.uint16(),
				});
			}
		}

		varSelectorRecords.push({
			varSelector: raw.varSelector,
			defaultUVS,
			nonDefaultUVS,
		});
	}

	return {
		format: 14,
		varSelectorRecords,
		lookup(_codepoint: number): GlyphId | undefined {
			// Format 14 is only for variation selectors
			return undefined;
		},
		lookupVariation(
			codepoint: number,
			variationSelector: number,
		): GlyphId | undefined | "default" {
			// Binary search for the variation selector
			let low = 0;
			let high = varSelectorRecords.length - 1;
			let record: VariationSelectorRecord | null = null;

			while (low <= high) {
				const mid = (low + high) >>> 1;
				const rec = varSelectorRecords[mid];
				if (!rec) break;

				if (variationSelector > rec.varSelector) {
					low = mid + 1;
				} else if (variationSelector < rec.varSelector) {
					high = mid - 1;
				} else {
					record = rec;
					break;
				}
			}

			if (!record) {
				return undefined;
			}

			// Check non-default UVS first (specific glyph mappings)
			if (record.nonDefaultUVS) {
				let lo = 0;
				let hi = record.nonDefaultUVS.length - 1;

				while (lo <= hi) {
					const mid = (lo + hi) >>> 1;
					const mapping = record.nonDefaultUVS[mid];
					if (!mapping) break;

					if (codepoint > mapping.unicodeValue) {
						lo = mid + 1;
					} else if (codepoint < mapping.unicodeValue) {
						hi = mid - 1;
					} else {
						return mapping.glyphId;
					}
				}
			}

			// Check default UVS (use default glyph for base codepoint)
			if (record.defaultUVS) {
				for (let i = 0; i < record.defaultUVS.length; i++) {
					const range = record.defaultUVS[i]!;
					const end = range.startUnicodeValue + range.additionalCount;
					if (codepoint >= range.startUnicodeValue && codepoint <= end) {
						return "default"; // Signal to use the default glyph
					}
				}
			}

			return undefined;
		},
	};
}

/** Get glyph ID for a codepoint using the best subtable */
export function getGlyphId(cmap: CmapTable, codepoint: number): GlyphId {
	return cmap.bestSubtable?.lookup(codepoint) ?? 0;
}

/** Get glyph ID for a variation sequence (base + variation selector) */
export function getVariationGlyphId(
	cmap: CmapTable,
	codepoint: number,
	variationSelector: number,
): GlyphId | undefined {
	// Find Format 14 subtable
	const format14 = [...cmap.subtables.values()].find(
		(s): s is CmapFormat14 => s.format === 14,
	);

	if (!format14) {
		return undefined;
	}

	const result = format14.lookupVariation(codepoint, variationSelector);

	if (result === "default") {
		// Use the default glyph for this codepoint
		return getGlyphId(cmap, codepoint);
	}

	return result;
}

/** Check if a codepoint is a variation selector */
export function isVariationSelector(codepoint: number): boolean {
	// Variation Selectors block (VS1-VS16)
	if (codepoint >= 0xfe00 && codepoint <= 0xfe0f) {
		return true;
	}
	// Variation Selectors Supplement (VS17-VS256)
	if (codepoint >= 0xe0100 && codepoint <= 0xe01ef) {
		return true;
	}
	return false;
}
