import { expect, test } from "bun:test";
import type { Font } from "../../src/font/font.ts";
import { CompositeFlag } from "../../src/font/tables/glyf.ts";
import { rasterizeGlyphWithVariation } from "../../src/raster/rasterize.ts";

// Place the right edge four pixels past the right phantom. A zero advance
// still draws a measurable rectangle, distinct from the unhinted fallback.
const setRightEdge = (point: number) => [
	0xb1,
	point,
	5,
	0x46, // GC[current]
	0xb8,
	1,
	0,
	0x60,
	0x48, // PUSHW 256, ADD, SCFS
];
const instructions = Uint8Array.of(...setRightEdge(1), ...setRightEdge(2));
const simple = {
	type: "simple",
	xMin: 0,
	yMax: 500,
	contours: [
		[
			{ x: 0, y: 0, onCurve: true },
			{ x: 500, y: 0, onCurve: true },
			{ x: 500, y: 500, onCurve: true },
			{ x: 0, y: 500, onCurve: true },
		],
	],
	instructions,
};
const composite = {
	type: "composite",
	xMin: 0,
	yMax: 500,
	components: [
		{
			glyphId: 1,
			flags: CompositeFlag.ArgsAreXYValues,
			arg1: 0,
			arg2: 0,
			transform: [1, 0, 0, 1],
		},
	],
	instructions,
};

const rightDelta = (point: number) => ({
	tupleVariationHeaders: [
		{ peakTuple: [1], pointNumbers: [point], deltas: [{ x: -700, y: 0 }] },
	],
});
const gvar = { glyphVariationData: [null, rightDelta(5), rightDelta(2)] };
const hvar = {
	itemVariationStore: {
		variationRegions: [
			{ regionAxes: [{ startCoord: 0, peakCoord: 1, endCoord: 1 }] },
		],
		itemVariationData: [
			{ itemCount: 3, regionIndexes: [0], deltaSets: [[0], [-700], [-700]] },
		],
	},
};

for (const metrics of [{ gvar }, { hvar }]) {
	for (const id of [1, 2]) {
		test(`${Object.keys(metrics)[0]} keeps the ${id === 1 ? "simple" : "composite"} advance nonnegative before hinting`, () => {
			const font = {
				isTrueType: true,
				hasHinting: true,
				unitsPerEm: 1000,
				head: { flags: 2 },
				maxp: {},
				getGlyphBounds: () => null,
				getGlyph: (gid: number) => (gid === 1 ? simple : composite),
				leftSideBearing: () => 0,
				advanceWidth: () => 600,
				...metrics,
			} as unknown as Font;
			const width = (weight: number) =>
				rasterizeGlyphWithVariation(font, id, 20, [weight], {
					hinting: true,
					hintTarget: "normal",
				})!.bitmap.width;
			expect(width(0)).toBe(16);
			expect(width(0.5)).toBe(9);
			expect(width(1)).toBe(4);
		});
	}
}

for (const point of [4, 5]) {
	test(`gvar preserves fractional ${point === 4 ? "left" : "right"} phantom coordinates through scaling`, () => {
		const font = {
			isTrueType: true,
			hasHinting: true,
			unitsPerEm: 1024,
			head: { flags: 0 },
			maxp: {},
			getGlyphBounds: () => null,
			getGlyph: () => simple,
			leftSideBearing: () => 0,
			advanceWidth: () => 256,
			gvar: {
				glyphVariationData: [
					{
						tupleVariationHeaders: [
							{
								peakTuple: [1],
								pointNumbers: [point],
								deltas: [{ x: 31, y: 0 }],
							},
						],
					},
				],
			},
		} as unknown as Font;
		const render = (weight: number) =>
			rasterizeGlyphWithVariation(font, 0, 32, [weight], {
				hinting: true,
				hintTarget: "normal",
			})!;
		// 15.5 units scale to 31/64 pixel, just below the rounding boundary.
		const half = render(0.5);
		expect(half.bearingX).toBe(0);
		expect(half.bitmap.width).toBe(12);
		const full = render(1);
		expect(full.bearingX).toBe(point === 4 ? -1 : 0);
		expect(full.bitmap.width).toBe(point === 4 ? 12 : 13);
	});
}

for (const offset of [true, false]) {
	test(`hinted composite rounds its ${offset ? "varied offset" : "phantom points"} before scaling`, () => {
		const x = offset ? 29 : 0;
		const tuple = offset
			? { peakTuple: [0.375], pointNumbers: [0], deltas: [{ x: 3, y: 0 }] }
			: {
					peakTuple: [1],
					pointNumbers: [1, 2],
					deltas: [
						{ x: 1, y: 0 },
						{ x: 2, y: 0 },
					],
				};
		const parent = {
			...composite,
			xMin: x,
			instructions: offset ? new Uint8Array() : instructions,
			components: [
				{
					...composite.components[0]!,
					arg1: x,
					flags: CompositeFlag.ArgsAreXYValues | CompositeFlag.RoundXYToGrid,
				},
			],
		};
		const font = {
			isTrueType: true,
			hasHinting: true,
			unitsPerEm: 1024,
			head: { flags: 0 },
			maxp: {},
			getGlyphBounds: () => null,
			getGlyph: (id: number) =>
				id === 2 ? parent : { ...simple, instructions: new Uint8Array() },
			leftSideBearing: (id: number) => (id === 2 ? x : 0),
			advanceWidth: () => 270,
			gvar: {
				glyphVariationData: [null, null, { tupleVariationHeaders: [tuple] }],
			},
		} as unknown as Font;
		const image = rasterizeGlyphWithVariation(
			font,
			2,
			offset ? 16 : 32,
			[offset ? 0.3125 : 0.5],
			{ hinting: true, hintTarget: "normal" },
		)!;
		// In 16.16, 3 times 5/6 is just under 2.5. The offset rounds to
		// 31/64 px. The other case has phantoms at 1 and 271 units.
		expect(image.bearingX).toBe(0);
		expect(image.bitmap.width).toBe(offset ? 8 : 12);
	});
}

test("hinted simple outlines use an edited advance in glyph instructions", () => {
	let advance = 600;
	const font = {
		isTrueType: true,
		hasHinting: true,
		unitsPerEm: 1000,
		maxp: {},
		getGlyphBounds: () => null,
		getGlyph: () => simple,
		leftSideBearing: () => 0,
		advanceWidth: () => advance,
	} as unknown as Font;
	const width = () =>
		rasterizeGlyphWithVariation(font, 1, 20, [0], {
			hinting: true,
			hintTarget: "normal",
		})!.bitmap.width;

	expect(width()).toBe(16);
	advance += 50;
	expect(width()).toBe(17);
});
