import type { GlyphPath, PathCommand } from "../render/path.ts";
import { extractEdges, flattenEdge } from "./sdf.ts";
import { FillRule } from "./types.ts";

interface FillEdge {
	x: number;
	y: number;
	endX: number;
	endY: number;
	winding: number;
}

interface Crossing {
	top: number;
	bottom: number;
	x: number;
	winding: number;
}

interface Interval {
	leftTop: number;
	rightTop: number;
	leftBottom: number;
	rightBottom: number;
	height: number;
	start: number;
	end: number;
	winding: number;
}

type Curve = Exclude<ReturnType<typeof extractEdges>[number], { type: "line" }>;
type Coefficients = [number, number, number, number];

interface CurveBox {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

function curveCoefficients(curve: Curve, axis: "x" | "y"): Coefficients {
	const start = curve.p0[axis];
	const first = curve.p1[axis] - start;
	const second = curve.p2[axis] - curve.p1[axis];
	if (curve.type === "quadratic") return [start, 2 * first, second - first, 0];
	const third = curve.p3[axis] - curve.p2[axis];
	return [start, 3 * first, 3 * (second - first), third - 2 * second + first];
}

function reparameterized(
	a: Coefficients,
	b: Coefficients,
	first: number,
	step: number,
	tolerance: number,
): boolean {
	const [s, v, q, c] = a;
	const firstSquared = first * first;
	const stepSquared = step * step;
	return (
		Math.abs(s + first * (v + first * (q + first * c)) - b[0]) <= tolerance &&
		Math.abs(step * (v + 2 * first * q + 3 * firstSquared * c) - b[1]) <=
			tolerance &&
		Math.abs(stepSquared * (q + 3 * first * c) - b[2]) <= tolerance &&
		Math.abs(stepSquared * step * c - b[3]) <= tolerance
	);
}

function curvesRetrace(a: Curve, b: Curve, tolerance: number): boolean {
	let ax = curveCoefficients(a, "x");
	let ay = curveCoefficients(a, "y");
	let bx = curveCoefficients(b, "x");
	let by = curveCoefficients(b, "y");
	const aDegree =
		Math.max(Math.abs(ax[3]), Math.abs(ay[3])) > tolerance ? 3 : 2;
	const bDegree =
		Math.max(Math.abs(bx[3]), Math.abs(by[3])) > tolerance ? 3 : 2;
	if (aDegree !== bDegree) return false;
	const degree = aDegree;
	// Solve on the larger parameter interval. Extrapolating a very short
	// subdivision would amplify errors in its coefficients.
	if (
		Math.max(Math.abs(ax[degree]), Math.abs(ay[degree])) <
		Math.max(Math.abs(bx[degree]), Math.abs(by[degree]))
	) {
		[ax, bx] = [bx, ax];
		[ay, by] = [by, ay];
	}
	const useX = Math.abs(ax[degree]) >= Math.abs(ay[degree]);
	const p = useX ? ax : ay;
	const q = useX ? bx : by;
	// Comparing the top two coefficients of p(first + step * t) gives
	// the scale and start of the second parameter interval.
	if (Math.abs(p[degree]) <= tolerance || Math.abs(q[degree]) <= tolerance)
		return false;
	const ratio = q[degree] / p[degree];
	const step = degree === 3 ? Math.cbrt(ratio) : Math.sqrt(ratio);
	const matches = (step: number): boolean => {
		const first =
			(q[degree - 1]! / step ** (degree - 1) - p[degree - 1]!) /
			(degree * p[degree]);
		const last = first + step;
		// An entire curve of the same type already uses the same
		// subdivision in either direction.
		if (
			a.type === b.type &&
			Math.abs(Math.abs(step) - 1) <= 16 * Number.EPSILON &&
			Math.abs(first - Number(step < 0)) <= 16 * Number.EPSILON
		)
			return false;
		return (
			Math.max(first, last) > 16 * Number.EPSILON &&
			Math.min(first, last) < 1 - 16 * Number.EPSILON &&
			reparameterized(ax, bx, first, step, tolerance) &&
			reparameterized(ay, by, first, step, tolerance)
		);
	};
	return matches(step) || (degree === 2 && matches(-step));
}

function retracedCurveBoxes(
	outline: ReturnType<typeof extractEdges>,
	width: number,
	height: number,
): CurveBox[] {
	const curves: (CurveBox & { curve: Curve })[] = [];
	for (const curve of outline) {
		if (curve.type === "line") continue;
		const { p0, p1, p2 } = curve;
		const p3 = curve.type === "cubic" ? curve.p3 : p2;
		const left = Math.min(p0.x, p1.x, p2.x, p3.x);
		const top = Math.min(p0.y, p1.y, p2.y, p3.y);
		const right = Math.max(p0.x, p1.x, p2.x, p3.x);
		const bottom = Math.max(p0.y, p1.y, p2.y, p3.y);
		if (left < width && top < height && right > 0 && bottom > 0)
			curves.push({ curve, left, top, right, bottom });
	}
	curves.sort((a, b) => a.left - b.left);
	const boxes: CurveBox[] = [];
	for (let i = 0; i < curves.length; i++) {
		const a = curves[i]!;
		for (let j = i + 1; j < curves.length; j++) {
			const b = curves[j]!;
			if (b.left >= a.right) break;
			const top = Math.max(a.top, b.top);
			const bottom = Math.min(a.bottom, b.bottom);
			if (top >= bottom) continue;
			const tolerance =
				64 *
				Number.EPSILON *
				Math.max(
					1,
					Math.abs(a.left),
					Math.abs(a.right),
					Math.abs(a.top),
					Math.abs(a.bottom),
					Math.abs(b.left),
					Math.abs(b.right),
					Math.abs(b.top),
					Math.abs(b.bottom),
				);
			if (!curvesRetrace(a.curve, b.curve, tolerance)) continue;
			// Either tessellation can leave an edge outside the shared box.
			boxes.push({
				left: Math.max(0, Math.floor(a.left)),
				top: Math.max(0, Math.floor(Math.min(a.top, b.top))),
				right: Math.min(width, Math.ceil(Math.max(a.right, b.right))),
				bottom: Math.min(height, Math.ceil(Math.max(a.bottom, b.bottom))),
			});
		}
	}
	return boxes;
}

interface CoverageFrame {
	width: number;
	height: number;
	scaleX: number;
	scaleY: number;
	offsetX: number;
	offsetY: number;
}

// A caller can edit the command array or its points between draws. Cache only
// frames whose command coordinates still match the original values. Keep a
// few placements so repeated letters can reuse checks within one text run.
const MAX_ORDINARY_FRAMES = 8;
const ordinaryFrames = new WeakMap<
	PathCommand[],
	{ commands: PathCommand[]; frames: CoverageFrame[] }
>();

function sameCommands(commands: PathCommand[], saved: PathCommand[]): boolean {
	if (commands.length !== saved.length) return false;
	for (let i = 0; i < commands.length; i++) {
		const a = commands[i]!;
		const b = saved[i]!;
		if (a.type === "Z" && b.type === "Z") continue;
		if (
			a.type === "Z" ||
			b.type === "Z" ||
			a.type !== b.type ||
			a.x !== b.x ||
			a.y !== b.y
		)
			return false;
		if (
			(a.type === "Q" || a.type === "C") &&
			(b.type === "Q" || b.type === "C") &&
			(a.x1 !== b.x1 || a.y1 !== b.y1)
		)
			return false;
		if (a.type === "C" && b.type === "C" && (a.x2 !== b.x2 || a.y2 !== b.y2))
			return false;
	}
	return true;
}

// A triangle or a convex quadrilateral has one winding over its whole area.
// Check the four turns: this also excludes a quadrilateral that crosses itself.
function isSimplePolygon(commands: PathCommand[]): boolean {
	const [a, b, c, d, e] = commands;
	if (
		commands.length > 5 ||
		a?.type !== "M" ||
		b?.type !== "L" ||
		c?.type !== "L"
	)
		return false;
	if (commands.length === 3 || (commands.length === 4 && d?.type === "Z"))
		return true;
	if (d?.type !== "L" || (commands.length === 5 && e?.type !== "Z"))
		return false;
	const abx = b.x - a.x;
	const aby = b.y - a.y;
	const bcx = c.x - b.x;
	const bcy = c.y - b.y;
	const cdx = d.x - c.x;
	const cdy = d.y - c.y;
	const dax = a.x - d.x;
	const day = a.y - d.y;
	const turn = Math.sign(abx * bcy - aby * bcx);
	return (
		turn !== 0 &&
		turn === Math.sign(bcx * cdy - bcy * cdx) &&
		turn === Math.sign(cdx * day - cdy * dax) &&
		turn === Math.sign(dax * aby - day * abx)
	);
}

function edgeOrder(a: FillEdge, b: FillEdge): number {
	return a.y - b.y || a.endY - b.endY || a.x - b.x || a.endX - b.endX;
}

function interpolate(start: number, end: number, t: number): number {
	return t <= 0.5 ? start + (end - start) * t : end + (start - end) * (1 - t);
}

function crossingTolerance(a: Crossing, b: Crossing): number {
	return (
		(Math.abs(a.top) +
			Math.abs(b.top) +
			Math.abs(a.bottom) +
			Math.abs(b.bottom)) *
		(4 * Number.EPSILON)
	);
}

/** Mean width to the left of a moving edge, clipped to one pixel. */
function pixelWidth(top: number, bottom: number, x: number): number {
	const lo = Math.min(top, bottom) - x;
	const hi = Math.max(top, bottom) - x;
	if (hi <= 0) return 0;
	if (lo >= 1) return 1;
	if (lo >= 0 && hi <= 1) return (lo + hi) / 2;
	const start = Math.max(0, lo);
	const end = Math.min(1, hi);
	return (
		((end - start) * (end + start) * 0.5 + Math.max(0, hi - 1)) / (hi - lo)
	);
}

/**
 * Apply the fill rule before integrating signed areas that can cancel or
 * accumulate within a pixel. Ordinary winding stays with the chosen rasterizer.
 */
export function correctFillCoverage(
	path: GlyphPath,
	width: number,
	height: number,
	scaleX: number,
	scaleY: number,
	offsetX: number,
	offsetY: number,
	fillRule: FillRule,
	writePixel: (x: number, y: number, coverage: number) => void,
): void {
	const { commands } = path;
	if (
		width <= 0 ||
		height <= 0 ||
		commands.length === 0 ||
		(commands.length <= 5 && isSimplePolygon(commands))
	)
		return;
	const cached = ordinaryFrames.get(commands);
	const same = cached && sameCommands(commands, cached.commands);
	if (
		same &&
		cached.frames.some(
			(frame) =>
				frame.width === width &&
				frame.height === height &&
				frame.scaleX === scaleX &&
				frame.scaleY === scaleY &&
				frame.offsetX === offsetX &&
				frame.offsetY === offsetY,
		)
	)
		return;

	const outline = extractEdges(path, scaleX, offsetX, offsetY, false, scaleY);
	// A curve and its retrace can wind to zero while their ordinary
	// tessellations differ. Recompute those pixels even with no net winding.
	const retraces = retracedCurveBoxes(outline, width, height);
	const edges: FillEdge[] = [];
	for (const edge of outline) {
		// Use finer curve segments for the coverage calculation than for distance fields.
		const points = flattenEdge(edge, 0.5);
		for (let i = 1; i < points.length; i++) {
			const a = points[i - 1]!;
			const b = points[i]!;
			const start = a.y < b.y ? a : b;
			const end = start === a ? b : a;
			if (start.y === end.y || start.y >= height || end.y <= 0) continue;
			if (
				!Number.isFinite(end.x - start.x) ||
				!Number.isFinite(end.y - start.y)
			)
				return;
			edges.push({
				x: start.x,
				y: start.y,
				endX: end.x,
				endY: end.y,
				winding: start === a ? 1 : -1,
			});
		}
	}
	edges.sort(edgeOrder);
	// Compact repeated edges before any pair of crossings is compared. This
	// also removes coincident contours that cancel throughout the outline.
	let edgeCount = 0;
	for (const edge of edges) {
		const previous = edges[edgeCount - 1];
		if (previous && edgeOrder(previous, edge) === 0) {
			previous.winding += edge.winding;
		} else {
			edges[edgeCount++] = edge;
		}
	}
	edges.length = edgeCount;
	const active: FillEdge[] = [];
	const crossings: Crossing[] = [];
	const crossingPool: Crossing[] = [];
	const intervals: Interval[] = [];
	const evenOdd = fillRule === FillRule.EvenOdd;
	let next = 0;
	let corrected = false;
	let firstRow = Math.max(0, Math.floor(edges[0]?.y ?? height));
	for (const box of retraces) firstRow = Math.min(firstRow, box.top);
	for (let y = firstRow; y < height; y++) {
		let intervalCount = 0;
		let positiveStart = width;
		let positiveEnd = 0;
		let negativeStart = width;
		let negativeEnd = 0;
		let multipleStart = width;
		let multipleEnd = 0;
		for (let top = y; top < y + 1; ) {
			while (next < edges.length && edges[next]!.y <= top) {
				const edge = edges[next++]!;
				if (edge.winding !== 0) active.push(edge);
			}
			let bottom = Math.min(y + 1, edges[next]?.y ?? height);
			let count = 0;
			for (const edge of active) {
				if (edge.endY <= top) continue;
				active[count++] = edge;
				bottom = Math.min(bottom, edge.endY);
			}
			active.length = count;
			crossings.length = count;
			for (let i = 0; i < count; i++) {
				const { x, y, endX, endY, winding } = active[i]!;
				const atTop = interpolate(x, endX, (top - y) / (endY - y));
				const atBottom = interpolate(x, endX, (bottom - y) / (endY - y));
				crossingPool[i] ??= {
					top: 0,
					bottom: 0,
					x: 0,
					winding: 0,
				};
				const crossing = crossingPool[i]!;
				crossing.top = atTop;
				crossing.x = atTop;
				crossing.bottom = atBottom;
				crossing.winding = winding;
				crossings[i] = crossing;
			}
			// Stop at edge vertices and crossings. The crossing order is fixed
			// between events, so the filled intervals sweep out trapezoids.
			for (let t = 0; t < 1 && count > 1; ) {
				crossings.sort((a, b) => {
					const dx = a.x - b.x;
					return Math.abs(dx) > crossingTolerance(a, b)
						? dx
						: a.bottom - b.bottom;
				});
				let end = 1;
				for (let i = 1; i < count; i++) {
					const a = crossings[i - 1]!;
					const b = crossings[i]!;
					const gap = b.x - a.x;
					if (gap <= crossingTolerance(a, b) || a.bottom <= b.bottom) continue;
					const event = t + (1 - t) * (gap / (gap + a.bottom - b.bottom));
					if (event > t) end = Math.min(end, event);
				}

				let winding = 0;
				for (let i = 0; i < count; i++) {
					const left = crossings[i]!;
					const right = crossings[i + 1];
					const leftBottom = interpolate(left.top, left.bottom, end);
					winding += left.winding;
					if (winding !== 0 && right) {
						const rightBottom = interpolate(right.top, right.bottom, end);
						const start = Math.max(0, Math.floor(Math.min(left.x, leftBottom)));
						const finish = Math.min(
							width,
							Math.ceil(Math.max(right.x, rightBottom)),
						);
						const tolerance = crossingTolerance(left, right);
						if (
							start < finish &&
							Math.max(right.x - left.x, rightBottom - leftBottom) > tolerance
						) {
							if (winding > 0) {
								positiveStart = Math.min(positiveStart, start);
								positiveEnd = Math.max(positiveEnd, finish);
							} else {
								negativeStart = Math.min(negativeStart, start);
								negativeEnd = Math.max(negativeEnd, finish);
							}
							if (Math.abs(winding) > 1) {
								multipleStart = Math.min(multipleStart, start);
								multipleEnd = Math.max(multipleEnd, finish);
							}
							intervals[intervalCount] ??= {
								leftTop: 0,
								rightTop: 0,
								leftBottom: 0,
								rightBottom: 0,
								height: 0,
								start: 0,
								end: 0,
								winding: 0,
							};
							const interval = intervals[intervalCount++]!;
							interval.leftTop = left.x;
							interval.rightTop = right.x;
							interval.leftBottom = leftBottom;
							interval.rightBottom = rightBottom;
							interval.height = (bottom - top) * (end - t);
							interval.start = start;
							interval.end = finish;
							interval.winding = winding;
						}
					}
					left.x = leftBottom;
				}
				t = end;
			}
			top = bottom;
			if (active.length === 0 && next === edges.length) break;
		}

		const mixedStart = Math.max(positiveStart, negativeStart);
		const mixedEnd = Math.min(positiveEnd, negativeEnd);
		let first = Math.min(multipleStart, mixedStart);
		let last = Math.max(multipleEnd, mixedEnd);
		for (const box of retraces) {
			if (y < box.top || y >= box.bottom) continue;
			first = Math.min(first, box.left);
			last = Math.max(last, box.right);
		}
		for (let x = first; x < last; x++) {
			let signs = 0;
			let area = 0;
			for (let i = 0; i < intervalCount; i++) {
				const interval = intervals[i]!;
				if (x < interval.start || x >= interval.end) continue;
				const winding = interval.winding;
				signs |= Math.abs(winding) > 1 ? 3 : winding > 0 ? 1 : 2;
				if (!evenOdd || winding % 2 !== 0) {
					area +=
						(pixelWidth(interval.rightTop, interval.rightBottom, x) -
							pixelWidth(interval.leftTop, interval.leftBottom, x)) *
						interval.height;
				}
			}
			if (
				signs === 3 ||
				retraces.some(
					(box) =>
						x >= box.left && x < box.right && y >= box.top && y < box.bottom,
				)
			) {
				corrected = true;
				writePixel(x, y, Math.max(0, Math.min(255, Math.floor(area * 256))));
			}
		}
		if (active.length === 0) {
			let nextRow = Math.floor(edges[next]?.y ?? height);
			for (const box of retraces) {
				if (box.bottom > y + 1)
					nextRow = Math.min(nextRow, Math.max(y + 1, box.top));
			}
			if (nextRow === height) break;
			y = Math.max(y, nextRow - 1);
		}
	}
	if (!corrected) {
		const frame = { width, height, scaleX, scaleY, offsetX, offsetY };
		if (same) {
			if (cached.frames.length === MAX_ORDINARY_FRAMES) cached.frames.shift();
			cached.frames.push(frame);
		} else {
			ordinaryFrames.set(commands, {
				commands: commands.map((command) => ({ ...command })),
				frames: [frame],
			});
		}
	}
}
