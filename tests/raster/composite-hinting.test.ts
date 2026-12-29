import { expect, test } from "bun:test";
import type { Font } from "../../src/font/font.ts";
import { CompositeFlag } from "../../src/font/tables/glyf.ts";
import {
	rasterizeGlyph,
	rasterizeGlyphWithVariation,
} from "../../src/raster/rasterize.ts";

function compositeFont(cycle = false) {
	const contours = [
		[
			{ x: 0, y: 0, onCurve: true },
			{ x: 500, y: 0, onCurve: true },
			{ x: 500, y: 500, onCurve: true },
			{ x: 0, y: 500, onCurve: true },
		],
	];
	const component = {
		glyphId: cycle ? 2 : 1,
		flags: CompositeFlag.ArgsAreXYValues,
		arg1: 0,
		arg2: 0,
		transform: [1, 0, 0, 1],
	};
	// MPS followed by SCFS sets both right edge points to the point size.
	const instructions = Uint8Array.of(0xb0, 1, 0x4c, 0x48, 0xb0, 2, 0x4c, 0x48);
	return {
		isTrueType: true,
		hasHinting: true,
		unitsPerEm: 1000,
		ascender: 850,
		descender: -250,
		height: 1250,
		maxp: {},
		getGlyphBounds: () => null,
		getGlyphContours: () => null,
		getGlyphContoursAndBounds: () => null,
		getGlyph: (id: number) =>
			id === 1
				? { type: "simple", instructions, contours }
				: {
						type: "composite",
						instructions: new Uint8Array(),
						components: [component],
					},
		advanceWidth: () => 600,
		leftSideBearing: () => 0,
	} as unknown as Font;
}

for (const sizeMode of ["em", "height"] as const) {
	test(`hinted component inherits the parent point size in ${sizeMode} mode`, () => {
		const font = compositeFont();
		const draw = (id: number) =>
			rasterizeGlyph(font, id, 20, {
				hinting: true,
				hintTarget: "normal",
				sizeMode,
			});
		const simple = draw(1);
		expect(simple?.bitmap.width).toBe(20);
		expect(simple?.bitmap.rows).toBe(sizeMode === "height" ? 8 : 10);
		expect(draw(2)?.bitmap.width).toBe(20);
		expect(draw(2)).toEqual(simple);
	});
}

test("hinted cyclic composite reaches the normal empty-glyph fallback", () => {
	expect(
		rasterizeGlyph(compositeFont(true), 2, 20, { hinting: true }),
	).toBeNull();
});

test("fractional point sizes with distinct MPS values use distinct cached outlines", () => {
	const draw = (font: Font, size: number) =>
		rasterizeGlyph(font, 1, size, {
			hinting: true,
			hintTarget: "normal",
		})?.bitmap.width;
	const font = compositeFont();
	// MPS pushes an integer in 26.6 units. The two sizes give 1280 and 1281.
	expect(draw(font, 20.01)).toBe(20);
	expect(draw(compositeFont(), 20.02)).toBe(21);
	expect(draw(font, 20.02)).toBe(21);
	expect(draw(font, 20.01)).toBe(20);
});

test("a composite runs its own instructions after its children have been fitted", () => {
	const font = compositeFont();
	const getGlyph = font.getGlyph;
	font.getGlyph = (id) => {
		const glyph = getGlyph(id);
		if (glyph?.type === "composite") {
			// The child sets the width to 20. The parent sets the height to 15.
			glyph.instructions = Uint8Array.of(
				0x00,
				0xb9,
				0,
				2,
				3,
				192,
				0x48,
				0xb9,
				0,
				3,
				3,
				192,
				0x48,
			);
		}
		return glyph;
	};
	const result = rasterizeGlyph(font, 2, 20, {
		hinting: true,
		hintTarget: "normal",
	});
	expect(result?.bitmap.rows).toBe(15);
	expect(result?.bitmap.width).toBe(20);
});

test("light hinting rounds only the vertical component offset", () => {
	const font = compositeFont();
	const getGlyph = font.getGlyph;
	font.getGlyph = (id) => {
		const glyph = getGlyph(id);
		if (glyph?.type === "composite") {
			const part = glyph.components[0]!;
			part.flags |= CompositeFlag.RoundXYToGrid;
			part.arg1 = part.arg2 = 25; // Exactly half a pixel on each axis.
		}
		return glyph;
	};
	const draw = (hintTarget: "light" | "normal") =>
		rasterizeGlyph(font, 2, 20, { hinting: true, hintTarget })!;
	expect(draw("normal").bearingX).toBe(1);
	const light = draw("light");
	expect(light.bearingY).toBe(11);
	expect(light.bearingX).toBe(0);
	expect(light.bitmap.width).toBe(11);
});

test("PREP can disable grid fitting on both component axes", () => {
	const base = compositeFont();
	const font = {
		...base,
		prep: { instructions: Uint8Array.of(0xb1, 1, 1, 0x8e) },
		getGlyph(id: number) {
			const glyph = base.getGlyph(id);
			if (glyph?.type === "composite") {
				const part = glyph.components[0]!;
				part.flags |= CompositeFlag.RoundXYToGrid;
				part.arg1 = part.arg2 = 25;
			}
			return glyph;
		},
	} as unknown as Font;
	const unhinted = rasterizeGlyph(font, 2, 20)!;
	expect(unhinted.bitmap.rows).toBe(11);
	expect(rasterizeGlyph(font, 2, 20, { hinting: true })).toEqual(unhinted);
});

test("a component's shifted origin applies only with USE_MY_METRICS", () => {
	for (const inherit of [false, true]) {
		const font = compositeFont();
		const getGlyph = font.getGlyph;
		font.getGlyph = (id) => {
			const glyph = getGlyph(id);
			if (glyph?.type === "simple") {
				// Move the left phantom right by one pixel without moving the ink.
				glyph.instructions = Uint8Array.of(0xb1, 4, 64, 0x38);
			} else if (glyph?.type === "composite") {
				glyph.xMin = 0;
				if (inherit) glyph.components[0]!.flags |= CompositeFlag.UseMyMetrics;
			}
			return glyph;
		};
		const draw = (id: number) =>
			rasterizeGlyph(font, id, 20, {
				hinting: true,
				hintTarget: "normal",
			})!;
		expect(draw(1).bearingX).toBe(-1);
		expect(draw(2).bearingX).toBe(inherit ? -1 : 0);
		expect(draw(1).bearingX).toBe(-1);
	}
});

for (const hinting of [false, true]) {
	for (const [label, left, right, top, xx, xy, minX] of [
		["reflection", 1, 129, 128, -0.5, 0, -2],
		["shear", 0, 63, 65, 0.5, 0.5, 0],
	] as const) {
		test(`component ${label} rounds each signed product before translation (hinting ${hinting})`, () => {
			const base = compositeFont();
			const font = {
				...base,
				unitsPerEm: 640, // One design unit equals one 26.6 unit at 10 px.
				leftSideBearing: (id: number) =>
					id === 1 ? left : Math.min(0, Math.round(xx * right)),
				getGlyph(id: number) {
					const glyph = base.getGlyph(id);
					if (glyph?.type === "simple") {
						glyph.instructions = new Uint8Array();
						glyph.contours = [
							[
								{ x: left, y: 0, onCurve: true },
								{ x: right, y: 0, onCurve: true },
								{ x: right, y: top, onCurve: true },
								{ x: left, y: top, onCurve: true },
							],
						];
					} else if (glyph?.type === "composite") {
						glyph.xMin = Math.min(0, Math.round(xx * right));
						glyph.components[0]!.transform = [xx, 0, xy, 1];
					}
					return glyph;
				},
			} as unknown as Font;
			const image = rasterizeGlyph(font, 2, 10, { hinting })!;
			expect(image.bearingX).toBe(minX);
			expect(image.bitmap.width).toBe(2);
		});
	}
}

test("a child hinting error falls back to the whole outline without dropping its ink", () => {
	const font = compositeFont();
	const getGlyph = font.getGlyph;
	font.getGlyph = (id) => {
		const glyph = getGlyph(id === 3 ? 1 : id);
		if (glyph?.type === "simple") {
			glyph.instructions = id === 3 ? Uint8Array.of(0x21) : new Uint8Array();
		} else if (glyph?.type === "composite") {
			glyph.components.push({ ...glyph.components[0]!, glyphId: 3, arg1: 600 });
		}
		return glyph;
	};
	const whole = rasterizeGlyph(font, 2, 20)!;
	expect(whole.bitmap.width).toBe(22);
	expect(rasterizeGlyph(font, 2, 20, { hinting: true })).toEqual(whole);
	expect(rasterizeGlyph(font, 1, 20, { hinting: true })?.bitmap.width).toBe(10);
});

test("nondefault instances fit child instructions before the adjusted component offset", () => {
	const base = compositeFont();
	const shape = base.getGlyph(1);
	if (shape?.type !== "simple") throw new Error("Missing test rectangle");
	const font = {
		...base,
		head: { flags: 2 },
		gvar: {
			glyphVariationData: [
				null,
				null,
				{
					tupleVariationHeaders: [
						{ peakTuple: [1], pointNumbers: [0], deltas: [{ x: 100, y: 0 }] },
					],
				},
			],
		},
		getGlyphContoursWithVariation(id: number, [weight]: number[]) {
			return shape.contours.map((row) =>
				row.map((p) => ({
					...p,
					x: p.x + (id === 2 ? weight * 100 : 0),
				})),
			);
		},
	} as unknown as Font;
	for (const coord of [0, 1, 0.5, 0]) {
		const image = rasterizeGlyphWithVariation(font, 2, 20, [coord], {
			hinting: true,
			hintTarget: "normal",
		})!;
		expect(image.bearingX).toBe(2 * coord);
		expect(image.bitmap.width).toBe(20);
	}
});

test("unhinted ink uses the glyph's own bearing unless it inherits component metrics", () => {
	for (const inherit of [false, true]) {
		const base = compositeFont();
		const font = {
			...base,
			leftSideBearing: (id: number) => (id === 1 ? 50 : 100),
			getGlyph(id: number) {
				const glyph = base.getGlyph(id);
				if (!glyph || glyph.type === "empty") return glyph;
				glyph.xMin = 0;
				if (glyph.type === "simple") glyph.instructions = new Uint8Array();
				else if (inherit)
					glyph.components[0]!.flags |= CompositeFlag.UseMyMetrics;
				return glyph;
			},
		} as unknown as Font;
		expect(rasterizeGlyph(font, 1, 20, { hinting: true })?.bearingX).toBe(1);
		expect(rasterizeGlyph(font, 2, 20, { hinting: true })?.bearingX).toBe(
			inherit ? 1 : 2,
		);
		expect(rasterizeGlyph(font, 1, 20)?.bearingX).toBe(1);
		expect(rasterizeGlyph(font, 2, 20)?.bearingX).toBe(inherit ? 1 : 2);
	}
});
