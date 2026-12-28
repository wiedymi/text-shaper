/**
 * Multi-channel Signed Distance Field (MSDF) rasterizer
 *
 * MSDF uses three channels (RGB) to encode distance information,
 * allowing sharp corners to be preserved when scaling.
 *
 * Algorithm:
 * 1. Decompose glyph outline into edges (lines, quadratics, cubics)
 * 2. Color edges so adjacent edges at sharp corners have different colors
 * 3. For each pixel, compute signed distance to nearest edge of each color
 * 4. Store R, G, B distances in output bitmap
 * 5. Shader reconstructs using: median(r, g, b)
 *
 * Reference: https://github.com/Chlumsky/msdfgen
 */

import type { Font } from "../font/font.ts";
import { type GlyphPath, getGlyphPath, OutlineFlags } from "../render/path.ts";
import { getRowOffset } from "./bitmap-utils.ts";
import {
	distanceToLine,
	encodeDistance,
	flattenEdge,
	isPointEdge,
	lineCross,
	scanWinding,
} from "./sdf.ts";
import { resolveFontScale } from "./size.ts";
import {
	type Bitmap,
	createBitmap,
	type GlyphAtlas,
	type GlyphMetrics,
	type MsdfAtlasOptions,
	PixelMode,
} from "./types.ts";

export { flattenEdge };

/**
 * A 2D point
 */
export interface Point {
	x: number;
	y: number;
}

/**
 * Edge color channels for MSDF
 * 0 = red, 1 = green, 2 = blue
 */
export type EdgeColor = 0 | 1 | 2;

/**
 * Bounding box for edge culling
 */
interface EdgeBounds {
	minX: number;
	maxX: number;
	minY: number;
	maxY: number;
}

/**
 * An edge with color assignment and bounding box
 */
export type MsdfEdge =
	| ({ type: "line"; p0: Point; p1: Point; color: EdgeColor } & EdgeBounds)
	| ({
			type: "quadratic";
			p0: Point;
			p1: Point;
			p2: Point;
			color: EdgeColor;
	  } & EdgeBounds)
	| ({
			type: "cubic";
			p0: Point;
			p1: Point;
			p2: Point;
			p3: Point;
			color: EdgeColor;
	  } & EdgeBounds);

/**
 * Signed distance result with parameter t
 */
export interface SignedDistanceResult {
	distance: number;
	t: number; // Parameter on curve [0, 1] of closest point
}

/**
 * Options for MSDF rendering
 */
export interface MsdfOptions {
	/** Width in pixels */
	width: number;
	/** Height in pixels */
	height: number;
	/** Scale factor (font units to pixels) */
	scale: number;
	/** X offset in pixels */
	offsetX?: number;
	/** Y offset in pixels */
	offsetY?: number;
	/** Flip Y axis (font coords are Y-up, bitmap is Y-down) */
	flipY?: boolean;
	/** Spread/radius - how far the distance field extends in pixels (default: 8) */
	spread?: number;
}

/**
 * Return the median of three numbers
 */
export function median(a: number, b: number, c: number): number {
	return Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
}

/**
 * Compute signed distance from point to line segment
 */
export function signedDistanceToLine(
	px: number,
	py: number,
	p0: Point,
	p1: Point,
): SignedDistanceResult {
	const dx = p1.x - p0.x;
	const dy = p1.y - p0.y;
	const lenSq = dx * dx + dy * dy;

	const t = lenSq
		? Math.max(0, Math.min(1, ((px - p0.x) * dx + (py - p0.y) * dy) / lenSq))
		: 0;
	return { distance: distanceToLine(px, py, p0, p1, true), t };
}

// Curves with a stationary endpoint can need more than three updates even
// when their geometry is a straight line. Stop as soon as t converges.
const maxRefinements = 10;

// A turn back along the control polygon can create several local minima.
// Refine from both endpoints and from shorter intervals on those curves.
const regularSeeds = [1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6];
const turningSeeds = Array.from({ length: 13 }, (_, i) => i / 12);

function distanceSeeds(p0: Point, p1: Point, p2: Point, p3?: Point): number[] {
	const ax = p1.x - p0.x;
	const ay = p1.y - p0.y;
	const bx = p2.x - p1.x;
	const by = p2.y - p1.y;
	if (ax * bx + ay * by < 0) return turningSeeds;
	if (p3) {
		const cx = p3.x - p2.x;
		const cy = p3.y - p2.y;
		if (ax * cx + ay * cy < 0 || bx * cx + by * cy < 0) return turningSeeds;
	}
	return regularSeeds;
}

/** Follow the first nonzero direction when endpoint controls coincide. */
function tangentControl(p: Point, near: Point, next: Point, far = next): Point {
	if (near.x !== p.x || near.y !== p.y) return near;
	if (next.x !== p.x || next.y !== p.y) return next;
	return far;
}

/**
 * Compute signed distance from point to quadratic bezier curve
 * Uses Newton-Raphson iteration to find closest point
 */
export function signedDistanceToQuadratic(
	px: number,
	py: number,
	p0: Point,
	p1: Point,
	p2: Point,
): SignedDistanceResult {
	// Quadratic bezier: B(t) = (1-t)²P0 + 2(1-t)tP1 + t²P2
	// We need to find t that minimizes |B(t) - P|²

	// Coefficients for the quadratic bezier
	const ax = p0.x - 2 * p1.x + p2.x;
	const ay = p0.y - 2 * p1.y + p2.y;

	let minDist = Math.min(
		Math.sqrt((p0.x - px) ** 2 + (p0.y - py) ** 2),
		Math.sqrt((p2.x - px) ** 2 + (p2.y - py) ** 2),
	);
	let minT = minDist === Math.sqrt((p0.x - px) ** 2 + (p0.y - py) ** 2) ? 0 : 1;

	// Sample and refine with Newton-Raphson
	for (let t of distanceSeeds(p0, p1, p2)) {
		// Newton-Raphson iterations
		for (let iter = 0; iter < maxRefinements; iter++) {
			const ti = 1 - t;

			// B(t)
			const bx_t = ti * ti * p0.x + 2 * ti * t * p1.x + t * t * p2.x;
			const by_t = ti * ti * p0.y + 2 * ti * t * p1.y + t * t * p2.y;

			// B'(t) = 2(1-t)(P1-P0) + 2t(P2-P1) = 2((1-t)(P1-P0) + t(P2-P1))
			const dx = 2 * (ti * (p1.x - p0.x) + t * (p2.x - p1.x));
			const dy = 2 * (ti * (p1.y - p0.y) + t * (p2.y - p1.y));

			// f(t) = (B(t) - P) · B'(t)
			const vx = bx_t - px;
			const vy = by_t - py;
			const f = vx * dx + vy * dy;

			// f'(t) = B'(t) · B'(t) + (B(t) - P) · B''(t)
			const df = dx * dx + dy * dy + vx * 2 * ax + vy * 2 * ay;

			if (df === 0) break;

			const previous = t;
			t = Math.max(0, Math.min(1, t - f / df));
			if (Math.abs(t - previous) < 1e-7) break;
		}

		// Evaluate distance at this t
		const ti = 1 - t;
		const bx_t = ti * ti * p0.x + 2 * ti * t * p1.x + t * t * p2.x;
		const by_t = ti * ti * p0.y + 2 * ti * t * p1.y + t * t * p2.y;
		const dist = Math.sqrt((bx_t - px) ** 2 + (by_t - py) ** 2);

		if (dist < minDist) {
			minDist = dist;
			minT = t;
		}
	}

	// Compute sign using the tangent at closest point
	const ti = 1 - minT;
	let tangentX = 2 * (ti * (p1.x - p0.x) + minT * (p2.x - p1.x));
	let tangentY = 2 * (ti * (p1.y - p0.y) + minT * (p2.y - p1.y));
	if (!tangentX && !tangentY && (minT === 0 || minT === 1)) {
		tangentX = p2.x - p0.x;
		tangentY = p2.y - p0.y;
	}

	const bx_t = ti * ti * p0.x + 2 * ti * minT * p1.x + minT * minT * p2.x;
	const by_t = ti * ti * p0.y + 2 * ti * minT * p1.y + minT * minT * p2.y;

	// Cross product of tangent and (point - curve)
	const cross = tangentX * (py - by_t) - tangentY * (px - bx_t);
	const minSign = cross >= 0 ? 1 : -1;

	return { distance: minSign * minDist, t: minT };
}

/**
 * Compute unsigned distance from point to quadratic bezier curve (faster version)
 */
function unsignedDistanceToQuadratic(
	px: number,
	py: number,
	p0: Point,
	p1: Point,
	p2: Point,
): number {
	const ax = p0.x - 2 * p1.x + p2.x;
	const ay = p0.y - 2 * p1.y + p2.y;

	let minDist = Math.min(
		Math.sqrt((p0.x - px) ** 2 + (p0.y - py) ** 2),
		Math.sqrt((p2.x - px) ** 2 + (p2.y - py) ** 2),
	);

	for (let t of distanceSeeds(p0, p1, p2)) {
		for (let iter = 0; iter < maxRefinements; iter++) {
			const ti = 1 - t;
			const bx = ti * ti * p0.x + 2 * ti * t * p1.x + t * t * p2.x;
			const by = ti * ti * p0.y + 2 * ti * t * p1.y + t * t * p2.y;
			const dx = 2 * (ti * (p1.x - p0.x) + t * (p2.x - p1.x));
			const dy = 2 * (ti * (p1.y - p0.y) + t * (p2.y - p1.y));
			const vx = bx - px;
			const vy = by - py;
			const df = dx * dx + dy * dy + vx * 2 * ax + vy * 2 * ay;
			if (df === 0) break;
			const previous = t;
			t = Math.max(0, Math.min(1, t - (vx * dx + vy * dy) / df));
			if (Math.abs(t - previous) < 1e-7) break;
		}
		const ti = 1 - t;
		const dist = Math.sqrt(
			(ti * ti * p0.x + 2 * ti * t * p1.x + t * t * p2.x - px) ** 2 +
				(ti * ti * p0.y + 2 * ti * t * p1.y + t * t * p2.y - py) ** 2,
		);
		if (dist < minDist) minDist = dist;
	}
	return minDist;
}

/**
 * Compute signed distance from point to cubic bezier curve
 * Uses Newton-Raphson iteration with multiple starting points
 */
export function signedDistanceToCubic(
	px: number,
	py: number,
	p0: Point,
	p1: Point,
	p2: Point,
	p3: Point,
): SignedDistanceResult {
	// Cubic bezier: B(t) = (1-t)³P0 + 3(1-t)²tP1 + 3(1-t)t²P2 + t³P3

	let minDist = Math.min(
		Math.sqrt((p0.x - px) ** 2 + (p0.y - py) ** 2),
		Math.sqrt((p3.x - px) ** 2 + (p3.y - py) ** 2),
	);
	let minT = minDist === Math.sqrt((p0.x - px) ** 2 + (p0.y - py) ** 2) ? 0 : 1;

	// Sample and refine with Newton-Raphson
	for (let t of distanceSeeds(p0, p1, p2, p3)) {
		// Newton-Raphson iterations
		for (let iter = 0; iter < maxRefinements; iter++) {
			const ti = 1 - t;
			const ti2 = ti * ti;
			const ti3 = ti2 * ti;
			const t2 = t * t;
			const t3 = t2 * t;

			// B(t)
			const bx_t =
				ti3 * p0.x + 3 * ti2 * t * p1.x + 3 * ti * t2 * p2.x + t3 * p3.x;
			const by_t =
				ti3 * p0.y + 3 * ti2 * t * p1.y + 3 * ti * t2 * p2.y + t3 * p3.y;

			// B'(t) = 3(1-t)²(P1-P0) + 6(1-t)t(P2-P1) + 3t²(P3-P2)
			const dx =
				3 * ti2 * (p1.x - p0.x) +
				6 * ti * t * (p2.x - p1.x) +
				3 * t2 * (p3.x - p2.x);
			const dy =
				3 * ti2 * (p1.y - p0.y) +
				6 * ti * t * (p2.y - p1.y) +
				3 * t2 * (p3.y - p2.y);

			// B''(t) = 6(1-t)(P2-2P1+P0) + 6t(P3-2P2+P1)
			const ddx =
				6 * ti * (p2.x - 2 * p1.x + p0.x) + 6 * t * (p3.x - 2 * p2.x + p1.x);
			const ddy =
				6 * ti * (p2.y - 2 * p1.y + p0.y) + 6 * t * (p3.y - 2 * p2.y + p1.y);

			// f(t) = (B(t) - P) · B'(t)
			const vx = bx_t - px;
			const vy = by_t - py;
			const f = vx * dx + vy * dy;

			// f'(t) = B'(t) · B'(t) + (B(t) - P) · B''(t)
			const df = dx * dx + dy * dy + vx * ddx + vy * ddy;

			if (df === 0) break;

			const previous = t;
			t = Math.max(0, Math.min(1, t - f / df));
			if (Math.abs(t - previous) < 1e-7) break;
		}

		// Evaluate distance at this t
		const ti = 1 - t;
		const ti2 = ti * ti;
		const ti3 = ti2 * ti;
		const t2 = t * t;
		const t3 = t2 * t;

		const bx_t =
			ti3 * p0.x + 3 * ti2 * t * p1.x + 3 * ti * t2 * p2.x + t3 * p3.x;
		const by_t =
			ti3 * p0.y + 3 * ti2 * t * p1.y + 3 * ti * t2 * p2.y + t3 * p3.y;
		const dist = Math.sqrt((bx_t - px) ** 2 + (by_t - py) ** 2);

		if (dist < minDist) {
			minDist = dist;
			minT = t;
		}
	}

	// Compute sign using the tangent at closest point
	const ti = 1 - minT;
	const ti2 = ti * ti;
	const t2 = minT * minT;

	let tangentX =
		3 * ti2 * (p1.x - p0.x) +
		6 * ti * minT * (p2.x - p1.x) +
		3 * t2 * (p3.x - p2.x);
	let tangentY =
		3 * ti2 * (p1.y - p0.y) +
		6 * ti * minT * (p2.y - p1.y) +
		3 * t2 * (p3.y - p2.y);

	if (!tangentX && !tangentY && (minT === 0 || minT === 1)) {
		const from = minT === 0 ? p0 : tangentControl(p3, p2, p1, p0);
		const to = minT === 1 ? p3 : tangentControl(p0, p1, p2, p3);
		tangentX = to.x - from.x;
		tangentY = to.y - from.y;
	}

	const ti3 = ti2 * ti;
	const t3 = t2 * minT;
	const bx_t =
		ti3 * p0.x + 3 * ti2 * minT * p1.x + 3 * ti * t2 * p2.x + t3 * p3.x;
	const by_t =
		ti3 * p0.y + 3 * ti2 * minT * p1.y + 3 * ti * t2 * p2.y + t3 * p3.y;

	// Cross product of tangent and (point - curve)
	const cross = tangentX * (py - by_t) - tangentY * (px - bx_t);
	const minSign = cross >= 0 ? 1 : -1;

	return { distance: minSign * minDist, t: minT };
}

/**
 * Compute unsigned distance from point to cubic bezier curve (faster version)
 */
function unsignedDistanceToCubic(
	px: number,
	py: number,
	p0: Point,
	p1: Point,
	p2: Point,
	p3: Point,
): number {
	let minDist = Math.min(
		Math.sqrt((p0.x - px) ** 2 + (p0.y - py) ** 2),
		Math.sqrt((p3.x - px) ** 2 + (p3.y - py) ** 2),
	);

	for (let t of distanceSeeds(p0, p1, p2, p3)) {
		for (let iter = 0; iter < maxRefinements; iter++) {
			const ti = 1 - t;
			const ti2 = ti * ti;
			const ti3 = ti2 * ti;
			const t2 = t * t;
			const t3 = t2 * t;
			const bx =
				ti3 * p0.x + 3 * ti2 * t * p1.x + 3 * ti * t2 * p2.x + t3 * p3.x;
			const by =
				ti3 * p0.y + 3 * ti2 * t * p1.y + 3 * ti * t2 * p2.y + t3 * p3.y;
			const dx =
				3 * ti2 * (p1.x - p0.x) +
				6 * ti * t * (p2.x - p1.x) +
				3 * t2 * (p3.x - p2.x);
			const dy =
				3 * ti2 * (p1.y - p0.y) +
				6 * ti * t * (p2.y - p1.y) +
				3 * t2 * (p3.y - p2.y);
			const ddx =
				6 * ti * (p2.x - 2 * p1.x + p0.x) + 6 * t * (p3.x - 2 * p2.x + p1.x);
			const ddy =
				6 * ti * (p2.y - 2 * p1.y + p0.y) + 6 * t * (p3.y - 2 * p2.y + p1.y);
			const vx = bx - px;
			const vy = by - py;
			const df = dx * dx + dy * dy + vx * ddx + vy * ddy;
			if (df === 0) break;
			const previous = t;
			t = Math.max(0, Math.min(1, t - (vx * dx + vy * dy) / df));
			if (Math.abs(t - previous) < 1e-7) break;
		}
		const ti = 1 - t;
		const ti2 = ti * ti;
		const ti3 = ti2 * ti;
		const t2 = t * t;
		const t3 = t2 * t;
		const dist = Math.sqrt(
			(ti3 * p0.x + 3 * ti2 * t * p1.x + 3 * ti * t2 * p2.x + t3 * p3.x - px) **
				2 +
				(ti3 * p0.y +
					3 * ti2 * t * p1.y +
					3 * ti * t2 * p2.y +
					t3 * p3.y -
					py) **
					2,
		);
		if (dist < minDist) minDist = dist;
	}
	return minDist;
}

/**
 * Get the direction vector at the start of an edge
 */
function getEdgeStartDirection(edge: MsdfEdge): Point {
	const next =
		edge.type === "line"
			? edge.p1
			: tangentControl(
					edge.p0,
					edge.p1,
					edge.p2,
					edge.type === "cubic" ? edge.p3 : edge.p2,
				);
	return { x: next.x - edge.p0.x, y: next.y - edge.p0.y };
}

/**
 * Get the direction vector at the end of an edge
 */
function getEdgeEndDirection(edge: MsdfEdge): Point {
	const end =
		edge.type === "line"
			? edge.p1
			: edge.type === "quadratic"
				? edge.p2
				: edge.p3;
	const prev =
		edge.type === "line"
			? edge.p0
			: edge.type === "quadratic"
				? tangentControl(end, edge.p1, edge.p0)
				: tangentControl(end, edge.p2, edge.p1, edge.p0);
	return { x: end.x - prev.x, y: end.y - prev.y };
}

/**
 * Normalize a vector
 */
function normalize(v: Point): Point {
	const len = Math.sqrt(v.x * v.x + v.y * v.y);
	if (len === 0) return { x: 0, y: 0 };
	return { x: v.x / len, y: v.y / len };
}

/**
 * Dot product
 */
function dot(a: Point, b: Point): number {
	return a.x * b.x + a.y * b.y;
}

/** A near reversal of the tangent produces an acute interior angle. */
function isSharpCorner(dir1: Point, dir2: Point, threshold: number): boolean {
	return dot(normalize(dir1), normalize(dir2)) < Math.cos(threshold);
}

/**
 * Assign colors to edges based on corner angles
 * At sharp corners, adjacent edges get different colors
 */
export function assignEdgeColors(contours: MsdfEdge[][]): void {
	const CORNER_THRESHOLD = Math.PI / 4; // 45 degrees

	for (let i = 0; i < contours.length; i++) {
		const contour = contours[i]!;
		if (contour.length === 0) continue;

		if (contour.length === 1) {
			// Single edge gets any color
			contour[0]!.color = 0;
			continue;
		}

		// The move point can lie in the middle of a smooth side. Start at
		// a real corner so each side receives one color, including at close.
		const n = contour.length;
		const isCorner = (j: number) =>
			isSharpCorner(
				getEdgeEndDirection(contour[(j + n - 1) % n]!),
				getEdgeStartDirection(contour[j]!),
				CORNER_THRESHOLD,
			);
		let start = 0;
		while (start < n && !isCorner(start)) start++;
		if (start === n) {
			for (const edge of contour) edge.color = 0;
			continue;
		}

		let color: EdgeColor = 0;
		let lastCorner = 0;
		for (let j = 0; j < n; j++) {
			const index = (start + j) % n;
			if (j && isCorner(index)) {
				color = ((color + 1) % 3) as EdgeColor;
				lastCorner = j;
			}
			contour[index]!.color = color;
		}

		// If the cycle ended back at 0, the previous side is 2. Recolor
		// the entire final side to 1. A lone corner needs a split before it.
		if (color === 0) {
			for (let j = lastCorner || n - 1; j < n; j++)
				contour[(start + j) % n]!.color = 1;
		}
	}
}

/**
 * Extract edges from path commands
 */
function extractEdges(
	path: GlyphPath,
	scale: number,
	offsetX: number,
	offsetY: number,
	flipY: boolean,
): MsdfEdge[][] {
	const contours: MsdfEdge[][] = [];
	let currentContour: MsdfEdge[] = [];
	let currentPoint: Point | null = null;
	let firstPoint: Point | null = null;

	const transform = (x: number, y: number): Point => ({
		x: x * scale + offsetX,
		y: flipY ? -(y * scale) + offsetY : y * scale + offsetY,
	});

	const lineTo = (p1: Point) => {
		if (!currentPoint) return;
		const p0 = currentPoint;
		// Even a very short edge can cross a pixel center's scanline.
		if (!isPointEdge(p0, p1)) {
			currentContour.push({
				type: "line",
				p0,
				p1,
				color: 0,
				minX: Math.min(p0.x, p1.x),
				maxX: Math.max(p0.x, p1.x),
				minY: Math.min(p0.y, p1.y),
				maxY: Math.max(p0.y, p1.y),
			});
		}
		currentPoint = p1;
	};

	const close = () => {
		if (firstPoint) lineTo(firstPoint);
		if (currentContour.length) {
			contours.push(currentContour);
			currentContour = [];
		}
	};

	for (let i = 0; i < path.commands.length; i++) {
		const cmd = path.commands[i]!;
		switch (cmd.type) {
			case "M":
				close();
				currentPoint = transform(cmd.x, cmd.y);
				firstPoint = currentPoint;
				break;

			case "L":
				lineTo(transform(cmd.x, cmd.y));
				break;

			case "Q":
				if (currentPoint) {
					const p1 = transform(cmd.x1, cmd.y1);
					const p2 = transform(cmd.x, cmd.y);
					if (isPointEdge(currentPoint, p1, p2)) break;
					currentContour.push({
						type: "quadratic",
						p0: currentPoint,
						p1,
						p2,
						color: 0,
						minX: Math.min(currentPoint.x, p1.x, p2.x),
						maxX: Math.max(currentPoint.x, p1.x, p2.x),
						minY: Math.min(currentPoint.y, p1.y, p2.y),
						maxY: Math.max(currentPoint.y, p1.y, p2.y),
					});
					currentPoint = p2;
				}
				break;

			case "C":
				if (currentPoint) {
					const p1 = transform(cmd.x1, cmd.y1);
					const p2 = transform(cmd.x2, cmd.y2);
					const p3 = transform(cmd.x, cmd.y);
					if (isPointEdge(currentPoint, p1, p2, p3)) break;
					currentContour.push({
						type: "cubic",
						p0: currentPoint,
						p1,
						p2,
						p3,
						color: 0,
						minX: Math.min(currentPoint.x, p1.x, p2.x, p3.x),
						maxX: Math.max(currentPoint.x, p1.x, p2.x, p3.x),
						minY: Math.min(currentPoint.y, p1.y, p2.y, p3.y),
						maxY: Math.max(currentPoint.y, p1.y, p2.y, p3.y),
					});
					currentPoint = p3;
				}
				break;

			case "Z":
				close();
				break;
		}
	}

	close();
	return contours;
}

/**
 * Compute signed distance from point to edge
 */
export function signedDistanceToEdge(
	px: number,
	py: number,
	edge: MsdfEdge,
): SignedDistanceResult {
	switch (edge.type) {
		case "line":
			return signedDistanceToLine(px, py, edge.p0, edge.p1);
		case "quadratic":
			return signedDistanceToQuadratic(px, py, edge.p0, edge.p1, edge.p2);
		case "cubic":
			return signedDistanceToCubic(px, py, edge.p0, edge.p1, edge.p2, edge.p3);
	}
}

/**
 * Compute unsigned distance from point to edge (faster version for rendering)
 */
function unsignedDistanceToEdge(
	px: number,
	py: number,
	edge: MsdfEdge,
): number {
	switch (edge.type) {
		case "line":
			return distanceToLine(px, py, edge.p0, edge.p1);
		case "quadratic":
			return unsignedDistanceToQuadratic(px, py, edge.p0, edge.p1, edge.p2);
		case "cubic":
			return unsignedDistanceToCubic(
				px,
				py,
				edge.p0,
				edge.p1,
				edge.p2,
				edge.p3,
			);
	}
}

/**
 * Find minimum unsigned distance to edges with bounding box culling and early exit
 */
function findMinDistance(
	px: number,
	py: number,
	edges: MsdfEdge[],
	minDist: number,
): number {
	for (let i = 0; i < edges.length; i++) {
		const edge = edges[i];
		// Bounding box culling - compute distance to bbox
		const dx =
			px < edge.minX ? edge.minX - px : px > edge.maxX ? px - edge.maxX : 0;
		const dy =
			py < edge.minY ? edge.minY - py : py > edge.maxY ? py - edge.maxY : 0;
		// Equal squared distances can round together, even at an exact edge.
		if (dx * dx + dy * dy > minDist * minDist) continue;

		const d = unsignedDistanceToEdge(px, py, edge);
		if (d < minDist) {
			minDist = d;
			if (d === 0) break;
		}
	}
	return minDist;
}

/**
 * Determine if a point is inside using ray casting (even-odd rule)
 */
export function isPointInside(
	px: number,
	py: number,
	contours: MsdfEdge[][],
): boolean {
	let crossings = 0;

	for (let i = 0; i < contours.length; i++) {
		const contour = contours[i]!;
		for (let j = 0; j < contour.length; j++) {
			const edge = contour[j]!;
			// Flatten curves to line segments for inside test
			const points = flattenEdge(edge);

			for (let k = 0; k < points.length - 1; k++) {
				const p0 = points[k]!;
				const p1 = points[k + 1]!;

				// Ray casting: horizontal ray to the right
				if (p0.y > py !== p1.y > py) {
					const direction = p1.y > p0.y ? 1 : -1;
					if (direction * lineCross(px, py, p0, p1) > 0) crossings++;
				}
			}
		}
	}

	return (crossings & 1) === 1;
}

/**
 * Render a glyph path as a multi-channel signed distance field
 */
export function renderMsdf(path: GlyphPath, options: MsdfOptions): Bitmap {
	const {
		width,
		height,
		scale,
		offsetX = 0,
		offsetY = 0,
		flipY = false,
		spread = 8,
	} = options;

	// Create RGB bitmap (3 bytes per pixel)
	const bitmap = createBitmap(width, height, PixelMode.LCD);

	// Extract and color edges
	const contours = extractEdges(path, scale, offsetX, offsetY, flipY);

	// If no edges, fill with minimum distance
	if (contours.length === 0 || contours.every((c) => c.length === 0)) {
		bitmap.buffer.fill(0);
		return bitmap;
	}

	// Assign colors to edges
	assignEdgeColors(contours);

	const evenOdd = ((path.flags ?? 0) & OutlineFlags.EvenOddFill) !== 0;

	// Flatten all edges for quick access
	const allEdges: MsdfEdge[] = contours.flat();
	const flatEdges = allEdges.map((edge) => flattenEdge(edge, spread));
	const changes = new Int32Array(bitmap.width + 1);

	// Group edges by color
	const redEdges = allEdges.filter((e) => e.color === 0);
	const greenEdges = allEdges.filter((e) => e.color === 1);
	const blueEdges = allEdges.filter((e) => e.color === 2);

	// If any color has no edges, duplicate from another
	const rEdges = redEdges.length > 0 ? redEdges : allEdges;
	const gEdges = greenEdges.length > 0 ? greenEdges : allEdges;
	const bEdges = blueEdges.length > 0 ? blueEdges : allEdges;
	// Beyond this distance both signs saturate. Skip expensive curve
	// refinement there, including when all nearby edges have another color.
	const limit = spread > 0 ? spread : Infinity;

	// For each pixel
	for (let y = 0; y < height; y++) {
		const py = y + 0.5;
		scanWinding(flatEdges, py, changes);
		let winding = 0;
		for (let x = 0; x < width; x++) {
			const px = x + 0.5;

			// Find minimum distance to each color channel with bbox culling
			const minR = findMinDistance(px, py, rEdges, limit);
			const minG = findMinDistance(px, py, gEdges, limit);
			const minB = findMinDistance(px, py, bEdges, limit);

			winding += changes[x];
			const inside = evenOdd ? (winding & 1) !== 0 : winding !== 0;

			// Correct signs based on inside/outside
			// All distances should be positive inside, negative outside
			const signCorrection = inside ? 1 : -1;
			// Each edge contributes to two channels. The median must recover
			// the distance to the nearest edge, even in the middle of a side.
			const rDist = Math.min(minG, minB) * signCorrection;
			const gDist = Math.min(minR, minB) * signCorrection;
			const bDist = Math.min(minR, minG) * signCorrection;

			const idx = y * bitmap.pitch + x * 3;
			bitmap.buffer[idx] = encodeDistance(rDist, spread);
			bitmap.buffer[idx + 1] = encodeDistance(gDist, spread);
			bitmap.buffer[idx + 2] = encodeDistance(bDist, spread);
		}
	}

	return bitmap;
}

/**
 * Shelf packing node for atlas building
 */
interface Shelf {
	y: number;
	height: number;
	width: number;
}

/**
 * Placement result for a glyph
 */
interface Placement {
	x: number;
	y: number;
	placed: boolean;
}

/**
 * Pack rectangles using shelf algorithm
 */
function packGlyphs(
	sizes: Array<{ width: number; height: number }>,
	maxWidth: number,
	maxHeight: number,
): { width: number; height: number; placements: Placement[] } {
	const shelves: Shelf[] = [];
	const placements: Placement[] = [];

	let atlasWidth = 0;
	let atlasHeight = 0;

	for (let i = 0; i < sizes.length; i++) {
		const size = sizes[i]!;
		let placed = false;
		let bestShelf = -1;
		let bestY = maxHeight;

		// Try to find an existing shelf
		for (let j = 0; j < shelves.length; j++) {
			const shelf = shelves[j]!;

			// Check if glyph fits in this shelf
			if (shelf.width + size.width <= maxWidth && size.height <= shelf.height) {
				if (shelf.y < bestY) {
					bestShelf = j;
					bestY = shelf.y;
				}
			}
		}

		if (bestShelf >= 0) {
			// Place in existing shelf
			const shelf = shelves[bestShelf]!;
			placements.push({
				x: shelf.width,
				y: shelf.y,
				placed: true,
			});
			shelf.width += size.width;
			atlasWidth = Math.max(atlasWidth, shelf.width);
			placed = true;
		} else {
			// Create new shelf
			const newY = atlasHeight;

			if (newY + size.height <= maxHeight && size.width <= maxWidth) {
				shelves.push({
					y: newY,
					height: size.height,
					width: size.width,
				});
				placements.push({
					x: 0,
					y: newY,
					placed: true,
				});
				atlasHeight = newY + size.height;
				atlasWidth = Math.max(atlasWidth, size.width);
				placed = true;
			}
		}

		if (!placed) {
			placements.push({ x: 0, y: 0, placed: false });
		}
	}

	// Round up to power of 2 for GPU compatibility
	const finalWidth = nextPowerOf2(atlasWidth);
	const finalHeight = nextPowerOf2(atlasHeight);

	return {
		width: Math.min(finalWidth, Math.floor(maxWidth)),
		height: Math.min(finalHeight, Math.floor(maxHeight)),
		placements,
	};
}

/**
 * Get next power of 2 >= n
 */
function nextPowerOf2(n: number): number {
	if (n <= 0) return 1;
	n--;
	n |= n >> 1;
	n |= n >> 2;
	n |= n >> 4;
	n |= n >> 8;
	n |= n >> 16;
	return n + 1;
}

/**
 * Copy source bitmap into destination at specified position
 */
function copyBitmapRgb(
	src: Bitmap,
	dst: Bitmap,
	dstX: number,
	dstY: number,
): void {
	for (let y = 0; y < src.rows; y++) {
		const srcRow = y * src.pitch;
		const dstRow = (dstY + y) * dst.pitch + dstX * 3;

		for (let x = 0; x < src.width * 3; x++) {
			dst.buffer[dstRow + x] = src.buffer[srcRow + x];
		}
	}
}

/**
 * Build an MSDF texture atlas from a set of glyphs.
 * Blank glyphs keep their advance in a 1 × 1 zero tile.
 */
export function buildMsdfAtlas(
	font: Font,
	glyphIds: number[],
	options: MsdfAtlasOptions,
): GlyphAtlas {
	const padding = Math.ceil(options.padding ?? 2);
	const {
		fontSize,
		sizeMode,
		maxWidth = 2048,
		maxHeight = 2048,
		spread = 4,
	} = options;

	const scale = resolveFontScale(font, fontSize, sizeMode);
	const glyphCount = font.numGlyphs;

	// First pass: render all MSDF glyphs and collect sizes
	const glyphData: Array<{
		glyphId: number;
		bitmap: Bitmap;
		bearingX: number;
		bearingY: number;
		advance: number;
	}> = [];

	for (const glyphId of new Set(glyphIds)) {
		if (!Number.isInteger(glyphId) || glyphId < 0 || glyphId >= glyphCount) {
			continue;
		}
		const path = getGlyphPath(font, glyphId);
		if (!path) continue;

		const advance = font.advanceWidth(glyphId) * scale;
		const bounds = path.bounds;
		if (!bounds) {
			glyphData.push({
				glyphId,
				bitmap: createBitmap(1, 1, PixelMode.LCD),
				bearingX: 0,
				bearingY: 0,
				advance,
			});
			continue;
		}

		// Calculate bitmap size with spread padding
		const glyphWidth = Math.ceil(
			(bounds.xMax - bounds.xMin) * scale + spread * 2,
		);
		const glyphHeight = Math.ceil(
			(bounds.yMax - bounds.yMin) * scale + spread * 2,
		);

		if (glyphWidth <= 0 || glyphHeight <= 0) continue;

		// Render MSDF
		const bitmap = renderMsdf(path, {
			width: glyphWidth,
			height: glyphHeight,
			scale,
			offsetX: -bounds.xMin * scale + spread,
			offsetY: bounds.yMax * scale + spread,
			flipY: true,
			spread,
		});

		const bearingX = bounds.xMin * scale - spread;
		const bearingY = bounds.yMax * scale + spread;

		glyphData.push({
			glyphId,
			bitmap,
			bearingX,
			bearingY,
			advance,
		});
	}

	// Sort by height (descending) for better packing
	glyphData.sort((a, b) => b.bitmap.rows - a.bitmap.rows);

	// Calculate required atlas size
	const {
		width: atlasWidth,
		height: atlasHeight,
		placements,
	} = packGlyphs(
		glyphData.map((g) => ({
			width: g.bitmap.width + padding * 2,
			height: g.bitmap.rows + padding * 2,
		})),
		maxWidth,
		maxHeight,
	);

	// Create atlas bitmap (RGB for MSDF)
	const atlas = createBitmap(atlasWidth, atlasHeight, PixelMode.LCD);

	// Copy glyphs into atlas and build metrics map
	const glyphMetrics = new Map<number, GlyphMetrics>();

	for (let i = 0; i < glyphData.length; i++) {
		const glyph = glyphData[i];
		const placement = placements[i];

		if (!placement.placed) continue;

		// Copy glyph bitmap into atlas
		copyBitmapRgb(
			glyph.bitmap,
			atlas,
			placement.x + padding,
			placement.y + padding,
		);

		// Store metrics
		glyphMetrics.set(glyph.glyphId, {
			glyphId: glyph.glyphId,
			atlasX: placement.x + padding,
			atlasY: placement.y + padding,
			width: glyph.bitmap.width,
			height: glyph.bitmap.rows,
			bearingX: glyph.bearingX,
			bearingY: glyph.bearingY,
			advance: glyph.advance,
		});
	}

	return {
		bitmap: atlas,
		glyphs: glyphMetrics,
		fontSize,
	};
}

/**
 * Build MSDF atlas for ASCII printable characters (32-126)
 */
export function buildMsdfAsciiAtlas(
	font: Font,
	options: MsdfAtlasOptions,
): GlyphAtlas {
	const glyphIds: number[] = [];

	for (let codepoint = 32; codepoint <= 126; codepoint++) {
		const glyphId = font.glyphId(codepoint);
		if (glyphId !== undefined && glyphId !== 0) {
			glyphIds.push(glyphId);
		}
	}

	return buildMsdfAtlas(font, glyphIds, options);
}

/**
 * Build MSDF atlas for a specific string (including all unique glyphs)
 */
export function buildMsdfStringAtlas(
	font: Font,
	text: string,
	options: MsdfAtlasOptions,
): GlyphAtlas {
	const glyphIdSet = new Set<number>();

	const textArray = Array.from(text);
	for (let i = 0; i < textArray.length; i++) {
		const char = textArray[i]!;
		const codepoint = char.codePointAt(0);
		if (codepoint === undefined) continue;

		const glyphId = font.glyphId(codepoint);
		if (glyphId !== undefined && glyphId !== 0) {
			glyphIdSet.add(glyphId);
		}
	}

	return buildMsdfAtlas(font, [...glyphIdSet], options);
}

/**
 * Export MSDF atlas as RGB texture data
 */
export function msdfAtlasToRGB(atlas: GlyphAtlas): Uint8Array {
	const { bitmap } = atlas;

	if (bitmap.pitch === bitmap.width * 3) {
		const size = bitmap.pitch * bitmap.rows;
		if (bitmap.buffer.length === size) return bitmap.buffer;
		if (bitmap.buffer.length > size) return bitmap.buffer.subarray(0, size);
	}

	// Copy without row padding
	const rgb = new Uint8Array(bitmap.width * bitmap.rows * 3);
	for (let y = 0; y < bitmap.rows; y++) {
		const row = getRowOffset(bitmap, y);
		rgb.set(
			bitmap.buffer.subarray(row, row + bitmap.width * 3),
			y * bitmap.width * 3,
		);
	}

	return rgb;
}

/**
 * Export MSDF atlas as RGBA texture data
 */
export function msdfAtlasToRGBA(atlas: GlyphAtlas): Uint8Array {
	const { bitmap } = atlas;
	const rgba = new Uint8Array(bitmap.width * bitmap.rows * 4);

	for (let y = 0; y < bitmap.rows; y++) {
		const row = getRowOffset(bitmap, y);
		for (let x = 0; x < bitmap.width; x++) {
			const srcIdx = row + x * 3;
			const dstIdx = (y * bitmap.width + x) * 4;

			rgba[dstIdx] = bitmap.buffer[srcIdx];
			rgba[dstIdx + 1] = bitmap.buffer[srcIdx + 1];
			rgba[dstIdx + 2] = bitmap.buffer[srcIdx + 2];
			rgba[dstIdx + 3] = 255; // Full alpha
		}
	}

	return rgba;
}
