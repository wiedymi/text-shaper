import { expect, test } from "bun:test";
import { Reader } from "../../../src/font/binary/reader.ts";
import {
	ClassDef,
	parseClassDef,
} from "../../../src/layout/structures/class-def.ts";
import { Coverage, parseCoverage } from "../../../src/layout/structures/coverage.ts";

function truncated(values: number[]) {
	const bytes = new ArrayBuffer(values.length * 2);
	const view = new DataView(bytes);
	values.forEach((word, i) => view.setUint16(i * 2, word));
	return new Reader(bytes, 0, bytes.byteLength - 1);
}

test("class and coverage lists reject a partial final word even inside a larger font", () => {
	expect(() => parseClassDef(truncated([1, 5, 1, 20]))).toThrow();
	expect(() => parseCoverage(truncated([1, 1, 5]))).toThrow();
	for (const parse of [parseClassDef, parseCoverage])
		expect(() => parse(truncated([2, 1, 4, 6, 0]))).toThrow();
});

test("class zero distinguishes explicit entries from gaps when enumerating glyphs", () => {
	const table = ClassDef.format2([
		{ startGlyphId: 65529, endGlyphId: 65531, classValue: 65535 },
		{ startGlyphId: 65533, endGlyphId: 65535, classValue: 0 },
	]);
	expect(table.get(65528)).toBe(0);
	expect(table.get(65531)).toBe(65535);
	expect(table.get(65532)).toBe(0);
	expect(table.get(65536)).toBe(0);
	expect(table.glyphsInClass(0)).toEqual([65533, 65534, 65535]);
	expect(table.glyphsInClass(65535)).toEqual([65529, 65530, 65531]);
});

test("class ranges validate the final bound and keep wide dense runs intact", () => {
	const first = { startGlyphId: 10, endGlyphId: 100, classValue: 65535 };
	const last = { startGlyphId: 200, endGlyphId: 210, classValue: 3 };
	const table = ClassDef.format2([first, last]);
	expect([10, 100, 101, 199, 200, 210, 211].map((id) => table.get(id))).toEqual([
		65535, 65535, 0, 0, 3, 3, 0,
	]);
	expect(() =>
		ClassDef.format2([first, { ...last, startGlyphId: 11, endGlyphId: 12 }]),
	).toThrow();
});

test("sparse class lookup covers both limits and rejects overlapping ranges", () => {
	const low = { startGlyphId: 0, endGlyphId: 1, classValue: 7 };
	const high = { startGlyphId: 65535, endGlyphId: 65535, classValue: 8 };
	const table = ClassDef.format2([low, high]);
	expect([table.get(0), table.get(1), table.get(2), table.get(65535)]).toEqual([
		7, 7, 0, 8,
	]);
	expect(() => ClassDef.format2([low, low])).toThrow();
	expect(() => ClassDef.format2([high, low])).toThrow();
	expect(() => ClassDef.format2([{ ...low, startGlyphId: 2 }])).toThrow();
});

test("coverage indices keep the last entry on either side of the byte limit", () => {
	for (const length of [255, 256]) {
		const data = new Uint16Array(length + 2);
		const view = new DataView(data.buffer);
		view.setUint16(0, 1);
		view.setUint16(2, length);
		for (let i = 0; i < length; i++) view.setUint16(4 + 2 * i, 12 * i);
		const table = parseCoverage(new Reader(data.buffer));
		expect(table.get(0)).toBe(0);
		expect(table.get(1)).toBeNull();
		expect(table.get(12 * (length - 1))).toBe(length - 1);
		expect(table.get(12 * length)).toBeNull();
	}
});

test("packed glyph ranges keep sparse boundaries and explicit coverage indices", () => {
	const data = [2, 2, 0, 1, 0, 65534, 65535, 256];
	const view = new DataView(new ArrayBuffer(data.length * 2 + 1), 1);
	data.forEach((word, i) => view.setUint16(i * 2, word));
	const classes = parseClassDef(new Reader(view));
	const coverage = parseCoverage(new Reader(view));
	new Uint8Array(view.buffer).fill(0);
	expect(classes.glyphsInClass(0)).toEqual([0, 1]);
	expect(classes.glyphsInClass(256)).toEqual([65534, 65535]);
	expect(coverage.glyphs()).toEqual([0, 1, 65534, 65535]);
	expect(coverage.get(1)).toBe(1);
	expect(coverage.get(2)).toBeNull();
	expect(coverage.get(65535)).toBe(257);
	expect(coverage.size).toBe(258);
});

test("coverage counts earlier bits across gaps, full blocks and the last glyph", () => {
	const first = 65535 - 200;
	const ranges = [
		[0, 1],
		[3, 3],
		[7, 7],
		[13, 48],
		[50, 53],
		[199, 200],
	] as const;
	const words = [2, ranges.length];
	const glyphs: number[] = [];
	for (const [start, end] of ranges) {
		words.push(first + start, first + end, glyphs.length);
		for (let i = start; i <= end; i++) glyphs.push(first + i);
	}
	const view = new DataView(new ArrayBuffer(words.length * 2));
	words.forEach((word, i) => view.setUint16(2 * i, word));
	const table = parseCoverage(new Reader(view));
	expect(table.glyphs()).toEqual(glyphs);
	for (let g = first - 1; g <= 65536; g++) {
		const index = glyphs.indexOf(g);
		expect(table.get(g)).toBe(index < 0 ? null : index);
	}
	expect(table.get(first + 2 ** 32)).toBeNull();
	expect(table.get(first + 0.5)).toBeNull();
});

test("nonconsecutive coverage indices bypass the bitmap even for a short span", () => {
	const words = [2, 2, 10, 12, 0, 35, 38, 65535];
	const view = new DataView(new ArrayBuffer(words.length * 2));
	words.forEach((word, i) => view.setUint16(2 * i, word));
	const table = parseCoverage(new Reader(view));
	expect(table.get(12)).toBe(2);
	expect(table.get(13)).toBeNull();
	expect(table.get(38)).toBe(65538);
});

test("dense ranges preserve the final index on both sides of the byte limit", () => {
	for (const count of [255, 256]) {
		const words = [2, 16];
		for (let i = 0; i < 16; i++) {
			const start = i * 16;
			words.push(start, Math.min(start + 15, count - 1), start);
		}
		const view = new DataView(new ArrayBuffer(words.length * 2));
		words.forEach((word, i) => view.setUint16(2 * i, word));
		const table = parseCoverage(new Reader(view));
		expect(table.get(count - 1)).toBe(count - 1);
		expect(table.get(count)).toBeNull();
	}
});

test("single glyph coverage owns its ID and returns independent glyph lists", () => {
	const bytes = new Uint8Array([0, 1, 0, 1, 255, 255]);
	const table = parseCoverage(new Reader(bytes.buffer));
	bytes.fill(0);
	table.glyphs()[0] = 1;
	expect(table.glyphs()).toEqual([65535]);
	expect(table.size).toBe(1);
	expect(table.get(65535)).toBe(0);
	expect(table.get(65534)).toBeNull();
	expect(table.get(65536)).toBeNull();
});

test("coverage membership agrees with index lookup for all storage formats", () => {
	const tables = [
		Coverage.format1(new Uint16Array([])),
		Coverage.format1(new Uint16Array([0])),
		Coverage.format1(new Uint16Array([5, 8, 20])),
		Coverage.format1(new Uint16Array([0, 65535])),
		...[28, 200, 65535].map((last) =>
			Coverage.format2([
				{ startGlyphId: 5, endGlyphId: 20, startCoverageIndex: 0 },
				{ startGlyphId: last, endGlyphId: last, startCoverageIndex: 16 },
			]),
		),
	];
	for (const table of tables) {
		for (const glyph of [-1, 0, 4, 5, 5.5, 8, 19, 20, 21, 28, 200, 65535, 2 ** 32 + 5]) {
			expect(table.covers(glyph)).toBe(table.get(glyph) !== null);
		}
	}
});

test("sparse glyph lists retain block ranks and the last duplicate index", () => {
	for (const ids of [
		[0, 1, 15, 16, 31, 127, 128, 255],
		[65535 - 255, 65535 - 16, 65535 - 15, 65535],
		[0, 15, 15, 127],
		[0, 129, 16, 127],
		[0, 99, 5, 127],
		[0, 127],
		[0, 128],
		[0, 255],
		[0, 256],
	]) {
		const glyphs = new Uint16Array(ids);
		const coverage = Coverage.format1(glyphs);
		glyphs.fill(42);
		for (let g = Math.min(...ids) - 1; g <= Math.max(...ids) + 1; g++) {
			const index = ids.lastIndexOf(g);
			expect(coverage.get(g)).toBe(index < 0 ? null : index);
			expect(coverage.covers(g)).toBe(index >= 0);
		}
	}
});
