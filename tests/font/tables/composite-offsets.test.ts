import { expect, test } from "bun:test";
import { Reader } from "../../../src/font/binary/reader.ts";
import { Font } from "../../../src/font/font.ts";
import {
	CompositeFlag,
	getGlyphContours,
	getGlyphContoursWithVariation,
	parseGlyf,
} from "../../../src/font/tables/glyf.ts";
import type { GvarTable } from "../../../src/font/tables/gvar.ts";

const miao = await Font.fromFile("tests/fixtures/NotoSansMiao-Regular.ttf");

for (const [cp, x, y] of [
	[0x16f82, 0, 258],
	[0x16f87, 128, -9],
] as const) {
	test(`Noto Sans Miao U+${cp.toString(16)} keeps its reflected component in the glyph bounds`, () => {
		const id = miao.glyphId(cp);
		const result = miao.getGlyphContoursAndBounds(id);
		// The first point matches FontTools' flattened glyf coordinates.
		expect(result?.contours[0]?.[0]).toMatchObject({ x, y });
		expect(result?.bounds).toEqual(miao.getGlyphBounds(id));
		expect(miao.getGlyphContours(id)).toEqual(result?.contours ?? null);
	});
}

function composite(offsetFlags: number, attach = false) {
	// Glyph 0 has one point (4,6). Glyph 1 places it at half scale
	// with offset (10,20), optionally aligning another copy to point 0.
	const point = [0, 1, 0, 4, 0, 6, 0, 4, 0, 6, 0, 0, 0, 0, 0x37, 4, 6, 0];
	const flags =
		CompositeFlag.ArgsAreXYValues |
		CompositeFlag.WeHaveAScale |
		offsetFlags |
		(attach ? CompositeFlag.MoreComponents : 0);
	const header = [0xff, 0xff, 0, 0, 0, 0, 0, 12, 0, 23];
	const component = [flags >> 8, flags & 0xff, 0, 0, 10, 20, 0x20, 0];
	const data = Uint8Array.of(
		...point,
		...header,
		...component,
		...(attach ? [0, 0, 0, 0, 0, 0] : []),
	);
	const glyf = parseGlyf(new Reader(data.buffer));
	const loca = { isShort: false, offsets: [0, point.length, data.length] };
	return { glyf, loca };
}

for (const [flags, x, y] of [
	[0, 12, 23],
	[CompositeFlag.ScaledComponentOffset, 7, 13],
	[CompositeFlag.UnscaledComponentOffset, 12, 23],
	[
		CompositeFlag.ScaledComponentOffset | CompositeFlag.UnscaledComponentOffset,
		12,
		23,
	],
] as const) {
	test(`component offset flags 0x${flags.toString(16)} select the offset coordinate system`, () => {
		const { glyf, loca } = composite(flags);
		expect(getGlyphContours(glyf, loca, 1)[0]?.[0]).toMatchObject({ x, y });
	});
}

const gvar: GvarTable = {
	majorVersion: 1,
	minorVersion: 0,
	axisCount: 1,
	sharedTupleCount: 0,
	sharedTuples: [],
	glyphVariationData: [
		{ tupleVariationHeaders: [] },
		{
			tupleVariationHeaders: [
				{
					variationDataSize: 0,
					tupleIndex: 0,
					peakTuple: [1],
					intermediateStartTuple: null,
					intermediateEndTuple: null,
					serializedData: new Uint8Array(0),
					pointNumbers: [0, 1],
					deltas: [
						{ x: 6, y: 8 },
						{ x: 10, y: 12 },
					],
				},
			],
		},
	],
};

test("gvar adjusts XY offsets before scaling the component", () => {
	const { glyf, loca } = composite(CompositeFlag.ScaledComponentOffset, true);
	const contours = getGlyphContoursWithVariation(glyf, loca, gvar, 1, [1]);
	// ((4,6) + (10,20) + (6,8)) / 2
	expect(contours[0]?.[0]).toMatchObject({ x: 10, y: 17 });
});

test("point-aligned components ignore their own gvar offset deltas", () => {
	const { glyf, loca } = composite(CompositeFlag.UnscaledComponentOffset, true);
	const contours = getGlyphContoursWithVariation(glyf, loca, gvar, 1, [1]);
	expect(contours[0]?.[0]).toMatchObject({ x: 18, y: 31 });
	expect(contours[1]?.[0]).toEqual(contours[0]?.[0]);
});
