/**
 * Signed Distance Field (SDF) rasterizer
 *
 * For each pixel, compute the shortest distance to the outline.
 * Positive values are inside the outline, negative are outside.
 * This allows GPU text rendering at any scale.
 *
 * Algorithm:
 * 1. For each pixel center, find the minimum distance to all outline edges
 * 2. Determine sign based on whether point is inside or outside the outline
 * 3. Normalize and encode to 0-255 (128 = on the edge)
 */

import { type GlyphPath, OutlineFlags } from "../render/path.ts";
import { type Bitmap, createBitmap, PixelMode } from "./types.ts";

/**
 * Options for SDF rendering
 */
export interface SdfOptions {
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
 * A point in 2D space
 */
interface Point {
	x: number;
	y: number;
}

/** An edge collapsed to a point has no ink boundary. Keep closed loops. */
export function isPointEdge(a: Point, b: Point, c = a, d = a): boolean {
	return (
		a.x === b.x &&
		a.y === b.y &&
		a.x === c.x &&
		a.y === c.y &&
		a.x === d.x &&
		a.y === d.y
	);
}

/** Encode the edge as 128 and the two ends of the spread as 0 and 255. */
export function encodeDistance(distance: number, spread: number): number {
	const normalized = distance / spread;
	const value = 128 + normalized * (normalized < 0 ? 128 : 127);
	return Math.max(0, Math.min(255, Math.round(value)));
}

/**
 * An edge in the outline (line segment or curve)
 */
type Edge =
	| { type: "line"; p0: Point; p1: Point }
	| { type: "quadratic"; p0: Point; p1: Point; p2: Point }
	| { type: "cubic"; p0: Point; p1: Point; p2: Point; p3: Point };

/**
 * Render a glyph path as a signed distance field
 * @param path Glyph path to render
 * @param options SDF rendering options (dimensions, scale, spread)
 * @returns Grayscale bitmap with signed distance field (128 = on edge, 255 = inside, 0 = outside)
 */
export function renderSdf(path: GlyphPath, options: SdfOptions): Bitmap {
	const {
		width,
		height,
		scale,
		offsetX = 0,
		offsetY = 0,
		flipY = false,
		spread = 8,
	} = options;

	// Create bitmap
	const bitmap = createBitmap(width, height, PixelMode.Gray);

	// Convert path commands to edges
	const edges = extractEdges(path, scale, offsetX, offsetY, flipY).map((edge) =>
		flattenEdge(edge, spread),
	);
	const evenOdd = (path.flags ?? 0) & OutlineFlags.EvenOddFill;

	// If no edges, fill with 0 (maximum negative distance)
	if (edges.length === 0) {
		bitmap.buffer.fill(0);
		return bitmap;
	}

	const changes = new Int32Array(bitmap.width + 1);
	// For each pixel, compute signed distance
	for (let y = 0; y < height; y++) {
		const py = y + 0.5;
		scanWinding(edges, py, changes);
		let winding = 0;
		for (let x = 0; x < width; x++) {
			// Pixel center
			const px = x + 0.5;

			let minDist = Infinity;
			for (const points of edges) {
				for (let k = 1; k < points.length; k++) {
					const p0 = points[k - 1]!;
					const p1 = points[k]!;
					minDist = Math.min(minDist, distanceToLine(px, py, p0, p1));
				}
			}
			winding += changes[x];
			const inside = evenOdd ? (winding & 1) !== 0 : winding !== 0;

			// Sign: positive inside, negative outside
			const signedDist = inside ? minDist : -minDist;

			bitmap.buffer[y * bitmap.pitch + x] = encodeDistance(signedDist, spread);
		}
	}

	return bitmap;
}

/**
 * Extract edges from path commands
 */
export function extractEdges(
	path: GlyphPath,
	scale: number,
	offsetX: number,
	offsetY: number,
	flipY: boolean,
	verticalScale = scale,
): Edge[] {
	const edges: Edge[] = [];
	let currentPoint: Point | null = null;
	let firstPoint: Point | null = null;

	const transform = (x: number, y: number): Point => ({
		x: x * scale + offsetX,
		y: flipY ? -(y * verticalScale) + offsetY : y * verticalScale + offsetY,
	});

	const close = () => {
		if (currentPoint && firstPoint) {
			if (currentPoint.x !== firstPoint.x || currentPoint.y !== firstPoint.y) {
				edges.push({ type: "line", p0: currentPoint, p1: firstPoint });
			}
			currentPoint = firstPoint;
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
				if (currentPoint) {
					const p1 = transform(cmd.x, cmd.y);
					if (isPointEdge(currentPoint, p1)) break;
					edges.push({ type: "line", p0: currentPoint, p1 });
					currentPoint = p1;
				}
				break;

			case "Q":
				if (currentPoint) {
					const p1 = transform(cmd.x1, cmd.y1);
					const p2 = transform(cmd.x, cmd.y);
					if (isPointEdge(currentPoint, p1, p2)) break;
					edges.push({ type: "quadratic", p0: currentPoint, p1, p2 });
					currentPoint = p2;
				}
				break;

			case "C":
				if (currentPoint) {
					const p1 = transform(cmd.x1, cmd.y1);
					const p2 = transform(cmd.x2, cmd.y2);
					const p3 = transform(cmd.x, cmd.y);
					if (isPointEdge(currentPoint, p1, p2, p3)) break;
					edges.push({ type: "cubic", p0: currentPoint, p1, p2, p3 });
					currentPoint = p3;
				}
				break;

			case "Z":
				close();
				break;
		}
	}
	close();
	return edges;
}

/**
 * Distance from point to line segment
 */
export function distanceToLine(
	px: number,
	py: number,
	p0: Point,
	p1: Point,
	signed = false,
): number {
	const dx = p1.x - p0.x;
	const dy = p1.y - p0.y;
	const lenSq = dx * dx + dy * dy;
	const x = px - p0.x;
	const y = py - p0.y;
	if (lenSq === 0) return Math.sqrt(x * x + y * y);
	const endX = px - p1.x;
	const endY = py - p1.y;
	let endpointDistance: number | undefined;
	if (x * dx + y * dy <= 0) endpointDistance = Math.sqrt(x * x + y * y);
	else if (endX * dx + endY * dy >= 0)
		endpointDistance = Math.sqrt(endX * endX + endY * endY);
	if (endpointDistance !== undefined && !signed) return endpointDistance;

	const cross = lineCross(px, py, p0, p1);
	const distance = endpointDistance ?? Math.abs(cross) / Math.sqrt(lenSq);
	return signed && cross < 0 ? -distance : distance;
}

/** Twice the signed area of the triangle with the directed edge as its base. */
export function lineCross(
	px: number,
	py: number,
	p0: Point,
	p1: Point,
): number {
	const dx = p1.x - p0.x;
	const dy = p1.y - p0.y;
	const x = px - p0.x;
	const y = py - p0.y;
	if (dy === 0) return dx * y;
	if (dx === 0) return -dy * x;

	// Use the smaller opposing vectors near the segment and the edge
	// vector when the query is far away.
	const endX = px - p1.x;
	const endY = py - p1.y;
	const near = x * endX + y * endY <= 0;
	const a = near ? x * endY : dx * y;
	const b = near ? y * endX : dy * x;
	const cross = a - b;
	const error = (Math.abs(a) + Math.abs(b)) * (4 * Number.EPSILON);
	return Math.abs(cross) > error ? cross : exactLineCross(px, py, p0, p1);
}

/** Record signed crossings once per scanline, at pixel centers. */
export function scanWinding(
	edges: Point[][],
	py: number,
	changes: Int32Array,
): void {
	changes.fill(0);
	const width = changes.length - 1;
	for (const points of edges) {
		for (let i = 1; i < points.length; i++) {
			const a = points[i - 1]!;
			const b = points[i]!;
			if (a.y > py === b.y > py) continue;
			const ascending = b.y > a.y;
			const end = crossingEnd(ascending ? a : b, ascending ? b : a, py, width);
			if (end === 0) continue;
			const direction = ascending ? 1 : -1;
			changes[0] += direction;
			changes[end] -= direction;
		}
	}
}

/** Return the number of pixel centers strictly to the left of the crossing. */
function crossingEnd(a: Point, b: Point, py: number, width: number): number {
	const fraction = (py - a.y) / (b.y - a.y);
	const x = a.x + (b.x - a.x) * fraction;
	const end = Math.max(0, Math.min(width, Math.ceil(x - 0.5))) || 0;
	// Verify the neighboring centers with the same robust orientation used
	// for distance. Fall back to bisection when the estimated column differs.
	let lo = 0;
	let hi = width;
	if (end > 0 && lineCross(end - 0.5, py, a, b) <= 0) hi = end - 1;
	else if (end < width && lineCross(end + 0.5, py, a, b) > 0) lo = end + 1;
	else return end;

	while (lo < hi) {
		const mid = lo + Math.floor((hi - lo) / 2);
		if (lineCross(mid + 0.5, py, a, b) > 0) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

const binaryFraction = new DataView(new ArrayBuffer(8));

// Express a finite number in units of the smallest positive double.
function binaryUnits(value: number): bigint {
	binaryFraction.setFloat64(0, value);
	const bits = binaryFraction.getBigUint64(0);
	const exponent = (bits >> 52n) & 0x7ffn;
	const fraction = bits & ((1n << 52n) - 1n);
	const units = exponent
		? ((1n << 52n) | fraction) << (exponent - 1n)
		: fraction;
	return bits >> 63n ? -units : units;
}

function exactLineCross(px: number, py: number, p0: Point, p1: Point): number {
	const x = binaryUnits(px);
	const y = binaryUnits(py);
	const cross =
		(x - binaryUnits(p0.x)) * (y - binaryUnits(p1.y)) -
		(y - binaryUnits(p0.y)) * (x - binaryUnits(p1.x));
	if (cross === 0n) return 0;
	const magnitude = cross < 0n ? -cross : cross;
	const shift = Math.max(0, magnitude.toString(2).length - 54);
	const significand = Number(magnitude >> BigInt(shift));
	const exponent = shift - 2148;
	// Scale in two steps so the factor can be smaller than Number.MIN_VALUE.
	const normalExponent = Math.max(-1022, exponent);
	const area =
		significand * 2 ** (exponent - normalExponent) * 2 ** normalExponent;
	return cross < 0n ? -area : area;
}

// Linear interpolation error is at most max |B''(t)| / (8 * samples²).
// Aim for half a 26.6 unit or one quarter of a distance byte with a
// narrow spread. Bound work for very large outlines.
export function curveSamples(
	edge: Exclude<Edge, { type: "line" }>,
	spread: number,
): number {
	const { p0, p1, p2 } = edge;
	const first = Math.hypot(p0.x - 2 * p1.x + p2.x, p0.y - 2 * p1.y + p2.y);
	let acceleration = 2 * first;
	if (edge.type === "cubic") {
		const { p3 } = edge;
		const last = Math.hypot(p1.x - 2 * p2.x + p3.x, p1.y - 2 * p2.y + p3.y);
		acceleration = 6 * Math.max(first, last);
	}
	if (!acceleration) return 2;
	const resolution = spread > 0 ? Math.max(16, 64 / spread) : 16;
	return Math.min(
		256,
		Math.max(2, Math.ceil(Math.sqrt(acceleration * resolution))),
	);
}

/**
 * Flatten an edge for distance and winding tests
 */
export function flattenEdge(edge: Edge, spread = 4): Point[] {
	switch (edge.type) {
		case "line":
			return [edge.p0, edge.p1];

		case "quadratic": {
			const points: Point[] = [edge.p0];
			const samples = curveSamples(edge, spread);
			for (let i = 1; i <= samples; i++) {
				const t = i / samples;
				const ti = 1 - t;
				points.push({
					x: ti * ti * edge.p0.x + 2 * ti * t * edge.p1.x + t * t * edge.p2.x,
					y: ti * ti * edge.p0.y + 2 * ti * t * edge.p1.y + t * t * edge.p2.y,
				});
			}
			return points;
		}

		case "cubic": {
			const points: Point[] = [edge.p0];
			const samples = curveSamples(edge, spread);
			for (let i = 1; i <= samples; i++) {
				const t = i / samples;
				const ti = 1 - t;
				const ti2 = ti * ti;
				const ti3 = ti2 * ti;
				const t2 = t * t;
				const t3 = t2 * t;
				points.push({
					x:
						ti3 * edge.p0.x +
						3 * ti2 * t * edge.p1.x +
						3 * ti * t2 * edge.p2.x +
						t3 * edge.p3.x,
					y:
						ti3 * edge.p0.y +
						3 * ti2 * t * edge.p1.y +
						3 * ti * t2 * edge.p2.y +
						t3 * edge.p3.y,
				});
			}
			return points;
		}
	}
}
