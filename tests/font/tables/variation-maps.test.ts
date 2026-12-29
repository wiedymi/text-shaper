import { expect, test } from "bun:test";
import { Reader } from "../../../src/font/binary/reader.ts";
import { Face } from "../../../src/font/face.ts";
import { Font } from "../../../src/font/font.ts";
import { calculateTupleScalar } from "../../../src/font/tables/gvar.ts";
import {
	getAdvanceWidthDelta,
	parseItemVariationStore,
	variationDelta,
} from "../../../src/font/tables/hvar.ts";
import {
	getCapHeightDelta,
	getMetricDelta,
	getXHeightDelta,
	MvarTags,
	parseMvar,
} from "../../../src/font/tables/mvar.ts";
import {
	getAdvanceHeightDelta,
	getBsbDelta,
	getTsbDelta,
	getVorgDelta,
	parseVvar,
} from "../../../src/font/tables/vvar.ts";
import { tag, Tags } from "../../../src/types.ts";

test("gvar ignores an invalid intermediate axis and keeps the other axis", () => {
	const scalar = (start: number, end: number) =>
		calculateTupleScalar([1, 0.5], [0.5, 0], [0, start], [1, end]);
	expect(scalar(-1, 1)).toBe(0.5);
	expect(scalar(0.75, 1)).toBe(0.5);
	expect(scalar(0, 0.25)).toBe(0.5);
	expect(scalar(0, 1)).toBe(0);
});

test("omitted variation axes use their normalized default coordinate", async () => {
	const font = await Font.fromFile("docs/public/fonts/Inter-Variable.ttf");
	const glyph = font.glyphIdForChar("A");
	const widthDelta = (coords: number[]) =>
		getAdvanceWidthDelta(font.hvar!, glyph, coords);
	expect(widthDelta([])).toBe(0);
	expect(widthDelta([0])).toBe(0);
	expect(widthDelta([1])).toBe(-75);
	expect(widthDelta([1, 0])).toBe(-75);
	expect(widthDelta([0, 1])).toBe(215);
	expect(getXHeightDelta(font.mvar!, [])).toBe(0);
});

test("Recursive rounds the stored x-height adjustment at a half design unit", async () => {
	const font = await Font.fromFile("docs/public/fonts/Recursive-Variable.ttf");
	const face = new Face(font);
	const mvar = font.mvar!;
	// At 16061, the two regions give (14 * 323 + 24 * 6137) / 6460.
	for (const [wght, normalized, delta] of [
		[984.95, 16060, 23],
		[985, 16061, 24],
		[985.05, 16062, 24],
	] as const) {
		face.setVariations({ wght });
		expect(face.normalizedCoords).toEqual([0, 0, normalized / 16384, 0, 0]);
		expect(getXHeightDelta(mvar, face.normalizedCoords)).toBe(delta);
		expect(getMetricDelta(mvar, MvarTags.xhgt, face.normalizedCoords)).toBe(
			delta,
		);
		expect(getMetricDelta(mvar, tag("ZZZZ"), face.normalizedCoords)).toBe(0);
	}
});

test("MVAR rounds a negative half-unit toward the higher integer", async () => {
	const font = await Font.fromFile(
		"docs/public/fonts/NotoSansArabic-Variable.ttf",
	);
	const mvar = font.mvar!;
	const heights = [-15361, -15360, -15359].map((weight) =>
		getXHeightDelta(mvar, [weight / 16384]),
	);
	expect(heights).toEqual([-8, -7, -7]);
	expect(getCapHeightDelta(mvar, [-15360 / 16384])).toBe(0);
});

function verticalVariation() {
	const view = new DataView(new ArrayBuffer(64));
	view.setUint16(0, 1);
	view.setUint32(4, 24);
	for (const offset of [8, 12, 16, 20]) view.setUint32(offset, 56);
	// ItemVariationStore with a one-axis region and two deltas.
	view.setUint16(24, 1);
	view.setUint32(26, 12);
	view.setUint16(30, 1);
	view.setUint32(32, 22);
	view.setUint16(36, 1);
	view.setUint16(38, 1);
	view.setUint16(42, 16384);
	view.setUint16(44, 16384);
	view.setUint16(46, 2);
	view.setUint16(50, 1);
	view.setInt8(54, 12);
	view.setInt8(55, 24);
	// A one-entry map selects the first delta for every glyph.
	view.setUint16(58, 1);
	return view;
}

test("all vertical metrics repeat the last delta-set mapping", () => {
	const vvar = parseVvar(new Reader(verticalVariation()));
	const read = [getAdvanceHeightDelta, getTsbDelta, getBsbDelta, getVorgDelta];
	expect(read.map((delta) => delta(vvar, 1, [1]))).toEqual([12, 12, 12, 12]);
});

test("a horizontal variation map does not reuse a delta for fractional glyph IDs", async () => {
	const font = await Font.fromFile("docs/public/fonts/Inter-Variable.ttf");
	const glyphId = font.numGlyphs - 1;
	const delta = (id: number) => getAdvanceWidthDelta(font.hvar!, id, [0, 1]);
	expect(delta(glyphId)).toBe(64);
	expect(delta(99999)).toBe(64);
	expect(delta(glyphId + 0.5)).toBe(0);
	expect(delta(Infinity)).toBe(0);
});

test("vertical variation maps repeat their last delta only for integer glyph IDs", () => {
	const vvar = parseVvar(new Reader(verticalVariation()));
	const helpers = [getAdvanceHeightDelta, getTsbDelta, getBsbDelta, getVorgDelta];
	for (const delta of helpers) {
		expect(delta(vvar, 0, [1])).toBe(12);
		expect(delta(vvar, 1, [1])).toBe(12);
		expect(delta(vvar, 0.5, [1])).toBe(0);
		expect(delta(vvar, Infinity, [1])).toBe(0);
	}
});

test("VVAR resolves the store and maps from the table start", () => {
	const data = verticalVariation();
	const offset = 16;
	const bytes = new Uint8Array(offset + data.byteLength);
	bytes.set(new Uint8Array(data.buffer), offset);
	const reader = new Reader(bytes.buffer);
	reader.seek(offset);
	const vvar = parseVvar(reader);
	const read = [getAdvanceHeightDelta, getTsbDelta, getBsbDelta, getVorgDelta];
	expect(read.map((delta) => delta(vvar, 1, [1]))).toEqual([12, 12, 12, 12]);
});

test("an omitted vertical metric axis is at its default", () => {
	const vvar = parseVvar(new Reader(verticalVariation()));
	expect(getAdvanceHeightDelta(vvar, 1, [])).toBe(0);
	expect(getAdvanceHeightDelta(vvar, 1, [1])).toBe(12);
});

test("VVAR four-byte mappings retain unsigned outer indices", () => {
	const data = verticalVariation();
	data.setUint8(57, 0x3f);
	data.setUint32(60, 0x80000001);
	const vvar = parseVvar(new Reader(data));
	expect(vvar.advanceHeightMapping?.mapData).toEqual([
		{ outer: 32768, inner: 1 },
	]);
});

test("VVAR rejects more word deltas than region indices", () => {
	const data = verticalVariation();
	data.setUint16(48, 2);
	expect(() => parseVvar(new Reader(data))).toThrow(RangeError);
});

test("MVAR rejects more word deltas than region indices", () => {
	const data = verticalVariation();
	data.setUint32(4, 8);
	data.setUint16(8, 1);
	data.setUint16(10, 24);
	data.setUint16(48, 2);
	expect(() => parseMvar(new Reader(data))).toThrow(RangeError);
});

test("an empty MVAR table has no variation store to read", async () => {
	const data = await Bun.file(
		"docs/public/fonts/Inter-Variable.ttf",
	).arrayBuffer();
	const record = Font.load(data).getTableRecord(Tags.MVAR)!;
	// Keep the version and record size. Set the count and store offset to zero.
	new DataView(data).setUint32(record.offset + 8, 0);
	const font = Font.load(data, { eagerTables: [Tags.MVAR] });
	expect(font.mvar?.valueRecords).toEqual([]);
	expect(font.mvar?.itemVariationStore.itemVariationData).toEqual([]);
	expect(getXHeightDelta(font.mvar!, [1, 1])).toBe(0);
	// Restoring a record makes the missing store invalid again.
	new DataView(data).setUint16(record.offset + 8, 1);
	expect(() => Font.load(data).mvar).toThrow(RangeError);
});

function mvarRecords(stride: number, store: number) {
	const offset = 3;
	const storeData = new Uint8Array(verticalVariation().buffer, 24, 32);
	const bytes = new Uint8Array(offset + store + storeData.length);
	const data = new DataView(bytes.buffer, offset);
	data.setUint16(0, 1);
	data.setUint16(2, 1);
	data.setUint16(6, stride);
	data.setUint16(8, 2);
	data.setUint16(10, store);
	data.setUint32(12, MvarTags.cpht);
	data.setUint32(12 + Math.max(8, stride), MvarTags.xhgt);
	data.setUint16(18 + Math.max(8, stride), 1);
	bytes.set(storeData, offset + store);
	const reader = new Reader(bytes.buffer);
	reader.seek(offset);
	return reader;
}

test("MVAR rejects a short stride before reading value records", () => {
	const reader = mvarRecords(7, 28);
	expect(() => parseMvar(reader)).toThrow(RangeError);
	expect(reader.offset).toBe(15);
});

test("MVAR does not read its store as part of the value records", () => {
	const reader = mvarRecords(8, 20);
	expect(() => parseMvar(reader)).toThrow(RangeError);
	expect(reader.offset).toBe(15);
});

test("MVAR reads positioned value records with extended strides", () => {
	const reader = mvarRecords(10, 34);
	const metrics = parseMvar(reader);
	expect(metrics.valueRecords.map(({ valueTag }) => valueTag)).toEqual([
		MvarTags.cpht,
		MvarTags.xhgt,
	]);
	expect(getCapHeightDelta(metrics, [1])).toBe(12);
	expect(getXHeightDelta(metrics, [1])).toBe(24);
	expect(reader.offset).toBe(35);
});

test("a null ItemVariationData offset contributes no metric variation", () => {
	const data = verticalVariation();
	data.setUint32(32, 0);
	const table = parseVvar(new Reader(data));
	expect(table.itemVariationStore.itemVariationData[0]?.itemCount).toBe(0);
	expect(getAdvanceHeightDelta(table, 0, [1])).toBe(0);
});

for (const state of ["frozen", "sealed"] as const) {
	test(`${state} variation data preserves independent shared-offset records`, () => {
		const bytes = new ArrayBuffer(35);
		const view = new DataView(bytes);
		// Two outer indices share one encoded dataset with one 24-unit delta.
		const words = [
			1, 0, 16, 2, 0, 26, 0, 26, 1, 1, 0, 16384, 16384, 1, 0, 1, 0,
		];
		words.forEach((word, index) => view.setUint16(index * 2, word));
		view.setInt8(34, 24);
		const store = parseItemVariationStore(new Reader(bytes));
		const data = store.itemVariationData;
		if (state === "frozen") Object.freeze(data);
		else Object.seal(data);

		const delta = (outer: number) => variationDelta(store, outer, 0, [1]);
		const replacement = { itemCount: 1, regionIndexes: [0], deltaSets: [[61]] };
		if (state === "frozen") {
			expect(() => {
				data[0] = replacement;
			}).toThrow(TypeError);
			expect(delta(0)).toBe(24);
			expect(delta(1)).toBe(24);
			data[0]!.deltaSets[0]![0] = 33;
			expect(delta(0)).toBe(33);
		} else {
			const receiver = Object.freeze(Object.create(data));
			expect(() => Reflect.set(receiver, "0", replacement)).toThrow(TypeError);
			expect(delta(0)).toBe(24);
			data[0] = replacement;
			expect(data[0]).toBe(replacement);
			expect(delta(0)).toBe(61);
		}
		expect(delta(1)).toBe(24);
	});
}

test("a derived variation data array can replace only its own records", () => {
	const bytes = new ArrayBuffer(35);
	const view = new DataView(bytes);
	// Two indices share the same encoded dataset with a 24-unit delta.
	const words = [
		1, 0, 16, 2, 0, 26, 0, 26, 1, 1, 0, 16384, 16384, 1, 0, 1, 0,
	];
	words.forEach((word, index) => view.setUint16(index * 2, word));
	view.setInt8(34, 24);
	const store = parseItemVariationStore(new Reader(bytes));
	const data = Object.seal(store.itemVariationData);
	const sealed = Object.seal(Object.assign(Object.create(data), { local: 0 }));
	const editable = Object.create(data);
	const replacement = { itemCount: 1, regionIndexes: [0], deltaSets: [[61]] };

	expect(Reflect.set(editable, "0", replacement)).toBe(true);
	expect(Object.hasOwn(editable, "0")).toBe(true);
	expect(editable[0]).toBe(replacement);
	expect(variationDelta(store, 0, 0, [1])).toBe(24);
	expect(() => Reflect.set(sealed, "0", replacement)).toThrow(TypeError);
	expect(variationDelta(store, 0, 0, [1])).toBe(24);
	expect(variationDelta(store, 1, 0, [1])).toBe(24);
});
