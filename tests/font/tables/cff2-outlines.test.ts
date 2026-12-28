import { expect, test } from "bun:test";
import { Reader } from "../../../src/font/binary/reader.ts";
import { Font } from "../../../src/font/font.ts";
import { executeCff2CharString } from "../../../src/font/tables/cff-charstring.ts";
import {
	__testing,
	type Cff2Table,
	calculateVariationDelta,
} from "../../../src/font/tables/cff2.ts";

const adobe = await Font.fromFile("tests/fixtures/AdobeVFPrototype.otf");

test("CFF2 Private DICT resolves the local subroutine index", () => {
	expect(adobe.cff2?.fdArray[0]?.localSubrs?.length).toBe(542);
});

test("CFF2 Private DICT exposes default hints after blend", () => {
	const hints = adobe.cff2!.fdArray[0]!.private!;
	expect([hints.stdHW, hints.stdVW]).toEqual([55, 80]);
	expect(hints.stemSnapH).toEqual([40, 55]);
	expect(hints.stemSnapV).toEqual([80, 90]);
	expect(hints.otherBlues).toEqual([-250, -240]);
	expect(hints.blueValues).toEqual([
		-15, 0, 474, 487, 527, 540, 550, 563, 647, 660, 670, 685, 730, 750,
	]);
});

test("Private DICT blends preserve earlier operands and use the selected regions", () => {
	const store = charString([]).vstore!;
	store.itemVariationData.unshift({
		itemCount: 0,
		regionIndexCount: 0,
		regionIndexes: [],
		deltaSets: [],
	});
	// vsindex 1 selects one region. BlueValues gets 10, blend(20, -2),
	// 30 and blend(40, 1) as its four delta-encoded operands.
	const data = new Uint8Array([
		140, 22, 149, 159, 137, 140, 23, 169, 179, 140, 140, 23, 6,
	]);
	const hints = __testing.parseCff2PrivateDict(new Reader(data.buffer), store);
	expect(hints.blueValues).toEqual([10, 30, 60, 100]);
});

test("CFF2 variation offsets start after the store length", () => {
	const store = adobe.cff2!.vstore!;
	expect(store.variationRegionList.regionCount).toBe(5);
	expect(store.itemVariationData[0]?.regionIndexes).toEqual([0, 1, 2, 3, 4]);
	expect(store.itemVariationData[0]?.itemCount).toBe(0);
});

test("CFF2 draws Adobe A at the default, weight and contrast extremes", () => {
	// Compared with the fixture's unhinted FontTools RecordingPen paths.
	const id = adobe.glyphIdForChar("A");
	const defaults = adobe.getGlyphContours(id);
	expect(defaults?.[0]?.slice(0, 3).map(({ x, y }) => [x, y])).toEqual([
		[5, 0],
		[235, 0],
		[235, 40],
	]);
	expect(adobe.getGlyphContoursWithVariation(id, [0, 0])).toEqual(defaults);
	expect(adobe.getGlyphContoursWithVariation(id, [1, 0])?.[0]?.[2]).toEqual({
		x: 220,
		y: 59,
		onCurve: true,
	});
	expect(adobe.getGlyphContoursWithVariation(id, [0, 1])?.[0]?.[2]).toEqual({
		x: 233,
		y: 31,
		onCurve: true,
	});
});

function charString(bytes: number[]): Cff2Table {
	return {
		version: { major: 2, minor: 0 },
		topDict: {},
		charStrings: [Uint8Array.from(bytes)],
		globalSubrs: [],
		fdArray: [],
		fdSelect: null,
		vstore: {
			format: 1,
			variationRegionList: {
				axisCount: 2,
				regionCount: 1,
				regions: [
					{
						axes: [
							{ startCoord: 0, peakCoord: 1, endCoord: 1 },
							{ startCoord: 0, peakCoord: 0, endCoord: 0 },
						],
					},
				],
			},
			itemVariationData: [
				{
					itemCount: 0,
					regionIndexCount: 1,
					regionIndexes: [0],
					deltaSets: [],
				},
			],
		},
	};
}

test("CFF2 blends consume operands at default coordinates and ignore inactive axes", () => {
	// rmoveto(1 + delta(3), 2 + delta(4)), hlineto(10).
	const cff = charString([140, 141, 142, 143, 141, 16, 21, 149, 6]);
	expect(executeCff2CharString(cff, 0)?.[0]).toEqual([
		{ x: 1, y: 2, onCurve: true },
		{ x: 11, y: 2, onCurve: true },
	]);
	expect(executeCff2CharString(cff, 0, [1, 1])?.[0]?.[0]).toEqual({
		x: 4,
		y: 6,
		onCurve: true,
	});
});

test("CFF2 cyclic subroutines stop without overflowing the call stack", () => {
	const cff = charString([32, 29]);
	cff.globalSubrs.push(Uint8Array.of(32, 29));
	expect(executeCff2CharString(cff, 0)).toEqual([]);
});

test("CFF2 blends ignore a region axis crossing zero with a nonzero peak", () => {
	// hmoveto(10 + delta(20)), hlineto(10). Only the first axis participates.
	const cff = charString([149, 159, 140, 16, 22, 149, 6]);
	cff.vstore!.variationRegionList.regions[0]!.axes[1] = {
		startCoord: -1,
		peakCoord: 0.5,
		endCoord: 1,
	};
	expect(executeCff2CharString(cff, 0, [0.5, 0])?.[0]?.[0]?.x).toBe(20);
});

test("CFF2 variation deltas keep the valid axis when a peak is out of order", () => {
	const store = charString([]).vstore!;
	store.variationRegionList.regions[0]!.axes[1] = {
		startCoord: 0.75,
		peakCoord: 0.5,
		endCoord: 1,
	};
	store.itemVariationData[0]!.itemCount = 1;
	store.itemVariationData[0]!.deltaSets = [[20]];
	expect(calculateVariationDelta(store, 0, 0, [0.5, 0])).toBe(10);
});
