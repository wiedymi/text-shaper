import type { Reader } from "../../font/binary/reader.ts";
import type { GlyphId, uint16 } from "../../types.ts";
import { type ClassDef, parseClassDefAt } from "./class-def.ts";
import { type Coverage, parseCoverageAt } from "./coverage.ts";
import { parseChainingFormat3, parseLookupRecords } from "./layout-common.ts";

export const chainingRows = Symbol("chainingRows");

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
	[chainingRows]?: RuleSets<ChainRule>;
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
	[chainingRows]?: RuleSets<ChainClassRule>;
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

// GSUB and GPOS use the same chaining rules. Each offset is relative to its
// own rule set. Only decode the sets selected by the first glyph or class.
class RuleSets<T> {
	readonly rows: (T[] | null)[];
	private readonly offsets: Uint16Array;
	constructor(
		private readonly reader: Reader,
		private readonly makeRule: (
			backtrack: number[],
			input: number[],
			lookahead: number[],
			records: SequenceLookupRecord[],
		) => T,
	) {
		this.offsets = reader.uint16Array(reader.uint16());
		this.rows = new Array(this.offsets.length);
		for (let i = 0; i < this.offsets.length; i++) {
			const offset = this.offsets[i]!;
			if (!offset) continue;
			reader.seek(offset);
			reader.ensureRemaining(reader.uint16() * 2);
		}
	}

	read(index: number) {
		const start = this.offsets[index];
		if (!start) return null;
		const reader = this.reader;
		reader.seek(start);
		const offsets = reader.uint16Array(reader.uint16());
		const rules = new Array<T>(offsets.length);
		for (let i = 0; i < offsets.length; i++) {
			reader.seek(start + offsets[i]!);
			const backtrack = reader.uint16List(reader.uint16());
			const input = reader.uint16List(reader.uint16() - 1);
			const lookahead = reader.uint16List(reader.uint16());
			const records = parseLookupRecords(reader, reader.uint16());
			rules[i] = this.makeRule(backtrack, input, lookahead, records);
		}
		this.rows[index] = rules;
		return rules;
	}

	all() {
		for (let i = 0; i < this.rows.length; i++) this.rows[i] ??= this.read(i);
		return this.rows;
	}
}

function expose(
	target: { [chainingRows]?: unknown },
	key: string,
	value: unknown[],
) {
	target[chainingRows] = undefined;
	Object.defineProperty(target, key, {
		value,
		writable: true,
		enumerable: true,
		configurable: true,
	});
}

function parseGlyphRules(reader: Reader): ChainingContextFormat1 {
	const coverage = parseCoverageAt(reader, reader.offset16());
	const sets = new RuleSets(
		reader,
		(backtrackSequence, inputSequence, lookaheadSequence, lookupRecords) => ({
			backtrackSequence,
			inputSequence,
			lookaheadSequence,
			lookupRecords,
		}),
	);
	return {
		format: 1,
		coverage,
		[chainingRows]: sets,
		get chainRuleSets() {
			const rows = sets.all();
			this.chainRuleSets = rows;
			return rows;
		},
		set chainRuleSets(value) {
			expose(this, "chainRuleSets", value);
		},
	};
}

function parseClassRules(reader: Reader): ChainingContextFormat2 {
	const coverage = parseCoverageAt(reader, reader.offset16());
	const backtrackClassDef = parseClassDefAt(reader, reader.offset16());
	const inputClassDef = parseClassDefAt(reader, reader.offset16());
	const lookaheadClassDef = parseClassDefAt(reader, reader.offset16());
	const sets = new RuleSets(
		reader,
		(backtrackClasses, inputClasses, lookaheadClasses, lookupRecords) => ({
			backtrackClasses,
			inputClasses,
			lookaheadClasses,
			lookupRecords,
		}),
	);
	return {
		format: 2,
		coverage,
		backtrackClassDef,
		inputClassDef,
		lookaheadClassDef,
		[chainingRows]: sets,
		get chainClassRuleSets() {
			const rows = sets.all();
			this.chainClassRuleSets = rows;
			return rows;
		},
		set chainClassRuleSets(value) {
			expose(this, "chainClassRuleSets", value);
		},
	};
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
