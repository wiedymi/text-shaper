import { type Reader, uint16At } from "../../font/binary/reader.ts";
import type { GlyphId, uint16 } from "../../types.ts";
import { type ClassDef, parseClassDefAt } from "./class-def.ts";
import { type Coverage, parseCoverageAt } from "./coverage.ts";
import { parseChainingFormat3, parseLookupRecords } from "./layout-common.ts";

import { lazyRows as chainingRows, LazyRows, rowTable } from "./lazy-rows.ts";
export { chainingRows };

/** Sequence lookup record - applies a lookup at a position */
export interface SequenceLookupRecord {
	sequenceIndex: uint16; // Position in input sequence
	lookupListIndex: uint16; // Lookup to apply
}

export type ChainingContextSubtable =
	| ChainingContextFormat1
	| ChainingContextFormat2
	| ChainingContextFormat3;

/** Format 1: Simple chaining context */
export interface ChainingContextFormat1 {
	format: 1;
	coverage: Coverage;
	[chainingRows]?: LazyRows<ChainRule[] | null>;
	chainRuleSets: (ChainRule[] | null)[];
}

export interface ChainRule {
	backtrackSequence: GlyphId[];
	inputSequence: GlyphId[]; // Excludes first glyph
	lookaheadSequence: GlyphId[];
	lookupRecords: SequenceLookupRecord[];
}

/** Format 2: Class-based chaining context */
export interface ChainingContextFormat2 {
	format: 2;
	coverage: Coverage;
	backtrackClassDef: ClassDef;
	inputClassDef: ClassDef;
	lookaheadClassDef: ClassDef;
	[chainingRows]?: LazyRows<ChainClassRule[] | null, number | null>;
	chainClassRuleSets: (ChainClassRule[] | null)[];
}

export interface ChainClassRule {
	backtrackClasses: uint16[];
	inputClasses: uint16[]; // Excludes first class
	lookaheadClasses: uint16[];
	lookupRecords: SequenceLookupRecord[];
}

/** Format 3: Coverage-based chaining context */
export interface ChainingContextFormat3 {
	format: 3;
	backtrackCoverages: Coverage[];
	inputCoverages: Coverage[];
	lookaheadCoverages: Coverage[];
	lookupRecords: SequenceLookupRecord[];
}

// Reject a class rule set only if every rule needs a different preceding
// class. Low-bit collisions are harmless because a hit uses the full matcher.
function backtrackMask(reader: Reader, start: number, count: number) {
	// Zero backtrack length allows any context. For malformed lengths, let
	// the ordinary decoder report the error at the original read position.
	let mask = 0;
	for (let i = 0; i < count; i++) {
		let p = start + reader[uint16At](start + 2 + i * 2);
		if (p + 2 > reader.length) return -1;
		const back = reader[uint16At](p);
		if (!back || p + 2 * back + 4 > reader.length) return -1;
		mask |= 1 << reader[uint16At](p + 2);
		p += 2 + 2 * back;
		const input = reader[uint16At](p);
		if (!input || p + 2 * input + 2 > reader.length) return -1;
		// The input count includes the first glyph, which has no encoded class.
		p += 2 * input;
		p += 2 + reader[uint16At](p) * 2;
		if (p + 2 > reader.length) return -1;
		const records = reader[uint16At](p);
		if (p + 2 + 4 * records > reader.length) return -1;
	}
	return mask;
}

// GSUB and GPOS use the same chaining rules. Each offset is relative to its
// own rule set. Only decode the sets selected by the first glyph or class.
function ruleSets<T>(
	reader: Reader,
	makeRule: (
		backtrack: number[],
		input: number[],
		lookahead: number[],
		records: SequenceLookupRecord[],
	) => T,
) {
	const offsets = reader.uint16Array(reader.uint16());
	for (let i = 0; i < offsets.length; i++) {
		const offset = offsets[i]!;
		if (!offset) continue;
		reader.seek(offset);
		reader.ensureRemaining(reader.uint16() * 2);
	}
	// Keep one mask per visited set. Small sets cost less to decode directly.
	let masks: number[] | undefined;
	return new LazyRows<T[] | null, number | null>(
		new Array(offsets.length),
		(index, preceding) => {
			const start = offsets[index];
			if (!start) return null;
			reader.seek(start);
			const count = reader.uint16();
			if (preceding !== undefined && count > 8) {
				masks ??= [];
				masks[index] ??= backtrackMask(reader, start, count);
				const mask = masks[index];
				if (mask !== -1 && (preceding === null || !(mask & (1 << preceding))))
					return;
			}
			const ruleOffsets = reader.uint16Array(count);
			const rules = new Array<T>(ruleOffsets.length);
			for (let i = 0; i < ruleOffsets.length; i++) {
				reader.seek(start + ruleOffsets[i]!);
				const backtrack = reader.uint16List(reader.uint16());
				const input = reader.uint16List(reader.uint16() - 1);
				const lookahead = reader.uint16List(reader.uint16());
				const records = parseLookupRecords(reader, reader.uint16());
				rules[i] = makeRule(backtrack, input, lookahead, records);
			}
			return rules;
		},
		null,
	);
}
const glyphTable = rowTable("chainRuleSets");
const classTable = rowTable("chainClassRuleSets");

function parseGlyphRules(reader: Reader): ChainingContextFormat1 {
	const coverage = parseCoverageAt(reader, reader.offset16());
	const sets = ruleSets(
		reader,
		(backtrackSequence, inputSequence, lookaheadSequence, lookupRecords) => ({
			backtrackSequence,
			inputSequence,
			lookaheadSequence,
			lookupRecords,
		}),
	);
	return glyphTable(
		{
			format: 1 as const,
			coverage,
		},
		sets,
	);
}

function parseClassRules(reader: Reader): ChainingContextFormat2 {
	const coverage = parseCoverageAt(reader, reader.offset16());
	const backtrackClassDef = parseClassDefAt(reader, reader.offset16());
	const inputClassDef = parseClassDefAt(reader, reader.offset16());
	const lookaheadClassDef = parseClassDefAt(reader, reader.offset16());
	const sets = ruleSets(
		reader,
		(backtrackClasses, inputClasses, lookaheadClasses, lookupRecords) => ({
			backtrackClasses,
			inputClasses,
			lookaheadClasses,
			lookupRecords,
		}),
	);
	return classTable(
		{
			format: 2 as const,
			coverage,
			backtrackClassDef,
			inputClassDef,
			lookaheadClassDef,
		},
		sets,
	);
}

export function parseChainingContext(
	reader: Reader,
	subtableOffsets: number[],
): ChainingContextSubtable[] {
	const subtables: ChainingContextSubtable[] = [];

	// Format 3 subtables can point at the same coverage in the lookup.
	let shared: Map<number, Coverage> | undefined;
	for (let i = 0; i < subtableOffsets.length; i++) {
		const offset = subtableOffsets[i]!;
		const r = reader.sliceFrom(offset);
		const format = r.uint16();

		switch (format) {
			case 1:
				subtables.push(parseGlyphRules(r));
				break;
			case 2:
				subtables.push(parseClassRules(r));
				break;
			case 3:
				shared ??= new Map();
				subtables.push(parseChainingFormat3(r, offset, shared));
				break;
		}
	}

	return subtables;
}
