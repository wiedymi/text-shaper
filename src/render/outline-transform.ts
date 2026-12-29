/**
 * Outline Transform Operations
 *
 * Provides geometric transformations for glyph outlines:
 * - 90° rotation
 * - Power-of-2 scaling
 * - 2D affine transforms (translate, rotate, scale, shear)
 * - 3D perspective transforms
 * - Bounding box computation
 */

import { getCubicExtrema, getQuadraticExtrema } from "../raster/bbox.ts";
import {
	type GlyphPath,
	type PathCommand,
	STROKE_LOCAL_OVERLAP,
	STROKE_OVERLAP,
} from "./path.ts";

/**
 * 2D affine transformation matrix [a, b, c, d, tx, ty]
 * Transforms point (x, y) to:
 *   x' = a*x + c*y + tx
 *   y' = b*x + d*y + ty
 */
export type Matrix2D = [number, number, number, number, number, number];

/**
 * 3x3 transformation matrix for 2D homogeneous coordinates
 * | m00 m01 m02 |   | x |   | x' |
 * | m10 m11 m12 | × | y | = | y' |
 * | m20 m21 m22 |   | 1 |   | w  |
 *
 * Final coordinates: (x'/w, y'/w)
 */
export type Matrix3x3 = [
	[number, number, number],
	[number, number, number],
	[number, number, number],
];

/**
 * Axis-aligned bounding box
 */
export interface BoundingBox {
	xMin: number;
	yMin: number;
	xMax: number;
	yMax: number;
}

/**
 * Control box (bounding box of control points, not tight bounds)
 */
export interface ControlBox extends BoundingBox {}

/**
 * Create identity 2D matrix
 */
export function identity2D(): Matrix2D {
	return [1, 0, 0, 1, 0, 0];
}

/**
 * Create identity 3x3 matrix
 */
export function identity3x3(): Matrix3x3 {
	return [
		[1, 0, 0],
		[0, 1, 0],
		[0, 0, 1],
	];
}

/**
 * Create translation matrix
 */
export function translate2D(tx: number, ty: number): Matrix2D {
	return [1, 0, 0, 1, tx, ty];
}

/**
 * Create scale matrix
 */
export function scale2D(sx: number, sy: number): Matrix2D {
	return [sx, 0, 0, sy, 0, 0];
}

/**
 * Create rotation matrix (angle in radians)
 */
export function rotate2D(angle: number): Matrix2D {
	// A residual sine or cosine can add a pixel when bounds round outwards.
	const turns = angle / (Math.PI / 2);
	if (Number.isSafeInteger(turns)) {
		switch (((turns % 4) + 4) % 4) {
			case 0:
				return identity2D();
			case 1:
				return [0, 1, -1, 0, 0, 0];
			case 2:
				return [-1, 0, 0, -1, 0, 0];
			case 3:
				return [0, -1, 1, 0, 0, 0];
		}
	}
	const cos = Math.cos(angle);
	const sin = Math.sin(angle);
	return [cos, sin, -sin, cos, 0, 0];
}

/**
 * Create shear/skew matrix
 */
export function shear2D(shearX: number, shearY: number): Matrix2D {
	return [1, shearY, shearX, 1, 0, 0];
}

/**
 * Multiply two 2D matrices: result = a × b
 */
export function multiply2D(a: Matrix2D, b: Matrix2D): Matrix2D {
	return [
		a[0] * b[0] + a[2] * b[1],
		a[1] * b[0] + a[3] * b[1],
		a[0] * b[2] + a[2] * b[3],
		a[1] * b[2] + a[3] * b[3],
		a[0] * b[4] + a[2] * b[5] + a[4],
		a[1] * b[4] + a[3] * b[5] + a[5],
	];
}

/**
 * Multiply two 3x3 matrices: result = a × b
 */
export function multiply3x3(a: Matrix3x3, b: Matrix3x3): Matrix3x3 {
	const result: Matrix3x3 = [
		[0, 0, 0],
		[0, 0, 0],
		[0, 0, 0],
	];
	for (let i = 0; i < 3; i++) {
		for (let j = 0; j < 3; j++) {
			result[i][j] = a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j];
		}
	}
	return result;
}

/**
 * Transform a point using 2D matrix
 */
export function transformPoint2D(
	x: number,
	y: number,
	m: Matrix2D,
): { x: number; y: number } {
	return {
		x: m[0] * x + m[2] * y + m[4],
		y: m[1] * x + m[3] * y + m[5],
	};
}

function divisorScale(m: Matrix3x3): number {
	const [u, v, w] = m[2];
	return Math.abs(w) || Math.max(Math.abs(u), Math.abs(v)) || 1;
}

// Leave room for products before division, and keep the near plane away from
// the subnormal range. A power of two preserves the relative coefficients.
function normalizeProjection(m: Matrix3x3): Matrix3x3 {
	const scale = divisorScale(m);
	if (scale >= 2 ** -500 && scale <= 2 ** 500) return m;
	if (!Number.isFinite(scale)) return m;
	const factor = 2 ** Math.min(1023, Math.floor(Math.log2(scale)));
	const rows = m.map((row) => row.map((value) => value / factor)) as Matrix3x3;
	return rows.every((row, i) =>
		row.every(
			(value, j) => Number.isFinite(value) && (value !== 0 || m[i]![j] === 0),
		),
	)
		? rows
		: m;
}

/** @internal Compose matrices in projective units if the raw product loses data. */
export function multiplyProjections(a: Matrix3x3, b: Matrix3x3): Matrix3x3 {
	const raw = multiply3x3(a, b);
	const left = normalizeProjection(a);
	const right = normalizeProjection(b);
	if (left === a && right === b) return raw;
	const scaled = multiply3x3(left, right);
	return raw.every((row, i) =>
		row.every((value, j) =>
			value === 0
				? scaled[i]![j] === 0
				: Number.isFinite(value) && Math.abs(value) >= 2 ** -1022,
		),
	)
		? raw
		: scaled;
}

function minimumW(m: Matrix3x3): number {
	return Math.max(Number.MIN_VALUE, 0.01 * divisorScale(m));
}

function projectLargePoint(x: number, y: number, m: Matrix3x3, minW: number) {
	// Scale (x, y, 1) together. Leave room for the three terms of each sum.
	const shift = Math.ceil(Math.log2(Math.max(1, Math.abs(x), Math.abs(y))));
	const unit = 2 ** (-shift - 2);
	const scaledX = x * unit;
	const scaledY = y * unit;
	const [[a, b, c], [d, e, f], [u, v, w]] = m;
	const divisor = Math.max(minW * unit, u * scaledX + v * scaledY + w * unit);
	return {
		x: (a * scaledX + b * scaledY + c * unit) / divisor,
		y: (d * scaledX + e * scaledY + f * unit) / divisor,
	};
}

function projectPoint(x: number, y: number, m: Matrix3x3, minW: number) {
	const numeratorX = m[0][0] * x + m[0][1] * y + m[0][2];
	const numeratorY = m[1][0] * x + m[1][1] * y + m[1][2];
	const divisor = m[2][0] * x + m[2][1] * y + m[2][2];
	if (!Number.isFinite(numeratorX + numeratorY + divisor))
		return projectLargePoint(x, y, m, minW);
	const denominator = Math.max(minW, divisor);
	return { x: numeratorX / denominator, y: numeratorY / denominator };
}

/** @internal Prepare the homogeneous units once when projecting many points. */
export function createPointProjection(matrix: Matrix3x3) {
	const m = normalizeProjection(matrix);
	const minW = minimumW(m);
	return (x: number, y: number) => projectPoint(x, y, m, minW);
}

/**
 * Transform a point using 3x3 matrix (with perspective division)
 */
export function transformPoint3x3(
	x: number,
	y: number,
	m: Matrix3x3,
): { x: number; y: number } {
	const projection = normalizeProjection(m);
	return projectPoint(x, y, projection, minimumW(projection));
}

/**
 * Rotate outline by 90 degrees counter-clockwise around origin
 * Optionally apply offset after rotation
 */
export function rotateOutline90(
	path: GlyphPath,
	offsetX: number = 0,
	offsetY: number = 0,
): GlyphPath {
	// 90° CCW rotation: (x, y) -> (-y, x)
	const commands = path.commands.map((cmd): PathCommand => {
		switch (cmd.type) {
			case "M":
			case "L":
				return {
					type: cmd.type,
					x: -cmd.y + offsetX,
					y: cmd.x + offsetY,
				};
			case "Q":
				return {
					type: "Q",
					x1: -cmd.y1 + offsetX,
					y1: cmd.x1 + offsetY,
					x: -cmd.y + offsetX,
					y: cmd.x + offsetY,
				};
			case "C":
				return {
					type: "C",
					x1: -cmd.y1 + offsetX,
					y1: cmd.x1 + offsetY,
					x2: -cmd.y2 + offsetX,
					y2: cmd.x2 + offsetY,
					x: -cmd.y + offsetX,
					y: cmd.x + offsetY,
				};
			case "Z":
				return { type: "Z" };
			default:
				return cmd;
		}
	});

	// Rotate bounds
	let bounds: BoundingBox | null = null;
	if (path.bounds) {
		const b = path.bounds;
		bounds = {
			xMin: -b.yMax + offsetX,
			yMin: b.xMin + offsetY,
			xMax: -b.yMin + offsetX,
			yMax: b.xMax + offsetY,
		};
		// Normalize (ensure min < max)
		if (bounds.xMin > bounds.xMax) {
			[bounds.xMin, bounds.xMax] = [bounds.xMax, bounds.xMin];
		}
		if (bounds.yMin > bounds.yMax) {
			[bounds.yMin, bounds.yMax] = [bounds.yMax, bounds.yMin];
		}
	}

	return { commands, bounds, flags: path.flags };
}

/**
 * Scale outline by power of 2
 * scaleOrdX/Y: shift amount (positive = enlarge, negative = shrink)
 * e.g., scaleOrdX=1 means multiply x by 2, scaleOrdX=-1 means divide by 2
 */
export function scaleOutlinePow2(
	path: GlyphPath,
	scaleOrdX: number,
	scaleOrdY: number,
): GlyphPath {
	const scaleX = 2 ** scaleOrdX;
	const scaleY = 2 ** scaleOrdY;

	const commands = path.commands.map((cmd): PathCommand => {
		switch (cmd.type) {
			case "M":
			case "L":
				return {
					type: cmd.type,
					x: cmd.x * scaleX,
					y: cmd.y * scaleY,
				};
			case "Q":
				return {
					type: "Q",
					x1: cmd.x1 * scaleX,
					y1: cmd.y1 * scaleY,
					x: cmd.x * scaleX,
					y: cmd.y * scaleY,
				};
			case "C":
				return {
					type: "C",
					x1: cmd.x1 * scaleX,
					y1: cmd.y1 * scaleY,
					x2: cmd.x2 * scaleX,
					y2: cmd.y2 * scaleY,
					x: cmd.x * scaleX,
					y: cmd.y * scaleY,
				};
			case "Z":
				return { type: "Z" };
			default:
				return cmd;
		}
	});

	let bounds: BoundingBox | null = null;
	if (path.bounds) {
		bounds = {
			xMin: path.bounds.xMin * scaleX,
			yMin: path.bounds.yMin * scaleY,
			xMax: path.bounds.xMax * scaleX,
			yMax: path.bounds.yMax * scaleY,
		};
	}

	return { commands, bounds, flags: path.flags };
}

/**
 * Apply 2D affine transformation to outline
 */
export function transformOutline2D(path: GlyphPath, m: Matrix2D): GlyphPath {
	// Hot path (rasterization of transformed glyphs re-runs this every frame):
	// tight index loop, matrix in locals, no intermediate point objects.
	const src = path.commands;
	const n = src.length;
	const commands: PathCommand[] = new Array(n);
	const m0 = m[0];
	const m1 = m[1];
	const m2 = m[2];
	const m3 = m[3];
	const m4 = m[4];
	const m5 = m[5];
	for (let i = 0; i < n; i++) {
		const cmd = src[i]!;
		switch (cmd.type) {
			case "M":
			case "L": {
				const x = cmd.x;
				const y = cmd.y;
				commands[i] = {
					type: cmd.type,
					x: m0 * x + m2 * y + m4,
					y: m1 * x + m3 * y + m5,
				};
				break;
			}
			case "Q": {
				const x1 = cmd.x1;
				const y1 = cmd.y1;
				const x = cmd.x;
				const y = cmd.y;
				commands[i] = {
					type: "Q",
					x1: m0 * x1 + m2 * y1 + m4,
					y1: m1 * x1 + m3 * y1 + m5,
					x: m0 * x + m2 * y + m4,
					y: m1 * x + m3 * y + m5,
				};
				break;
			}
			case "C": {
				const x1 = cmd.x1;
				const y1 = cmd.y1;
				const x2 = cmd.x2;
				const y2 = cmd.y2;
				const x = cmd.x;
				const y = cmd.y;
				commands[i] = {
					type: "C",
					x1: m0 * x1 + m2 * y1 + m4,
					y1: m1 * x1 + m3 * y1 + m5,
					x2: m0 * x2 + m2 * y2 + m4,
					y2: m1 * x2 + m3 * y2 + m5,
					x: m0 * x + m2 * y + m4,
					y: m1 * x + m3 * y + m5,
				};
				break;
			}
			case "Z":
				commands[i] = { type: "Z" };
				break;
			default:
				commands[i] = cmd;
				break;
		}
	}

	// Compute new bounds by transforming corners
	let bounds: BoundingBox | null = null;
	if (path.bounds) {
		const b = path.bounds;
		const x00 = m0 * b.xMin + m2 * b.yMin + m4;
		const y00 = m1 * b.xMin + m3 * b.yMin + m5;
		const x10 = m0 * b.xMax + m2 * b.yMin + m4;
		const y10 = m1 * b.xMax + m3 * b.yMin + m5;
		const x01 = m0 * b.xMin + m2 * b.yMax + m4;
		const y01 = m1 * b.xMin + m3 * b.yMax + m5;
		const x11 = m0 * b.xMax + m2 * b.yMax + m4;
		const y11 = m1 * b.xMax + m3 * b.yMax + m5;
		bounds = {
			xMin: Math.min(x00, x10, x01, x11),
			yMin: Math.min(y00, y10, y01, y11),
			xMax: Math.max(x00, x10, x01, x11),
			yMax: Math.max(y00, y10, y01, y11),
		};
	}

	return { commands, bounds, flags: path.flags };
}

/**
 * Apply 3D perspective transformation to outline
 * Uses homogeneous coordinates for perspective projection
 */
export function transformOutline3D(path: GlyphPath, m: Matrix3x3): GlyphPath {
	return projectPositionedOutline(path, m);
}

/** @internal The affine placement of a path must not change the near plane. */
export function projectPositionedOutline(
	path: GlyphPath,
	matrix: Matrix3x3,
	placement?: Matrix3x3,
): GlyphPath {
	const projection = normalizeProjection(matrix);
	const m = placement ? multiply3x3(projection, placement) : projection;
	// Hot path for animated/rotated glyphs (perspective re-applied per frame):
	// tight index loop, matrix rows in locals, no intermediate point objects.
	// Per-point math is identical to transformPoint3x3 (incl. the w clamp).
	const src = path.commands;
	const n = src.length;
	const commands: PathCommand[] = new Array(n);
	const m00 = m[0][0];
	const m01 = m[0][1];
	const m02 = m[0][2];
	const m10 = m[1][0];
	const m11 = m[1][1];
	const m12 = m[1][2];
	const m20 = m[2][0];
	const m21 = m[2][1];
	const m22 = m[2][2];
	const minW = minimumW(projection);
	for (let i = 0; i < n; i++) {
		const cmd = src[i]!;
		switch (cmd.type) {
			case "M":
			case "L": {
				const x = cmd.x;
				const y = cmd.y;
				const nx = m00 * x + m01 * y + m02;
				const ny = m10 * x + m11 * y + m12;
				const rawW = m20 * x + m21 * y + m22;
				const w = Math.max(minW, rawW);
				if (!Number.isFinite(nx + ny + rawW)) {
					const p = projectLargePoint(x, y, m, minW);
					commands[i] = { type: cmd.type, x: p.x, y: p.y };
					break;
				}
				commands[i] = {
					type: cmd.type,
					x: nx / w,
					y: ny / w,
				};
				break;
			}
			case "Q": {
				// For perspective transforms, we need to subdivide curves
				// because Bézier curves don't preserve under perspective
				// For now, transform control points (approximation)
				const x1 = cmd.x1;
				const y1 = cmd.y1;
				const x = cmd.x;
				const y = cmd.y;
				const nx1 = m00 * x1 + m01 * y1 + m02;
				const ny1 = m10 * x1 + m11 * y1 + m12;
				const rawW1 = m20 * x1 + m21 * y1 + m22;
				const w1 = Math.max(minW, rawW1);
				const nx = m00 * x + m01 * y + m02;
				const ny = m10 * x + m11 * y + m12;
				const rawW = m20 * x + m21 * y + m22;
				const w = Math.max(minW, rawW);
				if (!Number.isFinite(nx + ny + rawW + nx1 + ny1 + rawW1)) {
					const p = projectPoint(x, y, m, minW);
					const p1 = projectPoint(x1, y1, m, minW);
					commands[i] = { type: "Q", x1: p1.x, y1: p1.y, x: p.x, y: p.y };
					break;
				}
				commands[i] = {
					type: "Q",
					x1: nx1 / w1,
					y1: ny1 / w1,
					x: nx / w,
					y: ny / w,
				};
				break;
			}
			case "C": {
				const x1 = cmd.x1;
				const y1 = cmd.y1;
				const x2 = cmd.x2;
				const y2 = cmd.y2;
				const x = cmd.x;
				const y = cmd.y;
				const nx1 = m00 * x1 + m01 * y1 + m02;
				const ny1 = m10 * x1 + m11 * y1 + m12;
				const rawW1 = m20 * x1 + m21 * y1 + m22;
				const w1 = Math.max(minW, rawW1);
				const nx2 = m00 * x2 + m01 * y2 + m02;
				const ny2 = m10 * x2 + m11 * y2 + m12;
				const rawW2 = m20 * x2 + m21 * y2 + m22;
				const w2 = Math.max(minW, rawW2);
				const nx = m00 * x + m01 * y + m02;
				const ny = m10 * x + m11 * y + m12;
				const rawW = m20 * x + m21 * y + m22;
				const w = Math.max(minW, rawW);
				if (
					!Number.isFinite(
						nx + ny + rawW + nx1 + ny1 + rawW1 + nx2 + ny2 + rawW2,
					)
				) {
					const p = projectPoint(x, y, m, minW);
					const p1 = projectPoint(x1, y1, m, minW);
					const p2 = projectPoint(x2, y2, m, minW);
					commands[i] = {
						type: "C",
						x1: p1.x,
						y1: p1.y,
						x2: p2.x,
						y2: p2.y,
						x: p.x,
						y: p.y,
					};
					break;
				}
				commands[i] = {
					type: "C",
					x1: nx1 / w1,
					y1: ny1 / w1,
					x2: nx2 / w2,
					y2: ny2 / w2,
					x: nx / w,
					y: ny / w,
				};
				break;
			}
			case "Z":
				commands[i] = { type: "Z" };
				break;
			default:
				commands[i] = cmd;
				break;
		}
	}

	// Clamping w and projecting individual Bézier controls can move ink
	// outside the projection of the original bounding rectangle.
	let bounds: BoundingBox | null = null;
	if (path.bounds && n && (projection[2][0] !== 0 || projection[2][1] !== 0)) {
		bounds = pathControlBox(commands, !hasPathSegments(path));
	} else if (path.bounds) {
		const b = path.bounds;
		const corners = [
			projectPoint(b.xMin, b.yMin, m, minW),
			projectPoint(b.xMax, b.yMin, m, minW),
			projectPoint(b.xMin, b.yMax, m, minW),
			projectPoint(b.xMax, b.yMax, m, minW),
		];
		bounds = {
			xMin: Math.min(
				corners[0]!.x,
				corners[1]!.x,
				corners[2]!.x,
				corners[3]!.x,
			),
			yMin: Math.min(
				corners[0]!.y,
				corners[1]!.y,
				corners[2]!.y,
				corners[3]!.y,
			),
			xMax: Math.max(
				corners[0]!.x,
				corners[1]!.x,
				corners[2]!.x,
				corners[3]!.x,
			),
			yMax: Math.max(
				corners[0]!.y,
				corners[1]!.y,
				corners[2]!.y,
				corners[3]!.y,
			),
		};
	}

	return { commands, bounds, flags: path.flags };
}

/**
 * Compute control box (bounding box of all control points)
 * This is faster than computing tight bounds but may be larger
 */
export function computeControlBox(path: GlyphPath): ControlBox {
	return pathControlBox(path.commands, true);
}

/** @internal A segment after a close still starts at the preceding move. */
export function moveStartsSegment(
	commands: PathCommand[],
	index: number,
): boolean {
	let next = index + 1;
	while (commands[next]?.type === "Z") next++;
	return next < commands.length && commands[next]!.type !== "M";
}

/** @internal Control box of a command range. */
export function pathControlBox(
	commands: PathCommand[],
	includeEmptyMoves: boolean,
	start = 0,
): ControlBox {
	let xMin = Infinity;
	let yMin = Infinity;
	let xMax = -Infinity;
	let yMax = -Infinity;

	for (let i = start; i < commands.length; i++) {
		const cmd = commands[i]!;
		if (
			cmd.type === "M" &&
			!includeEmptyMoves &&
			!moveStartsSegment(commands, i)
		) {
			continue;
		}
		switch (cmd.type) {
			case "M":
			case "L":
				xMin = Math.min(xMin, cmd.x);
				yMin = Math.min(yMin, cmd.y);
				xMax = Math.max(xMax, cmd.x);
				yMax = Math.max(yMax, cmd.y);
				break;
			case "Q":
				xMin = Math.min(xMin, cmd.x1, cmd.x);
				yMin = Math.min(yMin, cmd.y1, cmd.y);
				xMax = Math.max(xMax, cmd.x1, cmd.x);
				yMax = Math.max(yMax, cmd.y1, cmd.y);
				break;
			case "C":
				xMin = Math.min(xMin, cmd.x1, cmd.x2, cmd.x);
				yMin = Math.min(yMin, cmd.y1, cmd.y2, cmd.y);
				xMax = Math.max(xMax, cmd.x1, cmd.x2, cmd.x);
				yMax = Math.max(yMax, cmd.y1, cmd.y2, cmd.y);
				break;
		}
	}

	if (!Number.isFinite(xMin)) {
		return { xMin: 0, yMin: 0, xMax: 0, yMax: 0 };
	}

	return { xMin, yMin, xMax, yMax };
}

/**
 * Evaluate quadratic Bézier at t
 */
function evalQuadratic(p0: number, p1: number, p2: number, t: number): number {
	const ti = 1 - t;
	return ti * ti * p0 + 2 * ti * t * p1 + t * t * p2;
}

/**
 * Evaluate cubic Bézier at t
 */
function evalCubic(
	p0: number,
	p1: number,
	p2: number,
	p3: number,
	t: number,
): number {
	const ti = 1 - t;
	return (
		ti * ti * ti * p0 +
		3 * ti * ti * t * p1 +
		3 * ti * t * t * p2 +
		t * t * t * p3
	);
}

/**
 * Compute tight bounding box (exact bounds considering curve extrema)
 */
export function computeTightBounds(path: GlyphPath): BoundingBox {
	return tightPathBounds(path.commands, true);
}

/** @internal Tight bounds for the drawn segments, excluding isolated moves. */
export function computeDrawableTightBounds(path: GlyphPath): BoundingBox {
	return tightPathBounds(path.commands, false);
}

function tightPathBounds(
	commands: PathCommand[],
	includeEmptyMoves: boolean,
): BoundingBox {
	let xMin = Infinity;
	let yMin = Infinity;
	let xMax = -Infinity;
	let yMax = -Infinity;

	let curX = 0;
	let curY = 0;
	let startX = 0;
	let startY = 0;

	for (let i = 0; i < commands.length; i++) {
		const cmd = commands[i]!;
		switch (cmd.type) {
			case "Z":
				curX = startX;
				curY = startY;
				break;
			case "M":
				startX = cmd.x;
				startY = cmd.y;
				curX = cmd.x;
				curY = cmd.y;
				if (!includeEmptyMoves && !moveStartsSegment(commands, i)) break;
				xMin = Math.min(xMin, curX);
				yMin = Math.min(yMin, curY);
				xMax = Math.max(xMax, curX);
				yMax = Math.max(yMax, curY);
				break;
			case "L":
				curX = cmd.x;
				curY = cmd.y;
				xMin = Math.min(xMin, curX);
				yMin = Math.min(yMin, curY);
				xMax = Math.max(xMax, curX);
				yMax = Math.max(yMax, curY);
				break;
			case "Q": {
				// Endpoints
				xMin = Math.min(xMin, cmd.x);
				yMin = Math.min(yMin, cmd.y);
				xMax = Math.max(xMax, cmd.x);
				yMax = Math.max(yMax, cmd.y);
				// Extrema
				const xExtrema = getQuadraticExtrema(curX, cmd.x1, cmd.x);
				for (let j = 0; j < xExtrema.length; j++) {
					const t = xExtrema[j]!;
					const x = evalQuadratic(curX, cmd.x1, cmd.x, t);
					xMin = Math.min(xMin, x);
					xMax = Math.max(xMax, x);
				}
				const yExtrema = getQuadraticExtrema(curY, cmd.y1, cmd.y);
				for (let j = 0; j < yExtrema.length; j++) {
					const t = yExtrema[j]!;
					const y = evalQuadratic(curY, cmd.y1, cmd.y, t);
					yMin = Math.min(yMin, y);
					yMax = Math.max(yMax, y);
				}
				curX = cmd.x;
				curY = cmd.y;
				break;
			}
			case "C": {
				// Endpoints
				xMin = Math.min(xMin, cmd.x);
				yMin = Math.min(yMin, cmd.y);
				xMax = Math.max(xMax, cmd.x);
				yMax = Math.max(yMax, cmd.y);
				// Extrema
				const xExtrema = getCubicExtrema(curX, cmd.x1, cmd.x2, cmd.x);
				for (let j = 0; j < xExtrema.length; j++) {
					const t = xExtrema[j]!;
					const x = evalCubic(curX, cmd.x1, cmd.x2, cmd.x, t);
					xMin = Math.min(xMin, x);
					xMax = Math.max(xMax, x);
				}
				const yExtrema = getCubicExtrema(curY, cmd.y1, cmd.y2, cmd.y);
				for (let j = 0; j < yExtrema.length; j++) {
					const t = yExtrema[j]!;
					const y = evalCubic(curY, cmd.y1, cmd.y2, cmd.y, t);
					yMin = Math.min(yMin, y);
					yMax = Math.max(yMax, y);
				}
				curX = cmd.x;
				curY = cmd.y;
				break;
			}
		}
	}

	if (!Number.isFinite(xMin)) {
		return { xMin: 0, yMin: 0, xMax: 0, yMax: 0 };
	}

	return { xMin, yMin, xMax, yMax };
}

/**
 * Update control box with transformed outline
 * Used for finding minimum X after 3D transform (like libass)
 */
export function updateMinTransformedX(
	path: GlyphPath,
	m: Matrix3x3,
	currentMinX: number,
): number {
	let minX = currentMinX;

	for (let i = 0; i < path.commands.length; i++) {
		const cmd = path.commands[i]!;
		switch (cmd.type) {
			case "M":
			case "L": {
				const p = transformPoint3x3(cmd.x, cmd.y, m);
				minX = Math.min(minX, p.x);
				break;
			}
			case "Q": {
				const p1 = transformPoint3x3(cmd.x1, cmd.y1, m);
				const p = transformPoint3x3(cmd.x, cmd.y, m);
				minX = Math.min(minX, p1.x, p.x);
				break;
			}
			case "C": {
				const p1 = transformPoint3x3(cmd.x1, cmd.y1, m);
				const p2 = transformPoint3x3(cmd.x2, cmd.y2, m);
				const p = transformPoint3x3(cmd.x, cmd.y, m);
				minX = Math.min(minX, p1.x, p2.x, p.x);
				break;
			}
		}
	}

	return minX;
}

/**
 * Translate outline by offset
 */
export function translateOutline(
	path: GlyphPath,
	dx: number,
	dy: number,
): GlyphPath {
	return transformOutline2D(path, translate2D(dx, dy));
}

/**
 * Scale outline uniformly
 */
export function scaleOutline(
	path: GlyphPath,
	sx: number,
	sy: number = sx,
): GlyphPath {
	return transformOutline2D(path, scale2D(sx, sy));
}

/**
 * Rotate outline by angle (in radians) around origin
 */
export function rotateOutline(path: GlyphPath, angle: number): GlyphPath {
	return transformOutline2D(path, rotate2D(angle));
}

/**
 * Apply italic/oblique shear to outline
 * @param angle Italic angle in degrees (typically 12-15 for italic)
 */
export function italicizeOutline(path: GlyphPath, angle: number): GlyphPath {
	const shearX = Math.tan((angle * Math.PI) / 180);
	return transformOutline2D(path, shear2D(shearX, 0));
}

/**
 * Create a 3×3 translation using a vanishing point and an offset multiplier.
 * @param vanishingPointX X coordinate of vanishing point
 * @param vanishingPointY Y coordinate of vanishing point
 * @param strength Multiplier for the offset
 */
export function perspectiveMatrix(
	vanishingPointX: number,
	vanishingPointY: number,
	strength: number,
): Matrix3x3 {
	return [
		[1, 0, -vanishingPointX * strength],
		[0, 1, -vanishingPointY * strength],
		[0, 0, 1],
	];
}

/** A move or close alone adds no drawable segment. */
export function hasPathSegments(path: GlyphPath): boolean {
	return path.commands.some((cmd) => cmd.type !== "M" && cmd.type !== "Z");
}

/** Derive unsupplied bounds only for paths with drawable segments. */
export function resolvePathBounds(path: GlyphPath): BoundingBox | null {
	if (path.bounds) return path.bounds;
	return hasPathSegments(path) ? pathControlBox(path.commands, false) : null;
}

/**
 * Combine multiple paths into one
 */
export function combinePaths(paths: GlyphPath[]): GlyphPath {
	const commands: PathCommand[] = [];
	let flags: number | undefined;
	let strokeOverlap = 0;
	let xMin = Infinity;
	let yMin = Infinity;
	let xMax = -Infinity;
	let yMax = -Infinity;

	for (let i = 0; i < paths.length; i++) {
		const path = paths[i]!;
		// Paths without segments do not change the combined fill rule.
		if (hasPathSegments(path)) {
			const next = path.flags ?? 0;
			flags = (flags ?? next) & next;
			strokeOverlap |= next & (STROKE_OVERLAP | STROKE_LOCAL_OVERLAP);
		}
		for (const cmd of path.commands) commands.push({ ...cmd });
		const box = resolvePathBounds(path);
		if (box) {
			xMin = Math.min(xMin, box.xMin);
			yMin = Math.min(yMin, box.yMin);
			xMax = Math.max(xMax, box.xMax);
			yMax = Math.max(yMax, box.yMax);
		}
	}

	const bounds = Number.isFinite(xMin) ? { xMin, yMin, xMax, yMax } : null;
	return { commands, bounds, flags: (flags ?? 0) | strokeOverlap || undefined };
}

/**
 * Clone a path
 */
export function clonePath(path: GlyphPath): GlyphPath {
	return {
		commands: path.commands.map((cmd) => ({ ...cmd })),
		bounds: path.bounds ? { ...path.bounds } : null,
		flags: path.flags,
	};
}
