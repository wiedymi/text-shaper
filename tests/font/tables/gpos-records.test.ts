import type { Font } from "../../../src/font/font.ts";
import { GlyphBuffer } from "../../../src/buffer/glyph-buffer.ts";
import { __testing as shaper } from "../../../src/shaper/shaper.ts";
import {
	adjustMarkAnchor,
	attachmentRows,
	parseMarkBasePos,
	parseMarkLigaturePos,
	parseMarkMarkPos,
	parseMarkArray,
	parseAnchor,
	parseCursivePos,
} from "../../../src/font/tables/gpos-mark.ts";
import { parseChainingContextSubst, parseContextSubst } from "../../../src/font/tables/gsub-contextual.ts";
import { parseChainingContextPos, parseContextPos } from "../../../src/font/tables/gpos-contextual.ts";
import { markSetCoverage, parseGdef } from "../../../src/font/tables/gdef.ts";
import { expect, test } from "bun:test";
import { Reader } from "../../../src/font/binary/reader.ts";
import {
	__testing,
	applyKerningDirect,
	getKerning,
	GposLookupType,
} from "../../../src/font/tables/gpos.ts";

function words(values: number[], length = values.length * 2): Reader {
	const bytes = new ArrayBuffer(values.length * 2);
	const view = new DataView(bytes);
	values.forEach((word, index) => view.setUint16(index * 2, word));
	return new Reader(bytes, 0, length);
}

test("GPOS value arrays stop at the table boundary even when more font bytes follow", () => {
	// Coverage precedes the pair set. The final advance lies outside the table.
	const pair = words([1, 12, 4, 0, 1, 18, 1, 1, 5, 1, 6, -12], 22);
	expect(() => __testing.parsePairPos(pair, [0])).toThrow();
	// One two-field adjustment, with only the first field inside the table.
	const single = words([2, 12, 5, 1, 7, -12, 1, 1, 5], 10);
	expect(() => __testing.parseSinglePos(single, [0])).toThrow();
	const matrix = words([2, 18, 4, 0, 0, 0, 1, 1, -12, 1, 1, 5], 16);
	expect(() => __testing.parsePairPos(matrix, [0])).toThrow();
});

test("device offsets in pair records stay relative to the pair set", () => {
	// A nonzero subtable offset, followed by a pair set and a variation index.
	const reader = words([
		0, 1, 12, 0x44, 0, 1, 18, 1, 1, 5, 1, 6, -12, 8, 3, 9, 0x8000,
	]);
	const pair = __testing.parsePairPos(reader, [2])[0];
	if (pair?.format !== 1) throw new Error("expected a format 1 pair");
	expect(pair.pairSets[0]!.pairValueRecords[0]).toEqual({
		secondGlyph: 6,
		value1: {
			xAdvance: -12,
			xAdvDevice: { deltaSetOuterIndex: 3, deltaSetInnerIndex: 9 },
		},
		value2: {},
	});
});

test("mark anchors and arrays stay within the declared table", () => {
	// The backing buffer contains the rest of each truncated record.
	expect(() => parseMarkArray(words([1, 0, 6, 1, 25, 45], 10))).toThrow();
	expect(() => parseMarkArray(words([1, 0, 6, 1, 25, 45], 4))).toThrow();
	expect(() => parseAnchor(words([2, 25, 45, 1], 6))).toThrow();
	expect(() => parseAnchor(words([3, 25, 45, 8, 10], 8))).toThrow();
	expect(() =>
		parseCursivePos(words([1, 10, 1, 0, 0, 1, 1, 12], 8), [0]),
	).toThrow();
});

test("mark records keep unsigned classes and offsets and signed anchor coordinates", () => {
	const offset = 0x8001;
	const bytes = new ArrayBuffer(offset + 10);
	const view = new DataView(bytes);
	[1, 65535, offset].forEach((v, i) => view.setUint16(i * 2, v));
	[3, -32768, 32767, 5, 6].forEach((v, i) => view.setUint16(offset + 2 * i, v));
	const reader = new Reader(bytes);
	expect(parseMarkArray(reader).markRecords).toEqual([{
		markClass: 65535,
		markAnchor: {
			xCoordinate: -32768,
			yCoordinate: 32767,
			xDeviceOffset: 5,
			yDeviceOffset: 6,
		},
	}]);
	expect(reader.offset).toBe(6);
	expect(parseAnchor(words([2, 32767, -32768, 65535]))).toEqual({
		xCoordinate: 32767,
		yCoordinate: -32768,
		anchorPoint: 65535,
	});
});

test("simple mark anchors use table offsets without moving the record cursor", () => {
	// Both records use one anchor at an odd offset. Start the list two bytes
	// into a reader that is itself inside a nonzero DataView.
	const bytes = new ArrayBuffer(24);
	const view = new DataView(bytes, 3);
	const data = new DataView(bytes, 5);
	[2, 65535, 13, 1, 13].forEach((word, i) => data.setUint16(2 + i * 2, word));
	[1, -32768, 32767].forEach((word, i) => data.setUint16(13 + i * 2, word));
	const reader = new Reader(view, 2, 19);
	reader.seek(2);
	let seeks = 0;
	const seek = reader.seek.bind(reader);
	reader.seek = (offset) => {
		seeks++;
		seek(offset);
	};
	const { markRecords } = parseMarkArray(reader);
	expect(seeks).toBe(0);
	expect(reader.offset).toBe(12);
	expect(markRecords.map((r) => r.markClass)).toEqual([65535, 1]);

	const short = new Reader(view, 2, 18);
	short.seek(2);
	expect(() => parseMarkArray(short)).toThrow();
	expect(short.offset).toBe(8);

	new Uint8Array(bytes).fill(0);
	markRecords[0]!.markAnchor.xCoordinate = 100;
	expect(markRecords[1]!.markAnchor).toEqual({
		xCoordinate: -32768,
		yCoordinate: 32767,
	});
});

test("simple and extended mark anchors can occur in any order", () => {
	const data = [
		3, 3, 24, 2, 14, 1, 32,
		3, -11, 12, 65535, 32768,
		2, 13, -14, 65534,
		1, -15, 16,
	];
	const reader = words(data);
	const { markRecords } = parseMarkArray(reader);
	expect(markRecords.map((r) => r.markAnchor)).toEqual([
		{ xCoordinate: 13, yCoordinate: -14, anchorPoint: 65534 },
		{ xCoordinate: -11, yCoordinate: 12, xDeviceOffset: 65535, yDeviceOffset: 32768 },
		{ xCoordinate: -15, yCoordinate: 16 },
	]);
	expect(reader.offset).toBe(14);
	const short = words(data, 31);
	expect(() => parseMarkArray(short)).toThrow();
	expect(short.offset).toBe(6);
});

test("anchor matrices keep null cells and reject a truncated final row", () => {
	// Header, two coverage tables, a mark array, then two rows of two offsets.
	const data = [
		1, 12, 18, 2, 24, 36, 1, 1, 5, 1, 1, 6, 1, 0, 6, 1, 10, -10, 2, 0, 10, 10,
		0, 1, 25, -25,
	];
	for (const parse of [parseMarkBasePos, parseMarkMarkPos]) {
		expect(() => parse(words(data, 44), [0])).toThrow();
	}
	// The offset array fits, but the anchor itself is incomplete.
	const incomplete = parseMarkBasePos(words(data, 50), [0])[0]!;
	expect(() => incomplete.baseArray).toThrow();
	expect(() => incomplete.baseArray).toThrow();
	const base = parseMarkBasePos(words(data), [0])[0]!;
	const matrix = base[attachmentRows]!;
	expect(matrix.read(2)).toBeUndefined();
	const second = matrix.read(1)!;
	expect(matrix.rows[0]).toBeUndefined();
	expect(base.baseArray[1]).toBe(second);
	expect(base[attachmentRows]).toBeUndefined();
	expect(base.baseArray).toBe(base.baseArray);
	const broken = [...data];
	broken[21] = 0xffff;
	const partial = parseMarkBasePos(words(broken), [0])[0]!;
	expect(partial[attachmentRows]?.read(0)?.baseAnchors[1]?.xCoordinate).toBe(
		25,
	);
	expect(() => partial.baseArray).toThrow();
	expect(() => partial.baseArray).toThrow();
	partial.baseArray = [];
	expect(partial[attachmentRows]).toBeUndefined();
	const marks = parseMarkMarkPos(words(data), [0])[0]!;
	expect(marks.mark2Array).toBe(marks.mark2Array);
	const anchor = { xCoordinate: 25, yCoordinate: -25 };
	expect(base.baseArray).toEqual([
		{ baseAnchors: [null, anchor] },
		{ baseAnchors: [anchor, null] },
	]);
	expect(marks.mark2Array).toEqual([
		{ mark2Anchors: [null, anchor] },
		{ mark2Anchors: [anchor, null] },
	]);
	const ligature = [...data.slice(0, 18), 1, 4, ...data.slice(18)];
	const incompleteLigature = parseMarkLigaturePos(words(ligature, 54), [0])[0]!;
	expect(() => incompleteLigature.ligatureArray).toThrow();
	expect(() => incompleteLigature.ligatureArray).toThrow();
	const table = parseMarkLigaturePos(words(ligature), [0])[0]!;
	expect(table.ligatureArray).toBe(table.ligatureArray);
	expect(table.ligatureArray[0]!.componentRecords).toEqual([
		{ ligatureAnchors: [null, anchor] },
		{ ligatureAnchors: [anchor, null] },
	]);
	expect(() => parseMarkLigaturePos(words(ligature, 48), [0])).toThrow();
});

test("attachment rows decode independently and keep edits when exposed", () => {
	// Two rows, one class. The second anchor lies outside the table.
	const header = [
		1, 12, 18, 1, 26, 38, 1, 1, 5, 1, 2, 6, 7, 1, 0, 6, 1, 10, -10,
	];
	const marks = parseMarkMarkPos(
		words([...header, 2, 6, 0xffff, 1, 25, -25]),
		[0],
	)[0]!;
	const first = marks[attachmentRows]!.read(0)!;
	expect(first.mark2Anchors[0]?.xCoordinate).toBe(25);
	expect(() => marks.mark2Array).toThrow();
	expect(marks[attachmentRows]!.read(0)).toBe(first);
	marks.mark2Array = [first];
	expect(marks[attachmentRows]).toBeUndefined();

	// Each component uses its own attachment as the origin for offsets.
	const ligatures = [...header, 2, 6, 16, 1, 4, 1, 15, 30, 1, 4, 1, 40, 50];
	const table = parseMarkLigaturePos(words(ligatures), [0])[0]!;
	const rows = table[attachmentRows]!;
	expect(rows.read(-1)).toBeUndefined();
	expect(rows.read(2)).toBeUndefined();
	const last = rows.read(1)!;
	expect(rows.rows[0]).toBeUndefined();
	expect(last.componentRecords[0]!.ligatureAnchors[0]?.xCoordinate).toBe(40);
	last.componentRecords.length = 0;
	expect(table.ligatureArray[1]).toBe(last);
	expect(table.ligatureArray[1]!.componentRecords).toEqual([]);
	expect(table[attachmentRows]).toBeUndefined();
	ligatures[28] = 0xffff;
	const partial = parseMarkLigaturePos(words(ligatures), [0])[0]!;
	expect(
		partial[attachmentRows]!.read(0)!.componentRecords[0]!.ligatureAnchors[0]
			?.xCoordinate,
	).toBe(15);
	expect(() => partial.ligatureArray).toThrow();
	partial.ligatureArray = [];
	expect(partial[attachmentRows]).toBeUndefined();
});

test("context rules share coverage only at the same lookup address", () => {
	// Rules start at 0, 10 and 20. Offset 22 reaches different glyphs
	// from the last two rules. All three reference the glyph at byte 32.
	const data = [
		3, 2, 0, 32, 38,
		3, 2, 0, 22, 22,
		3, 2, 0, 22, 12,
		0, 1, 1, 7, 1, 0, 1, 1, 8,
	];
	for (const parse of [parseContextSubst, parseContextPos]) {
		const lists = parse(words(data), [0, 10, 20]).map((rule) => {
			if (rule.format !== 3) throw new Error("Expected a coverage rule");
			return rule.coverages;
		});
		expect(lists[0]![0]!.get(7)).toBe(0);
		expect(lists[0]![1]!.size).toBe(0);
		expect(lists[1]![0]).toBe(lists[0]![0]);
		expect(lists[1]![1]).toBe(lists[1]![0]);
		expect(lists[2]![0]!.get(8)).toBe(0);
		expect(lists[2]![1]).toBe(lists[0]![0]);
		expect(() => parse(words(data, 47), [0, 10, 20])).toThrow();
	}
});

test("a single rule can repeat a coverage without duplicating its index", () => {
	for (const parse of [parseChainingContextSubst, parseChainingContextPos]) {
		const rule = parse(words([3, 1, 16, 1, 16, 1, 16, 0, 1, 1, 7]), [0])[0]!;
		if (rule.format !== 3) throw new Error("Expected a chaining rule");
		expect(rule.backtrackCoverages[0]).toBe(rule.inputCoverages[0]);
		expect(rule.lookaheadCoverages[0]).toBe(rule.inputCoverages[0]);
	}
	for (const parse of [parseContextSubst, parseContextPos]) {
		const data = [3, 2, 1, 14, 14, 1, 65535, 1, 1, 9];
		const rule = parse(words(data), [0])[0]!;
		if (rule.format !== 3) throw new Error("Expected a coverage rule");
		expect(rule.coverages[0]).toBe(rule.coverages[1]);
		expect(rule.lookupRecords).toEqual([{ sequenceIndex: 1, lookupListIndex: 65535 }]);
		expect(() => parse(words([3, 2, 0, 10]), [0])).toThrow();
	}
});

test("chaining rules share coverage by file position, not local offset", () => {
	// The first two rules point to byte 36. The third uses the same
	// relative offset as the second but points to byte 48.
	const data = [
		3, 0, 1, 36, 0, 0, 3, 0, 1, 24, 0, 0, 3, 0, 1, 24, 0, 0, 1, 1, 7, 0, 0, 0,
		1, 1, 8,
	];
	for (const parse of [parseChainingContextSubst, parseChainingContextPos]) {
		const lists = parse(words(data), [0, 12, 24]).map((rule) => {
			if (rule.format !== 3) throw new Error("expected a format 3 rule");
			return rule.inputCoverages[0]!;
		});
		expect(lists[0]).toBe(lists[1]);
		expect(lists.map((list) => list.get(7))).toEqual([0, 0, null]);
		expect(lists[2]!.get(8)).toBe(0);
	}
});

test("GDEF caret and attachment lists load independently and remain writable", () => {
	// Valid attachment list and a truncated caret list.
	const table = parseGdef(words([1, 0, 0, 12, 20, 0, 4, 0, 1, 0]));
	expect(table.attachList).toBeInstanceOf(Map);
	expect(table.attachList).toBe(table.attachList);
	expect(() => table.ligCaretList).toThrow();
	table.ligCaretList = new Map();
	table.attachList = null;
	expect(table.ligCaretList.size).toBe(0);
	expect(table.attachList).toBeNull();
});

test("kerning preserves explicit zero pairs, signed advances and edits", () => {
	const matrix = [2, 18, 4, 0, 0, 0, 1, 1, -32768, 1, 1, 5];
	const exceptions = [1, 12, 4, 0, 1, 18, 1, 1, 5, 1, 6, 0];
	for (const data of [
		[2, 0, 1, 8, ...matrix],
		[2, 0, 2, 10, 34, ...exceptions, ...matrix],
	]) {
		const lookup = __testing.parseGposLookup(words(data));
		if (lookup?.type !== GposLookupType.Pair)
			throw new Error("expected pair positioning");
		const table = lookup.subtables.at(-1);
		if (table?.format !== 2) throw new Error("expected class pairs");
		const buffer = new GlyphBuffer();
		const advance = (second: number) => {
			buffer.initFromCodepoints([5, second], [0, 1], (cp) => cp);
			shaper.applyPairPosLookup({ gdef: null } as Font, buffer, lookup, false);
			return buffer.positions[0]!.xAdvance;
		};
		expect(advance(6)).toBe(data[2] === 2 ? 0 : -32768);
		expect(advance(7)).toBe(-32768);
		expect(getKerning(lookup, 5, 7)).toEqual({
			xAdvance1: -32768,
			xAdvance2: 0,
		});
		buffer.initFromCodepoints([5, 7], [0, 1], (cp) => cp);
		expect(
			applyKerningDirect(
				lookup,
				5,
				7,
				buffer.positions[0]!,
				buffer.positions[1]!,
			),
		).toBe(true);
		expect(buffer.positions[0]!.xAdvance).toBe(-32768);
		const records = table.class1Records;
		expect(records).toBe(table.class1Records);
		records[0]!.class2Records[0]!.value1.xAdvance = 32767;
		expect(advance(7)).toBe(32767);
		table.class1Records = [];
		expect(getKerning(lookup, 5, 7)).toBeNull();
		expect(advance(7)).toBe(0);
	}
});

test("pair set edits and replacements override decoded kerning rows", () => {
	const lookup = __testing.parseGposLookup(
		words([
			2, 0, 1, 8, 1, 14, 4, 0, 2, 22, 28, 1, 2, 5, 6, 1, 7, -19, 1, 9, 42,
		]),
	);
	if (lookup?.type !== GposLookupType.Pair)
		throw new Error("expected pair lookup");
	const table = lookup.subtables[0];
	if (table?.format !== 1) throw new Error("expected explicit kerning pairs");
	expect(getKerning(lookup, 6, 9)?.xAdvance1).toBe(42);
	expect(getKerning(lookup, 5, 7)?.xAdvance1).toBe(-19);
	const rows = table.pairSets;
	expect(rows).toBe(table.pairSets);
	rows[1]!.pairValueRecords[0]!.value1.xAdvance = 13;
	expect(getKerning(lookup, 6, 9)?.xAdvance1).toBe(13);
	table.pairSets = [];
	expect(getKerning(lookup, 5, 7)).toBeNull();
});

test("mixed pair adjustments keep both glyphs and independent writable rows", () => {
	// Shared offset with x placement and advance on the first glyph, y placement
	// and advance on the second. Each public row must still be independent.
	const data = [
		2, 0, 1, 8, 1, 14, 5, 10, 2, 22, 22, 1, 2, 5, 6, 1, 7, -9, 0, 15, -32768,
	];
	expect(
		() =>
			__testing.parseGposLookup(words(data, data.length * 2 - 1))?.subtables,
	).toThrow();
	const lookup = __testing.parseGposLookup(words(data));
	if (lookup?.type !== GposLookupType.Pair)
		throw new Error("expected pair lookup");
	const table = lookup.subtables[0];
	if (table?.format !== 1) throw new Error("expected explicit pairs");
	const buffer = new GlyphBuffer();
	buffer.initFromCodepoints([6, 7], [0, 1], (cp) => cp);
	const [a, b] = buffer.positions;
	expect(applyKerningDirect(lookup, 6, 7, a!, b!)).toBe(true);
	expect([a!.xOffset, a!.xAdvance, b!.yOffset, b!.yAdvance]).toEqual([
		-9, 0, 15, -32768,
	]);
	table.pairSets[1]!.pairValueRecords[0]!.value1.xAdvance = 17;
	expect(getKerning(lookup, 6, 7)?.xAdvance1).toBe(17);
	expect(getKerning(lookup, 5, 7)?.xAdvance1).toBe(0);
	table.pairSets = [];
	expect(getKerning(lookup, 6, 7)).toBeNull();
});

test("packed pairs copy only the span of the pair sets", () => {
	// A single row at the largest Offset16. The end is a byte count
	// and can exceed 65535. The prefix contains no pair records.
	const offset = 0xffff;
	const data = new DataView(new ArrayBuffer(offset + 6));
	[1, 12, 4, 0, 1, offset, 1, 1, 5].forEach((v, i) => data.setUint16(2 * i, v));
	data.setUint16(offset, 1);
	data.setUint16(offset + 2, 7);
	data.setInt16(offset + 4, -23);
	let copied = 0;
	class CountingReader extends Reader {
		override sliceFrom(start: number) {
			const row = super.sliceFrom(start);
			const copy = row.uint8Array.bind(row);
			row.uint8Array = (size) => {
				copied += size;
				return copy(size);
			};
			return row;
		}
	}
	expect(() => __testing.parsePairPos(new Reader(data, 0, offset + 5), [0])).toThrow();
	const table = __testing.parsePairPos(new CountingReader(data), [0])[0];
	if (table?.format !== 1) throw new Error("expected explicit pairs");
	expect(copied).toBe(6);
	data.setInt16(offset + 4, 123);
	expect(table.pairSets[0]!.pairValueRecords[0]!.value1.xAdvance).toBe(-23);
});

test("packed pair rows handle odd, shared and reversed offsets without aliasing edits", () => {
	const bytes = new ArrayBuffer(8 + 43);
	const view = new DataView(bytes);
	// Three first glyphs. Rows 0 and 2 share a single four-byte adjustment.
	const header = [2, 0, 1, 8, 1, 16, 4, 0, 3, 37, 27, 37, 1, 3, 1, 3, 5];
	header.forEach((value, i) => view.setUint16(i * 2, value));
	[2, 2, -32768, 65535, 32767, 1, 4, 0].forEach((value, i) =>
		view.setUint16(8 + 27 + i * 2, value),
	);
	const lookup = __testing.parseGposLookup(new Reader(bytes));
	if (lookup?.type !== GposLookupType.Pair) throw new Error("expected pairs");
	const table = lookup.subtables[0]!;
	if (table.format !== 1) throw new Error("expected explicit pairs");
	// Once decoded, edits to the original bytes must not affect either path.
	new Uint8Array(bytes).fill(0);
	expect(getKerning(lookup, 3, 2)?.xAdvance1).toBe(-32768);
	expect(getKerning(lookup, 3, 65535)?.xAdvance1).toBe(32767);
	expect(getKerning(lookup, 3, 4)).toBeNull();
	expect(getKerning(lookup, 1, 4)?.xAdvance1).toBe(0);
	table.pairSets[0]!.pairValueRecords[0]!.value1.xAdvance = -7;
	expect(getKerning(lookup, 1, 4)?.xAdvance1).toBe(-7);
	expect(getKerning(lookup, 5, 4)?.xAdvance1).toBe(0);
	expect(getKerning(lookup, 3, 2)?.xAdvance1).toBe(-32768);
});

test("GDEF mark filtering only reads the set when queried and retries after errors", () => {
	// The mark set header is valid, but the coverage ends before its last glyph.
	const data = [1, 2, 0, 0, 0, 0, 14, 1, 1, 0, 8, 1, 2, 5, 9];
	const table = parseGdef(words(data, data.length * 2 - 2));
	expect(table.glyphClassDef.get(5)).toBe(0);
	expect(() => table.markGlyphSets!.has(0, 5)).toThrow();
	expect(() => table.markGlyphSets!.has(0, 5)).toThrow();
	table.markGlyphSets = parseGdef(words(data)).markGlyphSets;
	expect(table.markGlyphSets!.has(0, 5)).toBe(true);
	expect(table.markGlyphSets!.has(0, 9)).toBe(true);
	expect(table.markGlyphSets!.has(1, 9)).toBe(false);
	expect(table.markGlyphSets![markSetCoverage]?.(0)?.covers(5)).toBe(true);
	table.markGlyphSets!.has = () => false;
	expect(table.markGlyphSets![markSetCoverage]?.(0)).toBeUndefined();
});

test("inline pairs stay packed across misses and multi-field positioning", () => {
	// Two pairs with the same first glyph, both with placements and advances.
	const values = [
		2, 0, 1, 8, 1, 12, 5, 10, 1, 18, 1, 1, 5, 2, 7, 1, 2, 3, 4, 9, -10, -20,
		-30, -40,
	];
	const reader = words(values);
	const lookup = __testing.parseGposLookup(reader);
	if (lookup?.type !== GposLookupType.Pair) throw new Error("expected a pair");
	const table = lookup.subtables[0]!;
	if (table.format !== 1) throw new Error("expected explicit pairs");
	reader.seek(0);
	reader.bytes(values.length * 2).fill(0);
	expect(getKerning(lookup, 5, 8)).toBeNull();
	expect(Object.getOwnPropertyDescriptor(table, "pairSets")?.get).toBeDefined();
	const buffer = new GlyphBuffer();
	buffer.initFromCodepoints([5, 9], [0, 1], (cp) => cp);
	const [a, b] = buffer.positions;
	expect(applyKerningDirect(lookup, 5, 9, a!, b!)).toBe(true);
	expect([a!.xOffset, a!.xAdvance, b!.yOffset, b!.yAdvance]).toEqual([
		-10, -20, -30, -40,
	]);
	expect(Object.getOwnPropertyDescriptor(table, "pairSets")?.get).toBeDefined();
 table.pairSets[0]!.pairValueRecords[1]!.value1.xAdvance = 11;
	expect(getKerning(lookup, 5, 9)?.xAdvance1).toBe(11);
	expect(getKerning(lookup, 5, 7)?.xAdvance1).toBe(2);
});

test("packed and editable pair records agree for all inline value formats", () => {
	// The four low bits select X/Y placement and X/Y advance for each glyph.
	for (let flags = 0; flags < 256; flags++) {
		const fields = [-32768, 32767, 0, -1, 23, -42, 510, 90].filter(
			(_, bit) => flags & (1 << bit),
		);
		const data = [
			2, 0, 1, 8, 1, 12, flags & 15, flags >> 4, 1, 18, 1, 1, 5, 1, 7, ...fields,
		];
		const lookup = __testing.parseGposLookup(words(data));
		if (lookup?.type !== GposLookupType.Pair) throw new Error("expected a pair");
		const table = lookup.subtables[0]!;
		if (table.format !== 1) throw new Error("expected explicit pairs");
		const apply = () => {
			const a = { xOffset: 2, yOffset: 3, xAdvance: 5, yAdvance: 7 };
			const b = { ...a };
			expect(applyKerningDirect(lookup, 5, 7, a, b)).toBe(true);
			return [a, b];
		};
		const packed = apply();
		expect(table.pairSets).toHaveLength(1);
		expect(apply()).toEqual(packed);
		expect(() => {
			const truncated = words(data, data.length * 2 - 1);
			return __testing.parseGposLookup(truncated)?.subtables;
		}).toThrow();
	}
});

test("empty class pairs match without expanding the matrix and still allow edits", () => {
	// The first table covers glyph 5 but stores no adjustment bytes. A match
	// must stop the search before the second table applies its advance.
	const lookup = __testing.parseGposLookup(words([
		2, 0, 2, 10, 32,
		2, 16, 0, 0, 0, 0, 16, 32, 1, 1, 5,
		2, 18, 4, 0, 0, 0, 1, 1, -124, 1, 1, 5,
	]));
	if (lookup?.type !== GposLookupType.Pair) throw new Error("expected pairs");
	const table = lookup.subtables[0];
	if (table?.format !== 2) throw new Error("expected class pairs");
	const zero = { xAdvance1: 0, xAdvance2: 0 };
	expect(getKerning(lookup, 5, 7)).toEqual(zero);
	expect(Object.getOwnPropertyDescriptor(table, "class1Records")?.get).toBeDefined();
	const rows = table.class1Records;
	expect(rows.length).toBe(16);
	expect(rows).toBe(table.class1Records);
	expect(Object.getOwnPropertyDescriptor(rows[1]!, "class2Records")?.get).toBeDefined();
	const cells = rows[0]!.class2Records;
	expect(cells.length).toBe(32);
	expect(cells[0]).toEqual({ value1: {}, value2: {} });
	cells[0]!.value2.xAdvance = 42;
	expect(cells[1]!.value2).toEqual({});
	expect(rows[1]!.class2Records[0]!.value2).toEqual({});
	expect(getKerning(lookup, 5, 7)).toEqual({ xAdvance1: 0, xAdvance2: 42 });
	rows[0]!.class2Records = [];
	expect(getKerning(lookup, 5, 7)?.xAdvance1).toBe(-124);
	table.class1Records = [rows[1]!];
	expect(getKerning(lookup, 5, 7)).toEqual(zero);
});

test("class pairs with no value fields respect the declared bounds", () => {
	// Verify lazy storage on a small table before exercising the maximum.
	for (const [rows, columns] of [[2, 3], [0xffff, 0xffff], [0, 1], [1, 0]] as const) {
		const lookup = __testing.parseGposLookup(words([
			2, 0, 1, 8, 2, 16, 0, 0, 0, 0, rows, columns, 1, 1, 5,
		]));
		if (lookup?.type !== GposLookupType.Pair) throw new Error("expected pairs");
		const table = lookup.subtables[0]!;
		expect(Object.getOwnPropertyDescriptor(table, "class1Records")?.get).toBeDefined();
		const buffer = new GlyphBuffer();
		buffer.initFromCodepoints([5, 7], [0, 1], (cp) => cp);
		const [left, right] = buffer.positions;
		left!.xAdvance = 50;
		expect(applyKerningDirect(lookup, 5, 7, left!, right!)).toBe(!!(rows && columns));
		shaper.applyPairPosLookup({ gdef: null } as Font, buffer, lookup, false);
		expect(left!.xAdvance).toBe(50);
		expect(getKerning(lookup, 6, 7)).toBeNull();
	}
});

for (const freeze of [true, false]) {
	const state = freeze ? "frozen" : "sealed";
	test(state + " mark subtables expose their rows without losing edits", () => {
		const data = [
			1, 12, 18, 1, 24, 36, 1, 1, 5, 1, 1, 6, 1, 0, 6, 1, 10, -10,
			1, 4, 1, 25, -25,
		];
		const ligatures = [...data.slice(0, 18), 1, 4, ...data.slice(18)];
		for (const [table, key] of [
			[parseMarkBasePos(words(data), [0])[0]!, "baseArray"],
			[parseMarkMarkPos(words(data), [0])[0]!, "mark2Array"],
			[parseMarkLigaturePos(words(ligatures), [0])[0]!, "ligatureArray"],
		] as const) {
			const first = table[attachmentRows]!.read(0);
			if (freeze) Object.freeze(table);
			else Object.seal(table);
			const rows = Reflect.get(table, key);
			expect(rows[0]).toBe(first);
			expect(Reflect.get(table, key)).toBe(rows);
			const copy = { ...table, [key]: [] };
			expect(copy[attachmentRows]).toBeUndefined();
			expect(Reflect.get(copy, key)).toHaveLength(0);
			if (freeze) expect(() => Reflect.set(table, key, [])).toThrow(TypeError);
			else {
				Reflect.set(table, key, []);
				expect(Reflect.get(table, key)).toHaveLength(0);
			}
			expect(rows[0]).toBe(first);
		}
	});

	for (const [label, body] of [
		["explicit", [1, 12, 4, 0, 1, 18, 1, 1, 5, 1, 6, -19]],
		["class", [2, 18, 4, 0, 0, 0, 1, 1, -19, 1, 1, 5]],
	] as const) {
		test(state + " " + label + " kerning keeps public rows live", () => {
			const lookup = __testing.parseGposLookup(words([2, 0, 1, 8, ...body]));
			if (lookup?.type !== GposLookupType.Pair) throw new Error("expected pairs");
			const table = lookup.subtables[0]!;
			if (freeze) Object.freeze(table);
			else Object.seal(table);
			expect(getKerning(lookup, 5, 6)?.xAdvance1).toBe(-19);
			if (table.format === 1) {
				const rows = table.pairSets;
				expect(table.pairSets).toBe(rows);
				rows[0]!.pairValueRecords[0]!.value1.xAdvance = 13;
			} else {
				const rows = table.class1Records;
				expect(table.class1Records).toBe(rows);
				rows[0]!.class2Records[0]!.value1.xAdvance = 13;
			}
			expect(getKerning(lookup, 5, 6)?.xAdvance1).toBe(13);
			const key = table.format === 1 ? "pairSets" : "class1Records";
			const copy = { ...lookup, subtables: [{ ...table, [key]: [] }] };
			expect(getKerning(copy, 5, 6)).toBeNull();
			if (freeze) {
				expect(() => Reflect.set(table, key, [])).toThrow(TypeError);
				expect(getKerning(lookup, 5, 6)?.xAdvance1).toBe(13);
			} else {
				Reflect.set(table, key, []);
				expect(getKerning(lookup, 5, 6)).toBeNull();
			}
		});
	}
}

test("lazy mark anchors resolve variation offsets from the anchor in each subtable", () => {
	const data = [
		1, 12, 18, 1, 24, 46, 1, 1, 7, 1, 1, 6,
		1, 0, 6, 3, 1, 2, 10, 0, 3, 9, 0x8000,
		1, 4, 1, 101, 202,
	];
	const tables = parseMarkBasePos(words([0, ...data, ...data]), [2, 2 + 2 * data.length]);
	for (const table of tables.reverse()) {
		const base = table.baseArray[0]!.baseAnchors[0]!;
		const mark = table.markArray.markRecords[0]!.markAnchor;
		expect(base).toEqual({ xCoordinate: 101, yCoordinate: 202 });
		const pos = { xOffset: 100, yOffset: 200, xAdvance: 0, yAdvance: 0 };
		adjustMarkAnchor(pos, base, mark, (index) => {
			expect(index).toEqual({ deltaSetOuterIndex: 3, deltaSetInnerIndex: 9 });
			return 7;
		});
		expect(pos.xOffset).toBe(93);
	}
});

test("a failed lazy mark read preserves the other attachment array", () => {
	const data = [
		1, 12, 18, 1, 24, 30, 1, 1, 7, 1, 1, 6,
		1, 0, 0xffff, 1, 4, 1, 101, 202,
	];
	const table = parseMarkMarkPos(words(data), [0])[0]!;
	expect(() => table.mark1Array.markRecords).toThrow();
	expect(table.mark2Array[0]!.mark2Anchors[0]?.yCoordinate).toBe(202);
	expect(() => table.mark1Array.markRecords).toThrow();
});

test("simple attachment anchors preserve signed limits and respect the table boundary", () => {
	const data = [
		1, 12, 18, 1, 24, 36, 1, 1, 7, 1, 1, 6,
		1, 0, 6, 1, -32768, 32767, 1, 4, 1, 32767, -32768,
	];
	const table = parseMarkBasePos(words(data), [0])[0]!;
	expect(table.markArray.markRecords[0]!.markAnchor).toEqual({
		xCoordinate: -32768, yCoordinate: 32767,
	});
	expect(table.baseArray[0]!.baseAnchors[0]).toEqual({
		xCoordinate: 32767, yCoordinate: -32768,
	});
	const short = parseMarkBasePos(words(data, data.length * 2 - 1), [0])[0]!;
	expect(() => short.baseArray).toThrow();
	expect(short.markArray.markRecords[0]!.markAnchor.xCoordinate).toBe(-32768);
});

for (const state of ["frozen", "sealed"] as const) {
	test(`${state} empty class pair rows preserve shallow edit semantics`, () => {
		const lookup = __testing.parseGposLookup(words([
			2, 0, 1, 8, 2, 16, 0, 0, 0, 0, 1, 1, 1, 1, 5,
		]));
		if (lookup?.type !== GposLookupType.Pair) throw new Error("expected pairs");
		const table = lookup.subtables[0];
		if (table?.format !== 2) throw new Error("expected class pairs");
		const row = table.class1Records[0]!;
		if (state === "frozen") Object.freeze(row);
		else Object.seal(row);

		const cells = row.class2Records;
		expect(cells).toHaveLength(1);
		const replacement = [{ value1: { xAdvance: 12 }, value2: {} }];
		if (state === "frozen") {
			expect(() => {
				row.class2Records = replacement;
			}).toThrow(TypeError);
			expect(row.class2Records).toBe(cells);
			cells[0]!.value1.xAdvance = 19;
			expect(getKerning(lookup, 5, 7)?.xAdvance1).toBe(19);
		} else {
			row.class2Records = replacement;
			expect(row.class2Records).toBe(replacement);
			expect(getKerning(lookup, 5, 7)?.xAdvance1).toBe(12);
		}
	});
}

for (const [label, body, key] of [
	["explicit", [1, 12, 4, 0, 1, 18, 1, 1, 5, 1, 6, -19], "pairSets"],
	["class", [2, 18, 4, 0, 0, 0, 1, 1, -19, 1, 1, 5], "class1Records"],
] as const) {
	test(`a derived receiver cannot replace frozen ${label} pair records`, () => {
		const lookup = __testing.parseGposLookup(words([2, 0, 1, 8, ...body]));
		if (lookup?.type !== GposLookupType.Pair) throw new Error("expected pairs");
		const table = Object.freeze(lookup.subtables[0]!);
		const receiver = Object.seal(Object.assign(Object.create(table), { local: 0 }));
		expect(Object.isFrozen(receiver)).toBe(false);
		expect(getKerning(lookup, 5, 6)?.xAdvance1).toBe(-19);
		expect(() => Reflect.set(receiver, key, [])).toThrow(TypeError);
		expect(getKerning(lookup, 5, 6)?.xAdvance1).toBe(-19);
		expect(Reflect.get(receiver, key)).toBe(Reflect.get(table, key));
	});
}

test("a derived receiver can first read frozen explicit pair records", () => {
	const lookup = __testing.parseGposLookup(
		words([2, 0, 1, 8, 1, 12, 4, 0, 1, 18, 1, 1, 5, 1, 6, -19]),
	);
	if (lookup?.type !== GposLookupType.Pair) throw new Error("expected pairs");
	const table = lookup.subtables[0];
	if (table?.format !== 1) throw new Error("expected explicit pairs");
	Object.freeze(table);
	const receiver: typeof table = Object.create(table);
	const records = receiver.pairSets;
	expect(records).toBe(table.pairSets);
	expect(Object.hasOwn(receiver, "pairSets")).toBe(false);
	expect(records[0]!.pairValueRecords[0]!.value1.xAdvance).toBe(-19);
	expect(() => {
		receiver.pairSets = [];
	}).toThrow(TypeError);
	records[0]!.pairValueRecords[0]!.value1.xAdvance = 31;
	expect(getKerning(lookup, 5, 6)?.xAdvance1).toBe(31);
});

const markWords = [
	1, 12, 18, 1, 24, 36, 1, 1, 5, 1, 1, 6, 1, 0, 6, 1, 10, -10, 1, 4, 1,
	25, -25,
];
const markLigatureWords = [...markWords.slice(0, 18), 1, 4, ...markWords.slice(18)];
for (const [table, key] of [
	[parseMarkBasePos(words(markWords), [0])[0]!, "baseArray"],
	[parseMarkMarkPos(words(markWords), [0])[0]!, "mark2Array"],
	[parseMarkLigaturePos(words(markLigatureWords), [0])[0]!, "ligatureArray"],
] as const) {
	test(`a derived receiver can first read frozen ${key} records`, () => {
		const receiver = Object.create(Object.freeze(table));
		const rows = Reflect.get(receiver, key);
		expect(rows).toHaveLength(1);
		expect(rows).toBe(Reflect.get(table, key));
		expect(Object.hasOwn(receiver, key)).toBe(false);
		expect(() => Reflect.set(receiver, key, [])).toThrow(TypeError);
	});
}

for (const [label, body, initial] of [
	["packed", [2, 18, 4, 0, 0, 0, 1, 1, -19, 1, 1, 5], -19],
	["empty", [2, 16, 0, 0, 0, 0, 1, 1, 1, 1, 5], 0],
] as const) {
	test(`derived ${label} class pair replacements stay local`, () => {
		const lookup = __testing.parseGposLookup(words([2, 0, 1, 8, ...body]));
		if (lookup?.type !== GposLookupType.Pair) throw new Error("expected pairs");
		const table = lookup.subtables[0];
		if (table?.format !== 2) throw new Error("expected class pairs");
		Object.seal(table);
		const receiver: typeof table = Object.create(table);
		const derived = { ...lookup, subtables: [receiver] };
		const records = [
			{ class2Records: [{ value1: { xAdvance: 31 }, value2: {} }] },
		];
		expect(getKerning(lookup, 5, 6)?.xAdvance1).toBe(initial);
		expect(getKerning(derived, 5, 6)?.xAdvance1).toBe(initial);

		receiver.class1Records = records;
		expect(getKerning(lookup, 5, 6)?.xAdvance1).toBe(initial);
		expect(getKerning(derived, 5, 6)?.xAdvance1).toBe(31);
		expect(Object.getOwnPropertyDescriptor(receiver, "class1Records")).toEqual({
			value: records,
			enumerable: true,
			configurable: true,
			writable: true,
		});
		expect(receiver.class1Records).toBe(records);
		const sealed = Object.seal(
			Object.assign(Object.create(table), { local: 0 }),
		);
		expect(() => Reflect.set(sealed, "class1Records", records)).toThrow(
			TypeError,
		);
		const original = table.class1Records;
		const warm: typeof table = Object.create(table);
		expect(warm.class1Records).toBe(original);
		warm.class1Records = [];
		expect(getKerning({ ...lookup, subtables: [warm] }, 5, 6)).toBeNull();
		expect(getKerning(lookup, 5, 6)?.xAdvance1).toBe(initial);
		const inherited: typeof table = Object.create(receiver);
		records[0]!.class2Records[0]!.value1.xAdvance = 27;
		expect(
			getKerning({ ...lookup, subtables: [inherited] }, 5, 6)?.xAdvance1,
		).toBe(27);
		table.class1Records = [];
		expect(getKerning(lookup, 5, 6)).toBeNull();
		table.class1Records = original;
		expect(getKerning(lookup, 5, 6)?.xAdvance1).toBe(initial);
	});
}
