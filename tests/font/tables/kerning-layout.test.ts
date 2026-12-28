import { expect, test } from "bun:test";
import { Font, GlyphBuffer } from "../../../src/index.ts";
import { Reader } from "../../../src/font/binary/reader.ts";
import { getKernValue, parseKern } from "../../../src/font/tables/kern.ts";
import {
	getKerxValue,
	parseKerx,
	type KerxTable,
} from "../../../src/font/tables/kerx.ts";
import { applyFallbackKerning } from "../../../src/shaper/fallback.ts";

function words(...values: number[]) {
	const view = new DataView(new ArrayBuffer(2 * values.length));
	values.forEach((value, index) => view.setUint16(2 * index, value));
	return new Reader(view);
}

for (const apple of [false, true]) {
	test(`kern format 2 uses subtable-relative offsets with ${apple ? "Apple" : "Microsoft"} header`, () => {
		const header = apple ? [1, 0, 0, 1, 0, 40, 2, 0] : [0, 1, 0, 38, 0x201];
		const base = apple ? 16 : 14;
		const table = parseKern(
			words(
				...header,
				6,
				base,
				base + 6,
				base + 12,
				10,
				1,
				base + 18,
				20,
				1,
				2,
				0,
				0,
				0,
				0,
				-37,
				0,
			),
		);
		expect(getKernValue(table, 10, 20)).toBe(-37);
		expect(getKernValue(table, 11, 20)).toBe(0);
	});
}

function legacy(value: number, flags = 1) {
	return [0, 20, flags, 1, 6, 0, 0, 10, 20, value];
}

test("kern resumes at the next declared subtable after padding", () => {
	const first = legacy(-10);
	first[1] = 22;
	const table = parseKern(words(0, 2, ...first, 0, ...legacy(-3)));
	expect(getKernValue(table, 10, 20)).toBe(-13);
});

test("kern does not add perpendicular or minimum spacing as a horizontal adjustment", () => {
	const table = parseKern(
		words(0, 3, ...legacy(-10), ...legacy(20, 5), ...legacy(30, 3)),
	);
	expect(getKernValue(table, 10, 20)).toBe(-10);
});

test("Apple kern variation bit is not a Microsoft override", () => {
	const table = parseKern(
		words(1, 0, 0, 1, 0, 22, 0x2000, 1, 1, 6, 0, 0, 10, 20, -42),
	);
	expect(table.subtables[0]?.coverage.override).toBe(false);
	expect(getKernValue(table, 10, 20)).toBe(0);
});

test("kern glyph indices cannot wrap to other pairs", () => {
	const table = parseKern(words(0, 1, ...legacy(-10)));
	expect(getKernValue(table, 65546, 20)).toBe(0);
	expect(getKernValue(table, 10, 20.5)).toBe(0);
});

test("kerx format 0 stores six bytes per pair", () => {
	const table = parseKerx(
		words(
			2,
			0,
			0,
			1,
			0,
			40,
			0,
			0,
			0,
			0,
			0,
			2,
			0,
			12,
			0,
			1,
			0,
			0,
			10,
			20,
			-10,
			12,
			25,
			-73,
		),
	);
	expect(getKerxValue(table, 12, 25)).toBe(-73);
});

function ordered(): KerxTable {
	const pairs = [10, 20, 40000].map((left) => ({
		left,
		right: 12,
		value: -left / 10,
	}));
	return {
		version: 2,
		nTables: 1,
		subtables: [
			{
				length: 46,
				format: 0,
				tupleCount: 0,
				nPairs: pairs.length,
				coverage: { vertical: false, crossStream: false, variation: false },
				pairs,
			},
		],
	};
}

test("kerx searches in unsigned glyph order", () => {
	expect(getKerxValue(ordered(), 40000, 12)).toBe(-4000);
});

test("kerx does not match a wrapped glyph ID", () => {
	expect(getKerxValue(ordered(), 65556, 12)).toBe(0);
});

test("kerx omits cross-stream values from horizontal advances", () => {
	const table = ordered();
	table.subtables[0]!.coverage.crossStream = true;
	expect(getKerxValue(table, 20, 12)).toBe(0);
});

test("kerx format 2 uses 32-bit fields, lookup tables and byte offsets", () => {
	const table = parseKerx(
		words(
			2,
			0,
			0,
			1,
			0,
			56,
			0,
			2,
			0,
			0,
			0,
			6,
			0,
			28,
			0,
			36,
			0,
			44,
			8,
			10,
			1,
			6,
			8,
			20,
			1,
			2,
			0,
			0,
			0,
			0,
			-37,
			0,
		),
	);
	expect(getKerxValue(table, 10, 20)).toBe(-37);
});

test("kerx format 2 class indices can exceed one byte", () => {
	const cells = Array(257 * 2).fill(0);
	cells[513] = -42;
	const table = parseKerx(
		words(
			2,
			0,
			0,
			1,
			0,
			44 + cells.length * 2,
			0,
			2,
			0,
			0,
			0,
			4,
			0,
			28,
			0,
			36,
			0,
			44,
			8,
			10,
			1,
			1024,
			8,
			20,
			1,
			2,
			...cells,
		),
	);
	expect(getKerxValue(table, 10, 20)).toBe(-42);
});

test("kerx version 4 reads the default tuple value, not the vector offset", () => {
	const table = parseKerx(
		words(
			4,
			0,
			0,
			1,
			0,
			36,
			0,
			0,
			0,
			1,
			0,
			1,
			0,
			6,
			0,
			0,
			0,
			0,
			10,
			20,
			34,
			-70,
		),
	);
	expect(table.subtables[0]?.tupleCount).toBe(1);
	expect(getKerxValue(table, 10, 20)).toBe(-70);
});

for (const long of [false, true]) {
	test(`kerx format 6 reads ${long ? "long" : "short"} indices and values`, () => {
		const records = long
			? [8, 10, 1, 0, 2, 8, 20, 1, 0, 1, 0, 0, 0, 0, 0, 0, -2, 0]
			: [8, 10, 1, 2, 8, 20, 1, 1, 0, 0, 0, -30];
		const table = parseKerx(
			words(
				2,
				0,
				0,
				1,
				0,
				32 + records.length * 2,
				0,
				6,
				0,
				0,
				0,
				+long,
				2,
				2,
				0,
				32,
				0,
				long ? 42 : 40,
				0,
				long ? 52 : 48,
				...records,
			),
		);
		expect(getKerxValue(table, 10, 20)).toBe(long ? -131072 : -30);
	});
}

test("fallback shaping uses Apple kerx pairs when no OpenType positions exist", () => {
	const buffer = new GlyphBuffer();
	buffer.initFromCodepoints([20, 12], [0, 1], (id) => id);
	applyFallbackKerning(
		{ kerx: ordered() } as Font,
		buffer.infos,
		buffer.positions,
	);
	expect(buffer.positions[0]?.xAdvance).toBe(-2);
});

test("Microsoft kern also accepts row offsets relative to the kerning array", () => {
	const table = parseKern(
		words(
			0,
			1,
			0,
			38,
			0x201,
			6,
			14,
			20,
			26,
			10,
			1,
			6,
			20,
			1,
			2,
			0,
			0,
			0,
			0,
			-37,
			0,
		),
	);
	expect(getKernValue(table, 10, 20)).toBe(-37);
});

test("kerx sums matching subtables", () => {
	const table = ordered();
	table.subtables.push(...ordered().subtables);
	table.nTables = 2;
	expect(getKerxValue(table, 20, 12)).toBe(-4);
});
