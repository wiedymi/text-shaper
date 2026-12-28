import { expect, test } from "bun:test";
import { PathBuilder } from "../../src/fluent/path-builder.ts";
import type { Font } from "../../src/font/font.ts";
import {
	computeTightBounds,
	type Matrix3x3,
	multiply3x3,
	transformOutline3D,
} from "../../src/render/outline-transform.ts";
import { type GlyphPath, shapedTextToSVG } from "../../src/render/path.ts";

const triangle: GlyphPath = {
	commands: [
		{ type: "M", x: 0, y: 0 },
		{ type: "L", x: 5, y: 10 },
		{ type: "L", x: 10, y: 0 },
		{ type: "Z" },
	],
	bounds: { xMin: 0, yMin: 0, xMax: 10, yMax: 10 },
};
const projection: Matrix3x3 = [
	[-0.1, 0, 1],
	[0, 0.01, 0],
	[-0.2, 0, 1],
];

test("automatic bounds include a vertex at the perspective clamp", () => {
	const path = PathBuilder.fromPath(triangle).perspective(projection);
	// At (5, 10), w is clamped to 0.01. The corners alone reach x = 1.
	expect(path.tightBounds().xMax).toBe(50);
	const raster = path.rasterizeAuto({ padding: 0 });
	expect(raster.width).toBe(50);
	expect(raster.toGray().slice(40, 50).some(Boolean)).toBe(true);
});

test("projecting tight curve bounds keeps the whole projected arch", () => {
	const arch: GlyphPath = {
		commands: [
			{ type: "M", x: 0, y: 0 },
			{ type: "Q", x1: 50, y1: 100, x: 100, y: 0 },
			{ type: "Z" },
		],
		bounds: { xMin: 0, yMin: 0, xMax: 100, yMax: 50 },
	};
	const result = transformOutline3D(arch, [
		[1, 0, 0],
		[0, 1, 0],
		[0, -0.005, 1],
	]);
	// The projected control point is at y = 200. The peak is at y = 100.
	const tight = computeTightBounds(result);
	expect(tight.yMax).toBe(100);
	expect(result.bounds!.yMax).toBeGreaterThanOrEqual(tight.yMax);
});

test("the perspective SVG view box includes all projected vertices", () => {
	const font = {
		unitsPerEm: 10,
		getGlyphContoursAndBounds: () => ({
			contours: [
				triangle.commands.slice(0, 3).map((p) => ({ ...p, onCurve: true })),
			],
			bounds: triangle.bounds,
		}),
	} as unknown as Font;
	const svg = shapedTextToSVG(
		font,
		[{ glyphId: 1, xAdvance: 0, yAdvance: 0, xOffset: 0, yOffset: 0 }],
		{ fontSize: 10, matrix3D: projection },
	);
	expect(svg).toContain("L 50 -10");
	expect(svg).toContain('viewBox="0 -10 50 10"');
});

test("Canvas offsets apply after clamping the perspective divisor", () => {
	const points: number[][] = [];
	const record = (x: number, y: number) => points.push([x, y]);
	const ctx = {
		beginPath() {},
		moveTo: record,
		lineTo: record,
		closePath() {},
		fill() {},
	} as unknown as CanvasRenderingContext2D;
	PathBuilder.fromPath(triangle).perspective(projection).toCanvas(ctx, {
		scale: 2,
		offsetX: 20,
		offsetY: 30,
	});
	expect(points).toEqual([
		[22, 30],
		[120, 10],
		[20, 30],
	]);
});

test("translation follows the perspective clamp in lazy paths and SVG", () => {
	const projected = PathBuilder.fromPath(triangle).perspective(projection);
	const lazy = projected.translate(20, 30);
	const eager = projected.apply().translate(20, 30);
	expect(lazy.toPath().commands).toEqual(eager.toPath().commands);
	expect(lazy.toSVGElement()).toEqual(eager.toSVGElement());
	expect(lazy.clone().toPath()).toEqual(eager.toPath());
	expect(lazy.resetTransform().toPath().commands).toEqual(triangle.commands);
});

test("a second affine 3x3 matrix preserves post-projection placement", () => {
	const projected = PathBuilder.fromPath(triangle).perspective(projection);
	const translated = projected.translate(20, 30).perspective([
		[1, 0, 3],
		[0, 1, 4],
		[0, 0, 1],
	]);
	expect(translated.toPath().commands).toEqual(
		projected.apply().translate(23, 34).toPath().commands,
	);
});

test("Canvas uses the full affine transform after perspective division", () => {
	const points: number[][] = [];
	const record = (x: number, y: number) => points.push([x, y]);
	const ctx = {
		beginPath() {},
		moveTo: record,
		lineTo: record,
		closePath() {},
		fill() {},
	} as unknown as CanvasRenderingContext2D;
	PathBuilder.fromPath(triangle)
		.perspective(projection)
		.translate(20, 30)
		.scale(2)
		.toCanvas(ctx, { offsetX: 1, offsetY: 2 });
	expect(points).toEqual([
		[43, -58],
		[141, -78],
		[41, -58],
	]);
});

for (const perspective of [0, 0.125]) {
	test(`scaling homogeneous coefficients preserves the outline with perspective ${perspective}`, () => {
		const project = (k: number) =>
			PathBuilder.fromPath(triangle).perspective([
				[k, 0, 0],
				[0, k, 0],
				[perspective * k, 0, k],
			]);
		const expected = project(1);
		const scaled = project(2 ** -21);
		expect(scaled.toPath()).toEqual(expected.toPath());
		expect(scaled.rasterizeAuto().toBitmap()).toEqual(
			expected.rasterizeAuto().toBitmap(),
		);
	});
}

test("the minimum perspective divisor scales with the original matrix", () => {
	const scaled = projection.map((row) =>
		row.map((value) => value * 16),
	) as Matrix3x3;
	// The tip is exactly on the camera plane in both representations.
	expect(transformOutline3D(triangle, scaled)).toEqual(
		transformOutline3D(triangle, projection),
	);
});

test("translation before perspective does not move the camera plane", () => {
	const placed = PathBuilder.fromPath(triangle).translate(-5, 0);
	const lazy = placed.perspective(projection);
	const applied = placed.apply().perspective(projection);
	expect(lazy.toPath().commands).toEqual(applied.toPath().commands);
	const points: number[][] = [];
	const ctx = {
		beginPath() {},
		moveTo() {},
		lineTo(x: number, y: number) {
			points.push([x, y]);
		},
		closePath() {},
		fill() {},
	} as unknown as CanvasRenderingContext2D;
	lazy.toCanvas(ctx);
	expect(points[1]).toEqual([50, 0]);
});

test("a scaled 3×3 identity preserves placement after projection", () => {
	const placed = PathBuilder.fromPath(triangle)
		.perspective(projection)
		.translate(20, 30);
	const identity = placed.perspective([
		[2, 0, 0],
		[0, 2, 0],
		[0, 0, 2],
	]);
	expect(identity.toPath().commands).toEqual(placed.toPath().commands);
});

const secondProjection: Matrix3x3 = [
	[1, 0, 0],
	[0, 1, 0],
	[1 / 64, 0, 1],
];

test("consecutive projections without affine placement accumulate as a matrix", () => {
	const base = PathBuilder.fromPath(triangle);
	const combined = multiply3x3(secondProjection, projection);
	const lazy = base.perspective(projection).perspective(secondProjection);
	expect(lazy.getTransformMatrix3D()).toEqual(combined);
	expect(lazy.toPath()).toEqual(base.perspective(combined).toPath());
});

test("another projection preserves placement after the first near plane", () => {
	const base = PathBuilder.fromPath(triangle);
	const placed = base.perspective(projection).translate(20, 30);
	const lazy = placed.perspective(secondProjection);
	const eager = placed.apply().perspective(secondProjection).apply();
	const expected = { type: "L", x: 2240 / 67, y: 1280 / 67 } as const;
	expect(lazy.toPath().commands[1]).toEqual(expected);
	expect(lazy.toPath()).toEqual(eager.toPath());
	expect(lazy.clone().toPath()).toEqual(eager.toPath());
	expect(lazy.resetTransform().toPath()).toEqual(base.toPath());
	expect(lazy.getTransformMatrix()).toEqual(base.getTransformMatrix());
	expect(lazy.getTransformMatrix3D()).toEqual(
		multiply3x3(secondProjection, placed.getTransformMatrix3D()!),
	);
	expect(lazy.toSVGElement()).toEqual(eager.toSVGElement());
	expect(lazy.rasterizeAuto().toRasterizedGlyph()).toEqual(
		eager.rasterizeAuto().toRasterizedGlyph(),
	);
	expect(lazy.toSdfAuto().toRasterizedGlyph()).toEqual(
		eager.toSdfAuto().toRasterizedGlyph(),
	);
	expect(lazy.toMsdfAuto().toRasterizedGlyph()).toEqual(
		eager.toMsdfAuto().toRasterizedGlyph(),
	);
	const points: number[][] = [];
	const record = (x: number, y: number) => points.push([x, y]);
	const ctx = {
		beginPath() {},
		moveTo: record,
		lineTo: record,
		closePath() {},
		fill() {},
	} as unknown as CanvasRenderingContext2D;
	lazy.translate(2, 3).toCanvas(ctx, { flipY: false });
	expect(points[1]).toEqual([expected.x + 2, expected.y + 3]);
});

test.each([
	["unit scale", (path: PathBuilder) => path.scale(1)],
	["zero translation", (path: PathBuilder) => path.translate(0, 0)],
	[
		"affine identity with signed zeros",
		(path: PathBuilder) => path.matrix([1, -0, 0, 1, -0, 0]),
	],
	[
		"scaled projective identity",
		(path: PathBuilder) =>
			path.perspective([
				[2, 0, 0],
				[0, 2, 0],
				[-0, 0, 2],
			]),
	],
	[
		"canceling translations",
		(path: PathBuilder) => path.translate(20, 30).translate(-20, -30),
	],
	[
		"canceling scales",
		(path: PathBuilder) => path.scale(-2, 4).scale(-0.5, 0.25),
	],
] as const)("%s leaves consecutive projections combined", (_label, identity) => {
	const base = PathBuilder.fromPath(triangle);
	const first = base.perspective(projection);
	const next = identity(first).perspective(secondProjection);
	const expected = first.perspective(secondProjection);
	// The combined matrix clamps at 0.01 * (1 + 1 / 64) at the tip.
	const tip = expected.toPath().commands[1]!;
	if (tip.type !== "L") throw new Error("Expected a line endpoint");
	const divisor = 0.01 * (1 + 1 / 64);
	expect(tip.x).toBeCloseTo(0.5 / divisor, 12);
	expect(tip.y).toBeCloseTo(0.1 / divisor, 12);
	expect(next.toPath()).toEqual(expected.toPath());
	expect(next.clone().toPath()).toEqual(expected.toPath());
	expect(next.resetTransform().toPath()).toEqual(base.toPath());
	expect(next.getTransformMatrix3D()).toEqual(expected.getTransformMatrix3D());
	expect(next.toSVGElement()).toEqual(expected.toSVGElement());
	expect(next.rasterizeAuto().toRasterizedGlyph()).toEqual(
		expected.rasterizeAuto().toRasterizedGlyph(),
	);
});

test("a small nonzero translation still separates two projections", () => {
	const first = PathBuilder.fromPath(triangle).perspective(projection);
	const placed = first.translate(2 ** -30, 0);
	const next = placed.perspective(secondProjection);
	expect(next.toPath()).toEqual(
		placed.apply().perspective(secondProjection).toPath(),
	);
	expect(next.toPath().commands[1]).not.toEqual(
		first.perspective(secondProjection).toPath().commands[1],
	);
});

for (const w of [2 ** -9, 1, 2]) {
	test(`a leading affine 3×3 at w=${w} keeps the later projection's near plane`, () => {
		const base = PathBuilder.fromPath(triangle);
		const affine: Matrix3x3 = [
			[w, 0, -5 * w],
			[0, w, 0],
			[0, 0, w],
		];
		const affine3D = base.perspective(affine);
		const affine2D = base.translate(-5, 0);
		expect(affine3D.toPath()).toEqual(affine2D.toPath());
		expect(affine3D.getTransformMatrix3D()).toEqual(affine);
		expect(affine3D.toSVGElement()).toEqual(affine2D.toSVGElement());

		const expected = affine2D.apply().perspective(projection);
		const actual = affine3D.clone().perspective(projection);
		expect(expected.toPath().commands[2]).toEqual({ type: "L", x: 50, y: 0 });
		expect(actual.toPath()).toEqual(expected.toPath());
		expect(actual.getTransformMatrix3D()).toEqual(
			multiply3x3(projection, affine),
		);
		expect(actual.getTransformMatrix()).toEqual(base.getTransformMatrix());
		expect(actual.toSVGElement()).toEqual(expected.toSVGElement());
		expect(actual.resetTransform().toPath()).toEqual(base.toPath());
		expect(actual.rasterizeAuto({ padding: 0 }).toRasterizedGlyph()).toEqual(
			expected.rasterizeAuto({ padding: 0 }).toRasterizedGlyph(),
		);
		expect(actual.toSdfAuto().toRasterizedGlyph()).toEqual(
			expected.toSdfAuto().toRasterizedGlyph(),
		);
		expect(actual.toMsdfAuto().toRasterizedGlyph()).toEqual(
			expected.toMsdfAuto().toRasterizedGlyph(),
		);

		const points: number[][] = [];
		const record = (x: number, y: number) => points.push([x, y]);
		const ctx = {
			beginPath() {},
			moveTo: record,
			lineTo: record,
			closePath() {},
			fill() {},
		} as unknown as CanvasRenderingContext2D;
		actual.toCanvas(ctx, { offsetX: 3, offsetY: 4, scale: 2 });
		expect(points).toEqual([
			[4.5, 4],
			[5, 3.8],
			[103, 4],
		]);
	});
}

test("a later affine move can follow a leading affine 3×3 before projection", () => {
	const base = PathBuilder.fromPath(triangle);
	const affine = base.perspective([
		[1, 0, -5],
		[0, 1, 0],
		[0, 0, 1],
	]);
	const placed = affine.translate(-1, 0).translate(1, 0).clone();
	const actual = placed.perspective(projection).perspective(secondProjection);
	const expected = base
		.translate(-5, 0)
		.apply()
		.perspective(projection)
		.perspective(secondProjection);
	expect(actual.toPath()).toEqual(expected.toPath());
});

test("true perspective pairs keep their combined affine coefficients", () => {
	const first: Matrix3x3 = [
		[1, 0, 0],
		[0, 1, 0],
		[1 / 16, 0, 1],
	];
	const second: Matrix3x3 = [
		[21 / 16, 0, -5],
		[0, 1, 0],
		[-1 / 16, 0, 1],
	];
	const combined = multiply3x3(projection, multiply3x3(second, first));
	const base = PathBuilder.fromPath(triangle);
	const actual = base
		.perspective(first)
		.perspective(second)
		.perspective(projection);
	expect(actual.getTransformMatrix3D()).toEqual(combined);
	expect(actual.toPath()).toEqual(base.perspective(combined).toPath());
	expect(actual.toPath().commands[2]).toEqual({ type: "L", x: 25, y: 0 });
});

for (const w of [0, -1]) {
	test(`a nonpositive constant w=${w} still uses the projection clamp`, () => {
		const constant: Matrix3x3 = [
			[0.01, 0, 0],
			[0, 0.01, 0],
			[0, 0, w],
		];
		const base = PathBuilder.fromPath(triangle);
		const first = base.perspective(constant);
		expect(first.toPath()).toEqual(base.toPath());
		expect(first.getTransformMatrix3D()).toEqual(constant);
		const next = first.perspective(secondProjection);
		const combined = multiply3x3(secondProjection, constant);
		expect(next.toPath()).toEqual(base.perspective(combined).toPath());
		expect(next.getTransformMatrix3D()).toEqual(combined);
	});
}
