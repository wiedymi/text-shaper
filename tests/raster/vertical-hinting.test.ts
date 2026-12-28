import { expect, test } from "bun:test";
import type { Font } from "../../src/font/font.ts";
import { CompositeFlag } from "../../src/font/tables/glyf.ts";
import {
	rasterizeGlyph,
	rasterizeGlyphWithVariation,
} from "../../src/raster/rasterize.ts";
import { PixelMode } from "../../src/raster/types.ts";

// Set both bottom corners to the bottom phantom and both top corners to the
// top phantom. The four outline points precede the four metric points.
const useVerticalMetrics = Uint8Array.of(
	0, // SVTCA[y]
	0xb1,
	0,
	7,
	0x46,
	0x48, // GC[current], SCFS
	0xb1,
	1,
	7,
	0x46,
	0x48,
	0xb1,
	2,
	6,
	0x46,
	0x48,
	0xb1,
	3,
	6,
	0x46,
	0x48,
);

function fontWithMetrics(overrides = {}) {
	const box = {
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
		instructions: useVerticalMetrics,
	};
	const parent = {
		type: "composite",
		xMin: 0,
		yMax: 500,
		instructions: useVerticalMetrics,
	};
	const component = {
		glyphId: 1,
		flags: CompositeFlag.ArgsAreXYValues,
		arg1: 0,
		arg2: 0,
		transform: [1, 0, 0, 1],
	};
	return {
		isTrueType: true,
		hasHinting: true,
		unitsPerEm: 1000,
		maxp: {},
		ascender: 800,
		descender: -200,
		os2: { sTypoAscender: 850, sTypoDescender: -250 },
		vmtx: {
			vMetrics: [
				{ advanceHeight: 1000, topSideBearing: 0 },
				{ advanceHeight: 1000, topSideBearing: 200 },
				{ advanceHeight: 1200, topSideBearing: 400 },
				{ advanceHeight: 1200, topSideBearing: 400 },
				{ advanceHeight: 1000, topSideBearing: 200 },
			],
			topSideBearings: [200, 200],
		},
		advanceWidth: () => 600,
		leftSideBearing: () => 0,
		getGlyphBounds: () => null,
		getGlyph(id: number) {
			if (id === 1) return box;
			if (id === 7) return { type: "empty" };
			if (id >= 8 && id <= 10) {
				const donor = {
					...component,
					glyphId: id === 10 ? 8 : 7,
					flags: component.flags | CompositeFlag.UseMyMetrics,
				};
				return {
					...parent,
					instructions: id === 8 ? new Uint8Array() : parent.instructions,
					components: id === 8 ? [donor] : [{ ...component, glyphId: 4 }, donor],
				};
			}
			if (id === 4) {
				// Shift the top phantom by one pixel before metric inheritance.
				return { ...box, instructions: Uint8Array.of(0, 0xb1, 6, 64, 0x38) };
			}
			if (id === 5) {
				// Copy the X coordinate of each vertical phantom to a top corner's Y.
				return {
					...box,
					instructions: Uint8Array.of(
						1,
						0xb1,
						2,
						6,
						0x46,
						0,
						0x48,
						1,
						0xb1,
						3,
						7,
						0x46,
						0,
						0x48,
					),
				};
			}
			return {
				...parent,
				components: [
					{
						...component,
						glyphId: id === 6 ? 4 : 1,
						flags:
							component.flags | (id === 2 ? 0 : CompositeFlag.UseMyMetrics),
					},
				],
			};
		},
		...overrides,
	} as unknown as Font;
}

function extents(font: Font, id = 1, pixelMode = PixelMode.Mono) {
	const { bitmap, bearingY } = rasterizeGlyph(font, id, 20, {
		hinting: true,
		pixelMode,
	})!;
	return [bearingY, bitmap.rows];
}

for (const [source, overrides, top, height] of [
	["vmtx", {}, 14, 20],
	["OS/2", { vmtx: null }, 17, 22],
	["hhea", { vmtx: null, os2: null }, 16, 20],
] as const) {
	test(`glyph instructions read the vertical metrics from ${source}`, () => {
		expect(extents(fontWithMetrics(overrides))).toEqual([top, height]);
	});
}

test("a composite program reads its own or its component's vertical metrics", () => {
	const font = fontWithMetrics();
	expect(extents(font, 2)).toEqual([18, 24]);
	expect(extents(font, 3)).toEqual([14, 20]);
	expect(extents(font, 6)).toEqual([15, 21]);
	expect(extents(font, 6, PixelMode.Gray)).toEqual([14, 20]);
	expect(extents(font, 6)).toEqual([15, 21]);
});

test("hinted simple outlines follow edits to a long vertical metric", () => {
	const font = fontWithMetrics();
	const metric = font.vmtx!.vMetrics[1]!;
	expect(extents(font)).toEqual([14, 20]);
	metric.topSideBearing += 50;
	expect(extents(font)).toEqual([15, 20]);
	metric.advanceHeight += 100;
	expect(extents(font)).toEqual([15, 22]);
});

test("hinted composites follow a blank donor's trailing vertical metric", () => {
	const font = fontWithMetrics();
	const { vMetrics, topSideBearings } = font.vmtx!;
	topSideBearings[7 - vMetrics.length] = 300;
	const render = () => [7, 9, 10].map((id) => extents(font, id));
	expect(render()).toEqual([[0, 1], [6, 20], [6, 20]]);
	topSideBearings[7 - vMetrics.length] += 50;
	vMetrics.at(-1)!.advanceHeight -= 100;
	expect(render()).toEqual([[0, 1], [7, 18], [7, 18]]);
});

test("hinted outlines follow edits to the OS/2 fallback metrics", () => {
	const font = fontWithMetrics({ vmtx: null });
	expect(extents(font)).toEqual([17, 22]);
	font.os2!.sTypoAscender += 50;
	font.os2!.sTypoDescender -= 50;
	expect(extents(font)).toEqual([18, 24]);
});

test("hinted outlines follow edits to the hhea fallback metrics", () => {
	const metrics = { ascender: 800, descender: -200 };
	const font = Object.create(fontWithMetrics({ vmtx: null, os2: null }), {
		ascender: { get: () => metrics.ascender },
		descender: { get: () => metrics.descender },
	}) as Font;
	expect(extents(font)).toEqual([16, 20]);
	metrics.ascender -= 50;
	metrics.descender -= 50;
	expect(extents(font)).toEqual([15, 20]);
});

test("light grayscale hinting places vertical phantoms at half the advance", () => {
	const font = fontWithMetrics();
	expect(extents(font, 5, PixelMode.Gray)).toEqual([6, 6]);
	expect(extents(font, 5)).toEqual([0, 1]);
});

function variedMetrics(top: number, bottom: number, vvar?: [number, number]) {
	return fontWithMetrics({
		head: { flags: 2 },
		gvar: {
			glyphVariationData: [
				null,
				{
					tupleVariationHeaders: [
						{
							peakTuple: [1],
							pointNumbers: [6, 7],
							deltas: [
								{ x: 0, y: top },
								{ x: 0, y: bottom },
							],
						},
					],
				},
			],
		},
		vvar: vvar && {
			tsbMapping: { mapData: [{ outer: 0, inner: 0 }] },
			itemVariationStore: {
				variationRegions: [
					{ regionAxes: [{ startCoord: 0, peakCoord: 1, endCoord: 1 }] },
				],
				itemVariationData: [
					{
						itemCount: 2,
						regionIndexes: [0],
						deltaSets: [[vvar[0]], [vvar[1]]],
					},
				],
			},
		},
	});
}

function variedExtents(font: Font, weight: number) {
	const glyph = rasterizeGlyphWithVariation(font, 1, 20, [weight], {
		hinting: true,
		pixelMode: PixelMode.Mono,
	})!;
	return [glyph.bearingY, glyph.bitmap.rows, glyph.bitmap.buffer.some(Boolean)];
}

test("gvar can shift each vertical metric independently", () => {
	const font = variedMetrics(100, -200);
	for (const weight of [1, 0.5, 0])
		expect(variedExtents(font, weight)).toEqual([
			14 + weight * 2,
			20 + weight * 6,
			true,
		]);
});

test("VVAR supplies the vertical advance and signed bearing instead of gvar", () => {
	const font = variedMetrics(0, -500, [-300, 200]);
	expect(variedExtents(font, 1)).toEqual([8, 24, true]);
});

for (const source of ["gvar", "VVAR"]) {
	test(`${source} cannot turn the vertical advance negative`, () => {
		const font =
			source === "VVAR"
				? variedMetrics(0, 0, [0, -1200])
				: variedMetrics(0, 1200);
		expect(variedExtents(font, 0.5)).toEqual([14, 8, true]);
		expect(variedExtents(font, 1)).toEqual([0, 1, false]);
	});
}

for (const id of [5, 2]) {
	test(`gvar width changes leave the ${id === 5 ? "simple" : "composite"} vertical center in place`, () => {
		const base = fontWithMetrics();
		const reader = base.getGlyph(5);
		if (reader?.type !== "simple") throw new Error("Missing test glyph");
		const font = {
			...base,
			head: { flags: 2 },
			getGlyph(gid: number) {
				const glyph = base.getGlyph(gid);
				return {
					...glyph,
					instructions: gid === id ? reader.instructions : new Uint8Array(),
				};
			},
			gvar: {
				glyphVariationData: {
					[id]: {
						tupleVariationHeaders: [
							{
								peakTuple: [1],
								pointNumbers: [id === 5 ? 5 : 2],
								deltas: [{ x: 200, y: 0 }],
							},
						],
					},
				},
			},
		} as unknown as Font;
		// Only the right horizontal phantom moves. The glyph copies the
		// vertical phantoms' original x coordinate into the top edge.
		for (const weight of [0, 0.5, 1]) {
			const image = rasterizeGlyphWithVariation(font, id, 20, [weight], {
				hinting: true,
			});
			expect(image?.bearingY).toBe(6);
		}
	});
}

test("MD reads whole design coordinates for a varied vertical phantom", () => {
	const base = variedMetrics(1, 0);
	const font = {
		...base,
		unitsPerEm: 1024,
		vmtx: null,
		os2: { sTypoAscender: 512, sTypoDescender: -512 },
		getGlyph: () => ({
			...base.getGlyph(1),
			// Copy the original distance between point 6 and point 0 to the top edge.
			instructions: Uint8Array.of(
				0,
				0xb2,
				2,
				6,
				0,
				0x4a,
				0x48,
				0xb2,
				3,
				6,
				0,
				0x4a,
				0x48,
			),
		}),
	} as unknown as Font;
	const heights = [0.25, 0.5].map(
		(weight) =>
			rasterizeGlyphWithVariation(font, 1, 32, [weight], {
				hinting: true,
				hintTarget: "normal",
			})?.bearingY,
	);
	expect(heights).toEqual([16, 17]);
});
