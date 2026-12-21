import type {
	ChainingContextSubtable as ChainingContextPosSubtable,
	SequenceLookupRecord as PosLookupRecord,
} from "../../layout/structures/chaining.ts";
import {
	type ClassDef,
	parseClassDefAt,
} from "../../layout/structures/class-def.ts";
import {
	type Coverage,
	parseCoverageAt,
} from "../../layout/structures/coverage.ts";
import { parseLookupRecords } from "../../layout/structures/layout-common.ts";
import type { lastInput } from "../../layout/structures/lookup.ts";
import type { SetDigest } from "../../layout/structures/set-digest.ts";
import type { GlyphId, uint16 } from "../../types.ts";
import type { Reader } from "../binary/reader.ts";
import type { GposLookup } from "./gpos.ts";

export {
	type ChainClassRule as PosChainClassRule,
	type ChainingContextFormat1 as ChainingContextPosFormat1,
	type ChainingContextFormat2 as ChainingContextPosFormat2,
	type ChainingContextFormat3 as ChainingContextPosFormat3,
	type ChainingContextSubtable as ChainingContextPosSubtable,
	type ChainRule as PosChainRule,
	parseChainingContext as parseChainingContextPos,
	type SequenceLookupRecord as PosLookupRecord,
} from "../../layout/structures/chaining.ts";

/** Context positioning lookup (Type 7) */
export interface ContextPosLookup extends GposLookup {
	[lastInput]?: SetDigest;
	type: 7;
	subtables: ContextPosSubtable[];
}

export type ContextPosSubtable =
	| ContextPosFormat1
	| ContextPosFormat2
	| ContextPosFormat3;

/** Format 1: Simple glyph contexts */
export interface ContextPosFormat1 {
	format: 1;
	coverage: Coverage;
	ruleSets: (PosContextRule[] | null)[];
}

export interface PosContextRule {
	glyphCount: uint16;
	inputSequence: GlyphId[]; // Excludes first glyph (in coverage)
	lookupRecords: PosLookupRecord[];
}

/** Format 2: Class-based contexts */
export interface ContextPosFormat2 {
	format: 2;
	coverage: Coverage;
	classDef: ClassDef;
	classRuleSets: (PosClassRule[] | null)[];
}

export interface PosClassRule {
	glyphCount: uint16;
	inputClasses: uint16[]; // Excludes first class
	lookupRecords: PosLookupRecord[];
}

/** Format 3: Coverage-based contexts */
export interface ContextPosFormat3 {
	format: 3;
	coverages: Coverage[];
	lookupRecords: PosLookupRecord[];
}

/** Chaining context positioning lookup (Type 8) */
export interface ChainingContextPosLookup extends GposLookup {
	type: 8;
	subtables: ChainingContextPosSubtable[];
}

export function parseContextPos(
	reader: Reader,
	subtableOffsets: number[],
): ContextPosSubtable[] {
	const subtables: ContextPosSubtable[] = [];

	for (let i = 0; i < subtableOffsets.length; i++) {
		const offset = subtableOffsets[i]!;
		const r = reader.sliceFrom(offset);
		const format = r.uint16();

		switch (format) {
			case 1:
				subtables.push(parseContextPosFormat1(r));
				break;
			case 2:
				subtables.push(parseContextPosFormat2(r));
				break;
			case 3:
				subtables.push(parseContextPosFormat3(r));
				break;
		}
	}

	return subtables;
}

function parseContextPosFormat1(reader: Reader): ContextPosFormat1 {
	const coverageOffset = reader.offset16();
	const ruleSetCount = reader.uint16();
	const ruleSetOffsets = reader.uint16Array(ruleSetCount);

	const coverage = parseCoverageAt(reader, coverageOffset);
	const ruleSets: (PosContextRule[] | null)[] = [];

	for (let i = 0; i < ruleSetOffsets.length; i++) {
		const ruleSetOffset = ruleSetOffsets[i]!;
		if (ruleSetOffset === 0) {
			ruleSets.push(null);
			continue;
		}

		const rsReader = reader.sliceFrom(ruleSetOffset);
		const ruleCount = rsReader.uint16();
		const ruleOffsets = rsReader.uint16Array(ruleCount);

		const rules: PosContextRule[] = [];
		for (let j = 0; j < ruleOffsets.length; j++) {
			const ruleOffset = ruleOffsets[j]!;
			const ruleReader = rsReader.sliceFrom(ruleOffset);
			const glyphCount = ruleReader.uint16();
			const lookupCount = ruleReader.uint16();
			const inputSequence = ruleReader.uint16List(glyphCount - 1);
			const lookupRecords = parseLookupRecords(ruleReader, lookupCount);

			rules.push({ glyphCount, inputSequence, lookupRecords });
		}

		ruleSets.push(rules);
	}

	return { format: 1, coverage, ruleSets };
}

function parseContextPosFormat2(reader: Reader): ContextPosFormat2 {
	const coverageOffset = reader.offset16();
	const classDefOffset = reader.offset16();
	const classRuleSetCount = reader.uint16();
	const classRuleSetOffsets = reader.uint16Array(classRuleSetCount);

	const coverage = parseCoverageAt(reader, coverageOffset);
	const classDef = parseClassDefAt(reader, classDefOffset);
	const classRuleSets: (PosClassRule[] | null)[] = [];

	for (let i = 0; i < classRuleSetOffsets.length; i++) {
		const crsOffset = classRuleSetOffsets[i]!;
		if (crsOffset === 0) {
			classRuleSets.push(null);
			continue;
		}

		const crsReader = reader.sliceFrom(crsOffset);
		const ruleCount = crsReader.uint16();
		const ruleOffsets = crsReader.uint16Array(ruleCount);

		const rules: PosClassRule[] = [];
		for (let j = 0; j < ruleOffsets.length; j++) {
			const ruleOffset = ruleOffsets[j]!;
			const ruleReader = crsReader.sliceFrom(ruleOffset);
			const glyphCount = ruleReader.uint16();
			const lookupCount = ruleReader.uint16();
			const inputClasses = ruleReader.uint16List(glyphCount - 1);
			const lookupRecords = parseLookupRecords(ruleReader, lookupCount);

			rules.push({ glyphCount, inputClasses, lookupRecords });
		}

		classRuleSets.push(rules);
	}

	return { format: 2, coverage, classDef, classRuleSets };
}

function parseContextPosFormat3(reader: Reader): ContextPosFormat3 {
	const glyphCount = reader.uint16();
	const lookupCount = reader.uint16();
	const coverageOffsets = reader.uint16Array(glyphCount);

	const coverages: Coverage[] = [];
	for (let i = 0; i < coverageOffsets.length; i++) {
		const offset = coverageOffsets[i]!;
		coverages.push(parseCoverageAt(reader, offset));
	}

	const lookupRecords = parseLookupRecords(reader, lookupCount);

	return { format: 3, coverages, lookupRecords };
}
