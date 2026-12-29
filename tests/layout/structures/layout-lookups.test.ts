import { expect, test } from "bun:test";
import { Reader } from "../../../src/font/binary/reader.ts";
import { parseGsub } from "../../../src/font/tables/gsub.ts";
import { parseGpos } from "../../../src/font/tables/gpos.ts";
import { layoutLookups } from "../../../src/layout/structures/layout-common.ts";

function layout(types: number[]): Reader {
	const words = [1, 0, 10, 10, 12, 0, types.length];
	for (let i = 0; i < types.length; i++)
		words.push(2 + types.length * 2 + i * 20);
	for (const type of types) words.push(type, 0, 1, 8, 1, 6, 0, 1, 1, 7);
	const data = new DataView(new ArrayBuffer(words.length * 2));
	words.forEach((value, index) => data.setUint16(index * 2, value));
	return new Reader(data);
}

test("a frozen substitution table can expose and edit its lookup list", () => {
	const table = Object.freeze(parseGsub(layout([1, 1])));
	const first = layoutLookups(table).get(0)!;
	const all = table.lookups;
	expect(all[0]).toBe(first);
	expect(table.lookups).toBe(all);
	all.shift();
	expect(layoutLookups(table).length).toBe(1);
	expect(layoutLookups(table).get(0)).toBe(all[0]);
});

test("a frozen positioning lookup can decode its subtables once", () => {
	const table = parseGpos(layout([1]));
	const lookup = Object.freeze(table.lookups[0]!);
	const subtables = lookup.subtables;
	expect(subtables.length).toBe(1);
	expect(lookup.subtables).toBe(subtables);
});

test("omitted lookups keep file indices until callers replace the public list", () => {
	const table = parseGsub(layout([0xffff, 1]));
	const indexed = layoutLookups(table);
	const last = indexed.get(1);
	expect(indexed.get(0)).toBeNull();
	expect(indexed.get(2)).toBeUndefined();
	expect(table.lookups).toEqual([last!]);
	expect(layoutLookups(table).get(1)).toBe(last);
	table.lookups = [last!];
	expect(layoutLookups(table).get(0)).toBe(last);
	expect(layoutLookups(table).get(1)).toBeUndefined();
});

test("a copy of a decoded table can override the lookup array independently", () => {
	const table = parseGsub(layout([1]));
	const [first] = table.lookups;
	const copy = { ...table, lookups: [] };
	expect(layoutLookups(copy).length).toBe(0);
	expect(layoutLookups(table).get(0)).toBe(first);
});

for (const [name, parse] of [
	["GSUB", parseGsub],
	["GPOS", parseGpos],
] as const) {
	test(`${name} keeps omitted script and feature lists empty`, () => {
		const data = new DataView(new ArrayBuffer(12));
		data.setUint16(0, 1);
		for (const [scripts, features] of [
			[0, 0],
			[10, 0],
			[0, 10],
		] as const) {
			data.setUint16(4, scripts);
			data.setUint16(6, features);
			const table = parse(new Reader(data));
			expect(table.scriptList.scripts).toEqual([]);
			expect(table.featureList.features).toEqual([]);
		}
	});

	test(`${name} treats a zero lookup list offset as an empty list`, () => {
		// A default script, no features and no lookup directory.
		const words = [
			1, 0, 10, 28, 0, 1, 0x4446, 0x4c54, 8, 4, 0, 0, 0xffff, 0, 0,
		];
		const data = new DataView(new ArrayBuffer(words.length * 2));
		words.forEach((value, i) => data.setUint16(i * 2, value));
		const table = parse(new Reader(data));
		expect(table.scriptList.scripts).toHaveLength(1);
		expect(table.featureList.features).toEqual([]);
		expect(table.lookups).toEqual([]);
		expect(table.lookups).toBe(table.lookups);

		data.setUint16(8, data.byteLength - 1);
		expect(() => parse(new Reader(data))).toThrow();
	});
}
