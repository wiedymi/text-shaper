import { expect, test } from "bun:test";
import { Font } from "../../src/font/font.ts";
import {
	rasterizeGlyph,
	rasterizeGlyphWithVariation,
} from "../../src/raster/rasterize.ts";

test("a subpixel size that rounds to zero does not use the initial hinting scale", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansSyriac-Regular.ttf");
	const glyph = font.glyphId(0x710);
	expect(font.hasHinting).toBe(true);
	const tiny = rasterizeGlyph(font, glyph, 0.25)!;
	expect(tiny.bitmap.width).toBe(1);
	expect(rasterizeGlyph(font, glyph, 0.25, { hinting: true })).toEqual(tiny);
	expect(
		rasterizeGlyph(font, glyph, 16, { hinting: true })?.bitmap.width,
	).toBeGreaterThan(1);
	expect(rasterizeGlyph(font, glyph, 0.25, { hinting: true })).toEqual(tiny);
});

const contours = [
	[
		{ x: 0, y: 0, onCurve: true },
		{ x: 500, y: 0, onCurve: true },
		{ x: 500, y: 500, onCurve: true },
		{ x: 0, y: 500, onCurve: true },
	],
];

const base = {
	isTrueType: true,
	hasHinting: true,
	unitsPerEm: 1000,
	maxp: {},
	getGlyphBounds: () => null,
	getGlyphContoursWithVariation: () => contours,
	advanceWidth: () => 600,
	leftSideBearing: () => 0,
};

test("variation rendering also skips grid fitting below one rounded pixel per em", () => {
	const font = {
		...base,
		getGlyph: () => ({
			type: "simple",
			contours,
			instructions: new Uint8Array(),
		}),
	} as unknown as Font;
	const draw = (hinting: boolean) =>
		rasterizeGlyphWithVariation(font, 1, 0.25, [0.5], { hinting });
	expect(draw(true)).toEqual(draw(false));
});

test("the font's instruction count is independent of its function count", () => {
	const width = (maxFunctionDefs: number) => {
		// IDEF 0x91 sets the two right edge points to 12 pixels.
		const font = {
			...base,
			maxp: { maxFunctionDefs, maxInstructionDefs: 1 },
			fpgm: {
				instructions: Uint8Array.of(
					0xb0,
					0x91,
					0x89,
					0xb0,
					1,
					0xb8,
					3,
					0,
					0x48,
					0xb0,
					2,
					0xb8,
					3,
					0,
					0x48,
					0x2d,
				),
			},
			getGlyph: () => ({
				type: "simple",
				contours,
				instructions: Uint8Array.of(0x91),
			}),
		} as unknown as Font;
		return rasterizeGlyph(font, 1, 20, {
			hinting: true,
			hintTarget: "normal",
		})?.bitmap.width;
	};
	expect(width(1)).toBe(12);
	expect(width(0)).toBe(12);
});

test("a low maxp function count keeps grid fitting available for legacy fonts", () => {
	// Brush Script declares ten functions and supplies sixteen. Two suffice here.
	const font = {
		...base,
		maxp: { maxFunctionDefs: 1, maxInstructionDefs: 0 },
		fpgm: {
			instructions: Uint8Array.of(
				0xb0,
				0,
				0x2c,
				0x2d, // Empty function 0.
				0xb0,
				1,
				0x2c,
				0xb8,
				3,
				0,
				0x48,
				0x2d, // Function 1 sets x to 12 px.
			),
		},
		getGlyph: () => ({
			type: "simple",
			contours,
			instructions: Uint8Array.of(0xb1, 1, 1, 0x2b, 0xb1, 2, 1, 0x2b),
		}),
	} as unknown as Font;
	expect(rasterizeGlyph(font, 1, 20)?.bitmap.width).toBe(10);
	expect(
		rasterizeGlyph(font, 1, 20, { hinting: true, hintTarget: "normal" })?.bitmap
			.width,
	).toBe(12);
});

test("a varied bearing without an HVAR side bearing map also positions the raster", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansSyriac-Regular.ttf");
	const id = font.glyphId(0x710);
	// The leftmost point is at 45 units for weight 900 and 73 at the default weight.
	expect(font.unitsPerEm).toBe(1000);
	expect(font.leftSideBearing(id)).toBe(73);
	expect(font.hvar?.lsbMapping).toBeNull();
	for (const hintTarget of ["normal", "light"] as const) {
		const options = { hinting: true, hintTarget };
		expect(rasterizeGlyph(font, id, 64, options)?.bearingX).toBe(4);
		expect(
			rasterizeGlyphWithVariation(font, id, 64, [1], options)?.bearingX,
		).toBe(2);
		expect(rasterizeGlyph(font, id, 64, options)?.bearingX).toBe(4);
	}
});

test("without HVAR a glyph program reads the varied advance from gvar", () => {
	const font = {
		...base,
		head: { flags: 2 },
		gvar: {
			glyphVariationData: [
				null,
				{
					tupleVariationHeaders: [
						{ peakTuple: [1], pointNumbers: [5], deltas: [{ x: 100, y: 0 }] },
					],
				},
			],
		},
		getGlyph: () => ({
			type: "simple",
			contours,
			xMin: 0,
			// Copy the right phantom point to both points on the right edge.
			instructions: Uint8Array.of(
				0xb1,
				1,
				5,
				0x46,
				0x48,
				0xb1,
				2,
				5,
				0x46,
				0x48,
			),
		}),
	} as unknown as Font;
	for (const coord of [0, 1, 0.5, 0]) {
		const glyph = rasterizeGlyphWithVariation(font, 1, 20, [coord], {
			hinting: true,
			hintTarget: "normal",
		});
		expect(glyph?.bitmap.width).toBe(12 + 2 * coord);
	}
});

test("fractional variation deltas are scaled before rounding to the pixel grid", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansSyriac-Regular.ttf");
	const id = font.glyphId(0x713);
	const right = () =>
		Math.max(
			...font
				.getGlyphContoursWithVariation(id, [0.5])!
				.flat()
				.map((p) => p.x),
		);
	// The font API rounds 1400.5 to 1401. For rasterization it scales to 896/64 px.
	expect(right()).toBe(1401);
	for (const hintTarget of ["normal", "light"] as const) {
		const glyph = rasterizeGlyphWithVariation(font, id, 10, [0.5], {
			hinting: true,
			hintTarget,
		});
		expect(glyph?.bitmap.width).toBe(14);
	}
	expect(right()).toBe(1401);
});

test("an unhinted negative half step uses the same signed scale as a glyph without instructions", () => {
	const font = {
		...base,
		unitsPerEm: 1280,
		getGlyph: () => ({
			type: "simple",
			xMin: 0,
			contours: [
				[
					{ x: 0, y: -129, onCurve: true },
					{ x: 256, y: -129, onCurve: true },
					{ x: 256, y: 0, onCurve: true },
					{ x: 0, y: 0, onCurve: true },
				],
			],
			instructions: new Uint8Array(),
		}),
	} as unknown as Font;
	// -64.5 in 26.6 units rounds to -65, just below the first pixel.
	const fitted = rasterizeGlyph(font, 1, 10, { hinting: true })!;
	expect(fitted.bitmap.rows).toBe(2);
	expect(rasterizeGlyph(font, 1, 10)).toEqual(fitted);
});

test("a glyph program can run without a font or control value program", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansCoptic-Regular.ttf");
	const id = font.glyphId(0x2c80);
	const glyph = font.getGlyph(id);
	const maxp = font.maxp;
	if (glyph?.type !== "simple" || !("maxSizeOfInstructions" in maxp)) {
		throw new Error("Expected a simple TrueType glyph");
	}
	expect(font.fpgm).toBeNull();
	expect(font.prep).toBeNull();
	// The program uses only the glyph zone. Shift the left phantom one pixel.
	glyph.instructions = Uint8Array.of(
		0xb1,
		glyph.contours.flat().length,
		64,
		0x38,
	);
	maxp.maxStackElements = 2;
	maxp.maxSizeOfInstructions = glyph.instructions.length;
	expect(font.hasHinting).toBe(true);
	const plain = rasterizeGlyph(font, id, 20)!;
	const fitted = rasterizeGlyph(font, id, 20, {
		hinting: true,
		hintTarget: "normal",
	})!;
	expect(fitted.bearingX).toBe(plain.bearingX - 1);
});

test("a stale instruction limit alone must not grid-fit an unhinted font", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansCoptic-Regular.ttf");
	const maxp = font.maxp;
	if (!("maxSizeOfInstructions" in maxp)) throw new Error("Expected maxp 1.0");
	maxp.maxSizeOfInstructions = 1477;
	const id = font.glyphId(0x2c80);
	const plain = rasterizeGlyph(font, id, 9.5)!;
	expect(plain.bitmap.rows).toBe(8);
	const requested = rasterizeGlyph(font, id, 9.5, { hinting: true })!;
	expect(requested.bitmap.rows).toBe(plain.bitmap.rows);
	expect(requested).toEqual(plain);
	expect(font.hasHinting).toBe(false);
});

test("glyph-only programs can be found before any outlines are loaded", async () => {
	for (const record of [
		// One contour ending at point 0, then a one-byte program and its point flag.
		[0, 1, ...Array(8).fill(0), 0, 0, 0, 1, 0x18, 0x31],
		// The first component signals a program after both component matrices.
		[
			0xff,
			0xff,
			...Array(8).fill(0),
			0x01,
			0x2b,
			0,
			34,
			0,
			0,
			0,
			0,
			0x40,
			0,
			0,
			0x82,
			0,
			35,
			0,
			0,
			0x40,
			0,
			0,
			0,
			0,
			0,
			0x40,
			0,
			0,
			1,
			0x18,
		],
	]) {
		const font = await Font.fromFile(
			"tests/fixtures/NotoSansCoptic-Regular.ttf",
		);
		const maxp = font.maxp;
		if (!("maxSizeOfInstructions" in maxp))
			throw new Error("Expected maxp 1.0");
		maxp.maxSizeOfInstructions = 1;
		const reader = font.glyf!.reader;
		const offset = font.loca!.offsets[33]!;
		reader.slice(offset, record.length).bytes(record.length).set(record);
		expect(font.hasHinting).toBe(true);
		expect(reader.offset).toBe(0);
		const glyph = font.getGlyph(33)!;
		expect(glyph.type !== "empty" && [...glyph.instructions]).toEqual([0x18]);
	}
});

for (const sparse of [true, false]) {
	test(`hinted gvar uses 16.16 precision for ${sparse ? "interpolated points" : "tuple weights"}`, () => {
		// At this scale one design unit is 1/64 pixel. Copy point 1 to
		// the two upper corners and return point 1 to the baseline.
		const glyph = {
			type: "simple",
			xMin: 0,
			yMax: sparse ? 348 : 318,
			contours: [
				[
					{ x: 0, y: 0, onCurve: true },
					{ x: 512, y: sparse ? 221 : 318, onCurve: true },
					{ x: 512, y: sparse ? 348 : 318, onCurve: true },
					{ x: 0, y: sparse ? 348 : 318, onCurve: true },
				],
			],
			instructions: Uint8Array.of(
				0,
				0xb1,
				2,
				1,
				0x46,
				0x48,
				0xb1,
				3,
				1,
				0x46,
				0x48,
				0xb1,
				1,
				0,
				0x48,
			),
		};
		const tuple = {
			peakTuple: [sparse ? 1 : 0.375],
			pointNumbers: sparse ? [0, 2] : null,
			deltas: (sparse ? [0, 459] : [0, 1539, 1539, 1539, 0, 0, 0, 0]).map(
				(y) => ({ x: 0, y }),
			),
		};
		const font = {
			...base,
			unitsPerEm: 2048,
			head: { flags: 2 },
			getGlyph: () => glyph,
			gvar: { glyphVariationData: [{ tupleVariationHeaders: [tuple] }] },
		} as unknown as Font;
		const raster = rasterizeGlyphWithVariation(
			font,
			0,
			32,
			[sparse ? 1 : 0.3125],
			{
				hinting: true,
				hintTarget: "normal",
			},
		);
		// FreeType yields 513/64 and 1600/64 pixels, respectively.
		expect(raster?.bitmap.rows).toBe(sparse ? 9 : 25);
	});
}
