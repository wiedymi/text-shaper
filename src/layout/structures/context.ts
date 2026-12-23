import { type Reader, uint16At } from "../../font/binary/reader.ts";
import type { GlyphId, uint16 } from "../../types.ts";
import type { SequenceLookupRecord } from "./chaining.ts";
import { type ClassDef, parseClassDefAt } from "./class-def.ts";
import { type Coverage, parseCoverageAt } from "./coverage.ts";
import { parseContextFormat3, parseLookupRecords } from "./layout-common.ts";

export type ContextSubtable = ContextFormat1 | ContextFormat2 | ContextFormat3;

/** Format 1: Simple glyph contexts */
export interface ContextFormat1 {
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
export interface ContextFormat2 {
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
export interface ContextFormat3 {
	format: 3;
	coverages: Coverage[];
	lookupRecords: SequenceLookupRecord[];
}

// GSUB type 5 and GPOS type 7 use the same three context formats.
export function parseContext(
	reader: Reader,
	subtableOffsets: number[],
): ContextSubtable[] {
	const subtables: ContextSubtable[] = [];

	let shared: Map<number, Coverage> | undefined;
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
				shared ??= new Map();
				subtables.push(parseContextFormat3(r, offset, shared));
				break;
		}
	}

	return subtables;
}

// Set offsets start at the subtable. Rule offsets start at their own set.
// Read both directories in place so nested rules need no additional readers.
function readRuleSets<T>(
	reader: Reader,
	makeRule: (
		glyphCount: number,
		input: number[],
		lookupRecords: SequenceLookupRecord[],
	) => T,
) {
	const count = reader.uint16();
	reader.ensureRemaining(count * 2);
	const directory = reader.offset;
	const sets = new Array<T[] | null>(count);
	for (let i = 0; i < count; i++) {
		const start = reader[uint16At](directory + i * 2);
		if (!start) {
			sets[i] = null;
			continue;
		}
		reader.seek(start);
		const ruleCount = reader.uint16();
		reader.ensureRemaining(ruleCount * 2);
		const rules = new Array<T>(ruleCount);
		for (let j = 0; j < ruleCount; j++) {
			const offset = reader[uint16At](start + 2 + j * 2);
			reader.seek(start + offset);
			const glyphCount = reader.uint16();
			const lookupCount = reader.uint16();
			const input = reader.uint16List(glyphCount - 1);
			rules[j] = makeRule(
				glyphCount,
				input,
				parseLookupRecords(reader, lookupCount),
			);
		}
		sets[i] = rules;
	}
	return sets;
}

function parseContextFormat1(reader: Reader): ContextFormat1 {
	const coverage = parseCoverageAt(reader, reader.offset16());
	const ruleSets = readRuleSets(
		reader,
		(glyphCount, inputSequence, lookupRecords) => ({
			glyphCount,
			inputSequence,
			lookupRecords,
		}),
	);
	return { format: 1, coverage, ruleSets };
}

function parseContextFormat2(reader: Reader): ContextFormat2 {
	const coverage = parseCoverageAt(reader, reader.offset16());
	const classDef = parseClassDefAt(reader, reader.offset16());
	const classRuleSets = readRuleSets(
		reader,
		(glyphCount, inputClasses, lookupRecords) => ({
			glyphCount,
			inputClasses,
			lookupRecords,
		}),
	);
	return { format: 2, coverage, classDef, classRuleSets };
}
