import {
	type Coverage,
	parseCoverageAt,
} from "../../layout/structures/coverage.ts";
import {
	type FeatureList,
	parseLayoutTable,
	readUint16List,
	type ScriptList,
} from "../../layout/structures/layout-common.ts";
import {
	createLookup,
	lastInput,
	readLookup,
	SubtableFormats,
} from "../../layout/structures/lookup.ts";
import type { SetDigest } from "../../layout/structures/set-digest.ts";
import type { GlyphId, uint16 } from "../../types.ts";
import type { Reader } from "../binary/reader.ts";
import {
	type ChainingContextSubstSubtable,
	type ContextSubstSubtable,
	parseChainingContextSubst,
	parseContextSubst,
} from "./gsub-contextual.ts";

/** GSUB lookup types */
export enum GsubLookupType {
	Single = 1,
	Multiple = 2,
	Alternate = 3,
	Ligature = 4,
	Context = 5,
	ChainingContext = 6,
	Extension = 7,
	ReverseChainingSingle = 8,
}

/** Base interface for all GSUB lookups */
export interface GsubLookup {
	type: GsubLookupType;
	flag: uint16;
	markFilteringSet?: uint16;
	/** Bloom filter for fast O(1) glyph rejection */
	digest: SetDigest;
}

/** Single substitution lookup (Type 1) */
export interface SingleSubstLookup extends GsubLookup {
	type: GsubLookupType.Single;
	subtables: SingleSubstSubtable[];
}

export interface SingleSubstSubtable {
	format: 1 | 2;
	coverage: Coverage;
	deltaGlyphId?: number;
	substituteGlyphIds?: GlyphId[];
}

/** Multiple substitution lookup (Type 2) */
export interface MultipleSubstLookup extends GsubLookup {
	type: GsubLookupType.Multiple;
	subtables: MultipleSubstSubtable[];
}

export interface MultipleSubstSubtable {
	coverage: Coverage;
	sequences: GlyphId[][];
}

/** Alternate substitution lookup (Type 3) */
export interface AlternateSubstLookup extends GsubLookup {
	type: GsubLookupType.Alternate;
	subtables: AlternateSubstSubtable[];
}

export interface AlternateSubstSubtable {
	coverage: Coverage;
	alternateSets: GlyphId[][];
}

/** Ligature substitution lookup (Type 4) */
export interface LigatureSubstLookup extends GsubLookup {
	type: GsubLookupType.Ligature;
	subtables: LigatureSubstSubtable[];
}

export interface LigatureSubstSubtable {
	coverage: Coverage;
	ligatureSets: LigatureSet[];
}

export interface LigatureSet {
	ligatures: Ligature[];
}

export interface Ligature {
	ligatureGlyph: GlyphId;
	componentGlyphIds: GlyphId[];
}

/** Context substitution lookup (Type 5) */
export interface ContextSubstLookup extends GsubLookup {
	[lastInput]?: SetDigest;
	type: GsubLookupType.Context;
	subtables: ContextSubstSubtable[];
}

/** Chaining context substitution lookup (Type 6) */
export interface ChainingContextSubstLookup extends GsubLookup {
	type: GsubLookupType.ChainingContext;
	subtables: ChainingContextSubstSubtable[];
}

/** Reverse chaining single substitution lookup (Type 8) */
export interface ReverseChainingSingleSubstLookup extends GsubLookup {
	type: GsubLookupType.ReverseChainingSingle;
	subtables: ReverseChainingSingleSubstSubtable[];
}

export interface ReverseChainingSingleSubstSubtable {
	coverage: Coverage;
	backtrackCoverages: Coverage[];
	lookaheadCoverages: Coverage[];
	substituteGlyphIds: GlyphId[];
}

/** Union of all GSUB lookup types */
export type AnyGsubLookup =
	| SingleSubstLookup
	| MultipleSubstLookup
	| AlternateSubstLookup
	| LigatureSubstLookup
	| ContextSubstLookup
	| ChainingContextSubstLookup
	| ReverseChainingSingleSubstLookup;

/** GSUB table */
export interface GsubTable {
	version: { major: number; minor: number };
	scriptList: ScriptList;
	featureList: FeatureList;
	lookups: AnyGsubLookup[];
}

// Re-export for use in shaper
export type { SequenceLookupRecord } from "./gsub-contextual.ts";

export function parseGsub(reader: Reader): GsubTable {
	return parseLayoutTable(reader, parseGsubLookup);
}

function parseGsubLookup(reader: Reader): AnyGsubLookup | null {
	const header = readLookup(reader, GsubLookupType.Extension);
	if (!header) return null;
	const type = header.lookupType;
	switch (type) {
		case GsubLookupType.Single:
			return createLookup(
				reader,
				header,
				type,
				parseSingleSubst,
				SubtableFormats.OneOrTwo,
			);
		case GsubLookupType.Multiple:
			return createLookup(reader, header, type, parseMultipleSubst);
		case GsubLookupType.Alternate:
			return createLookup(reader, header, type, parseAlternateSubst);
		case GsubLookupType.Ligature:
			return createLookup(reader, header, type, parseLigatureSubst);
		case GsubLookupType.Context:
			return createLookup(
				reader,
				header,
				type,
				parseContextSubst,
				SubtableFormats.Context,
			);
		case GsubLookupType.ChainingContext:
			return createLookup(
				reader,
				header,
				type,
				parseChainingContextSubst,
				SubtableFormats.Chaining,
			);
		case GsubLookupType.ReverseChainingSingle:
			return createLookup(
				reader,
				header,
				type,
				parseReverseChainingSingleSubst,
			);
		default:
			return null;
	}
}

function parseSingleSubst(
	reader: Reader,
	subtableOffsets: number[],
): SingleSubstSubtable[] {
	const subtables: SingleSubstSubtable[] = [];

	for (let i = 0; i < subtableOffsets.length; i++) {
		const offset = subtableOffsets[i]!;
		const r = reader.sliceFrom(offset);
		const format = r.uint16();

		if (format === 1) {
			const coverageOffset = r.offset16();
			const deltaGlyphId = r.int16();
			const coverage = parseCoverageAt(r, coverageOffset);
			subtables.push({ format: 1, coverage, deltaGlyphId });
		} else if (format === 2) {
			const coverageOffset = r.offset16();
			const glyphCount = r.uint16();
			const substituteGlyphIds = readUint16List(r, glyphCount);
			const coverage = parseCoverageAt(r, coverageOffset);
			subtables.push({ format: 2, coverage, substituteGlyphIds });
		}
	}

	return subtables;
}

function parseMultipleSubst(
	reader: Reader,
	subtableOffsets: number[],
): MultipleSubstSubtable[] {
	const subtables: MultipleSubstSubtable[] = [];

	for (let i = 0; i < subtableOffsets.length; i++) {
		const offset = subtableOffsets[i]!;
		const r = reader.sliceFrom(offset);
		const format = r.uint16();

		if (format === 1) {
			const coverageOffset = r.offset16();
			const sequenceCount = r.uint16();
			const sequenceOffsets = r.uint16Array(sequenceCount);

			const coverage = parseCoverageAt(r, coverageOffset);
			const sequences: GlyphId[][] = [];

			for (let j = 0; j < sequenceOffsets.length; j++) {
				const seqOffset = sequenceOffsets[j]!;
				const seqReader = r.sliceFrom(seqOffset);
				const glyphCount = seqReader.uint16();
				const seq = readUint16List(seqReader, glyphCount);
				sequences.push(seq);
			}

			subtables.push({ coverage, sequences });
		}
	}

	return subtables;
}

function parseAlternateSubst(
	reader: Reader,
	subtableOffsets: number[],
): AlternateSubstSubtable[] {
	const subtables: AlternateSubstSubtable[] = [];

	for (let i = 0; i < subtableOffsets.length; i++) {
		const offset = subtableOffsets[i]!;
		const r = reader.sliceFrom(offset);
		const format = r.uint16();

		if (format === 1) {
			const coverageOffset = r.offset16();
			const alternateSetCount = r.uint16();
			const alternateSetOffsets = r.uint16Array(alternateSetCount);

			const coverage = parseCoverageAt(r, coverageOffset);
			const alternateSets: GlyphId[][] = [];

			for (let j = 0; j < alternateSetOffsets.length; j++) {
				const altOffset = alternateSetOffsets[j]!;
				const altReader = r.sliceFrom(altOffset);
				const glyphCount = altReader.uint16();
				const alts = readUint16List(altReader, glyphCount);
				alternateSets.push(alts);
			}

			subtables.push({ coverage, alternateSets });
		}
	}

	return subtables;
}

function parseLigatureSubst(
	reader: Reader,
	subtableOffsets: number[],
): LigatureSubstSubtable[] {
	const subtables: LigatureSubstSubtable[] = [];

	for (let i = 0; i < subtableOffsets.length; i++) {
		const offset = subtableOffsets[i]!;
		const r = reader.sliceFrom(offset);
		const format = r.uint16();

		if (format === 1) {
			const coverageOffset = r.offset16();
			const ligatureSetCount = r.uint16();
			const ligatureSetOffsets = r.uint16Array(ligatureSetCount);

			const coverage = parseCoverageAt(r, coverageOffset);
			const ligatureSets: LigatureSet[] = [];

			for (let j = 0; j < ligatureSetOffsets.length; j++) {
				const setOffset = ligatureSetOffsets[j]!;
				const setReader = r.sliceFrom(setOffset);
				const ligatureCount = setReader.uint16();
				const ligatureOffsets = setReader.uint16Array(ligatureCount);

				const ligatures: Ligature[] = [];
				for (let k = 0; k < ligatureOffsets.length; k++) {
					const ligOffset = ligatureOffsets[k]!;
					const ligReader = setReader.sliceFrom(ligOffset);
					const ligatureGlyph = ligReader.uint16();
					const componentCount = ligReader.uint16();
					const componentGlyphIds = readUint16List(
						ligReader,
						componentCount - 1,
					);
					ligatures.push({ ligatureGlyph, componentGlyphIds });
				}

				ligatureSets.push({ ligatures });
			}

			subtables.push({ coverage, ligatureSets });
		}
	}

	return subtables;
}

function parseReverseChainingSingleSubst(
	reader: Reader,
	subtableOffsets: number[],
): ReverseChainingSingleSubstSubtable[] {
	const subtables: ReverseChainingSingleSubstSubtable[] = [];

	for (let i = 0; i < subtableOffsets.length; i++) {
		const offset = subtableOffsets[i]!;
		const r = reader.sliceFrom(offset);
		const format = r.uint16();

		if (format === 1) {
			const coverageOffset = r.offset16();

			const backtrackCount = r.uint16();
			const backtrackCoverageOffsets = r.uint16Array(backtrackCount);

			const lookaheadCount = r.uint16();
			const lookaheadCoverageOffsets = r.uint16Array(lookaheadCount);

			const glyphCount = r.uint16();
			const substituteGlyphIds = readUint16List(r, glyphCount);

			const coverage = parseCoverageAt(r, coverageOffset);

			const backtrackCoverages: Coverage[] = [];
			for (let j = 0; j < backtrackCoverageOffsets.length; j++) {
				const covOffset = backtrackCoverageOffsets[j]!;
				backtrackCoverages.push(parseCoverageAt(r, covOffset));
			}

			const lookaheadCoverages: Coverage[] = [];
			for (let j = 0; j < lookaheadCoverageOffsets.length; j++) {
				const covOffset = lookaheadCoverageOffsets[j]!;
				lookaheadCoverages.push(parseCoverageAt(r, covOffset));
			}

			subtables.push({
				coverage,
				backtrackCoverages,
				lookaheadCoverages,
				substituteGlyphIds,
			});
		}
	}

	return subtables;
}

// Utility functions for applying lookups

export function applySingleSubst(
	lookup: SingleSubstLookup,
	glyphId: GlyphId,
): GlyphId | null {
	for (let i = 0; i < lookup.subtables.length; i++) {
		const subtable = lookup.subtables[i]!;
		const coverageIndex = subtable.coverage.get(glyphId);
		if (coverageIndex === null) continue;

		if (subtable.format === 1 && subtable.deltaGlyphId !== undefined) {
			return (glyphId + subtable.deltaGlyphId) & 0xffff;
		}

		if (subtable.format === 2 && subtable.substituteGlyphIds) {
			return subtable.substituteGlyphIds[coverageIndex] ?? null;
		}
	}

	return null;
}

export function applyLigatureSubst(
	lookup: LigatureSubstLookup,
	glyphIds: GlyphId[],
	startIndex: number,
): { ligatureGlyph: GlyphId; consumed: number } | null {
	const firstGlyph = glyphIds[startIndex];
	if (firstGlyph === undefined) return null;

	for (let i = 0; i < lookup.subtables.length; i++) {
		const subtable = lookup.subtables[i]!;
		const coverageIndex = subtable.coverage.get(firstGlyph);
		if (coverageIndex === null) continue;

		const ligatureSet = subtable.ligatureSets[coverageIndex];
		if (!ligatureSet) continue;

		for (let j = 0; j < ligatureSet.ligatures.length; j++) {
			const ligature = ligatureSet.ligatures[j]!;
			const componentCount = ligature.componentGlyphIds.length;

			if (startIndex + 1 + componentCount > glyphIds.length) continue;

			let matches = true;
			for (let k = 0; k < componentCount; k++) {
				if (glyphIds[startIndex + 1 + k] !== ligature.componentGlyphIds[k]) {
					matches = false;
					break;
				}
			}

			if (matches) {
				return {
					ligatureGlyph: ligature.ligatureGlyph,
					consumed: 1 + componentCount,
				};
			}
		}
	}

	return null;
}

/**
 * Apply ligature substitution using a Uint16Array directly (avoids Array.from allocation).
 * glyphIds is a pre-allocated typed array, matchLen is the valid length to consider.
 */
export function applyLigatureSubstDirect(
	lookup: LigatureSubstLookup,
	glyphIds: Uint16Array,
	matchLen: number,
	startIndex: number,
): { ligatureGlyph: GlyphId; consumed: number } | null {
	const firstGlyph = glyphIds[startIndex];
	if (firstGlyph === undefined) return null;

	for (let i = 0; i < lookup.subtables.length; i++) {
		const subtable = lookup.subtables[i]!;
		const coverageIndex = subtable.coverage.get(firstGlyph);
		if (coverageIndex === null) continue;

		const ligatureSet = subtable.ligatureSets[coverageIndex];
		if (!ligatureSet) continue;

		for (let j = 0; j < ligatureSet.ligatures.length; j++) {
			const ligature = ligatureSet.ligatures[j]!;
			const componentCount = ligature.componentGlyphIds.length;

			if (startIndex + 1 + componentCount > matchLen) continue;

			let matches = true;
			for (let k = 0; k < componentCount; k++) {
				if (glyphIds[startIndex + 1 + k] !== ligature.componentGlyphIds[k]) {
					matches = false;
					break;
				}
			}

			if (matches) {
				return {
					ligatureGlyph: ligature.ligatureGlyph,
					consumed: 1 + componentCount,
				};
			}
		}
	}

	return null;
}

// Export internal functions for testing
export const __testing = {
	parseGsubLookup,
};
