/**
 * Path Stroker
 *
 * Converts a path outline into a stroked outline that can be filled.
 * Based on FreeType's ftstroke.c algorithm.
 *
 * The stroker generates two borders (inside and outside) by offsetting
 * the original path by half the stroke width in both directions.
 */

import {
	type ControlBox,
	computeTightBounds,
	pathControlBox,
} from "../render/outline-transform.ts";
import {
	type GlyphPath,
	type PathCommand,
	STROKE_LOCAL_OVERLAP,
	STROKE_OVERLAP,
} from "../render/path.ts";
import {
	isPointCurve,
	pointsToPath,
	strokeClosedContour,
} from "./asymmetric-stroke.ts";
import {
	evaluateCubic,
	evaluateQuadratic,
	getCubicExtrema,
	getQuadraticExtrema,
} from "./bbox.ts";
import { lineCross } from "./sdf.ts";
import {
	type StrokeBox,
	strokeBoxesOverlap,
	sweepAlongX,
} from "./stroke-coverage.ts";

/** Line cap styles */
export type LineCap = "butt" | "round" | "square";

/** Line join styles */
export type LineJoin = "miter" | "round" | "bevel";

/** Stroker options */
export interface StrokerOptions {
	/** Stroke width in font units */
	width: number;
	/** Line cap style (default: "butt") */
	lineCap?: LineCap;
	/** Line join style (default: "miter") */
	lineJoin?: LineJoin;
	/** Miter limit for miter joins (default: 4) */
	miterLimit?: number;
}

interface Point {
	x: number;
	y: number;
	/** A sample inside a curve, not a join between path commands. */
	curveSample?: boolean;
}

interface Vector {
	x: number;
	y: number;
}

interface Direction extends Vector {
	length: number;
}

/**
 * Normalize a vector to unit length
 */
function normalize(v: Vector): Direction {
	const length = Math.sqrt(v.x * v.x + v.y * v.y);
	if (length === 0) return { x: 0, y: 0, length };
	return { x: v.x / length, y: v.y / length, length };
}

/**
 * Get perpendicular vector (rotate 90 degrees counter-clockwise)
 */
function perp(v: Vector): Vector {
	return { x: -v.y, y: v.x };
}

function fitsMiterLimit(denominator: number, limit: number): boolean {
	return denominator > 1e-10 && 2 <= limit * limit * denominator;
}

/**
 * Compute angle between two vectors (in radians)
 */
function angleBetween(v1: Vector, v2: Vector): number {
	const dot = v1.x * v2.x + v1.y * v2.y;
	const cross = v1.x * v2.y - v1.y * v2.x;
	return Math.atan2(cross, dot);
}

/**
 * Add round cap at a point
 */
function addRoundCap(
	commands: PathCommand[],
	center: Point,
	direction: Vector,
	radius: number,
): void {
	// A quadratic arc uses the intersection of the endpoint tangents.
	// Four 45-degree arcs keep the cap round and smooth at its tip.
	const dx = direction.x * radius;
	const dy = direction.y * radius;
	const arc = (cx: number, cy: number, x: number, y: number) => {
		commands.push({
			type: "Q",
			x1: center.x + dx * cx - dy * cy,
			y1: center.y + dy * cx + dx * cy,
			x: center.x + dx * x - dy * y,
			y: center.y + dy * x + dx * y,
		});
	};
	const k = Math.SQRT2 - 1; // tan(pi/8)
	const d = Math.SQRT1_2;
	arc(k, 1, d, d);
	arc(1, k, 1, 0);
	arc(1, -k, d, -d);
	arc(k, -1, 0, -1);
}

/**
 * Add square cap at a point
 */
function addSquareCap(
	commands: PathCommand[],
	center: Point,
	direction: Vector,
	radius: number,
): void {
	const perpDir = perp(direction);

	// Extend by half width in the direction
	const extended: Point = {
		x: center.x + direction.x * radius,
		y: center.y + direction.y * radius,
	};

	// Corner points
	const corner1: Point = {
		x: extended.x + perpDir.x * radius,
		y: extended.y + perpDir.y * radius,
	};
	const corner2: Point = {
		x: extended.x - perpDir.x * radius,
		y: extended.y - perpDir.y * radius,
	};

	commands.push({ type: "L", x: corner1.x, y: corner1.y });
	commands.push({ type: "L", x: corner2.x, y: corner2.y });
}

/**
 * Add a line join between two segments
 */
function addJoin(
	path: GlyphPath,
	point: Point,
	prevDir: Direction,
	nextDir: Direction,
	radius: number,
	lineJoin: LineJoin,
	miterLimit: number,
	backward = false,
): void {
	const { commands } = path;
	const angle = angleBetween(prevDir, nextDir);
	const isConvex = angle < 0;
	const reversal = Math.PI - Math.abs(angle) < 1e-10;

	// Both passes reach the same edge at a reversal. Draw the round tip
	// once, including a turnaround within a single flattened curve.
	if (reversal && !backward && (lineJoin === "round" || point.curveSample)) {
		// A partial retrace sweeps the same strip in both directions.
		if (radius > 0) path.flags = (path.flags ?? 0) | STROKE_LOCAL_OVERLAP;
		addRoundCap(commands, point, prevDir, radius);
		return;
	}

	if (angle === 0) return;

	const prevPerp = perp(prevDir);
	const nextPerp = perp(nextDir);
	const denominator = 1 + prevDir.x * nextDir.x + prevDir.y * nextDir.y;
	const nextOffset: Point = {
		x: point.x + nextPerp.x * radius,
		y: point.y + nextPerp.y * radius,
	};

	if (!isConvex || reversal) {
		const reach = radius * Math.sin(angle);
		const sideLimit = Math.min(prevDir.length, nextDir.length) * denominator;
		if (!reversal && denominator > 0 && 2 * reach <= sideLimit) {
			// Keep half of each side available for the next corner. A
			// short intersection avoids duplicate winding at this corner.
			commands.push({
				type: "L",
				x: point.x + ((prevPerp.x + nextPerp.x) * radius) / denominator,
				y: point.y + ((prevPerp.y + nextPerp.y) * radius) / denominator,
			});
		} else {
			// Preserve the segment ends. The bevel through the center can
			// leave overlapping strips, even when the inner intersection
			// falls beyond a side or the path reverses exactly.
			commands.push({ type: "L", x: point.x, y: point.y });
			if (radius > 0) {
				path.flags = (path.flags ?? 0) | STROKE_LOCAL_OVERLAP;
			}
		}
		commands.push({ type: "L", x: nextOffset.x, y: nextOffset.y });
		return;
	}

	// Outer join
	switch (lineJoin) {
		case "round": {
			// Place each quadratic control at the intersection of the endpoint tangents.
			const numSegments = Math.ceil(Math.abs(angle) / (Math.PI / 4));
			const start = Math.atan2(prevPerp.y, prevPerp.x);
			const step = angle / numSegments;
			const controlRadius = radius / Math.cos(step / 2);
			for (let i = 1; i <= numSegments; i++) {
				const middle = start + step * (i - 0.5);
				const end = start + step * i;
				commands.push({
					type: "Q",
					x1: point.x + Math.cos(middle) * controlRadius,
					y1: point.y + Math.sin(middle) * controlRadius,
					x:
						i === numSegments ? nextOffset.x : point.x + Math.cos(end) * radius,
					y:
						i === numSegments ? nextOffset.y : point.y + Math.sin(end) * radius,
				});
			}
			break;
		}
		case "miter": {
			// Check miter limit
			if (fitsMiterLimit(denominator, miterLimit)) {
				const miterPoint: Point = {
					x: point.x + ((prevPerp.x + nextPerp.x) * radius) / denominator,
					y: point.y + ((prevPerp.y + nextPerp.y) * radius) / denominator,
				};
				commands.push({ type: "L", x: miterPoint.x, y: miterPoint.y });
				commands.push({ type: "L", x: nextOffset.x, y: nextOffset.y });
			} else {
				// Fall back to bevel
				commands.push({ type: "L", x: nextOffset.x, y: nextOffset.y });
			}
			break;
		}
		default:
			commands.push({ type: "L", x: nextOffset.x, y: nextOffset.y });
			break;
	}
}

function isStraightVertex(a: Point, b: Point, c: Point): boolean {
	if (b.curveSample) return false;
	if (a.x === c.x) {
		return a.x === b.x && Math.min(a.y, c.y) < b.y && b.y < Math.max(a.y, c.y);
	}
	return (
		Math.min(a.x, c.x) < b.x &&
		b.x < Math.max(a.x, c.x) &&
		(a.y === c.y ? b.y === a.y : lineCross(b.x, b.y, a, c) === 0)
	);
}

function removeStraightVertices(points: Point[], closed: boolean): void {
	// A subdivision of a straight edge must not shorten the side used
	// to choose the join. Keep reversals and samples inside curves.
	let end = 0;
	for (const point of points) {
		while (
			end >= 2 &&
			isStraightVertex(points[end - 2]!, points[end - 1]!, point)
		)
			end--;
		points[end++] = point;
	}
	points.length = end;
	if (!closed) return;

	// The first and last vertices meet across the closing seam.
	if (
		end > 2 &&
		isStraightVertex(points[end - 2]!, points[end - 1]!, points[0]!)
	)
		points.pop();
	if (
		points.length > 2 &&
		isStraightVertex(points[points.length - 1]!, points[0]!, points[1]!)
	)
		points.shift();
}

function collapseRoundRetrace(points: Point[]): void {
	const start = points[0]!;
	const next = points[1]!;
	const axis =
		Math.abs(next.x - start.x) >= Math.abs(next.y - start.y) ? "x" : "y";
	const forward = start[axis] < next[axis];
	let first = forward ? start : next;
	let last = forward ? next : start;
	for (let i = 2; i < points.length; i++) {
		const point = points[i]!;
		if (lineCross(point.x, point.y, start, next) !== 0) return;
		if (point[axis] < first[axis]) first = point;
		if (point[axis] > last[axis]) last = point;
	}
	// A circular pen sweeps the same capsule each time it crosses the
	// same interval. Use one border so overlapped edge coverage stays single.
	points[0] = forward ? first : last;
	points[1] = forward ? last : first;
	points.length = 2;
}

function hasOverlaidSides(
	points: Point[],
	closed: boolean,
	width: number,
): boolean {
	if (points.length < 3 || width <= 0) return false;
	const start = closed ? 0 : 1;
	const end = closed ? points.length : points.length - 1;
	const first = points[start]!;
	const before = points[start === 0 ? points.length - 1 : 0]!;
	let ax = first.x - before.x;
	let ay = first.y - before.y;
	let incomingLength = Math.hypot(ax, ay);
	for (let i = start; i < end; i++) {
		const b = points[i]!;
		const c = points[i + 1] ?? points[0]!;
		const bx = c.x - b.x;
		const by = c.y - b.y;
		const outgoingLength = Math.hypot(bx, by);
		const incomingX = ax / incomingLength;
		const incomingY = ay / incomingLength;
		const outgoingX = bx / outgoingLength;
		const outgoingY = by / outgoingLength;
		const dot = incomingX * outgoingX + incomingY * outgoingY;
		const cross = Math.abs(incomingX * outgoingY - incomingY * outgoingX);
		const shorter = Math.min(incomingLength, outgoingLength);
		const longer = Math.max(incomingLength, outgoingLength);
		// The inner intersection falls past both edges, and the return
		// runs along the outgoing strip for at least one pen width.
		if (
			-dot * shorter >= width &&
			width * cross > 2 * longer * Math.max(0, 1 + dot)
		)
			return true;
		ax = bx;
		ay = by;
		incomingLength = outgoingLength;
	}
	return false;
}

/** Stroke a closed contour and report whether distant sides can overlap. */
function strokeContour(
	path: GlyphPath,
	points: Point[],
	options: Required<StrokerOptions>,
): boolean {
	if (
		points.length < 3 &&
		(options.lineJoin === "round" || !points[1]?.curveSample)
	) {
		// A closed line doubles back at each end. Both turns use the join.
		// A round join already covers a curve's smooth turnaround here.
		strokeSegments(path, points, {
			...options,
			lineCap: options.lineJoin === "round" ? "round" : "butt",
		});
		return false;
	}
	const radius = options.width / 2;
	let turnsLeft = false;
	let turnsRight = false;
	let shortJoin = false;
	let turns = 0;
	for (let i = 0; i < points.length; i++) {
		const prev = points[(i + points.length - 1) % points.length]!;
		const p = points[i]!;
		const next = points[(i + 1) % points.length]!;
		const ax = p.x - prev.x;
		const ay = p.y - prev.y;
		const bx = next.x - p.x;
		const by = next.y - p.y;
		const dot = ax * bx + ay * by;
		const cross = ax * by - ay * bx;
		if (dot < 0 && Math.abs(cross) < -dot * 1e-10) {
			strokeSegments(path, [...points, points[0]!], options, true);
			return true;
		}
		turnsLeft ||= cross > 0;
		turnsRight ||= cross < 0;
		if (cross > 0 && ay < 0 && by >= 0) turns++;
		if (cross < 0 && ay >= 0 && by < 0) turns--;
		if (!shortJoin && cross !== 0) {
			const incoming = Math.hypot(ax, ay);
			const outgoing = Math.hypot(bx, by);
			shortJoin =
				radius * Math.abs(cross) >
				Math.min(incoming, outgoing) * (incoming * outgoing + dot);
		}
		// The inner offset intersection runs past a side of a concave
		// contour. Keep the segment ends instead of connecting that tip.
		if (shortJoin && turnsLeft && turnsRight) {
			strokeSegments(path, [...points, points[0]!], options, true);
			return true;
		}
	}
	// A loop that turns more than once needs separate segment borders.
	if (Math.abs(turns) > 1) {
		strokeSegments(path, [...points, points[0]!], options, true);
		return true;
	}
	const { outer, inner } = strokeClosedContour(
		points,
		radius,
		radius,
		options.lineJoin,
		options.miterLimit,
		true, // Traverse the left border first, as strokeSegments does.
	);
	// Opposite winding cancels the interior with the nonzero fill rule.
	for (const command of pointsToPath(outer, true)) path.commands.push(command);
	for (const command of pointsToPath(inner.reverse(), true))
		path.commands.push(command);
	// Only a simple convex contour clips its inset. Concave and crossing
	// contours can retain overlapping borders from non-adjacent sides.
	return (turnsLeft && turnsRight) || Math.abs(turns) !== 1;
}

/**
 * Stroke a sequence of segments, closing each border or capping the ends.
 */
function strokeSegments(
	path: GlyphPath,
	points: Point[],
	options: Required<StrokerOptions>,
	closeBorders = false,
): void {
	if (points.length < 2) return;

	const { width, lineCap, lineJoin, miterLimit } = options;
	const radius = width / 2;

	const { commands } = path;
	const n = points.length;

	// Compute directions for each segment
	const directions: Direction[] = [];
	for (let i = 0; i < n - 1; i++) {
		const p1 = points[i];
		const p2 = points[i + 1];
		if (!p1 || !p2) continue;
		directions.push(normalize({ x: p2.x - p1.x, y: p2.y - p1.y }));
	}

	const firstPoint = points[0];
	const lastPoint = points[n - 1];
	const firstDir = directions[0];
	const lastDir = directions[directions.length - 1];
	if (!firstPoint || !lastPoint || !firstDir || !lastDir) return;

	const firstPerp = perp(firstDir);

	// Start at the right side of the first point
	commands.push({
		type: "M",
		x: firstPoint.x + firstPerp.x * radius,
		y: firstPoint.y + firstPerp.y * radius,
	});

	// Forward pass (right side)
	for (let i = 0; i < n - 1; i++) {
		const p2 = points[i + 1];
		const dir = directions[i];
		const nextDir = directions[i + 1] ?? (closeBorders ? firstDir : undefined);
		if (!p2 || !dir) continue;

		const perpDir = perp(dir);
		commands.push({
			type: "L",
			x: p2.x + perpDir.x * radius,
			y: p2.y + perpDir.y * radius,
		});

		if (nextDir) {
			addJoin(path, p2, dir, nextDir, radius, lineJoin, miterLimit);
		}
	}

	if (closeBorders) commands.push({ type: "Z" });
	switch (closeBorders ? "butt" : lineCap) {
		case "round":
			addRoundCap(commands, lastPoint, lastDir, radius);
			break;
		case "square":
			addSquareCap(commands, lastPoint, lastDir, radius);
			break;
		default: {
			const lastPerp = perp(lastDir);
			commands.push({
				type: closeBorders ? "M" : "L",
				x: lastPoint.x - lastPerp.x * radius,
				y: lastPoint.y - lastPerp.y * radius,
			});
			break;
		}
	}

	// Backward pass (left side)
	for (let i = n - 2; i >= 0; i--) {
		const p1 = points[i];
		const dir = directions[i];
		const prevDir = directions[i - 1] ?? (closeBorders ? lastDir : undefined);
		if (!p1 || !dir) continue;

		const perpDir = perp(dir);
		commands.push({
			type: "L",
			x: p1.x - perpDir.x * radius,
			y: p1.y - perpDir.y * radius,
		});

		if (prevDir) {
			addJoin(
				path,
				p1,
				{ x: -dir.x, y: -dir.y, length: dir.length },
				{ x: -prevDir.x, y: -prevDir.y, length: prevDir.length },
				radius,
				lineJoin,
				miterLimit,
				true,
			);
		}
	}

	// Start cap
	const negFirstDir: Vector = { x: -firstDir.x, y: -firstDir.y };
	switch (closeBorders ? "butt" : lineCap) {
		case "round":
			addRoundCap(commands, firstPoint, negFirstDir, radius);
			break;
		case "square":
			addSquareCap(commands, firstPoint, negFirstDir, radius);
			break;
		default:
			// Already at the right position, close the path
			break;
	}

	commands.push({ type: "Z" });
}

function curveTurnarounds(
	start: Point,
	curve: Extract<PathCommand, { type: "Q" | "C" }>,
): Point[] | undefined {
	const x1 = curve.x1 - start.x;
	const y1 = curve.y1 - start.y;
	const x2 = curve.type === "C" ? curve.x2 - start.x : x1;
	const y2 = curve.type === "C" ? curve.y2 - start.y : y1;
	const x = curve.x - start.x;
	const y = curve.y - start.y;
	// Use the chord as the direction, or a control if the curve returns
	// to its start. Only collinear curves can be replaced by segments.
	let dx = x;
	let dy = y;
	if (!dx && !dy) {
		const hasFirstControl = x1 !== 0 || y1 !== 0;
		dx = hasFirstControl ? x1 : x2;
		dy = hasFirstControl ? y1 : y2;
	}
	if (x1 * dy !== y1 * dx || x2 * dy !== y2 * dx) return;

	const useX = Math.abs(dx) >= Math.abs(dy);
	const b = useX ? x1 : y1;
	const c = useX ? x2 : y2;
	const end = useX ? x : y;
	const roots =
		curve.type === "Q"
			? getQuadraticExtrema(0, b, end)
			: getCubicExtrema(0, b, c, end);
	if (roots.length === 0) return;
	return roots
		.sort((a, b) => a - b)
		.map((t) => {
			const offset =
				curve.type === "Q"
					? evaluateQuadratic(0, b, end, t)
					: evaluateCubic(0, b, c, end, t);
			return {
				x: start.x + (useX ? offset : offset * (dx / dy)),
				y: start.y + (useX ? offset * (dy / dx) : offset),
			};
		});
}

/**
 * Extract points from path commands
 * Returns an array of contours, each contour is an array of points
 */
function extractContours(
	path: GlyphPath,
): { points: Point[]; closed: boolean }[] {
	const contours: { points: Point[]; closed: boolean }[] = [];
	let currentContour: Point[] = [];
	const sample = (x: number, y: number, curveSample: boolean) => {
		// Equal samples on either side of a curve extremum have no direction.
		const prev = currentContour[currentContour.length - 1]!;
		if (prev.x !== x || prev.y !== y)
			currentContour.push({ x, y, curveSample });
		else if (!curveSample) prev.curveSample = false;
	};

	for (let i = 0; i < path.commands.length; i++) {
		const cmd = path.commands[i]!;
		switch (cmd.type) {
			case "M":
				if (currentContour.length > 1) {
					contours.push({ points: currentContour, closed: false });
				}
				currentContour = [{ x: cmd.x, y: cmd.y }];
				break;
			case "L": {
				const last = currentContour[currentContour.length - 1];
				// A zero-length segment has no direction for the join.
				if (!last || last.x !== cmd.x || last.y !== cmd.y) {
					currentContour.push({ x: cmd.x, y: cmd.y });
				}
				break;
			}
			case "Q":
			case "C": {
				const last = currentContour[currentContour.length - 1];
				if (!last || isPointCurve(last, cmd)) break;
				const turnarounds = curveTurnarounds(last, cmd);
				if (turnarounds) {
					for (const point of turnarounds) sample(point.x, point.y, true);
					sample(cmd.x, cmd.y, false);
				} else if (cmd.type === "Q") {
					const steps = 8;
					for (let j = 1; j <= steps; j++) {
						const t = j / steps;
						const ti = 1 - t;
						const x = ti * ti * last.x + 2 * ti * t * cmd.x1 + t * t * cmd.x;
						const y = ti * ti * last.y + 2 * ti * t * cmd.y1 + t * t * cmd.y;
						sample(x, y, j < steps);
					}
				} else {
					const steps = 12;
					for (let j = 1; j <= steps; j++) {
						const t = j / steps;
						const ti = 1 - t;
						const x =
							ti * ti * ti * last.x +
							3 * ti * ti * t * cmd.x1 +
							3 * ti * t * t * cmd.x2 +
							t * t * t * cmd.x;
						const y =
							ti * ti * ti * last.y +
							3 * ti * ti * t * cmd.y1 +
							3 * ti * t * t * cmd.y2 +
							t * t * t * cmd.y;
						sample(x, y, j < steps);
					}
				}
				break;
			}
			case "Z":
				if (currentContour.length > 1) {
					// Drop an explicit closing point equal to the start: it
					// produces a zero-length edge whose direction normalizes
					// to {0,0} and leaves an unoffset seam notch when stroked.
					const first = currentContour[0];
					const last = currentContour[currentContour.length - 1];
					if (
						currentContour.length > 1 &&
						first &&
						last &&
						last.x === first.x &&
						last.y === first.y
					) {
						currentContour.pop();
					}
					contours.push({ points: currentContour, closed: true });
					currentContour = [first];
				}
				break;
		}
	}

	if (currentContour.length > 1) {
		contours.push({ points: currentContour, closed: false });
	}

	return contours;
}

interface StrokeSegment extends ControlBox {
	p: Point;
	q: Point;
	index: number;
	startMiter: number;
	endMiter: number;
}

function miterReach(
	incoming: Direction,
	outgoing: Direction,
	radius: number,
	limit: number,
): number {
	const denominator = 1 + incoming.x * outgoing.x + incoming.y * outgoing.y;
	if (!fitsMiterLimit(denominator, limit)) return 0;
	const cross = incoming.x * outgoing.y - incoming.y * outgoing.x;
	return (-radius * cross) / denominator;
}

function projectsIntoStrip(
	a: StrokeSegment,
	b: StrokeSegment,
	direction: Direction,
	longitudinalPadding: number,
	lateralPadding: number,
	radius: number,
): boolean {
	const px = b.p.x - a.p.x;
	const py = b.p.y - a.p.y;
	const qx = b.q.x - a.p.x;
	const qy = b.q.y - a.p.y;
	const pAlong = px * direction.x + py * direction.y;
	const qAlong = qx * direction.x + qy * direction.y;
	const pAcross = py * direction.x - px * direction.y;
	const qAcross = qy * direction.x - qx * direction.y;
	return (
		Math.min(pAlong, qAlong) - longitudinalPadding < direction.length &&
		Math.max(pAlong, qAlong) + longitudinalPadding > 0 &&
		Math.min(pAcross, qAcross) - lateralPadding < radius &&
		Math.max(pAcross, qAcross) + lateralPadding > -radius
	);
}

function hasOverlappingStrips(
	a: StrokeSegment,
	b: StrokeSegment,
	radius: number,
): boolean {
	// Project both rectangles along and across each segment. Their
	// ink can meet even if the centerlines never cross.
	const first = normalize({ x: a.q.x - a.p.x, y: a.q.y - a.p.y });
	const second = normalize({ x: b.q.x - b.p.x, y: b.q.y - b.p.y });
	const dot = first.x * second.x + first.y * second.y;
	const lateralPadding = Math.abs(dot) * radius;
	const longitudinalPadding =
		Math.abs(first.x * second.y - first.y * second.x) * radius;
	return (
		projectsIntoStrip(
			a,
			b,
			first,
			longitudinalPadding,
			lateralPadding,
			radius,
		) &&
		projectsIntoStrip(b, a, second, longitudinalPadding, lateralPadding, radius)
	);
}

// Bound each miter only on its outer side. The four corners enclose
// the strip and both miter wedges, without extending its inner side.
function miterStripCorners(segment: StrokeSegment, radius: number): Point[] {
	const { p, q, startMiter, endMiter } = segment;
	const direction = normalize({ x: q.x - p.x, y: q.y - p.y });
	const dx = -direction.y * radius;
	const dy = direction.x * radius;
	const corner = (point: Point, reach: number, side: number): Point => ({
		x: point.x + direction.x * reach + dx * side,
		y: point.y + direction.y * reach + dy * side,
	});
	return [
		corner(p, -Math.max(startMiter, 0), 1),
		corner(q, Math.max(endMiter, 0), 1),
		corner(q, -Math.min(endMiter, 0), -1),
		corner(p, Math.min(startMiter, 0), -1),
	];
}

function separatesStrips(a: Point[], b: Point[]): boolean {
	for (let i = 0; i < a.length; i++) {
		const p = a[i]!;
		const q = a[(i + 1) % a.length]!;
		// Touching a border leaves no shared area.
		if (b.every(({ x, y }) => lineCross(x, y, p, q) >= 0)) return true;
	}
	return false;
}

function hasOverlappingSegments(
	points: Point[],
	closed: boolean,
	{ width, lineCap, lineJoin, miterLimit }: Required<StrokerOptions>,
): boolean {
	// Non-adjacent sides require at least three open segments.
	if (points.length < 4) return false;
	const radius = width / 2;
	const capReach = !closed && lineCap !== "butt" ? radius : 0;
	const miter = lineJoin === "miter";
	const first = closed ? 0 : 1;
	const last = points.length - 1;
	const directionAt = (i: number) => {
		const p = points[i === 0 ? last : i - 1]!;
		const q = points[i]!;
		return normalize({ x: q.x - p.x, y: q.y - p.y });
	};
	let direction = miter ? directionAt(first) : undefined;
	let startMiter =
		closed && direction
			? miterReach(directionAt(last), direction, radius, miterLimit)
			: 0;
	const segments: StrokeSegment[] = [];
	let p = points[closed ? last : 0]!;
	for (let i = first; i <= last; i++) {
		const q = points[i]!;
		const next =
			miter && (closed || i < last)
				? directionAt(i === last ? 0 : i + 1)
				: undefined;
		const endMiter =
			direction && next ? miterReach(direction, next, radius, miterLimit) : 0;
		const startReach = Math.abs(startMiter) || (i === first ? capReach : 0);
		const endReach = Math.abs(endMiter) || (i === last ? capReach : 0);
		let start = p;
		let end = q;
		// Each half of a miter fits in an extended segment strip. The
		// same extension includes square caps and bounds round caps.
		if (startReach || endReach) {
			const u = direction ?? directionAt(i);
			if (startReach)
				start = { x: p.x - u.x * startReach, y: p.y - u.y * startReach };
			if (endReach) end = { x: q.x + u.x * endReach, y: q.y + u.y * endReach };
		}
		segments.push({
			xMin: Math.min(start.x, end.x),
			xMax: Math.max(start.x, end.x),
			yMin: Math.min(start.y, end.y),
			yMax: Math.max(start.y, end.y),
			p: startMiter ? p : start,
			q: endMiter ? q : end,
			index: i,
			startMiter,
			endMiter,
		});
		p = q;
		startMiter = endMiter;
		direction = next;
	}
	const sweepX = sweepAlongX(segments);
	const min = sweepX ? "xMin" : "yMin";
	const max = sweepX ? "xMax" : "yMax";
	const otherMin = sweepX ? "yMin" : "xMin";
	const otherMax = sweepX ? "yMax" : "xMax";
	segments.sort((a, b) => a[min] - b[min]);
	for (let i = 0; i < segments.length; i++) {
		const a = segments[i]!;
		for (let j = i + 1; j < segments.length; j++) {
			const b = segments[j]!;
			if (b[min] > a[max] + width) break;
			if (
				a[otherMin] > b[otherMax] + width ||
				b[otherMin] > a[otherMax] + width
			)
				continue;
			// The stroker checks adjacent segments when it makes their join.
			const distance = Math.abs(a.index - b.index);
			if (distance === 1 || (closed && distance === last)) continue;
			if (
				b[min] <= a[max] &&
				a[otherMin] <= b[otherMax] &&
				b[otherMin] <= a[otherMax]
			) {
				const a0 = Math.sign(lineCross(a.p.x, a.p.y, b.p, b.q));
				const a1 = Math.sign(lineCross(a.q.x, a.q.y, b.p, b.q));
				const b0 = Math.sign(lineCross(b.p.x, b.p.y, a.p, a.q));
				const b1 = Math.sign(lineCross(b.q.x, b.q.y, a.p, a.q));
				if (a0 * a1 < 0 && b0 * b1 < 0) return true;
			}
			if (hasOverlappingStrips(a, b, radius)) return true;
			if (a.startMiter || a.endMiter || b.startMiter || b.endMiter) {
				const first = miterStripCorners(a, radius);
				const second = miterStripCorners(b, radius);
				if (!separatesStrips(first, second) && !separatesStrips(second, first))
					return true;
			}
		}
	}
	return false;
}

/**
 * Stroke a glyph path, producing a new path that represents the stroked outline
 * The stroker flattens source curves before offsetting and can add curves at round joins and caps.
 * @param path Input glyph path to stroke
 * @param options Stroke parameters (width, cap style, join style, miter limit)
 * @returns New path representing the stroked outline that can be filled
 */
export function strokePath(
	path: GlyphPath,
	options: StrokerOptions,
): GlyphPath {
	const opts: Required<StrokerOptions> = {
		width: options.width,
		lineCap: options.lineCap ?? "butt",
		lineJoin: options.lineJoin ?? "miter",
		miterLimit: options.miterLimit ?? 4,
	};

	const contours = extractContours(path);
	const commands: PathCommand[] = [];
	const result: GlyphPath = { commands, bounds: path.bounds };
	const boxes: StrokeBox[] | null =
		contours.length > 1 && opts.width > 0 ? [] : null;

	for (let i = 0; i < contours.length; i++) {
		const contour = contours[i]!;
		if (contour.points.length < 2) continue;
		removeStraightVertices(contour.points, contour.closed);
		if (
			!contour.closed &&
			contour.points.length > 2 &&
			opts.lineCap === "round" &&
			opts.lineJoin === "round"
		) {
			collapseRoundRetrace(contour.points);
		}
		if (
			((result.flags ?? 0) & STROKE_OVERLAP) === 0 &&
			hasOverlaidSides(contour.points, contour.closed, opts.width)
		) {
			result.flags = (result.flags ?? 0) | STROKE_OVERLAP;
		}

		const start = commands.length;
		let checkOverlap = true;
		if (contour.closed) {
			checkOverlap = strokeContour(result, contour.points, opts);
		} else {
			strokeSegments(result, contour.points, opts);
		}
		if (
			checkOverlap &&
			!result.flags &&
			opts.width > 0 &&
			hasOverlappingSegments(contour.points, contour.closed, opts)
		) {
			result.flags = STROKE_LOCAL_OVERLAP;
		}
		if (boxes && !result.flags && start < commands.length) {
			// Use each generated stroke so its caps and miter tips are included.
			boxes.push({
				...pathControlBox(commands, true, start),
				commands,
				start,
				end: commands.length,
			});
		}
	}
	if (boxes && !result.flags && strokeBoxesOverlap(boxes)) {
		result.flags = STROKE_LOCAL_OVERLAP;
	}

	const bounds = path.bounds;
	if (bounds) {
		const padding = opts.width / 2;
		// Miter tips, square caps, and quadratic arcs can reach past the
		// nominal pen radius. Include the generated outline's extrema.
		const ink = commands.length ? computeTightBounds(result) : { ...bounds };
		ink.xMin = Math.min(bounds.xMin - padding, ink.xMin);
		ink.yMin = Math.min(bounds.yMin - padding, ink.yMin);
		ink.xMax = Math.max(bounds.xMax + padding, ink.xMax);
		ink.yMax = Math.max(bounds.yMax + padding, ink.yMax);
		result.bounds = ink;
	}

	return result;
}
