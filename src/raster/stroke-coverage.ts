import type { ControlBox } from "../render/outline-transform.ts";
import type { GlyphPath, PathCommand } from "../render/path.ts";
import { extractEdges, flattenEdge, lineCross } from "./sdf.ts";

interface StrokeRange {
	commands: PathCommand[];
	start: number;
	end: number;
}

export interface StrokeBox extends ControlBox, StrokeRange {
	pair?: StrokeRange;
}

function strokeCommands(stroke: StrokeBox): PathCommand[] {
	const commands = stroke.commands.slice(stroke.start, stroke.end);
	const pair = stroke.pair;
	return pair
		? commands.concat(pair.commands.slice(pair.start, pair.end))
		: commands;
}

function strokeBorders(commands: PathCommand[]) {
	const path = { commands, bounds: null };
	const edges = extractEdges(path, 1, 0, 0, false);
	return edges.map((edge) => {
		const p = edge.p0;
		const q =
			edge.type === "line"
				? edge.p1
				: edge.type === "quadratic"
					? edge.p2
					: edge.p3;
		const r = edge.type === "cubic" ? edge.p2 : edge.p1;
		return {
			xMin: Math.min(p.x, q.x, r.x, edge.p1.x),
			yMin: Math.min(p.y, q.y, r.y, edge.p1.y),
			xMax: Math.max(p.x, q.x, r.x, edge.p1.x),
			yMax: Math.max(p.y, q.y, r.y, edge.p1.y),
			p,
			q,
			line: edge.type === "line",
		};
	});
}

// Stroke boxes can meet even where the pen left a gap. If no borders
// can cross, the winding at each move applies to its whole loop.
function strokeBordersOverlap(a: StrokeBox, b: StrokeBox): boolean {
	const commandsA = strokeCommands(a);
	const commandsB = strokeCommands(b);
	const edgesA = strokeBorders(commandsA);
	const edgesB = strokeBorders(commandsB);
	edgesB.sort((p, q) => p.xMin - q.xMin);
	for (const p of edgesA) {
		if (
			p.xMin > b.xMax ||
			p.xMax < b.xMin ||
			p.yMin > b.yMax ||
			p.yMax < b.yMin
		)
			continue;
		for (const q of edgesB) {
			if (q.xMin > p.xMax) break;
			if (p.xMin > q.xMax || p.yMin > q.yMax || q.yMin > p.yMax) continue;
			if (!p.line || !q.line) return true;
			const p0 = Math.sign(lineCross(p.p.x, p.p.y, q.p, q.q));
			const p1 = Math.sign(lineCross(p.q.x, p.q.y, q.p, q.q));
			const q0 = Math.sign(lineCross(q.p.x, q.p.y, p.p, p.q));
			const q1 = Math.sign(lineCross(q.q.x, q.q.y, p.p, p.q));
			if (p0 * p1 <= 0 && q0 * q1 <= 0) return true;
		}
	}
	return (
		strokeContainsMove(commandsA, edgesB) ||
		strokeContainsMove(commandsB, edgesA)
	);
}

function strokeContainsMove(
	commands: PathCommand[],
	other: ReturnType<typeof strokeBorders>,
): boolean {
	for (const cmd of commands) {
		if (cmd.type !== "M") continue;
		let winding = 0;
		for (const edge of other) {
			if (cmd.y < edge.yMin || cmd.y > edge.yMax || cmd.x > edge.xMax) continue;
			// Keep a potential crossing if a curve's control box meets the ray.
			if (!edge.line && cmd.x >= edge.xMin) return true;
			const up = edge.p.y <= cmd.y && cmd.y < edge.q.y;
			const down = edge.q.y <= cmd.y && cmd.y < edge.p.y;
			if (cmd.x < edge.xMin) {
				winding += Number(up) - Number(down);
			} else if (up && lineCross(cmd.x, cmd.y, edge.p, edge.q) > 0) {
				winding++;
			} else if (down && lineCross(cmd.x, cmd.y, edge.p, edge.q) < 0) {
				winding--;
			}
		}
		if (winding !== 0) return true;
	}
	return false;
}

export function sweepAlongX(boxes: ControlBox[]): boolean {
	let minX = Infinity;
	let maxX = -Infinity;
	let minY = Infinity;
	let maxY = -Infinity;
	let width = 0;
	let height = 0;
	for (const box of boxes) {
		minX = Math.min(minX, box.xMin);
		maxX = Math.max(maxX, box.xMax);
		minY = Math.min(minY, box.yMin);
		maxY = Math.max(maxY, box.yMax);
		width += box.xMax - box.xMin;
		height += box.yMax - box.yMin;
	}
	// Sweep along the axis whose projections are less crowded.
	return width / (maxX - minX) <= height / (maxY - minY);
}

export function strokeBoxesOverlap(boxes: StrokeBox[]): boolean {
	if (boxes.length < 2) return false;
	const sweepX = sweepAlongX(boxes);
	const min = sweepX ? "xMin" : "yMin";
	const max = sweepX ? "xMax" : "yMax";
	const otherMin = sweepX ? "yMin" : "xMin";
	const otherMax = sweepX ? "yMax" : "xMax";
	boxes.sort((a, b) => a[min] - b[min]);
	for (let i = 0; i < boxes.length; i++) {
		const a = boxes[i]!;
		for (let j = i + 1; j < boxes.length; j++) {
			const b = boxes[j]!;
			if (b[min] >= a[max]) break;
			if (
				a[otherMin] < b[otherMax] &&
				b[otherMin] < a[otherMax] &&
				strokeBordersOverlap(a, b)
			)
				return true;
		}
	}
	return false;
}

interface ScanEdge {
	x: number;
	y: number;
	endY: number;
	dx: number;
	dy: number;
	direction: number;
}

interface Crossing {
	x: number;
	direction: number;
}

const SUBROWS = 256;

/**
 * Find rows that can reach winding magnitude two. Between consecutive
 * endpoints, active edges are linear. If their order stays the same at
 * both ends of that interval, it stays the same throughout.
 */
function findOverlapRows(
	edges: ScanEdge[],
	firstRow: number,
	endRow: number,
): Uint8Array {
	const rows = new Uint8Array(endRow - firstRow);
	const active: ScanEdge[] = [];
	const ranges: {
		top: number;
		bottom: number;
		error: number;
		direction: number;
	}[] = [];
	const pool: typeof ranges = [];
	let next = 0;
	let y = Math.max(0, edges[0]!.y);
	// Bound the preflight by edge count, even when dense edges stay active.
	let budget = edges.length * 8;
	while (y < endRow) {
		while (next < edges.length && edges[next]!.y <= y)
			active.push(edges[next++]!);
		let end = Math.min(endRow, edges[next]?.y ?? endRow);
		let count = 0;
		for (const edge of active) {
			if (edge.endY <= y) continue;
			active[count++] = edge;
			end = Math.min(end, edge.endY);
		}
		active.length = count;
		const first = Math.floor(y) - firstRow;
		const last = Math.ceil(end) - firstRow;
		budget -= count;
		if (budget < 0) {
			// Leave the remaining rows to the regular scan in dense paths.
			rows.fill(1, first);
			break;
		}
		if (!rows[first] || last > first + 1) {
			for (let i = 0; i < count; i++) {
				const edge = active[i]!;
				pool[i] ??= {
					top: 0,
					bottom: 0,
					error: 0,
					direction: 0,
				};
				const range = pool[i]!;
				range.top = edge.x + ((y - edge.y) / edge.dy) * edge.dx;
				range.bottom = edge.x + ((end - edge.y) / edge.dy) * edge.dx;
				range.error =
					(Math.abs(edge.x) + Math.abs(edge.dx)) * (8 * Number.EPSILON);
				range.direction = edge.direction;
				ranges[i] = range;
			}
			ranges.length = count;
			ranges.sort((a, b) => a.top - b.top);
			let winding = 0;
			for (let i = 0; i < count; i++) {
				const range = ranges[i]!;
				const prev = ranges[i - 1];
				if (prev) {
					const error = prev.error + range.error;
					if (
						!(range.top - prev.top > error) ||
						!(range.bottom - prev.bottom > error) ||
						Math.abs(winding) > 1
					) {
						rows.fill(1, first, last);
						break;
					}
				}
				winding += range.direction;
			}
		}
		y = end;
	}
	return rows;
}

/** Integrate each nonzero interval once, optionally updating only overlap pixels. */
export function scanStrokeCoverage(
	path: GlyphPath,
	width: number,
	height: number,
	scaleX: number,
	scaleY: number,
	offsetX: number,
	offsetY: number,
	writePixel: (x: number, y: number, coverage: number) => void,
	overlapOnly: boolean,
): boolean {
	if (width <= 0 || height <= 0) return true;
	const edges: ScanEdge[] = [];
	let minX = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const edge of extractEdges(
		path,
		scaleX,
		offsetX,
		offsetY,
		false,
		scaleY,
	)) {
		// Flatten curves within about 1/4096 pixel over the usual size range.
		const points = flattenEdge(edge, 1 / 8);
		for (let i = 1; i < points.length; i++) {
			const a = points[i - 1]!;
			const b = points[i]!;
			if (
				!Number.isFinite(a.x) ||
				!Number.isFinite(a.y) ||
				!Number.isFinite(b.x) ||
				!Number.isFinite(b.y)
			)
				return false;
			if (a.y === b.y) continue;
			const start = a.y < b.y ? a : b;
			const end = start === a ? b : a;
			if (start.y >= height || end.y <= 0) continue;
			const dx = end.x - start.x;
			const dy = end.y - start.y;
			if (!Number.isFinite(dx) || !Number.isFinite(dy)) return false;
			minX = Math.min(minX, start.x, end.x);
			maxX = Math.max(maxX, start.x, end.x);
			maxY = Math.max(maxY, end.y);
			edges.push({
				x: start.x,
				y: start.y,
				endY: end.y,
				dx,
				dy,
				direction: start === a ? 1 : -1,
			});
		}
	}
	const left = Math.max(0, Math.floor(minX));
	const right = Math.min(width, Math.ceil(maxX));
	if (left >= right) return true;
	edges.sort((a, b) => a.y - b.y);
	const active: ScanEdge[] = [];
	const crossings: Crossing[] = [];
	const crossingPool: Crossing[] = [];
	const firstRow = Math.max(0, Math.floor(edges[0]!.y));
	const endRow = Math.min(height, Math.ceil(maxY));
	const rows = overlapOnly ? findOverlapRows(edges, firstRow, endRow) : null;
	const changes = new Float64Array(right - left + 1);
	const overlapChanges = overlapOnly ? new Int32Array(changes.length) : null;
	let next = 0;
	for (let y = firstRow; y < endRow; y++) {
		if (rows && !rows[y - firstRow]) continue;
		changes.fill(0);
		overlapChanges?.fill(0);
		for (let sub = 0; sub < SUBROWS; sub++) {
			const py = y + (sub + 0.5) / SUBROWS;
			while (next < edges.length && edges[next]!.y <= py) {
				active.push(edges[next++]!);
			}
			let count = 0;
			for (const edge of active) {
				if (py >= edge.endY) continue;
				active[count++] = edge;
			}
			active.length = count;
			if (active.length === 0 && next === edges.length) break;
			for (let i = 0; i < active.length; i++) {
				const edge = active[i]!;
				crossingPool[i] ??= { x: 0, direction: 0 };
				const crossing = crossingPool[i]!;
				crossing.x = edge.x + ((py - edge.y) / edge.dy) * edge.dx;
				crossing.direction = edge.direction;
				crossings[i] = crossing;
			}
			crossings.length = active.length;
			crossings.sort((a, b) => a.x - b.x);
			let winding = 0;
			let start = 0;
			let previousX = 0;
			for (const { x, direction } of crossings) {
				if (winding === 0) start = x;
				if (overlapChanges && Math.abs(winding) > 1) {
					const from = Math.max(left, previousX);
					const to = Math.min(right, x);
					if (from < to) {
						overlapChanges[Math.floor(from) - left]++;
						overlapChanges[Math.ceil(to) - left]--;
					}
				}
				previousX = x;
				winding += direction;
				if (winding === 0)
					addInterval(
						changes,
						Math.max(left, start) - left,
						Math.min(right, x) - left,
					);
			}
		}
		let length = 0;
		let overlap = 0;
		for (let x = left; x < right; x++) {
			length += changes[x - left]!;
			overlap += overlapChanges?.[x - left] ?? 0;
			if (!overlapOnly || overlap > 0) {
				const coverage = Math.min(255, Math.round((length * 255) / SUBROWS));
				if (overlapOnly || coverage > 0) writePixel(x, y, coverage);
			}
		}
		if (active.length === 0) {
			if (next === edges.length) break;
			y = Math.max(y, Math.floor(edges[next]!.y) - 1);
		}
	}
	return true;
}

function addInterval(changes: Float64Array, start: number, end: number): void {
	if (start >= end) return;
	const first = Math.floor(start);
	const last = Math.ceil(end) - 1;
	const firstWidth = Math.min(first + 1, end) - start;
	changes[first] += firstWidth;
	changes[first + 1] -= firstWidth;
	if (last > first) {
		const lastWidth = end - last;
		changes[first + 1] += 1;
		changes[last] += lastWidth - 1;
		changes[last + 1] -= lastWidth;
	}
}
