import type {
	ChainingContextSubtable as ChainingContextSubstSubtable,
	SequenceLookupRecord,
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
import type { GlyphId, uint16 } from "../../types.ts";
import type { Reader } from "../binary/reader.ts";
import type { GsubLookup } from "./gsub.ts";

export {
	type ChainClassRule,
	type ChainingContextFormat1,
	type ChainingContextFormat2,
	type ChainingContextFormat3,
	type ChainingContextSubtable as ChainingContextSubstSubtable,
	type ChainRule,
	parseChainingContext as parseChainingContextSubst,
	type SequenceLookupRecord,
} from "../../layout/structures/chaining.ts";

/** Context substitution lookup (Type 5) */
export interface ContextSubstLookup extends GsubLookup {
	type: 5;
	subtables: ContextSubstSubtable[];
}

export type ContextSubstSubtable =
	| ContextSubstFormat1
	| ContextSubstFormat2
	| ContextSubstFormat3;

/** Format 1: Simple glyph contexts */
export interface ContextSubstFormat1 {
	format: 1;
	coverage: Coverage;
	ruleSets: (ContextRule[] | null)[];
}

export interface ContextRule {
	glyphCount: uint16;
	inputSequence: GlyphId[]; // Excludes first glyph (in coverage)
	lookupRecords: SequenceLookupRecord[];
}

/** Format 2: Class-based contexts */
export interface ContextSubstFormat2 {
	format: 2;
	coverage: Coverage;
	classDef: ClassDef;
	classRuleSets: (ClassRule[] | null)[];
}

export interface ClassRule {
	glyphCount: uint16;
	inputClasses: uint16[]; // Excludes first class
	lookupRecords: SequenceLookupRecord[];
}

/** Format 3: Coverage-based contexts */
export interface ContextSubstFormat3 {
	format: 3;
	coverages: Coverage[];
	lookupRecords: SequenceLookupRecord[];
}

/** Chaining context substitution lookup (Type 6) */
export interface ChainingContextSubstLookup extends GsubLookup {
	type: 6;
	subtables: ChainingContextSubstSubtable[];
}

export function parseContextSubst(
	reader: Reader,
	subtableOffsets: number[],
): ContextSubstSubtable[] {
	const subtables: ContextSubstSubtable[] = [];

	for (let i = 0; i < subtableOffsets.length; i++) {
		const offset = subtableOffsets[i]!;
		const r = reader.sliceFrom(offset);
		const format = r.uint16();

		switch (format) {
			case 1:
				subtables.push(parseContextFormat1(r));
				break;
			case 2:
				subtables.push(parseContextFormat2(r));
				break;
			case 3:
				subtables.push(parseContextFormat3(r));
				break;
		}
	}

	return subtables;
}

function parseContextFormat1(reader: Reader): ContextSubstFormat1 {
	const coverageOffset = reader.offset16();
	const ruleSetCount = reader.uint16();
	const ruleSetOffsets = reader.uint16Array(ruleSetCount);

	const coverage = parseCoverageAt(reader, coverageOffset);
	const ruleSets: (ContextRule[] | null)[] = [];

	for (let i = 0; i < ruleSetOffsets.length; i++) {
		const ruleSetOffset = ruleSetOffsets[i]!;
		if (ruleSetOffset === 0) {
			ruleSets.push(null);
			continue;
		}

		const rsReader = reader.sliceFrom(ruleSetOffset);
		const ruleCount = rsReader.uint16();
		const ruleOffsets = rsReader.uint16Array(ruleCount);

		const rules: ContextRule[] = [];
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

function parseContextFormat2(reader: Reader): ContextSubstFormat2 {
	const coverageOffset = reader.offset16();
	const classDefOffset = reader.offset16();
	const classRuleSetCount = reader.uint16();
	const classRuleSetOffsets = reader.uint16Array(classRuleSetCount);

	const coverage = parseCoverageAt(reader, coverageOffset);
	const classDef = parseClassDefAt(reader, classDefOffset);
	const classRuleSets: (ClassRule[] | null)[] = [];

	for (let i = 0; i < classRuleSetOffsets.length; i++) {
		const crsOffset = classRuleSetOffsets[i]!;
		if (crsOffset === 0) {
			classRuleSets.push(null);
			continue;
		}

		const crsReader = reader.sliceFrom(crsOffset);
		const ruleCount = crsReader.uint16();
		const ruleOffsets = crsReader.uint16Array(ruleCount);

		const rules: ClassRule[] = [];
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

function parseContextFormat3(reader: Reader): ContextSubstFormat3 {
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
