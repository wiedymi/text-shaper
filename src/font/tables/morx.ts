import type { GlyphId, uint16, uint32 } from "../../types.ts";
import { type Reader, uint32At } from "../binary/reader.ts";

/**
 * Extended Glyph Metamorphosis table (morx)
 * Apple Advanced Typography substitution
 */
export interface MorxTable {
	version: number;
	chains: MorxChain[];
}

/**
 * Feature chain in morx
 */
export interface MorxChain {
	defaultFlags: uint32;
	features: MorxFeature[];
	subtables: MorxSubtable[];
}

/**
 * Feature entry
 */
export interface MorxFeature {
	featureType: uint16;
	featureSetting: uint16;
	enableFlags: uint32;
	disableFlags: uint32;
}

/**
 * Subtable types
 */
export enum MorxSubtableType {
	Rearrangement = 0,
	Contextual = 1,
	Ligature = 2,
	NonContextual = 4,
	Insertion = 5,
}

/**
 * Base subtable
 */
export interface MorxSubtableBase {
	type: MorxSubtableType;
	coverage: MorxCoverage;
	subFeatureFlags: uint32;
}

export interface MorxCoverage {
	vertical: boolean;
	allDirections?: boolean;
	descending: boolean;
	logical: boolean;
}

export type MorxSubtable =
	| MorxRearrangementSubtable
	| MorxContextualSubtable
	| MorxLigatureSubtable
	| MorxNonContextualSubtable
	| MorxInsertionSubtable;

/**
 * Type 0: Rearrangement (reorders glyphs)
 */
export interface MorxRearrangementSubtable extends MorxSubtableBase {
	type: MorxSubtableType.Rearrangement;
	stateTable: StateTable<RearrangementEntry>;
}

export interface RearrangementEntry {
	newState: uint16;
	flags: uint16;
}

/**
 * Type 1: Contextual substitution
 */
export interface MorxContextualSubtable extends MorxSubtableBase {
	type: MorxSubtableType.Contextual;
	stateTable: StateTable<ContextualEntry>;
	substitutionTable: Map<GlyphId, GlyphId>[];
}

export interface ContextualEntry {
	newState: uint16;
	flags: uint16;
	markIndex: uint16;
	currentIndex: uint16;
}

/**
 * Type 2: Ligature
 */
export interface MorxLigatureSubtable extends MorxSubtableBase {
	type: MorxSubtableType.Ligature;
	stateTable: StateTable<LigatureEntry>;
	ligatureActions: uint32[];
	components: uint16[];
	ligatures: GlyphId[];
}

export interface LigatureEntry {
	newState: uint16;
	flags: uint16;
	ligActionIndex: uint16;
}

/**
 * Type 4: Non-contextual (simple substitution)
 */
export interface MorxNonContextualSubtable extends MorxSubtableBase {
	type: MorxSubtableType.NonContextual;
	lookupTable: LookupTable;
}

/**
 * Type 5: Insertion
 */
export interface MorxInsertionSubtable extends MorxSubtableBase {
	type: MorxSubtableType.Insertion;
	stateTable: StateTable<InsertionEntry>;
	insertionGlyphs: GlyphId[];
}

export interface InsertionEntry {
	newState: uint16;
	flags: uint16;
	currentInsertIndex: uint16;
	markedInsertIndex: uint16;
}

/**
 * State table for state machine processing
 */
export interface StateTable<E> {
	nClasses: uint32;
	classTable: ClassTable;
	stateArray: E[][];
}

/**
 * Class lookup table
 */
export interface ClassTable {
	format: number;
	classArray: number[]; // Maps glyph ID to class
}

/**
 * Lookup table for substitutions
 */
export interface LookupTable {
	format: number;
	mapping: Map<GlyphId, GlyphId>;
}

/**
 * Parse morx table
 */
export function parseMorx(reader: Reader): MorxTable {
	const version = reader.uint16();
	reader.skip(2); // unused

	if (version < 2) {
		// Version 1 (mort) - not supported
		return { version, chains: [] };
	}

	const nChains = reader.uint32();
	const chains: MorxChain[] = [];

	for (let i = 0; i < nChains; i++) {
		// Version 3 chains can end with a glyph coverage array.
		const length = reader[uint32At](reader.offset + 4);
		chains.push(parseMorxChain(reader.slice(reader.offset, length)));
		reader.skip(length);
	}

	return { version, chains };
}

function parseMorxChain(reader: Reader): MorxChain {
	const defaultFlags = reader.uint32();
	reader.skip(4); // chainLength
	const nFeatureEntries = reader.uint32();
	const nSubtables = reader.uint32();

	// Parse features
	const features: MorxFeature[] = [];
	for (let i = 0; i < nFeatureEntries; i++) {
		features.push({
			featureType: reader.uint16(),
			featureSetting: reader.uint16(),
			enableFlags: reader.uint32(),
			disableFlags: reader.uint32(),
		});
	}

	// Parse subtables
	const subtables: MorxSubtable[] = [];
	for (let i = 0; i < nSubtables; i++) {
		const subtable = parseMorxSubtable(reader);
		if (subtable) subtables.push(subtable);
	}

	return { defaultFlags, features, subtables };
}

function parseMorxSubtable(reader: Reader): MorxSubtable | null {
	const length = reader.uint32();
	if (length < 12) throw new RangeError("Invalid morx subtable length");
	const coverageBits = reader.uint32();
	const subFeatureFlags = reader.uint32();

	const type = coverageBits & 0xff;
	const coverage: MorxCoverage = {
		vertical: (coverageBits & 0x80000000) !== 0,
		descending: (coverageBits & 0x40000000) !== 0,
		logical: (coverageBits & 0x10000000) !== 0,
	};

	if (coverageBits & 0x20000000) coverage.allDirections = true;

	const subtableStart = reader.offset;
	const subtableEnd = subtableStart + length - 12;
	// Bound each parser to its own subtable: header offsets are relative to
	// the subtable content, and lookup formats 0/4 need a real end boundary.
	const body = reader.slice(subtableStart, length - 12);

	let subtable: MorxSubtable | null = null;

	switch (type) {
		case MorxSubtableType.Rearrangement:
			subtable = parseRearrangementSubtable(body, coverage, subFeatureFlags);
			break;
		case MorxSubtableType.Contextual:
			subtable = parseContextualSubtable(body, coverage, subFeatureFlags);
			break;
		case MorxSubtableType.Ligature:
			subtable = parseLigatureSubtable(body, coverage, subFeatureFlags);
			break;
		case MorxSubtableType.NonContextual:
			subtable = parseNonContextualSubtable(body, coverage, subFeatureFlags);
			break;
		case MorxSubtableType.Insertion:
			subtable = parseInsertionSubtable(body, coverage, subFeatureFlags);
			break;
	}

	// Skip to end of subtable
	reader.seek(subtableEnd);

	return subtable;
}

function parseNonContextualSubtable(
	reader: Reader,
	coverage: MorxCoverage,
	subFeatureFlags: uint32,
): MorxNonContextualSubtable {
	const lookupTable = parseLookupTable(reader);

	return {
		type: MorxSubtableType.NonContextual,
		coverage,
		subFeatureFlags,
		lookupTable,
	};
}

function parseContextualSubtable(
	reader: Reader,
	coverage: MorxCoverage,
	subFeatureFlags: uint32,
): MorxContextualSubtable {
	const nClasses = reader.uint32();
	const classOffset = reader.offset32();
	const stateOffset = reader.offset32();
	const entryOffset = reader.offset32();
	const substitutionOffset = reader.offset32();
	const region = stateRegions(
		reader,
		classOffset,
		stateOffset,
		entryOffset,
		substitutionOffset,
	);

	const stateArray = readStates<ContextualEntry>(
		region(stateOffset),
		region(entryOffset),
		nClasses,
		8,
		(r) => ({
			newState: r.uint16(),
			flags: r.uint16(),
			markIndex: r.uint16(),
			currentIndex: r.uint16(),
		}),
		{ newState: 0, flags: 0, markIndex: 0xffff, currentIndex: 0xffff },
	);

	// The directory has no explicit count. It ends at the first lookup.
	// Lookup offsets can repeat or appear in any order. In particular,
	// a format 0 lookup must stop before the next table.
	const data = region(substitutionOffset);
	const offsets: number[] = [];
	let end = data.length;
	while (data.offset + 4 <= end && offsets.length < 0xffff) {
		const offset = data.offset32();
		if (offset >= data.offset && offset < end) end = offset;
		offsets.push(offset);
	}
	const starts = [
		...new Set(offsets.filter((o) => o >= data.offset && o + 2 <= data.length)),
	].sort((a, b) => a - b);
	const lookups = new Map<number, Map<GlyphId, GlyphId>>();
	for (let i = 0; i < starts.length; i++) {
		const start = starts[i];
		const length = (starts[i + 1] ?? data.length) - start;
		if (length >= 2)
			lookups.set(start, parseLookupTable(data.slice(start, length)).mapping);
	}
	const substitutionTable = offsets.map(
		(offset) => lookups.get(offset) ?? new Map<GlyphId, GlyphId>(),
	);
	const stateTable = {
		nClasses,
		classTable: parseClassTable(region(classOffset)),
		stateArray,
	};

	return {
		type: MorxSubtableType.Contextual,
		coverage,
		subFeatureFlags,
		stateTable,
		substitutionTable,
	};
}

// A state table gives offsets, not counts. Regions can occur in any
// order. Each one ends at the next higher offset or the subtable end.
function stateRegions(reader: Reader, ...offsets: number[]) {
	return (start: number) => {
		let end = reader.length;
		for (const offset of offsets)
			if (offset > start && offset < end) end = offset;
		return reader.slice(Math.min(start, end), Math.max(0, end - start));
	};
}

// Read complete rows only. An invalid index must never select data in
// a neighboring region. Repeated indices share a decoded entry.
function readStates<T>(
	states: Reader,
	entries: Reader,
	classes: number,
	stride: number,
	read: (r: Reader) => T,
	fallback: T,
): T[][] {
	const rows: T[][] = [];
	const cache: T[] = [];
	while (classes > 0 && states.hasRemaining(2 * classes)) {
		const row: T[] = new Array(classes);
		for (let i = 0; i < classes; i++) {
			const index = states.uint16();
			const offset = index * stride;
			if (offset + stride > entries.length) {
				row[i] = fallback;
				continue;
			}
			if (!cache[index]) {
				entries.seek(offset);
				cache[index] = read(entries);
			}
			row[i] = cache[index]!;
		}
		rows.push(row);
	}
	return rows;
}

function parseLigatureSubtable(
	reader: Reader,
	coverage: MorxCoverage,
	subFeatureFlags: uint32,
): MorxLigatureSubtable {
	const nClasses = reader.uint32();
	const classTableOffset = reader.offset32();
	const stateArrayOffset = reader.offset32();
	const entryTableOffset = reader.offset32();
	const ligatureActionsOffset = reader.offset32();
	const componentsOffset = reader.offset32();
	const ligaturesOffset = reader.offset32();

	const regionReader = stateRegions(
		reader,
		classTableOffset,
		stateArrayOffset,
		entryTableOffset,
		ligatureActionsOffset,
		componentsOffset,
		ligaturesOffset,
	);
	const classTable = parseClassTable(regionReader(classTableOffset));
	const stateArray = readStates<LigatureEntry>(
		regionReader(stateArrayOffset),
		regionReader(entryTableOffset),
		nClasses,
		6,
		(r) => ({
			newState: r.uint16(),
			flags: r.uint16(),
			ligActionIndex: r.uint16(),
		}),
		{ newState: 0, flags: 0, ligActionIndex: 0 },
	);

	const ligatureActions: uint32[] = [];
	const actionsReader = regionReader(ligatureActionsOffset);
	while (actionsReader.hasRemaining(4)) {
		ligatureActions.push(actionsReader.uint32());
	}

	const components: uint16[] = [];
	const componentsReader = regionReader(componentsOffset);
	while (componentsReader.hasRemaining(2)) {
		components.push(componentsReader.uint16());
	}

	const ligatures: GlyphId[] = [];
	const ligaturesReader = regionReader(ligaturesOffset);
	while (ligaturesReader.hasRemaining(2)) {
		ligatures.push(ligaturesReader.uint16());
	}

	return {
		type: MorxSubtableType.Ligature,
		coverage,
		subFeatureFlags,
		stateTable: {
			nClasses,
			classTable,
			stateArray,
		},
		ligatureActions,
		components,
		ligatures,
	};
}

function parseRearrangementSubtable(
	reader: Reader,
	coverage: MorxCoverage,
	subFeatureFlags: uint32,
): MorxRearrangementSubtable {
	const nClasses = reader.uint32();
	const classTableOffset = reader.offset32();
	const stateArrayOffset = reader.offset32();
	const entryTableOffset = reader.offset32();

	const regionReader = stateRegions(
		reader,
		classTableOffset,
		stateArrayOffset,
		entryTableOffset,
	);
	const classTable = parseClassTable(regionReader(classTableOffset));
	const stateArray = readStates<RearrangementEntry>(
		regionReader(stateArrayOffset),
		regionReader(entryTableOffset),
		nClasses,
		4,
		(r) => ({ newState: r.uint16(), flags: r.uint16() }),
		{ newState: 0, flags: 0 },
	);

	return {
		type: MorxSubtableType.Rearrangement,
		coverage,
		subFeatureFlags,
		stateTable: {
			nClasses,
			classTable,
			stateArray,
		},
	};
}

function parseInsertionSubtable(
	reader: Reader,
	coverage: MorxCoverage,
	subFeatureFlags: uint32,
): MorxInsertionSubtable {
	const nClasses = reader.uint32();
	const classTableOffset = reader.offset32();
	const stateArrayOffset = reader.offset32();
	const entryTableOffset = reader.offset32();
	const insertionActionOffset = reader.offset32();

	const regionReader = stateRegions(
		reader,
		classTableOffset,
		stateArrayOffset,
		entryTableOffset,
		insertionActionOffset,
	);
	const classTable = parseClassTable(regionReader(classTableOffset));
	const stateArray = readStates<InsertionEntry>(
		regionReader(stateArrayOffset),
		regionReader(entryTableOffset),
		nClasses,
		8,
		(r) => ({
			newState: r.uint16(),
			flags: r.uint16(),
			currentInsertIndex: r.uint16(),
			markedInsertIndex: r.uint16(),
		}),
		{
			newState: 0,
			flags: 0,
			currentInsertIndex: 0xffff,
			markedInsertIndex: 0xffff,
		},
	);
	const insertionReader = regionReader(insertionActionOffset);
	const insertionGlyphs: GlyphId[] = [];
	while (insertionReader.hasRemaining(2))
		insertionGlyphs.push(insertionReader.uint16());

	return {
		type: MorxSubtableType.Insertion,
		coverage,
		subFeatureFlags,
		stateTable: {
			nClasses,
			classTable,
			stateArray,
		},
		insertionGlyphs,
	};
}

/**
 * Parse an AAT lookup table (formats 0, 2, 4, 6, 8, 10). The reader must
 * start at the lookup table itself and be bounded by its containing subtable:
 * format 0 runs to the end of the data and format 4 uses offsets relative to
 * the lookup table start.
 */
export function parseLookupTable(
	reader: Reader,
	width: 2 | 4 = 2,
	includeZero = false,
): LookupTable {
	const readValue = (data: Reader) =>
		width === 4 ? data.uint32() : data.uint16();
	const format = reader.uint16();
	const mapping = new Map<GlyphId, GlyphId>();

	switch (format) {
		case 0: {
			// Simple array: one value per glyph, bounded by the enclosing slice
			let glyph = 0;
			while (reader.hasRemaining(width)) {
				mapping.set(glyph, readValue(reader));
				glyph++;
			}
			break;
		}
		case 2: {
			// Segment single
			const _unitSize = reader.uint16();
			const nUnits = reader.uint16();
			reader.skip(6); // searchRange, entrySelector, rangeShift

			for (let i = 0; i < nUnits; i++) {
				const lastGlyph = reader.uint16();
				const firstGlyph = reader.uint16();
				const value = readValue(reader);
				if (firstGlyph === 0xffff) continue; // binary-search terminator

				for (let g = firstGlyph; g <= lastGlyph; g++) {
					mapping.set(g, value);
				}
			}
			break;
		}
		case 4: {
			// Segment array: per-glyph values at an offset from the lookup start
			const _unitSize = reader.uint16();
			const nUnits = reader.uint16();
			reader.skip(6);

			for (let i = 0; i < nUnits; i++) {
				const lastGlyph = reader.uint16();
				const firstGlyph = reader.uint16();
				const valueOffset = reader.uint16();
				if (firstGlyph === 0xffff) continue;

				const count = lastGlyph - firstGlyph + 1;
				if (count <= 0 || valueOffset >= reader.length) continue;
				const values = reader.slice(
					valueOffset,
					Math.min(count * width, reader.length - valueOffset),
				);
				for (let g = 0; g < count && values.hasRemaining(width); g++) {
					mapping.set(firstGlyph + g, readValue(values));
				}
			}
			break;
		}
		case 6: {
			// Single table
			const _unitSize = reader.uint16();
			const nUnits = reader.uint16();
			reader.skip(6);

			for (let i = 0; i < nUnits; i++) {
				const glyph = reader.uint16();
				const value = readValue(reader);
				if (glyph === 0xffff) continue;
				mapping.set(glyph, value);
			}
			break;
		}
		case 8: {
			// Trimmed array
			const firstGlyph = reader.uint16();
			const glyphCount = reader.uint16();

			for (let i = 0; i < glyphCount; i++) {
				const value = readValue(reader);
				if (includeZero || value !== 0) {
					mapping.set(firstGlyph + i, value);
				}
			}
			break;
		}
		case 10: {
			// Extended trimmed array with configurable unit size
			const unitSize = reader.uint16();
			const firstGlyph = reader.uint16();
			const glyphCount = reader.uint16();

			for (let i = 0; i < glyphCount && reader.hasRemaining(unitSize); i++) {
				const value =
					unitSize === 1
						? reader.uint8()
						: unitSize === 4
							? reader.uint32()
							: reader.uint16();
				mapping.set(firstGlyph + i, value);
			}
			break;
		}
	}

	return { format, mapping };
}

function parseClassTable(reader: Reader): ClassTable {
	const lookup = parseLookupTable(reader);
	const classArray: number[] = [];
	for (const [glyph, value] of lookup.mapping) {
		if (glyph <= 0xfffe) {
			classArray[glyph] = value;
		}
	}
	// Unmapped holes resolve to CLASS_OUT_OF_BOUNDS at lookup time.
	return { format: lookup.format, classArray };
}

/**
 * Apply non-contextual substitution
 */
export function applyNonContextual(
	subtable: MorxNonContextualSubtable,
	glyphId: GlyphId,
): GlyphId | null {
	const replacement = subtable.lookupTable.mapping.get(glyphId);
	// Apple specifies zero lookup values as explicit no-ops in morx tables.
	return replacement === undefined || replacement === 0 ? null : replacement;
}
