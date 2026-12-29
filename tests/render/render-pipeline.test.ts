import { expect, test } from "bun:test";
import { BitmapBuilder } from "../../src/fluent/bitmap-builder.ts";
import { PathBuilder } from "../../src/fluent/path-builder.ts";
import { Font } from "../../src/font/font.ts";
import { renderMsdf } from "../../src/raster/msdf.ts";
import { renderSdf } from "../../src/raster/sdf.ts";
import { createBitmap } from "../../src/raster/types.ts";
import {
	identity2D,
	identity3x3,
	type Matrix3x3,
	scaleOutlinePow2,
	translate2D,
} from "../../src/render/outline-transform.ts";
import { type GlyphPath, shapedTextToSVG } from "../../src/render/path.ts";

const rect: GlyphPath = {
	commands: [
		{ type: "M", x: 3, y: 10 },
		{ type: "L", x: 7, y: 10 },
		{ type: "L", x: 7, y: 15 },
		{ type: "L", x: 3, y: 15 },
		{ type: "Z" },
	],
	bounds: { xMin: 3, yMin: 10, xMax: 7, yMax: 15 },
};
const builder = PathBuilder.fromPath(rect);

test("auto SDF uses the same flipped origin as explicit rasterization", () => {
	const options = {
		width: 10,
		height: 11,
		offsetX: 0,
		offsetY: 18,
		scale: 1,
		spread: 2,
		flipY: true,
	};
	expect(builder.toSdfAuto({ spread: 2 }).toBitmap()).toEqual(
		renderSdf(rect, options),
	);
});

test("auto MSDF uses the same flipped origin as explicit rasterization", () => {
	const options = {
		width: 10,
		height: 11,
		offsetX: 0,
		offsetY: 18,
		scale: 1,
		spread: 2,
		flipY: true,
	};
	expect(builder.toMsdfAuto({ spread: 2 }).toBitmap()).toEqual(
		renderMsdf(rect, options),
	);
});

test("SVG element view box and stroke use the path coordinate scale", () => {
	const svg = builder.toSVGElement({ stroke: "red", strokeWidth: 2 });
	expect(svg).toContain('d="M 30 -100 L 70 -100 L 70 -150 L 30 -150 Z"');
	expect(svg).toContain('viewBox="20 -160 60 70"');
	expect(svg).toContain('stroke-width="20"');
});

test("scaleOutlinePow2 does not wrap the shift count or sign bit", () => {
	const path = scaleOutlinePow2(rect, 31, -32);
	expect(path.commands[0]).toEqual({
		type: "M",
		x: 3 * 2 ** 31,
		y: 10 * 2 ** -32,
	});
});

test("a lazy transform sequence is equivalent to applying each step", () => {
	const eager = builder.scale(2).apply().translate(4, 7).toPath();
	expect(builder.scale(2).translate(4, 7).toPath()).toEqual(eager);
});

test("affine transforms after perspective stay in the requested order", () => {
	const perspective: Matrix3x3 = [
		[1, 0, 0],
		[0, 1, 0],
		[0.25, 0, 0.25],
	];
	const input = builder.perspective(perspective);
	const actual = input.translate(2, 5).toPath();
	const expected = input.apply().translate(2, 5).toPath();
	expect(actual.commands).toEqual(expected.commands);
});

test("a pending perspective matrix cannot be mutated by its caller", () => {
	const m = identity3x3();
	const lazy = builder.perspective(m);
	m[0][2] = 100;
	expect(lazy.toPath().commands).toEqual(rect.commands);
});

function firstCanvasPoint(subject: PathBuilder): number[] {
	const points: number[][] = [];
	const ctx = {
		beginPath() {},
		moveTo(x: number, y: number) {
			points.push([x, y]);
		},
		lineTo() {},
		closePath() {},
		fill() {},
	} as unknown as CanvasRenderingContext2D;
	subject.toCanvas(ctx, { scale: 2, offsetX: 20, offsetY: 30 });
	return points[0];
}

test("pending affine transforms preserve Canvas offsets and the Y direction", () => {
	const input = builder.scale(2).translate(4, 7);
	expect(firstCanvasPoint(input)).toEqual(firstCanvasPoint(input.apply()));
});

test("pending perspective transforms preserve Canvas offsets and the Y direction", () => {
	const input = builder.perspective([
		[1, 0, 1],
		[0, 1, 3],
		[0.25, 0, 1.25],
	]);
	expect(firstCanvasPoint(input)).toEqual(firstCanvasPoint(input.apply()));
});

test("exported grayscale pixels cannot mutate the immutable builder", () => {
	const source = createBitmap(1, 1);
	source.buffer[0] = 123;
	const bitmap = BitmapBuilder.fromBitmap(source);
	bitmap.toGray()[0] = 0;
	expect(bitmap.toBitmap().buffer[0]).toBe(123);
});

const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
const glyphs = [
	{
		glyphId: font.glyphId(65),
		xOffset: 0,
		yOffset: 0,
		xAdvance: 0,
		yAdvance: 0,
	},
];
const options = { fontSize: font.unitsPerEm };

function viewBox(svg: string) {
	return svg
		.match(/viewBox="([^"]+)"/)![1]
		.split(" ")
		.map(Number);
}
function firstPoint(svg: string) {
	return svg
		.match(/d="M ([^ ]+) ([^ ]+)/)!
		.slice(1)
		.map(Number);
}
for (const matrix of [{ matrix: identity2D() }, { matrix3D: identity3x3() }]) {
	test(`identity ${Object.keys(matrix)[0]} keeps the same SVG geometry`, () => {
		const baseline = shapedTextToSVG(font, glyphs, options);
		const transformed = shapedTextToSVG(font, glyphs, {
			...options,
			...matrix,
		});
		const normalized = (svg: string) =>
			firstPoint(svg).map(
				(coord, i) => (coord - viewBox(svg)[i]) / viewBox(svg)[i + 2],
			);
		expect(normalized(transformed)).toEqual(normalized(baseline));
	});
}

test("native SVG translation moves both the path and view box in SVG units", () => {
	const baseline = shapedTextToSVG(font, glyphs, options);
	const translated = shapedTextToSVG(font, glyphs, {
		...options,
		matrix: translate2D(7, 3),
		useNativeTransform: true,
	});
	const [x, y, w, h] = viewBox(baseline);
	expect(viewBox(translated)).toEqual([x + 70, y + 30, w, h]);
	expect(translated).toContain('transform="matrix(1 0 0 1 70 30)"');
});

test("the native 2D switch does not discard the preferred 3D transform", () => {
	const matrix3D: Matrix3x3 = [
		[1, 0, 10],
		[0, 1, 5],
		[0, 0, 1],
	];
	const baseline = shapedTextToSVG(font, glyphs, { ...options, matrix3D });
	expect(
		shapedTextToSVG(font, glyphs, {
			...options,
			matrix3D,
			matrix: identity2D(),
			useNativeTransform: true,
		}),
	).toBe(baseline);
});
