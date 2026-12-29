/**
 * Asymmetric Stroke
 *
 * Generates stroked outlines with independent X and Y border widths.
 * This enables effects like directional shadows, stretched borders,
 * and other asymmetric outline effects.
 *
 * The algorithm:
 * 1. Flatten curves to polylines with configurable precision
 * 2. For each segment, compute offset vectors scaled by (xBorder, yBorder)
 * 3. Handle line joins (miter, round, bevel)
 * 4. Generate both inner and outer contours for closed paths
 * 5. Handle caps for open paths
 */

import {
	computeControlBox,
	pathControlBox,
} from "../render/outline-transform.ts";
import {
	type GlyphPath,
	OutlineFlags,
	type PathCommand,
	STROKE_LOCAL_OVERLAP,
} from "../render/path.ts";
import { type StrokeBox, strokeBoxesOverlap } from "./stroke-coverage.ts";

/**
 * Options for asymmetric stroking
 */
export interface AsymmetricStrokeOptions {
	/** X-axis border width (in font units) */
	xBorder: number;
	/** Y-axis border width (in font units) */
	yBorder: number;
	/** Precision for curve flattening (smaller = more accurate, default: 1) */
	eps?: number;
	/** Line join style (default: "round") */
	lineJoin?: "miter" | "round" | "bevel";
	/** Miter limit for miter joins (default: 4) */
	miterLimit?: number;
}

interface Point {
	x: number;
	y: number;
}

/** Grid rounding can collapse every control and endpoint onto one vertex. */
export function isPointCurve(
	start: Point,
	curve: Extract<PathCommand, { type: "Q" | "C" }>,
): boolean {
	return (
		curve.x === start.x &&
		curve.y === start.y &&
		curve.x1 === start.x &&
		curve.y1 === start.y &&
		(curve.type === "Q" || (curve.x2 === start.x && curve.y2 === start.y))
	);
}

interface Normal {
	x: number;
	y: number;
	len: number;
}

/**
 * Compute the asymmetric offset for a direction vector
 * The offset is perpendicular to the direction, scaled by (xBorder, yBorder)
 */
function computeAsymmetricOffset(
	dx: number,
	dy: number,
	xBorder: number,
	yBorder: number,
): Normal {
	// Perpendicular direction (rotated 90° CCW): (-dy, dx)
	// Scale by border widths
	const px = -dy * xBorder;
	const py = dx * yBorder;

	// Length of scaled perpendicular
	const len = Math.sqrt(px * px + py * py);
	if (len < 1e-10) {
		// For a zero-width axis, keep the direction for corner intersections.
		return { x: -dy, y: dx, len: 1 };
	}

	// Normalize
	return {
		x: px / len,
		y: py / len,
		len,
	};
}

function controlDistance(
	point: Point,
	start: Point,
	end: Point,
	dx: number,
	dy: number,
	length: number,
): number {
	const x = point.x - start.x;
	const y = point.y - start.y;
	// A control beyond an endpoint can make a collinear curve double
	// back. Measure from the finite chord, including a zero-length chord.
	const projection = x * dx + y * dy;
	if (projection <= 0) return Math.hypot(x, y);
	if (projection >= length * length)
		return Math.hypot(point.x - end.x, point.y - end.y);
	return Math.abs(x * dy - y * dx) / length;
}

/**
 * Flatten a quadratic Bézier curve to line segments
 */
function flattenQuadratic(
	p0: Point,
	p1: Point,
	p2: Point,
	eps: number,
	result: Point[],
): void {
	const dx = p2.x - p0.x;
	const dy = p2.y - p0.y;
	const length = Math.hypot(dx, dy);
	if (controlDistance(p1, p0, p2, dx, dy, length) <= eps) {
		// A flat segment can return to its start. A duplicate endpoint
		// would hide the turn between the neighboring edges.
		if (dx || dy) result.push(p2);
		return;
	}

	// Subdivide using de Casteljau
	const p01: Point = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
	const p12: Point = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
	const p012: Point = { x: (p01.x + p12.x) / 2, y: (p01.y + p12.y) / 2 };

	flattenQuadratic(p0, p01, p012, eps, result);
	flattenQuadratic(p012, p12, p2, eps, result);
}

/**
 * Flatten a cubic Bézier curve to line segments
 */
function flattenCubic(
	p0: Point,
	p1: Point,
	p2: Point,
	p3: Point,
	eps: number,
	result: Point[],
): void {
	const dx = p3.x - p0.x;
	const dy = p3.y - p0.y;
	const length = Math.hypot(dx, dy);
	if (
		controlDistance(p1, p0, p3, dx, dy, length) <= eps &&
		controlDistance(p2, p0, p3, dx, dy, length) <= eps
	) {
		if (dx || dy) result.push(p3);
		return;
	}

	// Subdivide using de Casteljau
	const p01: Point = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
	const p12: Point = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
	const p23: Point = { x: (p2.x + p3.x) / 2, y: (p2.y + p3.y) / 2 };
	const p012: Point = { x: (p01.x + p12.x) / 2, y: (p01.y + p12.y) / 2 };
	const p123: Point = { x: (p12.x + p23.x) / 2, y: (p12.y + p23.y) / 2 };
	const p0123: Point = { x: (p012.x + p123.x) / 2, y: (p012.y + p123.y) / 2 };

	flattenCubic(p0, p01, p012, p0123, eps, result);
	flattenCubic(p0123, p123, p23, p3, eps, result);
}

/**
 * Convert path commands to polyline contours
 */
function pathToContours(path: GlyphPath, eps: number): Point[][] {
	const contours: Point[][] = [];
	let current: Point[] = [];
	let curPoint: Point = { x: 0, y: 0 };
	let startPoint: Point = { x: 0, y: 0 };

	const finish = () => {
		if (current.length < 2) return;
		// The closing edge is implicit. Keep the same vertices for loop
		// comparison whether the last command returns to the start or not.
		if (curPoint.x === startPoint.x && curPoint.y === startPoint.y)
			current.pop();
		// A point partway along a straight side is not a corner, even when
		// it is the move point. Keep genuine reversals of direction.
		let count = 0;
		let prev = current[current.length - 1]!;
		const first = current[0]!;
		for (let i = 0; i < current.length; i++) {
			const p = current[i]!;
			const next = current[i + 1] ?? first;
			const ax = p.x - prev.x;
			const ay = p.y - prev.y;
			const bx = next.x - p.x;
			const by = next.y - p.y;
			if (ax * by !== ay * bx || ax * bx + ay * by < 0) current[count++] = p;
			prev = p;
		}
		current.length = count;
		if (current.length > 1) contours.push(current);
	};

	for (let i = 0; i < path.commands.length; i++) {
		const cmd = path.commands[i]!;
		switch (cmd.type) {
			case "M":
				finish();
				curPoint = { x: cmd.x, y: cmd.y };
				startPoint = curPoint;
				current = [curPoint];
				break;

			case "L":
				// A zero-length segment has no normal for the join.
				if (current.length && curPoint.x === cmd.x && curPoint.y === cmd.y)
					break;
				curPoint = { x: cmd.x, y: cmd.y };
				current.push(curPoint);
				break;

			case "Q":
				if (isPointCurve(curPoint, cmd)) break;
				flattenQuadratic(
					curPoint,
					{ x: cmd.x1, y: cmd.y1 },
					{ x: cmd.x, y: cmd.y },
					eps,
					current,
				);
				curPoint = { x: cmd.x, y: cmd.y };
				break;

			case "C":
				if (isPointCurve(curPoint, cmd)) break;
				flattenCubic(
					curPoint,
					{ x: cmd.x1, y: cmd.y1 },
					{ x: cmd.x2, y: cmd.y2 },
					{ x: cmd.x, y: cmd.y },
					eps,
					current,
				);
				curPoint = { x: cmd.x, y: cmd.y };
				break;

			case "Z":
				finish();
				current = [startPoint];
				curPoint = startPoint;
				break;
		}
	}

	finish();

	return contours;
}

// Accumulate triangle areas relative to one vertex. Using absolute
// coordinates can lose the entire winding of a small, translated outline.
function contourSignedArea(points: Point[], end = points.length): number {
	if (end < 3) return 0;
	const origin = points[0]!;
	let area = 0;
	for (let i = 2; i < end; i++) {
		const a = points[i - 1]!;
		const b = points[i]!;
		area +=
			(a.x - origin.x) * (b.y - origin.y) - (b.x - origin.x) * (a.y - origin.y);
	}
	return area;
}

/** Signed crossings of a rightward ray, including an implicit closing edge. */
function windingAt(point: Point, points: Point[]): number {
	let winding = 0;
	let a = points[points.length - 1]!;
	for (const b of points) {
		if (a.y > point.y !== b.y > point.y) {
			const x = a.x + ((point.y - a.y) * (b.x - a.x)) / (b.y - a.y);
			if (x > point.x) winding += b.y > a.y ? 1 : -1;
		}
		a = b;
	}
	return winding;
}

/** Compare coincident loops even when the two moves use different vertices. */
function sameLoop(a: Point[], b: Point[], reverse: boolean): boolean {
	if (a.length !== b.length) return false;
	const first = a[0]!;
	const start = b.findIndex((p) => p.x === first.x && p.y === first.y);
	if (start < 0) return false;
	for (let i = 1; i < a.length; i++) {
		const p = a[i]!;
		const q = b[(start + (reverse ? -i : i) + b.length) % b.length]!;
		if (p.x !== q.x || p.y !== q.y) return false;
	}
	return true;
}

// A bar crossing a hole can have every vertex inside the filled part of
// a glyph. Only discard an interior loop when its entire boundary is hidden.
function intersects(a: Point[], b: Point[]): boolean {
	const side = (p: Point, q: Point, v: Point) =>
		(q.x - p.x) * (v.y - p.y) - (q.y - p.y) * (v.x - p.x);
	let p = a[a.length - 1]!;
	for (const q of a) {
		const left = Math.min(p.x, q.x);
		const right = Math.max(p.x, q.x);
		const top = Math.min(p.y, q.y);
		const bottom = Math.max(p.y, q.y);
		let u = b[b.length - 1]!;
		for (const v of b) {
			if (
				Math.max(u.x, v.x) >= left &&
				Math.min(u.x, v.x) <= right &&
				Math.max(u.y, v.y) >= top &&
				Math.min(u.y, v.y) <= bottom &&
				side(p, q, u) * side(p, q, v) <= 0 &&
				side(u, v, p) * side(u, v, q) <= 0
			)
				return true;
			u = v;
		}
		p = q;
	}
	return false;
}

/** Classify the filled boundaries before changing any contour's direction. */
function contourRoles(
	contours: Point[][],
	areas: number[],
	evenOdd: boolean,
	formRing: boolean,
) {
	const turns = new Int32Array(contours.length).fill(1);
	if (!formRing) {
		// Coincident copies cross the boundary together. Compare vertices,
		// since different starting corners can change the rounded area.
		for (let i = 0; i < contours.length; i++) {
			if (!turns[i]) continue;
			for (let j = i + 1; j < contours.length; j++) {
				if (!turns[j]) continue;
				const opposite = areas[i]! < 0 !== areas[j]! < 0;
				if (!sameLoop(contours[i]!, contours[j]!, opposite)) continue;
				turns[i] += opposite ? -1 : 1;
				turns[j] = 0;
			}
			if (evenOdd) turns[i] &= 1;
		}
	}

	return contours.map((contour, i) => {
		let parent = -1;
		let winding = 0;
		if (turns[i]) {
			for (let j = 0; j < contours.length; j++) {
				if (!turns[j] || Math.abs(areas[j]!) <= Math.abs(areas[i]!)) continue;
				const other = contours[j]!;
				const crossings = windingAt(contour[0]!, other);
				if (!crossings) continue;
				winding += crossings * turns[j]!;
				if (parent < 0 || Math.abs(areas[j]!) < Math.abs(areas[parent]!))
					parent = j;
			}
		}
		const inside = winding + (areas[i]! >= 0 ? turns[i]! : -turns[i]!);
		// A contour between two filled regions contributes to the winding
		// of its children, but has no visible edge to expand or contract.
		const hidden =
			!turns[i] ||
			(!formRing &&
				!evenOdd &&
				winding !== 0 &&
				inside !== 0 &&
				!contours.some(
					(other, j) => i !== j && turns[j] && intersects(contour, other),
				));
		const hole = evenOdd ? (winding & 1) !== 0 : inside === 0;
		return { parent, hidden, hole };
	});
}

/**
 * Add a round join between two segments
 */
function addRoundJoin(
	result: Point[],
	center: Point,
	normal0: Normal,
	angle: number,
	xBorder: number,
	yBorder: number,
	outer: boolean,
): void {
	// Number of segments for the arc
	const numSegments = Math.max(2, Math.ceil(Math.abs(angle) / (Math.PI / 8)));

	const sign = outer ? 1 : -1;
	const startAngle = Math.atan2(normal0.y, normal0.x);

	for (let i = 0; i <= numSegments; i++) {
		const t = i / numSegments;
		const currentAngle = startAngle + angle * t;
		const nx = Math.cos(currentAngle);
		const ny = Math.sin(currentAngle);
		result.push({
			x: center.x + nx * xBorder * sign,
			y: center.y + ny * yBorder * sign,
		});
	}
}

/**
 * Add a miter join between two segments
 */
function addMiterJoin(
	result: Point[],
	center: Point,
	normal0: Normal,
	normal1: Normal,
	xBorder: number,
	yBorder: number,
	miterLimit: number,
	outer: boolean,
): boolean {
	const sign = outer ? 1 : -1;

	// Compute miter point
	const dot = normal0.x * normal1.x + normal0.y * normal1.y;
	const denominator = 1 + dot;
	if (denominator <= 1e-10 || 2 > miterLimit * miterLimit * denominator)
		return false;
	// Intersect the two offset lines in unit-circle coordinates, then
	// scale each axis independently to restore the requested ellipse.
	result.push({
		x: center.x + ((normal0.x + normal1.x) * xBorder * sign) / denominator,
		y: center.y + ((normal0.y + normal1.y) * yBorder * sign) / denominator,
	});

	return true;
}

// An inset has no area when the pen spans the contour on either axis.
function penSpansContour(
	points: Point[],
	count: number,
	xBorder: number,
	yBorder: number,
): boolean {
	let minX = Infinity;
	let maxX = -Infinity;
	let minY = Infinity;
	let maxY = -Infinity;
	for (let i = 0; i < count; i++) {
		const { x, y } = points[i]!;
		minX = Math.min(minX, x);
		maxX = Math.max(maxX, x);
		minY = Math.min(minY, y);
		maxY = Math.max(maxY, y);
		if (maxX - minX > 2 * xBorder && maxY - minY > 2 * yBorder) return false;
	}
	return maxX - minX <= 2 * xBorder || maxY - minY <= 2 * yBorder;
}

// A convex inset is the intersection of the inward-shifted edge half-planes.
// Clip the outline itself or an expanding hole to the surviving interior.
function clipToConvexInset(
	points: Point[],
	count: number,
	xBorder: number,
	yBorder: number,
	area: number,
	subject?: Point[],
): Point[] | null {
	const direction = area > 0 ? 1 : -1;
	for (let i = 0; i < count; i++) {
		const a = points[(i + count - 1) % count]!;
		const b = points[i]!;
		const c = points[(i + 1) % count]!;
		const ax = b.x - a.x;
		const ay = b.y - a.y;
		const bx = c.x - b.x;
		const by = c.y - b.y;
		const turn = ax * by - ay * bx;
		// A retraced edge has opposite normals, not two convex half-planes.
		if (turn * direction < 0 || (turn === 0 && ax * bx + ay * by < 0)) {
			// A hole cannot survive a parent inset that already collapsed.
			return subject && penSpansContour(points, count, xBorder, yBorder)
				? []
				: null;
		}
	}
	let polygon = subject ?? points.slice(0, count);
	let next: Point[] = [];
	for (let i = 0; i < count && polygon.length >= 3; i++) {
		const a = points[i]!;
		const b = points[(i + 1) % count]!;
		const dx = (b.x - a.x) * direction;
		const dy = (b.y - a.y) * direction;
		// Project the elliptical pen onto the unnormalized inward normal.
		const offset = Math.hypot(dy * xBorder, dx * yBorder);
		const side = (p: Point) => dx * (p.y - a.y) - dy * (p.x - a.x) - offset;
		next.length = 0;
		let prev = polygon[polygon.length - 1]!;
		let before = side(prev);
		for (const p of polygon) {
			const after = side(p);
			if ((before < 0 && after > 0) || (before > 0 && after < 0)) {
				const t = before / (before - after);
				next.push({
					x: prev.x + t * (p.x - prev.x),
					y: prev.y + t * (p.y - prev.y),
				});
			}
			if (after >= 0) next.push(p);
			prev = p;
			before = after;
		}
		const spare = polygon;
		polygon = next;
		next = spare;
	}
	return contourSignedArea(polygon) === 0 ? [] : polygon;
}

/**
 * Stroke a single closed contour with asymmetric borders
 * Returns both outer and inner contours
 */
export function strokeClosedContour(
	points: Point[],
	xBorder: number,
	yBorder: number,
	lineJoin: "miter" | "round" | "bevel",
	miterLimit: number,
	outwardIsLeft: boolean,
): { outer: Point[]; inner: Point[] } {
	const n = points.length;
	if (n < 3) {
		return { outer: [], inner: [] };
	}

	// Remove duplicate closing point if present
	const lastIdx = n - 1;
	const first = points[0];
	const last = points[lastIdx];
	let effectiveN = n;
	if (first && last) {
		const dx = last.x - first.x;
		const dy = last.y - first.y;
		if (dx * dx + dy * dy < 1e-20) {
			effectiveN = n - 1;
		}
	}

	if (effectiveN < 3) {
		return { outer: [], inner: [] };
	}

	// computeAsymmetricOffset() returns the left normal.
	// Flip when we want right-side (outward) normals.
	const normalFlip = outwardIsLeft ? 1 : -1;

	// Compute normals for each segment
	const normals: Normal[] = [];
	const area = contourSignedArea(points, effectiveN);
	for (let i = 0; i < effectiveN; i++) {
		const p0 = points[i];
		const p1 = points[(i + 1) % effectiveN];
		if (!p0 || !p1) continue;

		const dx = p1.x - p0.x;
		const dy = p1.y - p0.y;
		const len = Math.sqrt(dx * dx + dy * dy);

		if (len < 1e-10) {
			normals.push({ x: 0, y: 0, len: 0 });
		} else {
			const nrm = computeAsymmetricOffset(dx / len, dy / len, xBorder, yBorder);
			if (normalFlip < 0) {
				nrm.x = -nrm.x;
				nrm.y = -nrm.y;
			}
			normals.push(nrm);
		}
	}

	const outer: Point[] = [];
	const inner: Point[] = [];
	const interiorIsLeft = area > 0;

	for (let i = 0; i < effectiveN; i++) {
		const pt = points[i];
		const prev = normals[(i - 1 + effectiveN) % effectiveN];
		const next = normals[i];
		const cross = prev.x * next.y - prev.y * next.x;
		const dot = prev.x * next.x + prev.y * next.y;
		if ((xBorder === 0 || yBorder === 0) && dot < 0) {
			// At an extremum a one-axis pen has opposite normals, even
			// when the original edges are not parallel. Join both ends of
			// the pen outside and intersect the shifted edges inside.
			const a = points[(i - 1 + effectiveN) % effectiveN];
			const b = points[(i + 1) % effectiveN];
			const ax = pt.x - a.x;
			const ay = pt.y - a.y;
			const bx = b.x - pt.x;
			const by = b.y - pt.y;
			const turn = ax * by - ay * bx;
			const outside = outwardIsLeft ? turn < 0 : turn > 0;
			const dx = prev.x * xBorder * (outside ? 1 : -1);
			const dy = prev.y * yBorder * (outside ? 1 : -1);
			const p = { x: pt.x + dx, y: pt.y + dy };
			const q = { x: pt.x - dx, y: pt.y - dy };
			(outside ? outer : inner).push(p, q);
			const inset = outside ? inner : outer;
			if (turn !== 0) {
				const t = (2 * (dx * by - dy * bx)) / turn;
				const u = (2 * (dx * ay - dy * ax)) / turn;
				if (t < -1 || u > 1) {
					// The intersection exhausted an edge. Keep its endpoint
					// so the forward-edge test can detect a collapsed inset.
					inset.push(
						-t > u
							? { x: a.x - dx, y: a.y - dy }
							: { x: b.x + dx, y: b.y + dy },
					);
				} else {
					inset.push({ x: q.x + ax * t, y: q.y + ay * t });
				}
				continue;
			}
			inset.push(q, p);
			continue;
		}
		const outerCorner = outwardIsLeft ? cross < 0 : cross > 0;
		const parallel = Math.abs(cross) < 1e-10;
		const reversal = parallel && dot < 0;

		for (let sign = 1; sign >= -1; sign -= 2) {
			const isOuter = sign === 1;
			const target = isOuter ? outer : inner;
			const convex = outerCorner === isOuter;
			if (prev.len && next.len && (!parallel || reversal)) {
				if ((convex || reversal) && lineJoin === "round") {
					// Both sides of a reversal turn around the incoming tip.
					const angle = reversal
						? -Math.PI * normalFlip * sign
						: Math.atan2(cross, dot);
					addRoundJoin(target, pt, prev, angle, xBorder, yBorder, isOuter);
					continue;
				}
				if (
					(!convex || lineJoin === "miter") &&
					addMiterJoin(
						target,
						pt,
						prev,
						next,
						xBorder,
						yBorder,
						convex ? miterLimit : Math.max(4, miterLimit),
						isOuter,
					)
				)
					continue;
				// A bevel connects both edge endpoints.
				target.push({
					x: pt.x + sign * prev.x * xBorder,
					y: pt.y + sign * prev.y * yBorder,
				});
			}
			const normal = next.len ? next : prev;
			target.push({
				x: pt.x + sign * normal.x * xBorder,
				y: pt.y + sign * normal.y * yBorder,
			});
		}
	}

	// An inward offset cannot survive if the pen spans the contour. Beyond
	// that point, intersecting the offset lines creates an inverted hole.
	const inset = interiorIsLeft === outwardIsLeft ? outer : inner;
	if (penSpansContour(points, effectiveN, xBorder, yBorder)) {
		inset.length = 0;
	} else {
		// The normal fast path has one intersection per corner, with each
		// inset edge following its original direction. A short edge may
		// disappear before the rest of the polygon does.
		let valid = inset.length === effectiveN;
		for (let i = 0; valid && i < effectiveN; i++) {
			const j = (i + 1) % effectiveN;
			const dx = points[j]!.x - points[i]!.x;
			const dy = points[j]!.y - points[i]!.y;
			valid =
				dx * (inset[j]!.x - inset[i]!.x) + dy * (inset[j]!.y - inset[i]!.y) > 0;
		}
		if (!valid) {
			const clipped = clipToConvexInset(
				points,
				effectiveN,
				xBorder,
				yBorder,
				area,
			);
			if (clipped) {
				return inset === outer
					? { outer: clipped, inner }
					: { outer, inner: clipped };
			}
		}
	}
	return { outer, inner };
}

/**
 * Convert points back to path commands
 */
export function pointsToPath(points: Point[], closed: boolean): PathCommand[] {
	if (points.length === 0) return [];

	const commands: PathCommand[] = [];
	const first = points[0];
	if (!first) return [];

	commands.push({ type: "M", x: first.x, y: first.y });

	for (let i = 1; i < points.length; i++) {
		const pt = points[i];
		if (!pt) continue;
		commands.push({ type: "L", x: pt.x, y: pt.y });
	}

	if (closed) {
		commands.push({ type: "Z" });
	}

	return commands;
}

/**
 * Stroke a path with asymmetric X/Y borders
 * For filled text with border: combine outer outline with original fill,
 * or use outer outline alone for hollow border effect
 * @param path Input path to stroke
 * @param options Stroke options including xBorder and yBorder
 * @returns Two paths: outer (positive offset) and inner (negative offset)
 */
export function strokeAsymmetric(
	path: GlyphPath,
	options: AsymmetricStrokeOptions,
): { outer: GlyphPath; inner: GlyphPath } {
	return offsetContours(path, options, "borders");
}

function borderBox(
	commands: PathCommand[],
	start: number,
): StrokeBox | undefined {
	if (start === commands.length) return undefined;
	return {
		...pathControlBox(commands, true, start),
		commands,
		start,
		end: commands.length,
	};
}

function encloseBorders(outer: StrokeBox, inner: StrokeBox): StrokeBox {
	return {
		...outer,
		xMin: Math.min(outer.xMin, inner.xMin),
		yMin: Math.min(outer.yMin, inner.yMin),
		xMax: Math.max(outer.xMax, inner.xMax),
		yMax: Math.max(outer.yMax, inner.yMax),
		pair: inner,
	};
}

/** Offset contours, using opposite winding on the two sides of a ring. */
export function offsetContours(
	path: GlyphPath,
	options: AsymmetricStrokeOptions,
	mode: "fill" | "borders" | "ring",
): { outer: GlyphPath; inner: GlyphPath } {
	const {
		xBorder,
		yBorder,
		eps = 1,
		lineJoin = "round",
		miterLimit = 4,
	} = options;

	if (xBorder <= 0 && yBorder <= 0) {
		return {
			outer: { commands: [], bounds: null },
			inner: { commands: [], bounds: null },
		};
	}

	// Flatten path to polylines
	const contours = pathToContours(path, eps);
	const formRing = mode !== "fill";
	const outerBoxes: StrokeBox[] | undefined =
		contours.length > 1 ? [] : undefined;
	const innerBoxes: StrokeBox[] | undefined =
		outerBoxes && mode !== "ring" ? [] : undefined;

	const outerCommands: PathCommand[] = [];
	const innerCommands: PathCommand[] = [];

	const areas = contours.map((points) => contourSignedArea(points));
	const evenOdd = ((path.flags ?? 0) & OutlineFlags.EvenOddFill) !== 0;
	const checkNesting =
		evenOdd || areas.some((area) => area < 0 !== areas[0]! < 0);
	const roles = checkNesting
		? contourRoles(contours, areas, evenOdd, formRing)
		: null;

	for (let i = 0; i < contours.length; i++) {
		const contour = contours[i]!;
		const role = roles?.[i];
		if (role?.hidden) continue;
		const interiorIsLeft = areas[i]! >= 0;
		const hole = role?.hole ?? false;
		const outwardIsLeft = hole === interiorIsLeft;

		const { outer, inner } = strokeClosedContour(
			contour,
			xBorder,
			yBorder,
			lineJoin,
			miterLimit,
			outwardIsLeft,
		);
		// Wind exterior contours alike so they add ink where expansion
		// closes a gap. Holes must keep the opposite winding.
		if (formRing) (outwardIsLeft ? inner : outer).reverse();
		else if (checkNesting && !outwardIsLeft) {
			outer.reverse();
			inner.reverse();
		}

		// A hole that extends outside its shrinking parent would draw ink
		// there under nonzero fill. A stroke still needs both complete sides.
		let parent = role?.parent ?? -1;
		while (parent >= 0 && roles![parent]!.hidden)
			parent = roles![parent]!.parent;
		const container = contours[parent];
		const clipped =
			!formRing && hole && container
				? clipToConvexInset(
						container,
						container.length,
						xBorder,
						yBorder,
						areas[parent]!,
						inner,
					)
				: null;
		const outerStart = outerCommands.length;
		const innerStart = innerCommands.length;
		for (const command of pointsToPath(outer, true))
			outerCommands.push(command);
		for (const command of pointsToPath(clipped ?? inner, true))
			innerCommands.push(command);

		if (outerBoxes) {
			const a = borderBox(outerCommands, outerStart);
			const b = borderBox(innerCommands, innerStart);
			if (mode === "ring") {
				// Test distinct rings. Each ring's own inner border is a hole.
				if (a) outerBoxes.push(b ? encloseBorders(a, b) : a);
				else if (b) outerBoxes.push(b);
			} else {
				if (a) outerBoxes.push(a);
				if (b) innerBoxes?.push(b);
			}
		}
	}

	// Projecting joins can extend beyond the nominal border widths.
	const outerBounds = outerCommands.length
		? computeControlBox({ commands: outerCommands, bounds: null })
		: null;
	const innerBounds = innerCommands.length
		? computeControlBox({ commands: innerCommands, bounds: null })
		: null;

	// The source fill rule already determined which contours were holes.
	const flags = path.flags && path.flags & ~OutlineFlags.EvenOddFill;
	return {
		outer: {
			commands: outerCommands,
			bounds: outerBounds,
			flags:
				outerBoxes && strokeBoxesOverlap(outerBoxes)
					? (flags ?? 0) | STROKE_LOCAL_OVERLAP
					: flags,
		},
		inner: {
			commands: innerCommands,
			bounds: innerBounds,
			flags:
				innerBoxes && strokeBoxesOverlap(innerBoxes)
					? (flags ?? 0) | STROKE_LOCAL_OVERLAP
					: flags,
		},
	};
}

/**
 * Create a combined stroke path (both inner and outer as single path)
 * This creates a ring/donut shape that can be filled
 * @param path Input path to stroke
 * @param options Stroke options including xBorder and yBorder
 * @returns Single path containing both outer and inner borders as a fillable ring
 */
export function strokeAsymmetricCombined(
	path: GlyphPath,
	options: AsymmetricStrokeOptions,
): GlyphPath {
	const { outer, inner } = offsetContours(path, options, "ring");

	const commands: PathCommand[] = [...outer.commands, ...inner.commands];

	// A hole's inner miter can project beyond the outside of the glyph.
	const bounds = outer.bounds ?? inner.bounds;
	if (bounds && inner.bounds) {
		bounds.xMin = Math.min(bounds.xMin, inner.bounds.xMin);
		bounds.yMin = Math.min(bounds.yMin, inner.bounds.yMin);
		bounds.xMax = Math.max(bounds.xMax, inner.bounds.xMax);
		bounds.yMax = Math.max(bounds.yMax, inner.bounds.yMax);
	}

	return { commands, bounds, flags: outer.flags };
}

/**
 * Stroke with uniform border (convenience function)
 * @param path Input path to stroke
 * @param border Border width in font units (applied to both X and Y)
 * @param options Additional stroke options (precision, line join, miter limit)
 * @returns Two paths: outer and inner borders
 */
export function strokeUniform(
	path: GlyphPath,
	border: number,
	options?: Omit<AsymmetricStrokeOptions, "xBorder" | "yBorder">,
): { outer: GlyphPath; inner: GlyphPath } {
	return strokeAsymmetric(path, {
		xBorder: border,
		yBorder: border,
		...options,
	});
}
