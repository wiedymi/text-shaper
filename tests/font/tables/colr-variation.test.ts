import { expect, test } from "bun:test";
import { Reader } from "../../../src/font/binary/reader.ts";
import {
	type ColrTable,
	getColorVariationDelta,
	PaintFormat,
	parseColr,
} from "../../../src/font/tables/colr.ts";

function colorTable(varIdxMap?: number[]): ColrTable {
	return {
		version: 1,
		baseGlyphRecords: [],
		layerRecords: [],
		varIdxMap,
		itemVariationStore: {
			format: 1,
			variationRegionListOffset: 12,
			itemVariationDataCount: 1,
			itemVariationDataOffsets: [22],
			variationRegions: [
				{ regionAxes: [{ startCoord: 0, peakCoord: 1, endCoord: 1 }] },
			],
			itemVariationData: [
				{
					itemCount: 2,
					wordDeltaCount: 1,
					regionIndexCount: 1,
					regionIndexes: [0],
					deltaSets: [[50], [80]],
				},
			],
		},
	};
}

test("COLR treats missing index maps as identity mappings", () => {
	expect(getColorVariationDelta(colorTable(), 1, [0.5])).toBe(40);
});

test("COLR keeps the default color when a participating axis is omitted", () => {
	expect(getColorVariationDelta(colorTable(), 1, [])).toBe(0);
});

test("COLR repeats the last mapping except for the no-variation sentinel", () => {
	const table = colorTable([1]);
	expect(getColorVariationDelta(table, 3, [1])).toBe(80);
	expect(getColorVariationDelta(table, 0xffffffff, [1])).toBe(0);
});

test("COLR ignores an axis with zero peak even if its range is nonzero", () => {
	const table = colorTable([0]);
	table.itemVariationStore!.variationRegions[0]!.regionAxes[0] = {
		startCoord: -1,
		peakCoord: 0,
		endCoord: 1,
	};
	expect(getColorVariationDelta(table, 0, [0.5])).toBe(50);
});

test("COLR index map stores entry size separately from inner bit count", () => {
	const buffer = new ArrayBuffer(42);
	const view = new DataView(buffer);
	view.setUint16(0, 1);
	view.setUint32(26, 34);
	new Uint8Array(buffer, 34).set([0, 0x13, 0, 2, 0, 0x12, 0, 0x23]);
	expect(parseColr(new Reader(view)).varIdxMap).toEqual([0x10002, 0x20003]);
});

function colorStore(firstOffset: number, wordCount: number): Reader {
	const view = new DataView(new ArrayBuffer(34 + 36));
	view.setUint16(0, 1);
	view.setUint32(30, 34);
	// Two outer indices, a one-axis region and one signed delta.
	const words = [
		1,
		0,
		16,
		2,
		0,
		firstOffset,
		0,
		26,
		1,
		1,
		0,
		0x4000,
		0x4000,
		1,
		wordCount,
		1,
		0,
		42,
	];
	for (const [index, word] of words.entries()) {
		view.setUint16(34 + 2 * index, word);
	}
	return new Reader(view);
}

test("a null COLR variation offset leaves later outer indices in place", () => {
	const table = parseColr(colorStore(0, 1));
	expect(getColorVariationDelta(table, 0, [1])).toBe(0);
	expect(getColorVariationDelta(table, 0x10000, [1])).toBe(42);
});

test("COLR rejects more word deltas than region indices", () => {
	expect(() => parseColr(colorStore(26, 2))).toThrow(RangeError);
});

function layer(data: number[]) {
	const view = new DataView(new ArrayBuffer(42 + data.length));
	view.setUint16(0, 1);
	view.setUint32(18, 34);
	view.setUint32(34, 1);
	view.setUint32(38, 8);
	new Uint8Array(view.buffer, 42).set(data);
	return parseColr(new Reader(view)).layerList![0]!;
}

for (const [format, n] of [
	[PaintFormat.VarLinearGradient, 6],
	[PaintFormat.VarRadialGradient, 6],
	[PaintFormat.VarSweepGradient, 4],
] as const) {
	test(`variable gradient ${format} reads each color stop's four-byte variation index`, () => {
		const paint = layer([
			format,
			0,
			0,
			n * 2 + 8,
			...Array(n * 2).fill(0),
			0,
			0,
			0,
			23,
			0,
			0,
			2,
			0,
			0,
			0,
			3,
			0x40,
			0,
			0,
			0,
			0,
			5,
			0x40,
			0,
			0,
			9,
			0x40,
			0,
			0,
			0,
			0,
			7,
		]);
		if (!("colorLine" in paint)) throw new Error("Expected a gradient");
		expect(paint.colorLine.colorStops[1]).toEqual({
			stopOffset: 1,
			paletteIndex: 9,
			alpha: 1,
			varIndexBase: 7,
		});
		expect(paint).toHaveProperty("varIndexBase", 23);
	});
}

const solid = [PaintFormat.Solid, 0, 2, 0x40, 0];
test("variable affine transform reads variation index after the six fixed values", () => {
	const paint = layer([
		PaintFormat.VarTransform,
		0,
		0,
		35,
		0,
		0,
		7,
		...Array(24).fill(0),
		0,
		0,
		0,
		12,
		...solid,
	]);
	expect(paint).toHaveProperty("transform.varIndexBase", 12);
});

for (const [format, n] of [
	[PaintFormat.VarTranslate, 2],
	[PaintFormat.VarScale, 2],
	[PaintFormat.VarScaleAroundCenter, 4],
	[PaintFormat.VarScaleUniform, 1],
	[PaintFormat.VarScaleUniformAroundCenter, 3],
	[PaintFormat.VarRotate, 1],
	[PaintFormat.VarRotateAroundCenter, 3],
	[PaintFormat.VarSkew, 2],
	[PaintFormat.VarSkewAroundCenter, 4],
] as const) {
	test(`variable transform ${format} keeps the variation index and child paint`, () => {
		const paint = layer([
			format,
			0,
			0,
			8 + 2 * n,
			...Array(2 * n).fill(0),
			0,
			1,
			0,
			3,
			...solid,
		]);
		expect(paint).toHaveProperty("varIndexBase", 0x10003);
		expect(paint).toHaveProperty("paint.paletteIndex", 2);
	});
}
