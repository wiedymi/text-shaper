import { expect, test } from "bun:test";
import { Reader } from "../../../src/font/binary/reader.ts";
import { parseChainingContextPos } from "../../../src/font/tables/gpos-contextual.ts";
import { parseChainingContextSubst } from "../../../src/font/tables/gsub-contextual.ts";
import { chainingRows } from "../../../src/layout/structures/chaining.ts";

function words(data: number[], length = data.length * 2) {
	const bytes = new DataView(new ArrayBuffer(data.length * 2 + 1), 1);
	data.forEach((value, i) => bytes.setUint16(i * 2, value));
	return new Reader(bytes, 0, length);
}

for (const [name, parse] of [
	["GSUB", parseChainingContextSubst],
	["GPOS", parseChainingContextPos],
] as const) {
	test(`${name} glyph rules keep set-relative offsets, null sets and independent edits`, () => {
		// Sets 0 and 2 share bytes. The rule skips its first input glyph.
		const data = [
			1, 12, 3, 22, 0, 22, 1, 3, 5, 6, 7, 1, 4, 1, 8, 2, 9, 1, 10, 1, 1, 14,
		];
		const table = parse(words(data), [0])[0];
		if (table?.format !== 1) throw new Error("expected glyph rules");
		const sets = table[chainingRows]!;
		expect(sets.read(1)).toBeNull();
		expect(sets.read(3)).toBeNull();
		const row = sets.read(2)!;
		expect(sets.rows[0]).toBeUndefined();
		expect(row[0]).toEqual({
			backtrackSequence: [8],
			inputSequence: [9],
			lookaheadSequence: [10],
			lookupRecords: [{ sequenceIndex: 1, lookupListIndex: 14 }],
		});
		row[0]!.inputSequence[0] = 11;
		expect(table.chainRuleSets[2]).toBe(row);
		expect(table.chainRuleSets[1]).toBeNull();
		expect(table.chainRuleSets[0]![0]!.inputSequence).toEqual([9]);
		expect(table[chainingRows]).toBeUndefined();
		expect(table.chainRuleSets).toBe(table.chainRuleSets);
		// The second offset byte is outside the declared table.
		expect(() => parse(words(data, 25), [0])).toThrow();
	});

	test(`${name} class rule bodies stay within the table and replacements skip pending rows`, () => {
		// No class definitions, two sets. Only the second rule body is truncated.
		const data = [
			2, 16, 0, 0, 0, 2, 22, 34, 1, 1, 5, 1, 4, 0, 1, 0, 0, 1, 4, 0, 1, 0, 0,
		];
		const table = parse(words(data, data.length * 2 - 1), [0])[0];
		if (table?.format !== 2) throw new Error("expected class rules");
		const sets = table[chainingRows]!;
		const row = sets.read(0)!;
		expect(row[0]).toEqual({
			backtrackClasses: [],
			inputClasses: [],
			lookaheadClasses: [],
			lookupRecords: [],
		});
		expect(() => table.chainClassRuleSets).toThrow();
		expect(() => table.chainClassRuleSets).toThrow();
		expect(sets.rows[0]).toBe(row);
		expect(sets.rows[1]).toBeUndefined();
		table.chainClassRuleSets = [row, null];
		expect(table[chainingRows]).toBeUndefined();
		expect(table.chainClassRuleSets[0]).toBe(row);
	});
}

for (const freeze of [false, true]) {
	const state = freeze ? "frozen" : "sealed";
	test(`${state} glyph sets keep edits after partial decoding and copying`, () => {
		const table = parseChainingContextSubst(
			words([1, 10, 2, 18, 0, 1, 2, 5, 6, 1, 4, 0, 1, 0, 0]),
			[0],
		)[0];
		if (table?.format !== 1) throw new Error("expected glyph rules");
		const first = table[chainingRows]!.read(0)!;
		if (freeze) Object.freeze(table);
		else Object.seal(table);
		expect(table.chainRuleSets).toEqual([first, null]);
		expect(table.chainRuleSets[0]).toBe(first);
		const copy = { ...table, chainRuleSets: [] };
		expect(copy[chainingRows]).toBeUndefined();
		table.chainRuleSets[0] = null;
		expect(table.chainRuleSets[0]).toBeNull();
		expect(table[chainingRows]!.read(0)).toBeNull();
	});

	test(`${state} class sets handle replacement before decoding`, () => {
		const table = parseChainingContextPos(
			words([2, 14, 0, 0, 0, 1, 20, 1, 1, 5, 1, 4, 0, 1, 0, 0]),
			[0],
		)[0];
		if (table?.format !== 2) throw new Error("expected class rules");
		if (freeze) {
			Object.freeze(table);
			expect(() => { table.chainClassRuleSets = []; }).toThrow();
			expect(table.chainClassRuleSets[0]).toHaveLength(1);
		} else {
			Object.seal(table);
			const replacement = [null];
			table.chainClassRuleSets = replacement;
			expect(table.chainClassRuleSets).toBe(replacement);
			expect(table[chainingRows]!.read(0)).toBeNull();
		}
	});
}

function classRules(first: number[], last = first) {
	const data = [
		2, 14, 0, 0, 0, 1, 20, 1, 1, 5,
		9, ...new Array(8).fill(20), 20 + first.length * 2, ...first, ...last,
	];
	const table = parseChainingContextSubst(words(data), [0])[0];
	if (table?.format !== 2) throw new Error("expected class rules");
	return table;
}

test("rejected class sets stay available for later matches and public reads", () => {
	const table = classRules([1, 31, 1, 0, 1, 0, 6], [1, 0, 1, 0, 1, 0, 8]);
	const sets = table[chainingRows]!;
	expect(sets.read(0, null)).toBeUndefined();
	expect(sets.read(0, 1)).toBeUndefined();
	expect(sets.rows[0]).toBeUndefined();
	const row = sets.read(0, 31)!;
	expect(row[0]!.backtrackClasses).toEqual([31]);
	expect(row[8]!.lookupRecords[0]!.lookupListIndex).toBe(8);
	expect(table.chainClassRuleSets[0]).toBe(row);
	const pending = classRules([1, 65535, 1, 0, 0]);
	expect(pending[chainingRows]!.read(0, 0)).toBeUndefined();
	expect(pending.chainClassRuleSets[0]).toHaveLength(9);
});

test("unconditional rules, class zero and mask collisions cannot be skipped", () => {
	const rule = [1, 0, 1, 0, 0];
	expect(classRules(rule)[chainingRows]!.read(0, 0)).toHaveLength(9);
	expect(classRules(rule)[chainingRows]!.read(0, 32)).toHaveLength(9);
	const mixed = classRules(rule, [0, 1, 0, 0]);
	expect(mixed[chainingRows]!.read(0, null)).toHaveLength(9);
});

test("class filtering still rejects malformed sequences and records", () => {
	for (const broken of [
		[2, 3],
		[1, 3, 0, 0, 0],
		[1, 3, 2],
		[1, 3, 1, 1, 2],
		[1, 3, 1, 0, 1, 0],
	]) {
		const sets = classRules([1, 3, 1, 0, 0], broken)[chainingRows]!;
		expect(() => sets.read(0, 5)).toThrow();
		expect(sets.rows[0]).toBeUndefined();
	}
});
