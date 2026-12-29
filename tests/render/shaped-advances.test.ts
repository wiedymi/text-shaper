import { expect, test } from "bun:test";
import {
	Face,
	Font,
	type ShapedGlyph,
	UnicodeBuffer,
	getTextWidth,
	glyphBufferToShapedGlyphs,
	identity3x3,
	renderShapedText,
	renderShapedTextWithVariation,
	shape,
	shapedTextToSVG,
	shapedTextToSVGWithVariation,
	translate2D,
} from "../../src/index.ts";

const font = await Font.fromFile("tests/fixtures/AdobeVFPrototype.otf");
const face = new Face(font);
const shaped = (text: string) =>
	glyphBufferToShapedGlyphs(shape(face, new UnicodeBuffer().addStr(text)));
const glyphs = shaped("HHHHHHHH");
const last = glyphs[7]!;
const precedingAdvance = 7 * 790;

function lastPath(svg: string): string {
	return [...svg.matchAll(/<path d="([^"]+)"/g)].at(-1)![1]!;
}

for (const [route, render] of [
	[
		"direct",
		(run: ShapedGlyph[]) => shapedTextToSVG(font, run, { fontSize: 15 }),
	],
	[
		"native affine",
		(run: ShapedGlyph[]) =>
			shapedTextToSVG(font, run, {
				fontSize: 15,
				matrix: translate2D(1.5, 0.25),
				useNativeTransform: true,
			}),
	],
	[
		"variation",
		(run: ShapedGlyph[]) =>
			shapedTextToSVGWithVariation(font, run, face.normalizedCoords, {
				fontSize: 15,
			}),
	],
] as const) {
	test(`${route} SVG places shaped outlines on the same grid as their design-unit position`, () => {
		// A move is at (5530 + 560) × 15 / 1000 px = 91.35 px.
		const path = lastPath(render(glyphs));
		expect(path).toContain("M 914 -49");
		expect(path).toBe(
			lastPath(render([{ ...last, xOffset: precedingAdvance }])),
		);
	});
}

test("vertical shaped steps and signed fractional offsets keep the last SVG path in place", () => {
	const run = glyphs.map((glyph) => ({
		...glyph,
		xAdvance: -glyph.xAdvance,
		yAdvance: -glyph.xAdvance,
		xOffset: 0.125,
	}));
	const direct = {
		...run[7]!,
		xOffset: 0.125 - precedingAdvance,
		yOffset: -precedingAdvance,
	};
	const svg = (glyphs: ShapedGlyph[]) =>
		lastPath(shapedTextToSVG(font, glyphs, { fontSize: 15 }));
	expect(svg(run)).toBe(svg([direct]));
});

for (const route of ["direct", "variation", "affine", "perspective"] as const) {
	test(`${route} Canvas places signed fractional shaped offsets at the design-unit pen`, () => {
		const run = glyphs.map((glyph) => ({
			...glyph,
			xAdvance: -glyph.xAdvance,
			yAdvance: -glyph.xAdvance,
			xOffset: 0.25,
			yOffset: -0.5,
		}));
		const direct = {
			...run[7]!,
			xOffset: 0.25 - precedingAdvance,
			yOffset: -0.5 - precedingAdvance,
		};
		function moves(glyphs: ShapedGlyph[]): [number, number][] {
			let glyphMoves: [number, number][] = [];
			const ctx = {
				beginPath: () => {
					glyphMoves = [];
				},
				moveTo: (x: number, y: number) => glyphMoves.push([x, y]),
				lineTo() {},
				bezierCurveTo() {},
				closePath() {},
				fill() {},
			} as unknown as CanvasRenderingContext2D;
			const options = { fontSize: 15, x: 0.5, y: -82.95 - 0.75 };
			if (route === "variation")
				renderShapedTextWithVariation(
					ctx,
					font,
					glyphs,
					face.normalizedCoords,
					options,
				);
			else
				renderShapedText(ctx, font, glyphs, {
					...options,
					matrix: route === "affine" ? translate2D(1.5, 0.25) : undefined,
					matrix3D: route === "perspective" ? identity3x3() : undefined,
				});
			return glyphMoves;
		}
		const placed = moves(run);
		expect(placed).toEqual(moves([direct]));
		expect(placed[0]![0]).toBeCloseTo(
			route === "affine" ? -72.02125 : -73.52125,
			10,
		);
		expect(placed[0]![1]).toBeCloseTo(
			route === "affine" ? -9.7175 : -9.9675,
			10,
		);
	});
}

test("an exact shaped advance can be rounded up without an extra pixel", () => {
	const run = shaped("I".repeat(20));
	const width = getTextWidth(run, font, 135);
	// 20 × 370 × 135 / 1000 is exactly 999 px.
	expect(Math.ceil(width)).toBe(999);
	const withFraction = [{ ...run[0]!, xAdvance: 370.125 }, ...run.slice(1)];
	expect(getTextWidth(withFraction, font, 135)).toBeCloseTo(999.016875, 10);
});

test("finite shaped width and SVG positions survive an overflowing intermediate product", () => {
	const fontSize = 1e307;
	const run = [last, last];
	expect(getTextWidth(run, font, fontSize) / fontSize).toBeCloseTo(1.58, 14);
	const svg = shapedTextToSVG(font, run, { fontSize });
	expect(svg).not.toMatch(/Infinity|NaN/);
	expect(lastPath(svg)).toBe(
		lastPath(shapedTextToSVG(font, [{ ...last, xOffset: 790 }], { fontSize })),
	);
});

test("shaped pens still place finite coordinates when their design-unit sum overflows", () => {
	const fontSize = 1e-303;
	const advance = 1e308;
	const step = { ...last, xAdvance: advance, yAdvance: -advance };
	const run = [step, { ...step, xOffset: advance, yOffset: -advance }, step];
	const starts: [number, number][] = [];
	let first = false;
	const ctx = {
		beginPath() {
			first = true;
		},
		moveTo(x: number, y: number) {
			if (first) starts.push([x, y]);
			first = false;
		},
		lineTo() {},
		bezierCurveTo() {},
		closePath() {},
		fill() {},
	} as unknown as CanvasRenderingContext2D;
	renderShapedText(ctx, font, run, { fontSize });
	for (const [x, y] of starts.slice(1)) {
		expect(x).toBeCloseTo(200, 10);
		expect(y).toBeCloseTo(200, 10);
	}
	const svg = shapedTextToSVG(font, run, { fontSize });
	expect(svg).not.toMatch(/Infinity|NaN/);
	expect(lastPath(svg)).toContain("M 2000 2000");
});

const hugeAdvance = 2 ** 1023;

for (const [steps, width] of [
	[[1, 1, 1], 3],
	[[-1, -1, -1], -3],
	[[1, 1, -1], 1],
	[[1, 1, -1, -1], 0],
	[[1, 1, -1, -1, -1], -1],
] as const) {
	test(`the measured width stays finite after advances ${steps.join(", ")} overflow in design units`, () => {
		const run = steps.map((step) => ({
			...last,
			xAdvance: step * hugeAdvance,
		}));
		const fontSize = font.unitsPerEm * 2 ** -1023;
		// Each step is one pixel at this size, in its original direction.
		expect(getTextWidth(run, font, fontSize)).toBe(width);
	});
}
