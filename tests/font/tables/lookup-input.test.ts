import { expect, test } from "bun:test";
import { GlyphBuffer, type Font } from "../../../src/index.ts";
import { Reader, uint32At } from "../../../src/font/binary/reader.ts";
import {
	__testing as sub,
	applyLigatureSubst,
	applyLigatureSubstDirect,
	GsubLookupType,
} from "../../../src/font/tables/gsub.ts";
import {
	__testing as pos,
	GposLookupType,
} from "../../../src/font/tables/gpos.ts";
import { lastInput } from "../../../src/layout/structures/lookup.ts";
import { __testing as shaper } from "../../../src/shaper/shaper.ts";
import type { ShapePlan } from "../../../src/shaper/shape-plan.ts";

function words(values: number[], length = values.length * 2): Reader {
	const bytes = new ArrayBuffer(values.length * 2);
	const view = new DataView(bytes);
	values.forEach((word, i) => view.setUint16(i * 2, word));
	return new Reader(bytes, 0, length);
}

const font = { gdef: null } as Font;
function glyphs(second: number) {
	const buffer = new GlyphBuffer();
	buffer.initFromCodepoints([7, second], [0, 1], (cp) => cp);
	return buffer;
}

for (const extension of [false, true]) {
	const kind = extension ? "extension" : "direct";
	// Match [7, 8] and apply lookup 1 at the first input glyph.
	const context = (type: number, wrapper: number) =>
		words([
			...(extension ? [wrapper, 0, 1, 8, 1, type, 0, 8] : [type, 0, 1, 8]),
			3,
			2,
			1,
			14,
			20,
			0,
			1,
			1,
			1,
			7,
			1,
			1,
			8,
		]);
	test(kind + " GSUB format 3 uses the first input coverage", () => {
		const lookup = sub.parseGsubLookup(
			context(GsubLookupType.Context, GsubLookupType.Extension),
		)!;
		const nested = sub.parseGsubLookup(words([1, 0, 1, 8, 1, 6, 5, 1, 1, 7]))!;
		const plan = {
			gsubLookups: [{ index: 0, lookup }],
			gsubLookupMap: new Map([[1, { index: 1, lookup: nested }]]),
		} as ShapePlan;
		for (const second of [8, 9]) {
			const buffer = glyphs(second);
			shaper.applyGsub(font, buffer, plan);
			expect(buffer.infos[0]!.glyphId).toBe(second === 8 ? 12 : 7);
		}
	});
	test(kind + " GPOS format 3 uses the first input coverage", () => {
		const lookup = pos.parseGposLookup(
			context(GposLookupType.Context, GposLookupType.Extension),
		)!;
		const nested = pos.parseGposLookup(
			words([1, 0, 1, 8, 1, 8, 4, -25, 1, 1, 7]),
		)!;
		const plan = {
			gposLookupMap: new Map([[1, { index: 1, lookup: nested }]]),
		} as ShapePlan;
		for (const second of [8, 9]) {
			const buffer = glyphs(second);
			shaper.applyGposLookup(
				font,
				buffer,
				lookup,
				plan,
				new Map(),
				new Int32Array(2),
				false,
			);
			expect(buffer.positions[0]!.xAdvance).toBe(second === 8 ? -25 : 0);
		}
	});
}

test("coverage scans accept complete pairs and a single trailing glyph", () => {
	for (const ids of [[], [0], [31, 32], [0, 32, 65535], [0, 31, 32, 65535]]) {
		const values = [1, 0, 1, 8, 1, 6, 0, 1, ids.length, ...ids];
		const reader = words(values);
		const lookup = sub.parseGsubLookup(reader)!;
		expect(reader.offset).toBe(8);
		for (const id of ids) expect(lookup.digest.mayHave(id)).toBe(true);
		expect(lookup.digest.mayHave(17)).toBe(false);
		const short = words(values, values.length * 2 - 1);
		expect(() => sub.parseGsubLookup(short)).toThrow("Unexpected end of data");
		expect(short.offset).toBe(8);
	}
});

test("range scans validate the last index before falling back on a reversed range", () => {
	const values = [1, 0, 1, 8, 1, 6, 0, 2, 2, 2, 1, 0, 4, 7, 2];
	const reader = words(values, values.length * 2 - 1);
	expect(() => sub.parseGsubLookup(reader)).toThrow("need 12 bytes, have 11");
	expect(sub.parseGsubLookup(words(values))!.digest.mayHave(99)).toBe(true);
});

test("extension coverage is relative to the full 32-bit subtable offset", () => {
	const lookup = sub.parseGsubLookup(words([
		GsubLookupType.Extension, 0, 1, 8, 1, GsubLookupType.Single, 1, 0,
		...new Array(0x8000 - 4).fill(0),
		1, 6, 0, 1, 1, 65535,
	]))!;
	expect(lookup.digest.mayHave(65535)).toBe(true);
	expect(lookup.digest.mayHave(1)).toBe(false);
});

test("context lookups scan each shared final coverage once", () => {
	// The three rules start at 12, 22 and 32. Their final coverages
	// start at 48, 54 and 48, relative to the lookup.
	const reader = words([
		GsubLookupType.Context, 0, 3, 12, 22, 32,
		3, 2, 0, 30, 36,
		3, 2, 0, 20, 32,
		3, 2, 0, 10, 16,
		1, 1, 7, 1, 1, 8, 1, 1, 9,
	]);
	let scans = 0;
	const read = reader[uint32At].bind(reader);
	reader[uint32At] = (offset) => {
		if (offset === 48) scans++;
		return read(offset);
	};
	const lookup = sub.parseGsubLookup(reader)!;
	if (lookup.type !== GsubLookupType.Context)
		throw new Error("Expected a context lookup");
	expect(lookup[lastInput]?.mayHave(8)).toBe(true);
	expect(lookup[lastInput]?.mayHave(9)).toBe(true);
	expect(lookup[lastInput]?.mayHave(7)).toBe(false);
	expect(scans).toBe(1);
	expect(lookup.subtables).toHaveLength(3);
	expect(lookup[lastInput]?.mayHave(8)).toBe(true);
	lookup.subtables = [];
	expect(lookup[lastInput]).toBeUndefined();
	expect(lookup.subtables).toHaveLength(0);
});

test("first coverage scans skip adjacent and nonadjacent repeats", () => {
	// Each subtable offset is relative to the lookup. Each coverage offset
	// is relative to its own subtable, including when two rules share a list.
	const ids = [0, 0, 1, 2, 1, 0, 3];
	const starts = ids.map((_, i) => 6 + ids.length * 2 + i * 6);
	const base = 6 + ids.length * 8;
	const reader = words([
		GsubLookupType.Single, 0, ids.length, ...starts,
		...ids.flatMap((id, i) => [1, base + 6 * id - starts[i]!, i]),
		...Array.from({ length: 4 }, (_, id) => [1, 1, 7 + id]).flat(),
	]);
	const scans: number[] = [];
	const read = reader[uint32At].bind(reader);
	reader[uint32At] = (offset) => {
		if (offset >= base) scans.push(offset);
		return read(offset);
	};
	const lookup = sub.parseGsubLookup(reader)!;
	expect(scans).toEqual([base, base + 6, base + 12, base + 18]);
	for (const id of ids) expect(lookup.digest.mayHave(7 + id)).toBe(true);
	expect(lookup.subtables).toHaveLength(ids.length);
});

test("a single-input rule disables the final filter after a longer rule", () => {
	const lookup = pos.parseGposLookup(
		words([
			GposLookupType.Context, 0, 2, 10, 20,
			3, 2, 0, 18, 24,
			3, 1, 0, 14,
			1, 1, 7, 1, 1, 8,
		]),
	)!;
	if (lookup.type !== GposLookupType.Context)
		throw new Error("Expected a context lookup");
	expect(lookup.digest.mayHave(7)).toBe(true);
	expect(lookup.digest.mayHave(8)).toBe(true);
	expect(lookup[lastInput]).toBeUndefined();
	expect(lookup.subtables).toHaveLength(2);
});

test("replacing substitution rules admits new input glyphs before decoding", () => {
	const single = (id: number) =>
		sub.parseGsubLookup(words([1, 0, 1, 8, 1, 6, 5, 1, 1, id]))!;
	const lookup = single(7);
	const replacement = single(8);
	if (lookup.type !== GsubLookupType.Single || replacement.type !== GsubLookupType.Single)
		throw new Error("Expected single substitution");
	const plan = { gsubLookups: [{ index: 0, lookup }] } as ShapePlan;
	lookup.subtables = replacement.subtables;
	const buffer = glyphs(8);
	shaper.applyGsub(font, buffer, plan);
	expect(buffer.infos.map((info) => info.glyphId)).toEqual([7, 13]);
});

test("replacing decoded positioning rules updates the input filter", () => {
	const single = (id: number) =>
		pos.parseGposLookup(words([1, 0, 1, 8, 1, 8, 4, -25, 1, 1, id]))!;
	const lookup = single(7);
	const replacement = single(8);
	if (lookup.type !== GposLookupType.Single || replacement.type !== GposLookupType.Single)
		throw new Error("Expected single positioning");
	expect(lookup.subtables).toHaveLength(1);
	lookup.subtables = replacement.subtables;
	const buffer = glyphs(8);
	shaper.applyGposLookup(font, buffer, lookup, {} as ShapePlan, new Map(), new Int32Array(2), false);
	expect(buffer.positions.map((position) => position.xAdvance)).toEqual([0, -25]);
});

test("extension offsets are relative to each wrapper", () => {
	const lookup = sub.parseGsubLookup(
		words([
			7, 0, 2, 10, 18, 1, 1, 0, 16, 1, 1, 0, 20, 1, 6, 1, 1, 1, 7, 1, 6, 2, 1,
			1, 8,
		]),
	)!;
	expect(lookup.type).toBe(GsubLookupType.Single);
	expect(lookup.digest.mayHave(7)).toBe(true);
	expect(lookup.digest.mayHave(8)).toBe(true);
	const records = lookup.subtables;
	expect(records).toHaveLength(2);
	expect(records).toBe(lookup.subtables);
	expect(Object.keys(lookup)).toContain("subtables");
	lookup.subtables = [];
	expect(lookup.subtables).toHaveLength(0);
});

test("invalid and recursive extension types cannot mix with ordinary records", () => {
	for (const type of [GsubLookupType.Multiple, GsubLookupType.Extension]) {
		expect(
			sub.parseGsubLookup(
				words([7, 0, 2, 10, 18, 1, 1, 0, 16, 1, type, 0, 20]),
			),
		).toBeNull();
	}
});

test("a truncated first coverage cannot read past its table", () => {
	expect(() =>
		sub.parseGsubLookup(words([5, 0, 1, 8, 3, 1, 0, 8, 1, 1, 7], 20)),
	).toThrow();
});

test("deferred pair records respect the table boundary and can be replaced", () => {
	const lookup = pos.parseGposLookup(
		words([2, 0, 1, 8, 1, 12, 4, 0, 1, 18, 1, 1, 5, 1, 6, -12], 30),
	)!;
	expect(lookup.digest.mayHave(5)).toBe(true);
	expect(() => lookup.subtables).toThrow();
	expect(() => lookup.subtables).toThrow();
	lookup.subtables = [];
	expect(lookup.subtables).toHaveLength(0);
});

test("chaining format 3 indexes input, not backtrack or lookahead", () => {
	const lookup = sub.parseGsubLookup(
		words([6, 0, 1, 8, 3, 1, 16, 1, 22, 1, 28, 0, 1, 1, 6, 1, 1, 7, 1, 1, 8]),
	)!;
	expect(lookup.digest.mayHave(6)).toBe(false);
	expect(lookup.digest.mayHave(7)).toBe(true);
	expect(lookup.digest.mayHave(8)).toBe(false);
	expect(lookup.subtables).toHaveLength(1);
});

test("the final glyph in a range can be 65535", () => {
	const lookup = sub.parseGsubLookup(
		words([1, 0, 1, 8, 1, 6, 1, 2, 1, 65534, 65535, 0]),
	)!;
	expect(lookup.digest.mayHave(65534)).toBe(true);
	expect(lookup.digest.mayHave(65535)).toBe(true);
	expect(lookup.digest.mayHave(0)).toBe(false);
});

test("an empty multiple substitution deletes each covered glyph once", () => {
	const lookup = sub.parseGsubLookup(
		words([2, 0, 1, 8, 1, 8, 1, 14, 1, 1, 7, 0]),
	)!;
	const plan = { gsubLookups: [{ index: 0, lookup }] } as ShapePlan;
	for (const input of [
		[7, 7, 8],
		[7, 7],
		[8, 7, 9],
	]) {
		const buffer = new GlyphBuffer();
		buffer.initFromCodepoints(
			input,
			input.map((_, i) => i),
			(cp) => cp,
		);
		shaper.applyGsub(font, buffer, plan);
		expect(buffer.infos.map((g) => g.glyphId)).toEqual(
			input.filter((id) => id !== 7),
		);
		expect(buffer.positions.length).toBe(buffer.infos.length);
		if (buffer.infos.length) expect(buffer.infos[0]!.cluster).toBe(0);
	}
});

test("a single input rule does not require the last glyph of a longer alternative", () => {
	const lookup = sub.parseGsubLookup(
		words([
			5, 0, 2, 10, 32, 3, 2, 0, 10, 16, 1, 1, 7, 1, 1, 8, 3, 1, 1, 12, 0, 1, 1,
			1, 7,
		]),
	)!;
	const nested = sub.parseGsubLookup(words([1, 0, 1, 8, 1, 6, 5, 1, 1, 7]))!;
	const plan = {
		gsubLookups: [{ index: 0, lookup }],
		gsubLookupMap: new Map([[1, { index: 1, lookup: nested }]]),
	} as ShapePlan;
	const buffer = glyphs(9);
	shaper.applyGsub(font, buffer, plan);
	expect(buffer.infos[0]!.glyphId).toBe(12);
});

test("short runs can rule out collisions before decoding a substitution", () => {
	// 7 shares its low bits with 39 and its upper bits with 9.
	const lookup = sub.parseGsubLookup(
		words([1, 0, 1, 8, 1, 6, 5, 1, 2, 9, 39]),
	)!;
	const getter = Object.getOwnPropertyDescriptor(lookup, "subtables")!.get!;
	let requests = 0;
	Object.defineProperty(lookup, "subtables", {
		get() {
			requests++;
			return getter.call(lookup);
		},
	});
	const plan = { gsubLookups: [{ index: 0, lookup }] } as ShapePlan;
	shaper.applyGsub(font, glyphs(8), plan);
	expect(requests).toBe(0);
	const buffer = glyphs(9);
	shaper.applyGsub(font, buffer, plan);
	expect(buffer.infos[1]!.glyphId).toBe(14);
});

test("ligature sets use their own offsets and retain public edits", () => {
	const data = [
		4, 0, 1, 8, 1, 10, 2, 18, 28, 1, 2, 7, 9,
		1, 4, 31, 2, 8, 1, 4, 32, 2, 10,
	];
	for (const length of [data.length * 2, data.length * 2 - 1]) {
		const lookup = sub.parseGsubLookup(words(data, length));
		if (lookup?.type !== GsubLookupType.Ligature)
			throw new Error("expected ligatures");
		const table = lookup.subtables[0]!;
		const match = () => applyLigatureSubst(lookup, [7, 8], 0)?.ligatureGlyph;
		expect(match()).toBe(31);
		if (length < data.length * 2) {
			expect(() => applyLigatureSubst(lookup, [9, 10], 0)).toThrow();
			expect(() => table.ligatureSets).toThrow();
			expect(match()).toBe(31);
		} else {
			const direct = applyLigatureSubstDirect(lookup, Uint16Array.of(9, 10), 2, 0);
			expect(direct?.ligatureGlyph).toBe(32);
			const rows = table.ligatureSets;
			expect(rows).toBe(table.ligatureSets);
			rows[0]!.ligatures[0]!.ligatureGlyph = 55;
			expect(match()).toBe(55);
		}
		table.ligatureSets = [];
		expect(match()).toBeUndefined();
	}
});

test("a failed lookup can retry its subtable read or accept a replacement", () => {
	const data = [1, 0, 1, 8, 2, 8, 1, 9, 1, 1, 7];
	const reader = words(data);
	const bytes = reader.bytes(data.length * 2);
	reader.seek(0);
	const lookup = sub.parseGsubLookup(reader);
	if (lookup?.type !== GsubLookupType.Single)
		throw new Error("expected single");
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	view.setUint16(12, 65535);
	expect(() => lookup.subtables).toThrow();
	view.setUint16(12, 1);
	expect(lookup.subtables[0]?.coverage.get(7)).toBe(0);
	const parsed = lookup.subtables;
	expect(lookup.subtables).toBe(parsed);
	expect(Object.keys(lookup)).toContain("subtables");
	lookup.subtables = [];
	expect(lookup.subtables).toEqual([]);
});

test("one context rule has the same input filters as two copies of it", () => {
	// Both variants share one physical rule and use distinct first and last glyphs.
	for (const offsets of [[8], [10, 10]]) {
		const data = [
			GsubLookupType.Context, 0, offsets.length, ...offsets,
			3, 2, 0, 10, 16,
			1, 1, 7, 1, 1, 8,
		];
		const lookup = sub.parseGsubLookup(words(data))!;
		if (lookup.type !== GsubLookupType.Context)
			throw new Error("Expected a context lookup");
		expect(lookup.digest.mayHave(7)).toBe(true);
		expect(lookup.digest.mayHave(8)).toBe(false);
		expect(lookup[lastInput]?.mayHave(7)).toBe(false);
		expect(lookup[lastInput]?.mayHave(8)).toBe(true);
		expect(() => sub.parseGsubLookup(words(data, data.length * 2 - 1))).toThrow();
	}
});

for (const frozen of [true, false]) {
	const state = frozen ? "frozen" : "sealed";
	test(`${state} ligature tables keep edits and copies use their own sets`, () => {
		const lookup = sub.parseGsubLookup(words([
			4, 0, 1, 8, 1, 10, 2, 18, 28, 1, 2, 7, 9,
			1, 4, 31, 2, 8, 1, 4, 32, 2, 10,
		]));
		if (lookup?.type !== GsubLookupType.Ligature)
			throw new Error("expected ligatures");
		const table = lookup.subtables[0]!;
		const match = () => applyLigatureSubst(lookup, [7, 8], 0)?.ligatureGlyph;
		expect(match()).toBe(31);
		if (frozen) Object.freeze(table);
		else Object.seal(table);
		const rows = table.ligatureSets;
		expect(rows[1]!.ligatures[0]!.ligatureGlyph).toBe(32);
		rows[0]!.ligatures[0]!.ligatureGlyph = 44;
		expect(match()).toBe(44);
		const copy = { ...lookup, subtables: [{ ...table, ligatureSets: [] }] };
		expect(applyLigatureSubst(copy, [7, 8], 0)).toBeNull();
		if (frozen) {
			expect(() => { table.ligatureSets = []; }).toThrow();
			rows.shift();
		} else {
			table.ligatureSets = [];
		}
		expect(match()).toBeUndefined();
	});
}

for (const type of [GsubLookupType.Multiple, GsubLookupType.Alternate]) {
	test(`GSUB type ${type} reads shared, out-of-order glyph lists independently`, () => {
		const data = [
			type, 0, 1, 8, 1, 12, 3, 26, 22, 26,
			1, 3, 7, 8, 9, 1, 31, 2, 32, 33,
		];
		const lookup = sub.parseGsubLookup(words(data));
		if (lookup?.type !== GsubLookupType.Multiple &&
			lookup?.type !== GsubLookupType.Alternate) throw new Error("expected lists");
		const lists = lookup.type === GsubLookupType.Multiple
			? lookup.subtables[0]!.sequences
			: lookup.subtables[0]!.alternateSets;
		expect(lists).toEqual([[32, 33], [31], [32, 33]]);
		lists[0]![0] = 44;
		expect(lists[2]).toEqual([32, 33]);

		const short = sub.parseGsubLookup(words(data, data.length * 2 - 1))!;
		expect(() => short.subtables).toThrow();
	});
}
