import type { GlyphId, uint16, uint32 } from "../../types.ts";
import { Reader } from "../binary/reader.ts";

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
interface CmapFormat4 extends CmapSubtableBase, SegmentArrays {
	format: 4;
	segCount: number;
}

interface SegmentArrays {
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
	return readCmap(reader.slice(0, Math.min(tableLength, reader.length)));
}

// In lookup order. Each key packs the platform and encoding IDs as stored in cmap.
const preferredEncodings = new Map([
	[0x0003000a, "3-10"],
	[0x00000004, "0-4"],
	[0x00030001, "3-1"],
	[0x00000003, "0-3"],
	[0x00000006, "0-6"],
	[0x00010000, "1-0"],
]);

// Font supplies a fresh reader already bounded to the cmap directory entry.
export function readCmap(reader: Reader): CmapTable {
	reader.ensureRemaining(4);
	const version = reader.uint16();
	const numTables = reader.uint16();

	reader.ensureRemaining(numTables * 8);
	const encodingRecords = new Array<EncodingRecord>(numTables);
	const subtables = new Map<string, CmapSubtable>();

	// Platforms often share the first subtable in a font. Only allocate
	// an offset index if another physical subtable appears.
	let first: CmapSubtable | null = null;
	let byOffset: Map<number, CmapSubtable | null> | undefined;
	for (let i = 0; i < numTables; i++) {
		const ids = reader.uint32();
		const platformId = ids >>> 16;
		const encodingId = ids & 0xffff;
		const offset = reader.uint32();
		encodingRecords[i] = { platformId, encodingId, offset };

		let subtable: CmapSubtable | null | undefined =
			i > 0 && offset === encodingRecords[0]!.offset
				? first
				: byOffset?.get(offset);
		if (subtable === undefined) {
			subtable = parseCmapSubtable(reader.sliceFrom(offset));
			if (i === 0) first = subtable;
			else {
				byOffset ??= new Map();
				byOffset.set(offset, subtable);
			}
		}
		if (subtable) {
			const key = preferredEncodings.get(ids) ?? `${platformId}-${encodingId}`;
			subtables.set(key, subtable);
		}
	}

	let bestSubtable: CmapSubtable | null = null;

	for (const key of preferredEncodings.values()) {
		const subtable = subtables.get(key);
		if (subtable && subtable.format !== 14) {
			bestSubtable = subtable;
			break;
		}
	}

	// Fallback to first non-format-14 subtable
	if (!bestSubtable) {
		for (const subtable of subtables.values()) {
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

// All code points share one on-demand index. The low 11 bits select a
// slot. A zero key means empty. Bit 16 distinguishes a mapped glyph zero
// from a missing glyph. The low 16 bits hold the unmodified glyph ID.
const slotBits = 11;
const slotCount = 1 << slotBits;
// Short runs can search the packed data without allocating an 8 KiB index.
// All subtables start with the same read-only empty slots. The 16th valid
// lookup allocates a private index before the first write.
const emptyEntries = new Uint32Array(slotCount);
const mapping = Symbol("cmap index");
type LookupCache = ReturnType<typeof cacheLookup>;
interface Indexed {
	[mapping]: LookupCache;
}

function cacheLookup(search: (cp: number) => GlyphId | undefined) {
	const cache = {
		entries: emptyEntries,
		remaining: 16,
		search,
		lookup(cp: number): GlyphId | undefined {
			return lookupCached(cache, cp, undefined);
		},
		// Public arrays allow edits to cached hits and gaps alike.
		disable() {
			cache.remaining = -1;
			cache.entries = emptyEntries;
		},
	};
	return cache;
}

// Resolve once per run, leaving user-supplied lookup methods in control.
export function getLookupCache(table: CmapSubtable & Partial<Indexed>) {
	const cache = table[mapping];
	return cache && cache.lookup === table.lookup ? cache : null;
}

// A subtable lookup reports gaps as undefined. Shaping needs glyph zero.
export function lookupCached<T extends 0 | undefined>(
	cache: LookupCache,
	cp: number,
	missing: T,
): GlyphId | T {
	const slot = cp & (slotCount - 1);
	const entry = cache.entries[slot]!;
	// Rebuild the full key so a fractional or oversized input cannot
	// alias a cached code point. An empty slot decodes to a negative key.
	const cachedKey = (entry >>> 17) - 1;
	if (((cachedKey << slotBits) | slot) === cp) {
		return entry & 0x10000 ? entry & 0xffff : missing;
	}
	return lookupMiss(cache, cp) ?? missing;
}

function lookupMiss(cache: LookupCache, cp: number) {
	if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff) return undefined;
	const slot = cp & (slotCount - 1);
	const key = (cp >>> slotBits) + 1;
	const glyph = cache.search(cp);
	// Zero means the index is private. A negative count disables caching
	// permanently because callers can edit the public arrays at any time.
	if (cache.remaining !== 0) {
		if (cache.remaining < 0 || --cache.remaining > 0) return glyph;
		cache.entries = new Uint32Array(slotCount);
	}
	// Format 12 may produce a value outside the 16-bit glyph space.
	if (glyph === undefined || (glyph >= 0 && glyph <= 0xffff))
		cache.entries[slot] =
			(key << 17) | (glyph === undefined ? 0 : 0x10000 | glyph);
	return glyph;
}

function parseCmapFormat4(reader: Reader): CmapFormat4 & Indexed {
	reader.ensureRemaining(6);
	const length = reader.uint16();
	const _language = reader.uint16();
	const segCountX2 = reader.uint16();
	if (segCountX2 & 1 || 16 + 4 * segCountX2 > length)
		throw new RangeError("Invalid cmap format 4 segment count");
	const segCount = segCountX2 / 2;

	reader.skip(6); // searchRange, entrySelector, rangeShift

	// Keep a private snapshot. The font buffer may be reused or unaligned.
	// Each column has segCount words, with one pad word after endCodes.
	const startBase = segCountX2 + 2;
	const deltaBase = startBase + segCountX2;
	const rangeBase = deltaBase + segCountX2;
	const glyphBase = rangeBase + segCountX2;
	reader.ensureRemaining(glyphBase);
	const size = Math.min(length, reader.length) - reader.offset;
	let data: DataView | SegmentArrays = new DataView(
		reader.uint8Array(size).buffer,
	);

	function expose(): SegmentArrays {
		if (data instanceof DataView) {
			const source = new Reader(data);
			const endCodes = source.uint16Array(segCount);
			source.skip(2);
			data = {
				endCodes,
				startCodes: source.uint16Array(segCount),
				idDeltas: source.int16Array(segCount),
				idRangeOffsets: source.uint16Array(segCount),
				glyphIdArray: source.uint16Array(Math.floor(source.remaining / 2)),
			};
			cache.disable();
		}
		return data;
	}

	function search(cp: number): GlyphId | undefined {
		if (cp > 0xffff) return undefined;
		const table = data;
		const packed = table instanceof DataView;
		let low = 0;
		let high = segCount - 1;
		while (low <= high) {
			const mid = (low + high) >>> 1;
			const pos = mid * 2;
			const end = packed ? table.getUint16(pos) : table.endCodes[mid]!;
			if (cp > end) {
				low = mid + 1;
				continue;
			}
			const start = packed
				? table.getUint16(startBase + pos)
				: table.startCodes[mid]!;
			if (cp < start) {
				high = mid - 1;
				continue;
			}
			const delta = packed
				? table.getInt16(deltaBase + pos)
				: table.idDeltas[mid]!;
			const offset = packed
				? table.getUint16(rangeBase + pos)
				: table.idRangeOffsets[mid]!;
			if (!offset) return (cp + delta) & 0xffff;
			// Each offset is measured from its own word in idRangeOffsets.
			const index = offset / 2 - (segCount - mid) + (cp - start);
			if (offset & 1 || index < 0) return 0;
			const address = glyphBase + index * 2;
			if (packed && address + 2 > size) return 0;
			const glyph = packed
				? table.getUint16(address)
				: table.glyphIdArray[index];
			return glyph ? (glyph + delta) & 0xffff : 0;
		}
		return undefined;
	}

	const cache = cacheLookup(search);
	return {
		format: 4,
		segCount,
		[mapping]: cache,
		get endCodes() {
			return expose().endCodes;
		},
		set endCodes(value) {
			expose().endCodes = value;
		},
		get startCodes() {
			return expose().startCodes;
		},
		set startCodes(value) {
			expose().startCodes = value;
		},
		get idDeltas() {
			return expose().idDeltas;
		},
		set idDeltas(value) {
			expose().idDeltas = value;
		},
		get idRangeOffsets() {
			return expose().idRangeOffsets;
		},
		set idRangeOffsets(value) {
			expose().idRangeOffsets = value;
		},
		get glyphIdArray() {
			return expose().glyphIdArray;
		},
		set glyphIdArray(value) {
			expose().glyphIdArray = value;
		},
		lookup: cache.lookup,
	};
}

function parseCmapFormat12(reader: Reader): CmapFormat12 & Indexed {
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
		reader.uint8Array(count * 12).buffer,
	);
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
	const cache = cacheLookup(search);
	return {
		format: 12,
		[mapping]: cache,
		get groups() {
			if (!Array.isArray(data)) {
				cache.disable();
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
			cache.disable();
			data = value;
		},
		lookup: cache.lookup,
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
