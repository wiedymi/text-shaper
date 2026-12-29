import { expect, test } from "bun:test";
import {
	$perspective,
	$scale,
	Font,
	type GlyphPath,
	type Matrix3x3,
	PathBuilder,
	pathToCanvasWithMatrix3D,
	pathToSVGWithMatrix3D,
	renderShapedText,
	shapedTextToSVG,
	transformOutline3D,
	transformPoint3x3,
} from "../../src/index.ts";

const outline: GlyphPath = {
	commands: [
		{ type: "M", x: 4, y: 2 },
		{ type: "L", x: 12, y: 2 },
		{ type: "Q", x1: 14, y1: 6, x: 10, y: 10 },
		{ type: "C", x1: 8, y1: 12, x2: 0, y2: 8, x: 4, y: 2 },
		{ type: "Z" },
	],
	bounds: { xMin: 0, yMin: 2, xMax: 14, yMax: 12 },
};

const projections: [string, Matrix3x3][] = [
	["affine", [[1, 0, 0], [0, 1, 0], [0, 0, 1]]],
	["perspective", [[1, 0, 0], [0, 1, 0], [1 / 16, 0, 1]]],
	["near plane", [[1 / 4, 0, -2], [0, 1 / 8, 0], [-1 / 8, 0, 1]]],
];

function scaled(matrix: Matrix3x3, factor: number): Matrix3x3 {
	return matrix.map((row) => row.map((value) => value * factor)) as Matrix3x3;
}

function canvasTrace(draw: (ctx: CanvasRenderingContext2D) => void) {
	const trace: [string, number[]][] = [];
	const capture = (type: string) => (...coordinates: number[]) => {
		trace.push([type, coordinates]);
	};
	draw({
		beginPath: capture("beginPath"),
		moveTo: capture("M"),
		lineTo: capture("L"),
		quadraticCurveTo: capture("Q"),
		bezierCurveTo: capture("C"),
		closePath: capture("Z"),
		fill: capture("fill"),
	} as unknown as CanvasRenderingContext2D);
	return trace;
}

for (const [name, projection] of projections) {
	for (const exponent of [1022, -1065]) {
		const equivalent = scaled(projection, 2 ** exponent);
		test(`${name} outline uses the same device points at 2^${exponent}`, () => {
			expect(transformPoint3x3(12, 10, equivalent)).toEqual(
				transformPoint3x3(12, 10, projection),
			);
			expect(transformOutline3D(outline, equivalent)).toEqual(
				transformOutline3D(outline, projection),
			);
			expect($perspective(equivalent)(outline)).toEqual(
				$perspective(projection)(outline),
			);
		});

		test(`${name} SVG and Canvas use the same device points at 2^${exponent}`, () => {
			const draw = (matrix: Matrix3x3) => canvasTrace((ctx) =>
				pathToCanvasWithMatrix3D(ctx, outline, matrix, { flipY: false }),
			);
			expect(draw(equivalent)).toEqual(draw(projection));
			expect(pathToSVGWithMatrix3D(outline, equivalent, { flipY: false })).toBe(
				pathToSVGWithMatrix3D(outline, projection, { flipY: false }),
			);
		});

		test(`${name} fluent paint uses the same frame after placement at 2^${exponent}`, () => {
			const base = PathBuilder.fromPath(outline).translate(4, 2);
			const paint = (matrix: Matrix3x3) => base.perspective(matrix).translate(2, 3);
			const actual = paint(equivalent);
			const expected = paint(projection);
			expect(actual.toPath()).toEqual(expected.toPath());
			expect(actual.toSVGElement()).toBe(expected.toSVGElement());
			const draw = (builder: PathBuilder) => canvasTrace((ctx) =>
				builder.toCanvas(ctx, { flipY: false, scale: 2, offsetX: 4, offsetY: 6 }),
			);
			expect(draw(actual)).toEqual(draw(expected));
			const reference = expected.rasterizeAuto().toRasterizedGlyph();
			expect(reference.bitmap.buffer.some(Boolean)).toBe(true);
			expect(actual.rasterizeAuto().toRasterizedGlyph()).toEqual(reference);
		});
	}
}

const font = await Font.fromFile("tests/raster/fixtures/glyph-fill-coverage.ttf");
const glyphs = [{ glyphId: font.glyphId(65), xAdvance: 800, yAdvance: 0, xOffset: 300, yOffset: -64 }];

for (const [name, projection] of projections.slice(0, 2)) {
	test(`shaped ${name} SVG and Canvas retain visible ink after a large common factor`, () => {
		const equivalent = scaled(projection, 2 ** 1022);
		const toSVG = (matrix3D: Matrix3x3) => shapedTextToSVG(font, glyphs, { fontSize: 20, matrix3D });
		const draw = (matrix3D: Matrix3x3) => canvasTrace((ctx) =>
			renderShapedText(ctx, font, glyphs, { fontSize: 20, matrix3D }),
		);
		expect(toSVG(projection)).toContain("<path d=");
		expect(toSVG(equivalent)).toBe(toSVG(projection));
		expect(draw(equivalent)).toEqual(draw(projection));
	});
}

for (const exponent of [1022, -1065]) {
	test(`consecutive perspective matrices still compose at 2^${exponent}`, () => {
		const first = projections[1]![1];
		const second: Matrix3x3 = [[1, 0, 1], [0, 1, 2], [0, 1 / 8, 1]];
		const weight = 2 ** exponent;
		const base = PathBuilder.fromPath(outline);
		const expected = base.perspective(first).perspective(second);
		const actual = base.perspective(scaled(first, weight)).perspective(scaled(second, weight));
		expect(actual.toPath()).toEqual(expected.toPath());
		expect(actual.toSVGElement()).toBe(expected.toSVGElement());
		expect(actual.rasterizeAuto().toRasterizedGlyph()).toEqual(
			expected.rasterizeAuto().toRasterizedGlyph(),
		);
	});
}

test("projection keeps a finite image of large control points", () => {
	const matrix: Matrix3x3 = [[1.75, -0.125, 0], [0.125, 1.5, 0], [0.625, 0.375, 0]];
	const scale = 2 ** 1020;
	const input = $scale(scale)(outline);
	// The matrix has no translation. Every homogeneous sum scales together.
	expect(transformPoint3x3(14 * scale, 6 * scale, matrix)).toEqual(
		transformPoint3x3(14, 6, matrix),
	);
	expect(transformOutline3D(input, matrix)).toEqual(transformOutline3D(outline, matrix));
	expect(pathToSVGWithMatrix3D(input, matrix, { flipY: false })).toBe(
		pathToSVGWithMatrix3D(outline, matrix, { flipY: false }),
	);
	const frame = (source: GlyphPath) => PathBuilder.fromPath(source).perspective(matrix)
		.rasterizeAuto({ padding: 1, scale: 8 }).toRasterizedGlyph();
	const expected = frame(outline);
	expect(expected.bitmap.buffer.some(Boolean)).toBe(true);
	expect(frame(input)).toEqual(expected);
});
