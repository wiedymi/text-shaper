import {
	type ClassDef,
	parseClassDefAt,
} from "../../layout/structures/class-def.ts";
import {
	type Coverage,
	parseCoverageAt,
} from "../../layout/structures/coverage.ts";
import {
	type DeviceOrVariationIndex,
	parseDeviceAt,
} from "../../layout/structures/device.ts";
import type { FeatureVariations } from "../../layout/structures/feature-variations.ts";
import {
	type FeatureList,
	parseLayoutTable,
	type ScriptList,
} from "../../layout/structures/layout-common.ts";
import {
	createLookup,
	readLookup,
	SubtableFormats,
} from "../../layout/structures/lookup.ts";
import type { SetDigest } from "../../layout/structures/set-digest.ts";
import type { GlyphId, GlyphPosition, int16, uint16 } from "../../types.ts";
import { Reader } from "../binary/reader.ts";
import {
	type ChainingContextPosLookup,
	type ContextPosLookup,
	parseChainingContextPos,
	parseContextPos,
} from "./gpos-contextual.ts";
import {
	type CursivePosSubtable,
	type MarkBasePosSubtable,
	type MarkLigaturePosSubtable,
	type MarkMarkPosSubtable,
	parseCursivePos,
	parseMarkBasePos,
	parseMarkLigaturePos,
	parseMarkMarkPos,
} from "./gpos-mark.ts";

/** GPOS lookup types */
export enum GposLookupType {
	Single = 1,
	Pair = 2,
	Cursive = 3,
	MarkToBase = 4,
	MarkToLigature = 5,
	MarkToMark = 6,
	Context = 7,
	ChainingContext = 8,
	Extension = 9,
}

/** Value record - positioning adjustments */
export interface ValueRecord {
	xPlacement?: int16;
	yPlacement?: int16;
	xAdvance?: int16;
	yAdvance?: int16;
	xPlaDevice?: DeviceOrVariationIndex;
	yPlaDevice?: DeviceOrVariationIndex;
	xAdvDevice?: DeviceOrVariationIndex;
	yAdvDevice?: DeviceOrVariationIndex;
}

/** Value format flags */
export const ValueFormat = {
	XPlacement: 0x0001,
	YPlacement: 0x0002,
	XAdvance: 0x0004,
	YAdvance: 0x0008,
	XPlaDevice: 0x0010,
	YPlaDevice: 0x0020,
	XAdvDevice: 0x0040,
	YAdvDevice: 0x0080,
} as const;

/** Base interface for all GPOS lookups */
export interface GposLookup {
	type: GposLookupType;
	flag: uint16;
	markFilteringSet?: uint16;
	/** Bloom filter for fast O(1) glyph rejection */
	digest: SetDigest;
}

/** Single adjustment lookup (Type 1) */
export interface SinglePosLookup extends GposLookup {
	type: GposLookupType.Single;
	subtables: SinglePosSubtable[];
}

export interface SinglePosSubtable {
	format: 1 | 2;
	coverage: Coverage;
	valueFormat: uint16;
	value?: ValueRecord;
	values?: ValueRecord[];
}

/** Pair adjustment lookup (Type 2) - kerning */
export interface PairPosLookup extends GposLookup {
	type: GposLookupType.Pair;
	subtables: PairPosSubtable[];
}

export type PairPosSubtable = PairPosFormat1 | PairPosFormat2;

const packedPairs = Symbol("packedPairs");
// Keep the original layout even if a caller edits the public format flags.
interface PackedPairs {
	// Keep decoded rows when the public accessor stays in place.
	rows?: PairSet[];
	offsets: Uint16Array;
	data: DataView;
	stride: number;
	format1: number;
	format2: number;
}
export interface PairPosFormat1 {
	[packedPairs]?: PackedPairs;
	format: 1;
	coverage: Coverage;
	valueFormat1: uint16;
	valueFormat2: uint16;
	pairSets: PairSet[];
}

export interface PairSet {
	pairValueRecords: PairValueRecord[];
}

export interface PairValueRecord {
	secondGlyph: GlyphId;
	value1: ValueRecord;
	value2: ValueRecord;
}

export const classAdvances = Symbol("classAdvances");
export interface PairPosFormat2 {
	[classAdvances]?: Int16Array;
	format: 2;
	coverage: Coverage;
	valueFormat1: uint16;
	valueFormat2: uint16;
	classDef1: ClassDef;
	classDef2: ClassDef;
	class1Count: uint16;
	class2Count: uint16;
	class1Records: Class1Record[];
}

export interface Class1Record {
	class2Records: Class2Record[];
}

export interface Class2Record {
	value1: ValueRecord;
	value2: ValueRecord;
}

/** Cursive attachment lookup (Type 3) */
export interface CursivePosLookup extends GposLookup {
	type: GposLookupType.Cursive;
	subtables: CursivePosSubtable[];
}

/** Mark-to-base attachment lookup (Type 4) */
export interface MarkBasePosLookup extends GposLookup {
	type: GposLookupType.MarkToBase;
	subtables: MarkBasePosSubtable[];
}

/** Mark-to-ligature attachment lookup (Type 5) */
export interface MarkLigaturePosLookup extends GposLookup {
	type: GposLookupType.MarkToLigature;
	subtables: MarkLigaturePosSubtable[];
}

/** Mark-to-mark attachment lookup (Type 6) */
export interface MarkMarkPosLookup extends GposLookup {
	type: GposLookupType.MarkToMark;
	subtables: MarkMarkPosSubtable[];
}

/** Union of all GPOS lookup types */
export type AnyGposLookup =
	| SinglePosLookup
	| PairPosLookup
	| CursivePosLookup
	| MarkBasePosLookup
	| MarkLigaturePosLookup
	| MarkMarkPosLookup
	| ContextPosLookup
	| ChainingContextPosLookup;

/** GPOS table */
export interface GposTable {
	version: { major: number; minor: number };
	featureVariations?: FeatureVariations;
	scriptList: ScriptList;
	featureList: FeatureList;
	lookups: AnyGposLookup[];
}

// Re-export mark types
export type { Anchor, MarkArray } from "./gpos-mark.ts";

export function parseGpos(reader: Reader): GposTable {
	return parseLayoutTable(reader, parseGposLookup);
}

function parseGposLookup(reader: Reader): AnyGposLookup | null {
	const header = readLookup(reader, GposLookupType.Extension);
	if (!header) return null;
	const type = header.lookupType;
	switch (type) {
		case GposLookupType.Single:
			return createLookup(
				reader,
				header,
				type,
				parseSinglePos,
				SubtableFormats.OneOrTwo,
			);
		case GposLookupType.Pair:
			return createLookup(
				reader,
				header,
				type,
				parsePairPos,
				SubtableFormats.OneOrTwo,
			);
		case GposLookupType.Cursive:
			return createLookup(reader, header, type, parseCursivePos);
		case GposLookupType.MarkToBase:
			return createLookup(reader, header, type, parseMarkBasePos);
		case GposLookupType.MarkToLigature:
			return createLookup(reader, header, type, parseMarkLigaturePos);
		case GposLookupType.MarkToMark:
			return createLookup(reader, header, type, parseMarkMarkPos);
		case GposLookupType.Context:
			return createLookup(
				reader,
				header,
				type,
				parseContextPos,
				SubtableFormats.Context,
			);
		case GposLookupType.ChainingContext:
			return createLookup(
				reader,
				header,
				type,
				parseChainingContextPos,
				SubtableFormats.Chaining,
			);
		default:
			return null;
	}
}

function parseValueRecord(
	reader: Reader,
	valueFormat: uint16,
	subtableReader?: Reader,
): ValueRecord {
	if (!valueFormat) return {};
	if (valueFormat === ValueFormat.XAdvance) return { xAdvance: reader.int16() };
	const record: ValueRecord = {};

	if (valueFormat & ValueFormat.XPlacement) record.xPlacement = reader.int16();
	if (valueFormat & ValueFormat.YPlacement) record.yPlacement = reader.int16();
	if (valueFormat & ValueFormat.XAdvance) record.xAdvance = reader.int16();
	if (valueFormat & ValueFormat.YAdvance) record.yAdvance = reader.int16();

	// Parse Device tables if we have a subtable reader to resolve offsets
	const deviceReader = subtableReader ?? reader;
	if (valueFormat & ValueFormat.XPlaDevice) {
		const offset = reader.uint16();
		if (offset !== 0)
			record.xPlaDevice = parseDeviceAt(deviceReader, offset) ?? undefined;
	}
	if (valueFormat & ValueFormat.YPlaDevice) {
		const offset = reader.uint16();
		if (offset !== 0)
			record.yPlaDevice = parseDeviceAt(deviceReader, offset) ?? undefined;
	}
	if (valueFormat & ValueFormat.XAdvDevice) {
		const offset = reader.uint16();
		if (offset !== 0)
			record.xAdvDevice = parseDeviceAt(deviceReader, offset) ?? undefined;
	}
	if (valueFormat & ValueFormat.YAdvDevice) {
		const offset = reader.uint16();
		if (offset !== 0)
			record.yAdvDevice = parseDeviceAt(deviceReader, offset) ?? undefined;
	}

	return record;
}

// Each of the eight defined ValueFormat bits adds one 16-bit field.
function valueRecordSize(format: number): number {
	let size = 0;
	for (let fields = format & 0xff; fields; fields &= fields - 1) size += 2;
	return size;
}

function parseSinglePos(
	reader: Reader,
	subtableOffsets: number[],
): SinglePosSubtable[] {
	const subtables: SinglePosSubtable[] = [];

	for (let i = 0; i < subtableOffsets.length; i++) {
		const offset = subtableOffsets[i]!;
		const r = reader.sliceFrom(offset);
		const format = r.uint16();

		if (format === 1) {
			const coverageOffset = r.offset16();
			const valueFormat = r.uint16();
			r.ensureRemaining(valueRecordSize(valueFormat));
			const value = parseValueRecord(r, valueFormat);
			const coverage = parseCoverageAt(r, coverageOffset);
			subtables.push({ format: 1, coverage, valueFormat, value });
		} else if (format === 2) {
			const coverageOffset = r.offset16();
			const valueFormat = r.uint16();
			const valueCount = r.uint16();
			r.ensureRemaining(valueCount * valueRecordSize(valueFormat));
			const values: ValueRecord[] = new Array(valueCount);
			for (let j = 0; j < valueCount; j++) {
				values[j] = parseValueRecord(r, valueFormat);
			}
			const coverage = parseCoverageAt(r, coverageOffset);
			subtables.push({ format: 2, coverage, valueFormat, values });
		}
	}

	return subtables;
}

function parsePairPos(
	reader: Reader,
	subtableOffsets: number[],
): PairPosSubtable[] {
	const subtables: PairPosSubtable[] = [];

	for (let i = 0; i < subtableOffsets.length; i++) {
		const offset = subtableOffsets[i]!;
		const r = reader.sliceFrom(offset);
		const format = r.uint16();

		if (format === 1) {
			subtables.push(parsePairPosFormat1(r));
		} else if (format === 2) {
			subtables.push(parsePairPosFormat2(r));
		}
	}

	return subtables;
}

function parsePairPosFormat1(reader: Reader): PairPosFormat1 {
	const coverageOffset = reader.offset16();
	const valueFormat1 = reader.uint16();
	const valueFormat2 = reader.uint16();
	const pairSetCount = reader.uint16();
	reader.ensureRemaining(2 * pairSetCount);
	const pairSetOffsets = reader.uint16Array(pairSetCount);

	const coverage = parseCoverageAt(reader, coverageOffset);
	// The low four bits store inline adjustments. Keep one bounded snapshot
	// for these rows, including shared, unordered and unaligned rows.
	// Device offsets still need the original pair set as their origin.
	if (((valueFormat1 | valueFormat2) & ~0xf) === 0) {
		const stride =
			2 + valueRecordSize(valueFormat1) + valueRecordSize(valueFormat2);
		let start = pairSetOffsets[0] ?? 0;
		let end = 0;
		for (let i = 0; i < pairSetOffsets.length; i++) {
			const offset = pairSetOffsets[i]!;
			start = Math.min(start, offset);
			reader.seek(offset);
			const size = reader.uint16() * stride;
			reader.ensureRemaining(size);
			end = Math.max(end, reader.offset + size);
		}
		// Rebase the private offsets so both shaping and editable rows can
		// use the same snapshot without retaining the prefix before the rows.
		for (let i = 0; i < pairSetOffsets.length; i++) pairSetOffsets[i]! -= start;
		reader.seek(start);
		const data = new DataView(reader.uint8Array(end - start).buffer);
		const packed = {
			offsets: pairSetOffsets,
			data,
			stride,
			format1: valueFormat1,
			format2: valueFormat2,
		};
		const table = {
			format: 1 as const,
			coverage,
			valueFormat1,
			valueFormat2,
			[packedPairs]: packed,
		};
		return Object.defineProperty(
			table,
			"pairSets",
			pairDescriptor,
		) as PairPosFormat1;
	}
	const pairSets = readPairSets(
		reader,
		pairSetOffsets,
		valueFormat1,
		valueFormat2,
	);
	return { format: 1, coverage, valueFormat1, valueFormat2, pairSets };
}

// Share the accessor across tables. Public edits take precedence over
// the compact data, including when the table itself is read-only.
const pairDescriptor = {
	configurable: true,
	enumerable: true,
	get(this: PairPosFormat1) {
		const packed = this[packedPairs]!;
		if (packed.rows) return packed.rows;
		const rows = readPairSets(
			new Reader(packed.data),
			packed.offsets,
			packed.format1,
			packed.format2,
		);
		if (Object.hasOwn(this, packedPairs) && !Object.isSealed(this))
			this.pairSets = rows;
		else packed.rows = rows;
		return rows;
	},
	set(this: PairPosFormat1, value: PairSet[]) {
		if (Object.isSealed(this)) {
			if (Object.isFrozen(this) || !Object.hasOwn(this, packedPairs))
				throw new TypeError("Read-only pair positioning records");
			this[packedPairs]!.rows = value;
			return;
		}
		this[packedPairs] = undefined;
		Object.defineProperty(this, "pairSets", {
			value,
			enumerable: true,
			configurable: true,
			writable: true,
		});
	},
};

function readPairSets(
	reader: Reader,
	pairSetOffsets: Uint16Array,
	valueFormat1: uint16,
	valueFormat2: uint16,
) {
	const stride =
		2 + valueRecordSize(valueFormat1) + valueRecordSize(valueFormat2);
	const pairSets: PairSet[] = new Array(pairSetOffsets.length);
	for (let i = 0; i < pairSetOffsets.length; i++) {
		const pairSetOffset = pairSetOffsets[i]!;
		// Device offsets are relative to the pair set, regardless of the cursor.
		const r = reader.sliceFrom(pairSetOffset);
		r.ensureRemaining(2);
		const pairValueCount = r.uint16();
		r.ensureRemaining(pairValueCount * stride);
		const pairValueRecords: PairValueRecord[] = new Array(pairValueCount);

		for (let j = 0; j < pairValueCount; j++) {
			const secondGlyph = r.uint16();
			pairValueRecords[j] = {
				secondGlyph,
				value1: parseValueRecord(r, valueFormat1),
				value2: parseValueRecord(r, valueFormat2),
			};
		}

		pairSets[i] = { pairValueRecords };
	}

	return pairSets;
}

// A pair with no value fields still matches and suppresses later subtables.
// Its dimensions are independent of the byte length of the font.
const emptyAdvances = new Int16Array(0);

function parsePairPosFormat2(reader: Reader): PairPosFormat2 {
	const coverageOffset = reader.offset16();
	const valueFormat1 = reader.uint16();
	const valueFormat2 = reader.uint16();
	const classDef1Offset = reader.offset16();
	const classDef2Offset = reader.offset16();
	const class1Count = reader.uint16();
	const class2Count = reader.uint16();
	const stride = valueRecordSize(valueFormat1) + valueRecordSize(valueFormat2);
	reader.ensureRemaining(class1Count * class2Count * stride);

	const coverage = parseCoverageAt(reader, coverageOffset);
	const classDef1 = parseClassDefAt(reader, classDef1Offset);
	const classDef2 = parseClassDefAt(reader, classDef2Offset);

	const table = {
		format: 2 as const,
		coverage,
		valueFormat1,
		valueFormat2,
		classDef1,
		classDef2,
		class1Count,
		class2Count,
	};
	// The common kerning matrix needs only two bytes per cell. Switch to
	// writable records on first public access so later edits stay visible.
	if (!stride || (valueFormat1 === ValueFormat.XAdvance && !valueFormat2)) {
		let advances: Int16Array | undefined = stride
			? reader.int16Array(class1Count * class2Count)
			: emptyAdvances;
		let rows: Class1Record[] | undefined;
		const subtable: PairPosFormat2 = {
			...table,
			get [classAdvances]() {
				return advances;
			},
			get class1Records() {
				const matrix = advances;
				if (matrix) {
					rows =
						matrix === emptyAdvances
							? emptyClassRows(class1Count, class2Count)
							: readClassRows(class1Count, class2Count, (index) => ({
									value1: { xAdvance: matrix[index]! },
									value2: {},
								}));
					advances = undefined;
				}
				return rows!;
			},
			set class1Records(value: Class1Record[]) {
				if (Object.isFrozen(subtable))
					throw new TypeError("Frozen pair positioning table");
				if (this !== subtable) {
					// Ignore the inherited packed matrix when using local records.
					Object.defineProperties(this, {
						[classAdvances]: { value: undefined, configurable: true },
						class1Records: {
							value,
							enumerable: true,
							configurable: true,
							writable: true,
						},
					});
					return;
				}
				advances = undefined;
				rows = value;
			},
		};
		return subtable;
	}
	const class1Records = readClassRows(class1Count, class2Count, () => ({
		value1: parseValueRecord(reader, valueFormat1),
		value2: parseValueRecord(reader, valueFormat2),
	}));
	return { ...table, class1Records };
}

const readClassCells = Symbol("read class pair cells");

type LazyClass1Record = Class1Record & {
	[readClassCells]: () => Class2Record[];
};

const classCellDescriptor = {
	configurable: true,
	enumerable: true,
	get(this: LazyClass1Record) {
		return this[readClassCells]();
	},
	set(this: LazyClass1Record, cells: Class2Record[]) {
		this[readClassCells] = () => cells;
	},
};

// Even a tiny table can declare 65,535 rows of 65,535 empty cells.
// Create independent writable cells only for explicitly requested rows.
function emptyClassRows(rows: number, columns: number): Class1Record[] {
	return Array.from({ length: rows }, () => {
		let cells: Class2Record[] | undefined;
		return Object.defineProperties({} as Class1Record, {
			class2Records: classCellDescriptor,
			[readClassCells]: {
				writable: true,
				value: () => {
					cells ??= Array.from({ length: columns }, () => ({
						value1: {},
						value2: {},
					}));
					return cells;
				},
			},
		});
	});
}

function readClassRows(
	rows: number,
	columns: number,
	read: (index: number) => Class2Record,
) {
	const class1Records: Class1Record[] = new Array(rows);
	let index = 0;
	for (let i = 0; i < rows; i++) {
		const class2Records: Class2Record[] = new Array(columns);
		for (let j = 0; j < columns; j++) class2Records[j] = read(index++);
		class1Records[i] = { class2Records };
	}
	return class1Records;
}

// Utility functions

/**
 * Binary search for pair value record in a PairSet.
 * PairValueRecords are sorted by secondGlyph per OpenType spec.
 * Note: We trust the array is well-formed (no sparse entries) for performance.
 */
function findPairValueRecord(
	records: readonly PairValueRecord[],
	secondGlyph: GlyphId,
): PairValueRecord | null {
	let low = 0;
	let high = records.length - 1;

	while (low <= high) {
		const mid = (low + high) >>> 1;
		const record = records[mid]!; // Trust array bounds - no null check needed
		const sg = record.secondGlyph;

		if (sg < secondGlyph) {
			low = mid + 1;
		} else if (sg > secondGlyph) {
			high = mid - 1;
		} else {
			return record;
		}
	}

	return null;
}

// Zero is a matching exception and must suppress any class adjustment.
export function explicitPair(
	table: PairPosFormat1,
	index: number,
	second: GlyphId,
): number | PairValueRecord | undefined {
	const packed = table[packedPairs];
	if (!packed || packed.rows) {
		const set = table.pairSets[index];
		return set
			? (findPairValueRecord(set.pairValueRecords, second) ?? undefined)
			: undefined;
	}
	const offset = packedOffset(packed, index, second);
	if (offset < 0) return;
	if (packed.format1 === ValueFormat.XAdvance && !packed.format2)
		return packed.data.getInt16(offset);
	// Skip the pair count and second glyph ID to recover the matched row index.
	const mid = (offset - packed.offsets[index]! - 4) / packed.stride;
	return table.pairSets[index]!.pairValueRecords[mid];
}

// Byte offset of the first value record, or -1 when this pair is absent.
function packedOffset(
	packed: PackedPairs,
	index: number,
	second: GlyphId,
): number {
	const start = packed.offsets[index];
	if (start === undefined) return -1;
	const data = packed.data;
	let low = 0,
		high = data.getUint16(start) - 1;
	while (low <= high) {
		const mid = (low + high) >>> 1;
		const offset = start + 2 + mid * packed.stride;
		const glyph = data.getUint16(offset);
		if (glyph < second) low = mid + 1;
		else if (glyph > second) high = mid - 1;
		else return offset + 2;
	}
	return -1;
}

// Inline fields are signed 16-bit values in bit order. Return the start
// of the next record so a second glyph may have a different layout.
function adjustPacked(
	position: GlyphPosition,
	data: DataView,
	offset: number,
	format: number,
	vertical?: boolean,
): number {
	if (format & ValueFormat.XPlacement) {
		position.xOffset += data.getInt16(offset);
		offset += 2;
	}
	if (format & ValueFormat.YPlacement) {
		position.yOffset += data.getInt16(offset);
		offset += 2;
	}
	if (format & ValueFormat.XAdvance) {
		if (!vertical) position.xAdvance += data.getInt16(offset);
		offset += 2;
	}
	if (format & ValueFormat.YAdvance) {
		if (vertical !== false) position.yAdvance += data.getInt16(offset);
		offset += 2;
	}
	return offset;
}

// A zero adjustment still matches and stops the search for another subtable.
function classPair(
	table: PairPosFormat2,
	first: GlyphId,
	second: GlyphId,
): number | Class2Record | undefined {
	const row = table.classDef1.get(first);
	const col = table.classDef2.get(second);
	const matrix = table[classAdvances];
	if (!matrix) return table.class1Records[row]?.class2Records[col];
	if (row >= table.class1Count || col >= table.class2Count) return;
	return matrix === emptyAdvances ? 0 : matrix[row * table.class2Count + col];
}

export function getKerning(
	lookup: PairPosLookup,
	firstGlyph: GlyphId,
	secondGlyph: GlyphId,
): { xAdvance1: number; xAdvance2: number } | null {
	const subtables = lookup.subtables;
	for (let i = 0; i < subtables.length; i++) {
		const subtable = subtables[i]!;
		const coverageIndex = subtable.coverage.get(firstGlyph);
		if (coverageIndex === null) continue;

		const record =
			subtable.format === 1
				? explicitPair(subtable, coverageIndex, secondGlyph)
				: classPair(subtable, firstGlyph, secondGlyph);
		if (record === undefined) continue;
		if (typeof record === "number") return { xAdvance1: record, xAdvance2: 0 };
		return {
			xAdvance1: record.value1.xAdvance ?? 0,
			xAdvance2: record.value2.xAdvance ?? 0,
		};
	}

	return null;
}

export type VariationDelta = (index: DeviceOrVariationIndex) => number;
// Shaping applies advance changes along the writing axis only. Direct
// table queries omit the direction and retain both fields of a value record.
export function adjustPosition(
	position: GlyphPosition,
	value: ValueRecord,
	delta?: VariationDelta,
	vertical?: boolean,
): void {
	if (delta) {
		if (value.xPlaDevice) position.xOffset += delta(value.xPlaDevice);
		if (value.yPlaDevice) position.yOffset += delta(value.yPlaDevice);
		if (value.xAdvDevice && !vertical)
			position.xAdvance += delta(value.xAdvDevice);
		if (value.yAdvDevice && vertical !== false)
			position.yAdvance += delta(value.yAdvDevice);
	}
	if (value.xPlacement) position.xOffset += value.xPlacement;
	if (value.yPlacement) position.yOffset += value.yPlacement;
	if (value.xAdvance && !vertical) position.xAdvance += value.xAdvance;
	if (value.yAdvance && vertical !== false) position.yAdvance += value.yAdvance;
}

/**
 * Apply kerning directly to positions, avoiding object allocation.
 * Returns true if kerning was applied, false otherwise.
 */
export function applyKerningDirect(
	lookup: PairPosLookup,
	firstGlyph: GlyphId,
	secondGlyph: GlyphId,
	pos1: GlyphPosition,
	pos2: GlyphPosition,
): boolean {
	return (
		applyPairSubtables(
			lookup.subtables,
			firstGlyph,
			secondGlyph,
			pos1,
			pos2,
		) !== 0
	);
}

// Resolve lazy subtables once per lookup, outside the glyph loop.
// Return the number of matched glyphs consumed by this subtable.
export function applyPairSubtables(
	subtables: PairPosSubtable[],
	firstGlyph: GlyphId,
	secondGlyph: GlyphId,
	pos1: GlyphPosition,
	pos2: GlyphPosition,
	delta?: VariationDelta,
	vertical?: boolean,
): 0 | 1 | 2 {
	for (let i = 0; i < subtables.length; i++) {
		const subtable = subtables[i]!;
		const coverageIndex = subtable.coverage.get(firstGlyph);
		if (coverageIndex === null) continue;

		if (subtable.format === 1) {
			const packed = subtable[packedPairs];
			if (packed && !packed.rows) {
				const offset = packedOffset(packed, coverageIndex, secondGlyph);
				if (offset < 0) continue;
				if (packed.format1 === ValueFormat.XAdvance && !packed.format2) {
					if (!vertical) pos1.xAdvance += packed.data.getInt16(offset);
				} else {
					const next = adjustPacked(
						pos1,
						packed.data,
						offset,
						packed.format1,
						vertical,
					);
					if (packed.format2)
						adjustPacked(pos2, packed.data, next, packed.format2, vertical);
				}
				return subtable.valueFormat2 ? 2 : 1;
			}
		}
		const record =
			subtable.format === 1
				? explicitPair(subtable, coverageIndex, secondGlyph)
				: classPair(subtable, firstGlyph, secondGlyph);
		if (record === undefined) continue;
		if (typeof record === "number") {
			if (!vertical) pos1.xAdvance += record;
		} else {
			adjustPosition(pos1, record.value1, delta, vertical);
			adjustPosition(pos2, record.value2, delta, vertical);
		}
		return subtable.valueFormat2 ? 2 : 1;
	}

	return 0;
}

// Export internal functions for testing
export const __testing = {
	parseGposLookup,
	parseSinglePos,
	parsePairPos,
	parseValueRecord,
};
