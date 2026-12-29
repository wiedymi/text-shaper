import { expect, test } from "bun:test";
import { Font } from "../../src/font/font.ts";
import type { GlyphPath } from "../../src/render/path.ts";
import { CellBuffer } from "../../src/raster/cell.ts";
import { GrayRaster } from "../../src/raster/gray-raster.ts";
import { decomposePath } from "../../src/raster/outline-decompose.ts";
import {
	bitmapToGray,
	rasterizeGlyph,
	rasterizeGlyphWithVariation,
	rasterizePath,
	rasterizeText,
} from "../../src/raster/rasterize.ts";
import {
	createBitmap,
	FillRule,
	PixelMode,
	type Span,
} from "../../src/raster/types.ts";

function rectangle(left: number, right: number): GlyphPath {
	return {
		bounds: null,
		commands: [
			{ type: "M", x: left, y: 0 },
			{ type: "L", x: right, y: 0 },
			{ type: "L", x: right, y: 1 },
			{ type: "L", x: left, y: 1 },
			{ type: "Z" },
		],
	};
}

for (const pixelMode of [PixelMode.Gray, PixelMode.RGBA]) {
	test(`left clipping retains winding in ${PixelMode[pixelMode]}`, () => {
		const bitmap = rasterizePath(rectangle(-4, 2), {
			width: 4,
			height: 1,
			scale: 1,
			flipY: false,
			pixelMode,
		});
		expect(bitmapToGray(bitmap)).toEqual(Uint8Array.of(255, 255, 0, 0));
	});
}

function clippedRaster(left: number, right: number) {
	const raster = new GrayRaster();
	raster.setClip(left, 0, right, 1);
	raster.setBandBounds(0, 1);
	raster.reset();
	decomposePath(raster, rectangle(0, 8), 1, 0, 0, false);
	return raster;
}

test("a clip box inside the contour fills only that box", () => {
	const bitmap = createBitmap(8, 1);
	clippedRaster(2, 5).sweep(bitmap);
	expect(bitmap.buffer).toEqual(Uint8Array.of(0, 0, 255, 255, 255, 0, 0, 0));
});

for (const sweep of ["sweepSpans", "sweepDirect"] as const) {
	test(`${sweep} completes a span at the right clip boundary`, () => {
		const spans: Span[] = [];
		clippedRaster(0, 5)[sweep]((_, row) => spans.push(...row));
		expect(spans.reduce((total, s) => total + s.len, 0)).toBe(5);
	});
	test(`${sweep} ignores stale rows after shrinking the band`, () => {
		const raster = new GrayRaster();
		raster.setClip(0, 0, 12, 4);
		raster.setBandBounds(0, 4);
		decomposePath(raster, rectangle(0, 8), 1, 0, 2, false);
		raster.setBandBounds(0, 1);
		raster.reset();
		const rows: number[] = [];
		raster[sweep]((y) => rows.push(y));
		expect(rows).toEqual([]);
	});
}

test("sweepDirect clips both ends of interior spans", () => {
	const spans: Span[] = [];
	clippedRaster(0, 10).sweepDirect(
		(_, row) => spans.push(...row),
		FillRule.NonZero,
		2,
		5,
	);
	expect(spans).toEqual([{ x: 2, len: 3, coverage: 255 }]);
});

test("starting another band clears row links and the current cell", () => {
	const cells = new CellBuffer();
	cells.setBandBounds(0, 4);
	cells.setCurrentCellPixel(0, 2);
	cells.addArea(1, 1);
	cells.setBandBounds(0, 1);
	expect(cells.getCellsForRow(2)).toEqual([]);
	expect([...cells.iterateCells()]).toEqual([]);
	expect([...cells.iterateScanlines()]).toEqual([]);
	expect([...cells.iterateRowCells(2)]).toEqual([]);
});

test("starting a band at the same point records a fresh cell", () => {
	const cells = new CellBuffer();
	cells.setBandBounds(0, 1);
	cells.setCurrentCellPixel(0, 0);
	cells.setBandBounds(0, 1);
	cells.setCurrentCellPixel(0, 0);
	expect(cells.getCellsForRow(0)).toHaveLength(1);
});

const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
for (const char of ["j", "\u0301"]) {
	test(`Inter U+${char.codePointAt(0)!.toString(16)} does not need padding to show its full ink`, () => {
		const plain = rasterizeText(font, char, 64)!;
		const padded = rasterizeText(font, char, 64, { padding: 24 })!;
		const ink = (bytes: Uint8Array) =>
			bytes.reduce((sum, byte) => sum + byte, 0);
		expect(ink(padded.buffer)).toBeGreaterThan(0);
		expect(ink(plain.buffer)).toBe(ink(padded.buffer));
	});
}

for (const variation of [false, true]) {
	test(`unhinted bounds fit the 1/256 px raster grid (variation ${variation})`, () => {
		// Extend each side by either one quarter of a subpixel or one subpixel.
		for (const extra of [1, 4]) {
			const lo = -extra;
			const hi = 2048 + extra;
			const bounds = { xMin: lo, yMin: lo, xMax: hi, yMax: hi };
			const contours = [
				[
					{ x: lo, y: lo, onCurve: true },
					{ x: hi, y: lo, onCurve: true },
					{ x: hi, y: hi, onCurve: true },
					{ x: lo, y: hi, onCurve: true },
				],
			];
			const face = {
				unitsPerEm: 4096,
				getGlyphContoursAndBounds: () => ({ contours, bounds }),
				getGlyphContoursWithVariation: () => contours,
			} as unknown as Font;
			const { bitmap, bearingX, bearingY } = variation
				? rasterizeGlyphWithVariation(face, 1, 4, [1])!
				: rasterizeGlyph(face, 1, 4)!;
			const border = extra === 4 ? 1 : 0;
			expect(bitmap.width).toBe(2 + 2 * border);
			expect(bitmap.rows).toBe(bitmap.width);
			expect(bearingX).toBeCloseTo(-border);
			expect(bearingY).toBe(2 + border);
			expect(bitmap.buffer[1]).toBe(border ? 1 : 255);
		}
	});
}

for (const [fixture, id, size, coords] of [
	["AdobeVFPrototype.otf", 124, 27, []],
	["NotoNaskhArabic[wght].ttf", 102, 22, [0.5]],
] as const) {
	test(`${fixture} glyph ${id} loses no ink without padding`, async () => {
		const face = await Font.fromFile(`tests/fixtures/${fixture}`);
		const ink = (padding: number) =>
			rasterizeGlyphWithVariation(face, id, size, [...coords], {
				padding,
			})!.bitmap.buffer.reduce((sum, byte) => sum + byte, 0);
		expect(ink(0)).toBe(ink(3));
	});
}

for (const [rasterizer, pixelMode] of [
	["freetype", PixelMode.Gray],
	["freetype", PixelMode.RGBA],
	["libass", PixelMode.Gray],
] as const) {
	const label = `${rasterizer} ${PixelMode[pixelMode]}`;
	const wide = 2 ** 26;
	const options = {
		width: 4,
		height: 1,
		scale: 1,
		flipY: false,
		rasterizer,
		pixelMode,
	};
	const draw = (path: GlyphPath, offsetX = 0, offsetY = 0) =>
		bitmapToGray(rasterizePath(path, { ...options, offsetX, offsetY }));

	test(`${label} clips wide offsets without wrapping them into the next draw`, () => {
		const shape = rectangle(0, 2);
		const normal = draw(shape);
		for (const offset of [-wide, wide]) {
			expect(draw(shape, offset)).toEqual(new Uint8Array(4));
			expect(draw(shape, 0, offset)).toEqual(new Uint8Array(4));
			expect(draw(shape)).toEqual(normal);
		}
	});

	test(`${label} keeps the visible part of a wide rectangle`, () => {
		const shape = rectangle(1, wide + 2);
		expect(draw(shape)).toEqual(Uint8Array.of(0, 255, 255, 255));
	});
}

for (const cubic of [false, true]) {
	test(`a far ${cubic ? "cubic" : "quadratic"} keeps its subdivision points`, () => {
		const recorded = (x: number) => {
			const r = new GrayRaster();
			r.beginRecord();
			r.moveTo(x, 0);
			if (cubic) r.cubicTo(x + 512, 0, x + 512, 512, x, 512);
			else r.conicTo(x + 512, 0, x + 512, 512);
			r.endRecord();
			return r;
		};
		// Each endpoint fits a signed 32-bit subpixel. Their sum does not.
		const delta = 2 ** 30;
		const ordinary = recorded(0);
		const far = recorded(delta);
		expect(far.getCmdCount()).toBe(ordinary.getCmdCount());
		for (let i = 0; i < far.getCmdCount() * 3; i++) {
			expect(far.getCmd()[i]).toBe(
				ordinary.getCmd()[i] + (i % 3 === 1 ? delta : 0),
			);
		}
	});
}

for (const axis of ["x", "y"] as const) {
	test(`a diagonal crossing many ${axis} cells preserves its slope in the clip`, () => {
		const far = 2 ** 26 + 2;
		const path: GlyphPath = {
			bounds: null,
			commands: [
				{ type: "M", x: 0, y: 0 },
				{ type: "L", x: axis === "x" ? far : 2, y: axis === "y" ? far : 2 },
				{ type: "L", x: axis === "x" ? 0 : 2, y: axis === "y" ? 0 : 2 },
				{ type: "Z" },
			],
		};
		const drawn = rasterizePath(path, {
			width: 2,
			height: 2,
			scale: 1,
			flipY: false,
		});
		// The uncovered sliver is narrower than one subpixel.
		expect(drawn.buffer).toEqual(new Uint8Array(4).fill(255));
	});
}

test("sweeping a negative span cannot paint other bitmap rows", () => {
	const raster = new GrayRaster();
	raster.setClip(-8, 0, 4, 3);
	raster.setBandBounds(0, 3);
	decomposePath(raster, rectangle(-6, -2), 1, 0, 0, false);
	decomposePath(raster, rectangle(-3, 2), 1, 0, 1, false);
	const bitmap = createBitmap(4, 3);
	raster.sweep(bitmap);
	expect(bitmap.buffer).toEqual(
		Uint8Array.of(0, 0, 0, 0, 255, 255, 0, 0, 0, 0, 0, 0),
	);
});
