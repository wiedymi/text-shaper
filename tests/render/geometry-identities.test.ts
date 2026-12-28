import { expect, test } from "bun:test";
import { Font } from "../../src/font/font.ts";
import { PathBuilder } from "../../src/fluent/path-builder.ts";
import { BitmapBuilder } from "../../src/fluent/bitmap-builder.ts";
import { getExactBounds } from "../../src/raster/bbox.ts";
import { GrayRaster } from "../../src/raster/gray-raster.ts";
import { decomposeContours } from "../../src/raster/outline-decompose.ts";
import {
	rasterizeGlyphWithVariation,
	rasterizePath,
} from "../../src/raster/rasterize.ts";
import { createBitmap } from "../../src/raster/types.ts";
import {
	combinePaths,
	computeTightBounds,
	type Matrix3x3,
} from "../../src/render/outline-transform.ts";
import {
	contourToPath,
	getGlyphPathWithVariation,
	type GlyphPath,
	glyphToSVG,
	OutlineFlags,
	renderShapedText,
	renderShapedTextWithVariation,
	shapedTextToSVG,
	shapedTextToSVGWithVariation,
} from "../../src/render/path.ts";

const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
const glyphId = font.glyphId(65);
const glyph = { glyphId, xAdvance: 0, yAdvance: 0, xOffset: 0, yOffset: 0 };

test("CFF2 variation draws the same cubic outline through both raster APIs", async () => {
	const variable = await Font.fromFile("tests/fixtures/AdobeVFPrototype.otf");
	const id = variable.glyphId(66);
	const axes = [0.5, 0];
	const { bitmap, bearingX, bearingY } = rasterizeGlyphWithVariation(
		variable,
		id,
		64,
		axes,
	)!;
	const path = getGlyphPathWithVariation(variable, id, axes)!;
	expect(path.commands.some((cmd) => cmd.type === "C")).toBe(true);
	const expected = rasterizePath(path, {
		width: bitmap.width,
		height: bitmap.rows,
		scale: 64 / variable.unitsPerEm,
		offsetX: -bearingX,
		offsetY: bearingY,
	});
	expect(
		bitmap.buffer.reduce(
			(delta, p, i) => delta + Math.abs(p - expected.buffer[i]),
			0,
		),
	).toBe(0);
});

const repeatedStart = [
	[0, 0],
	[0, 0],
	[2, 0],
	[2, 2],
	[0, 2],
].map(([x, y]) => ({ x, y, onCurve: true }));
test("a duplicate starting point does not terminate contour conversion", () => {
	const path = { commands: contourToPath(repeatedStart), bounds: null };
	expect(
		rasterizePath(path, { width: 2, height: 2, scale: 1, flipY: false }).buffer,
	).toEqual(new Uint8Array(4).fill(255));
});

test("a duplicate starting point does not terminate direct rasterization", () => {
	const raster = new GrayRaster();
	raster.setClip(0, 0, 2, 2);
	raster.setBandBounds(0, 2);
	decomposeContours(raster, [repeatedStart], 1, 0, 0, false);
	const bitmap = createBitmap(2, 2);
	raster.sweep(bitmap);
	expect(bitmap.buffer).toEqual(new Uint8Array(4).fill(255));
});

const square: GlyphPath = {
	commands: [
		{ type: "M", x: 1, y: 1 },
		{ type: "L", x: 3, y: 1 },
		{ type: "L", x: 3, y: 3 },
		{ type: "L", x: 1, y: 3 },
		{ type: "Z" },
	],
	bounds: { xMin: 1, yMin: 1, xMax: 3, yMax: 3 },
	flags: OutlineFlags.EvenOddFill,
};
const doubled = PathBuilder.fromPath({
	...square,
	commands: [...square.commands, ...square.commands],
});

test("an SVG element carries the outline's even-odd fill rule", () => {
	expect(doubled.toSVGElement()).toContain('fill-rule="evenodd"');
});

test("Canvas receives the outline's even-odd fill rule", () => {
	let rule: CanvasFillRule | undefined;
	doubled.toCanvas({
		beginPath() {},
		moveTo() {},
		lineTo() {},
		closePath() {},
		fill(value: CanvasFillRule) {
			rule = value;
		},
	} as unknown as CanvasRenderingContext2D);
	expect(rule).toBe("evenodd");
});

test("combining paths with the same fill rule preserves it", () => {
	const path = PathBuilder.fromPath(square);
	expect(
		PathBuilder.combine(path, path).rasterizeAuto().toGray().some(Boolean),
	).toBe(false);
});

test("a pre-sized glyph is not scaled again during SVG export", () => {
	const sized = PathBuilder.fromGlyphAtSize(font, glyphId, 48)!;
	expect(sized.toSVGElement()).toBe(
		PathBuilder.fromPath(sized.toPath()).toSVGElement(),
	);
});

test("single and shaped glyphs have the same SVG stroke in pixels", () => {
	const options = { fontSize: 32, stroke: "red", strokeWidth: 2 };
	const units = (svg: string) =>
		(Number(svg.match(/stroke-width="([^"]+)"/)![1]) *
			Number(svg.match(/ width="([^"]+)"/)![1])) /
		Number(svg.match(/viewBox="([^"]+)"/)![1].split(" ")[2]);
	expect(units(glyphToSVG(font, glyphId, options)!)).toBeCloseTo(
		units(shapedTextToSVG(font, [glyph], options)),
		2,
	);
});

function canvas() {
	return {
		lineWidth: 0,
		beginPath() {},
		moveTo() {},
		lineTo() {},
		quadraticCurveTo() {},
		closePath() {},
		stroke() {},
		fill() {},
	} as unknown as CanvasRenderingContext2D;
}
for (const variation of [false, true]) {
	test(`Canvas stroke width stays in pixels (variation ${variation})`, () => {
		const ctx = canvas();
		const options = { fontSize: 32, stroke: "red", strokeWidth: 2 };
		if (variation)
			renderShapedTextWithVariation(ctx, font, [glyph], [], options);
		else renderShapedText(ctx, font, [glyph], options);
		expect(ctx.lineWidth).toBe(2);
	});

	test(`a Y advance positions the next glyph like the same Y offset (variation ${variation})`, () => {
		const svg = (glyphs: (typeof glyph)[]) =>
			variation
				? shapedTextToSVGWithVariation(font, glyphs, [])
				: shapedTextToSVG(font, glyphs);
		const pathData = (s: string) =>
			Array.from(s.matchAll(/ d="([^"]+)"/g), (match) => match[1]);
		const moved = pathData(svg([{ ...glyph, yAdvance: 1024 }, glyph]));
		expect(moved).toEqual(pathData(svg([glyph, { ...glyph, yOffset: 1024 }])));
		expect(moved).not.toEqual(pathData(svg([glyph, glyph])));
	});
}

test("bitmap shift moves ink exactly once relative to the glyph origin", () => {
	const bitmap = createBitmap(5, 5);
	bitmap.buffer[6] = 255;
	const b = BitmapBuilder.fromBitmapWithBearing(bitmap, 2, 6)
		.shift(1, 2)
		.toRasterizedGlyph();
	const index = b.bitmap.buffer.indexOf(255);
	expect([
		b.bearingX + (index % 5),
		b.bearingY - Math.floor(index / 5),
	]).toEqual([4, 3]);
});

for (const bounds of [getExactBounds, computeTightBounds]) {
	test(`${bounds.name} starts curves after close at the subpath origin`, () => {
		const path: GlyphPath = {
			commands: [
				{ type: "M", x: 0, y: 0 },
				{ type: "L", x: 0, y: 4 },
				{ type: "Z" },
				{ type: "Q", x1: 4, y1: 10, x: 8, y: 0 },
			],
			bounds: null,
		};
		expect(bounds(path)?.yMax).toBe(5);
	});
}

test("SVG view box contains a small glyph after a fractional translation", () => {
	const j = { ...glyph, glyphId: font.glyphId(106) };
	const svg = shapedTextToSVG(font, [j], {
		fontSize: 9,
		matrix: [1, 0, 0, 1, -0.125, 0],
	});
	const [x, , width] = svg
		.match(/viewBox="([^"]+)"/)![1]
		.split(" ")
		.map(Number);
	const points = svg
		.match(/ d="([^"]+)"/)![1]
		.split(" ")
		.map(Number)
		.filter(Number.isFinite);
	const right = Math.max(...points.filter((_, i) => i % 2 === 0));
	expect(right).toBeLessThanOrEqual(x + width);
});

for (const variant of ["direct", "variation", "builder"]) {
	test(`${variant} SVG view box accounts for serialized path rounding`, () => {
		const id = font.glyphId(variant === "variation" ? 84 : 65);
		const glyphs = [{ ...glyph, glyphId: id }];
		const svg =
			variant === "variation"
				? shapedTextToSVGWithVariation(font, glyphs, [], { fontSize: 20 })
				: variant === "builder"
					? PathBuilder.fromGlyph(font, id)!.toSVGElement({ fontSize: 9 })
					: shapedTextToSVG(font, glyphs, { fontSize: 9 });
		const [x, y, w, h] = svg
			.match(/viewBox="([^"]+)"/)![1]
			.split(" ")
			.map(Number);
		const points = svg
			.match(/ d="([^"]+)"/)![1]
			.split(" ")
			.map(Number)
			.filter(Number.isFinite);
		for (let i = 0; i < points.length; i += 2) {
			expect(points[i]).toBeGreaterThanOrEqual(x);
			expect(points[i]).toBeLessThanOrEqual(x + w);
			expect(points[i + 1]).toBeGreaterThanOrEqual(y);
			expect(points[i + 1]).toBeLessThanOrEqual(y + h);
		}
	});
}

for (const bounds of [getExactBounds, computeTightBounds]) {
	test(`${bounds.name} contains the midpoint of a nearly quadratic cubic`, () => {
		const box = bounds({
			commands: [
				{ type: "M", x: 0, y: 0 },
				{ type: "C", x1: 16000, y1: 1, x2: 16000, y2: 2, x: 1.5e-10, y: 3 },
			],
			bounds: null,
		})!;
		// At t = 1/2 the two controls each contribute 3/8 of 16000.
		expect(box.xMax).toBeCloseTo(12000, 8);
	});

	test(`${bounds.name} keeps extrema when scaling down an outline`, () => {
		const box = bounds({
			commands: [
				{ type: "M", x: 0, y: 0 },
				{ type: "C", x1: 1e-7, y1: 0, x2: -1e-7, y2: 0, x: 0, y: 0 },
				{ type: "Q", x1: 0, y1: 1e-11, x: 0, y: 0 },
			],
			bounds: null,
		})!;
		expect(box.xMax * 1e7).toBeCloseTo(1 / Math.sqrt(12), 10);
		expect(box.xMin * 1e7).toBeCloseTo(-1 / Math.sqrt(12), 10);
		expect(box.yMax * 1e11).toBeCloseTo(0.5, 10);
	});
}

for (const emptyFirst of [true, false]) {
	const empty = PathBuilder.fromPath({ commands: [], bounds: null });
	const combine = (path: PathBuilder) =>
		emptyFirst
			? PathBuilder.combine(empty, path)
			: PathBuilder.combine(path, empty);
	test(`an empty path leaves the fill rule intact (empty first ${emptyFirst})`, () => {
		const paths = [empty.toPath(), doubled.toPath()];
		const merged = combinePaths(emptyFirst ? paths : paths.reverse());
		expect(merged.flags).toBe(OutlineFlags.EvenOddFill);
		expect(combine(doubled).rasterizeAuto().toGray()).toEqual(
			doubled.rasterizeAuto().toGray(),
		);
	});
	test(`an empty path leaves the SVG glyph size intact (empty first ${emptyFirst})`, () => {
		const drawn = PathBuilder.fromGlyph(font, glyphId)!;
		const options = { fontSize: 32 };
		expect(combine(drawn).toSVGElement(options)).toBe(
			drawn.toSVGElement(options),
		);
	});
}

for (const close of [false, true]) {
	test(`combination ignores the fill rule of a segment-free path (closed ${close})`, () => {
		const commands: GlyphPath["commands"] = [{ type: "M", x: 2, y: 2 }];
		if (close) commands.push({ type: "Z" });
		const empty = { commands, bounds: null };
		const draw = doubled.toPath();
		for (const paths of [[empty, draw], [draw, empty]]) {
			const merged = combinePaths(paths);
			const bitmap = rasterizePath(merged, {
				width: 4,
				height: 4,
				scale: 1,
				flipY: false,
			});
			expect(merged.commands).toEqual(paths.flatMap((path) => path.commands));
			expect(merged.flags).toBe(OutlineFlags.EvenOddFill);
			expect(bitmap.buffer).toEqual(new Uint8Array(16));
		}
	});
}

test("combining a segment-free path keeps the SVG font scale", () => {
	const glyph = PathBuilder.fromGlyph(font, glyphId)!;
	const move = PathBuilder.fromPath({
		commands: [{ type: "M", x: 256, y: 256 }],
		bounds: null,
	});
	const size = (builder: PathBuilder) =>
		builder.toSVGElement({ fontSize: 32 }).match(/width="\d+" height="\d+"/)?.[0];
	expect(size(glyph)).toBe('width="21" height="24"');
	for (const builders of [[move, glyph], [glyph, move]]) {
		const combined = PathBuilder.combine(...builders);
		expect(combined.toPath().commands).toEqual(
			builders.flatMap((builder) => builder.toPath().commands),
		);
		expect(size(combined)).toBe(size(glyph));
	}
});

for (const close of [false, true]) {
	test(`projection keeps automatic raster bounds independent of a segment-free path (closed ${close})`, () => {
		const drawn = PathBuilder.fromGlyph(font, glyphId)!;
		const commands: GlyphPath["commands"] = [{ type: "M", x: -2048, y: 4096 }];
		if (close) commands.push({ type: "Z" });
		const move = PathBuilder.fromPath({ commands, bounds: null });
		const projection: Matrix3x3 = [
			[1, 0, 0],
			[0, 1, 0],
			[1 / 4096, 0, 1],
		];
		const options = { scale: 1 / 64 };
		const expected = drawn.perspective(projection).rasterizeAuto(options);
		expect(expected.toGray().some(Boolean)).toBe(true);
		for (const builders of [[move, drawn], [drawn, move]]) {
			const combined = PathBuilder.combine(...builders).perspective(projection);
			const separately = PathBuilder.combine(
				...builders.map((builder) => builder.perspective(projection)),
			);
			expect(combined.toPath().commands).toEqual(separately.toPath().commands);
			expect(separately.rasterizeAuto(options).toRasterizedGlyph()).toEqual(
				expected.toRasterizedGlyph(),
			);
			const actual = combined.rasterizeAuto(options);
			expect([actual.width, actual.height]).toEqual([
				expected.width,
				expected.height,
			]);
			expect(actual.toRasterizedGlyph()).toEqual(expected.toRasterizedGlyph());
		}
	});
}

test("SVG element and path data round the same half step", () => {
	const builder = PathBuilder.fromGlyph(font, 61)!;
	const fontSize = 16.4;
	// 768 × 16.4 / 2048 = 6.15 px. The SVG grid is 0.1 px.
	const data = builder.toSVG({ scale: fontSize / font.unitsPerEm });
	expect(data).toContain("L 62 -119");
	expect(builder.toSVGElement({ fontSize })).toContain(`d="${data}"`);
});
