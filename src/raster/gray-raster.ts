/**
 * Gray-scale anti-aliased rasterizer
 *
 * Based on FreeType's ftgrays.c - a coverage-based scanline rasterizer
 * that produces high-quality anti-aliased output.
 *
 * Algorithm overview:
 * 1. Convert outline to line segments (flatten curves)
 * 2. For each line segment, compute coverage contribution to cells
 * 3. Sweep scanlines, accumulating coverage
 * 4. Convert coverage to grayscale pixels
 *
 * Key concepts:
 * - cover: accumulated vertical change (winding contribution)
 * - area: accumulated (y-delta * x-position) for edge anti-aliasing
 *
 * Band processing:
 * - Large glyphs are divided into vertical bands
 * - Each band is rendered with bounded memory pool
 * - On overflow, band is bisected and retried
 */

import { type GlyphPath, STROKE_LOCAL_OVERLAP } from "../render/path.ts";
import { CellBuffer, PoolOverflowError } from "./cell.ts";
import { correctFillCoverage } from "./fill-coverage.ts";
import {
	abs,
	mulDiv,
	ONE_PIXEL,
	PIXEL_BITS,
	PIXEL_MASK,
	truncPixel,
} from "./fixed-point.ts";
import { decomposePath } from "./outline-decompose.ts";
import { scanStrokeCoverage } from "./stroke-coverage.ts";
import type { Bitmap, FillRule, Span } from "./types.ts";
import { FillRule as FillRuleEnum, PixelMode } from "./types.ts";

/** Maximum initial band height, in pixels. */
export const RASTER_BAND_HEIGHT = 256;

/** Span buffer size for direct rendering */
const MAX_GRAY_SPANS = 16;

// Both endpoints and their difference must fit a signed 32-bit word.
function fitsLineRange(x: number, y: number): boolean {
	return abs(x) <= 0x3fffffff && abs(y) <= 0x3fffffff;
}

// Interpolate from the smaller value so truncation always rounds down,
// including descending edges. mulDiv widens products when necessary.
function interpolate(
	at: number,
	a: number,
	b: number,
	x: number,
	y: number,
): number {
	return (
		Math.min(x, y) + mulDiv(abs(at - (x < y ? a : b)), abs(y - x), abs(b - a))
	);
}

/**
 * Rasterizer state
 */
export class GrayRaster {
	private cells: CellBuffer;

	// Current position in subpixel coordinates
	private x: number = 0;
	private y: number = 0;

	// Clip bounds in pixels
	private minX: number = 0;
	private minY: number = 0;
	private maxX: number = 0;
	private maxY: number = 0;

	// --- optional command recording (fill-wasm fast path) ------------------
	// When recording, moveTo/renderLine append (op,x,y) triples to `cmd` instead
	// of touching the cell buffer; bezier subdivision (subdivConic/subdivCubic)
	// still runs in JS and funnels through renderLine, so the recorded stream is
	// exactly the post-flatten polyline the scalar sweep would rasterize.
	private recording = false;
	private recordFits = true;
	private cmd: Int32Array = new Int32Array(3072);
	private cmdLen = 0;

	constructor(cellPoolSize?: number) {
		this.cells = new CellBuffer(cellPoolSize);
	}

	renderOverlaidStroke(
		bitmap: Bitmap,
		path: GlyphPath,
		scaleX: number,
		scaleY: number,
		offsetX: number,
		offsetY: number,
		overlapOnly = false,
	): boolean {
		return scanStrokeCoverage(
			path,
			bitmap.width,
			bitmap.rows,
			scaleX,
			scaleY,
			offsetX,
			offsetY,
			(x, y, coverage) => this.replaceCoverage(bitmap, x, y, coverage),
			overlapOnly,
		);
	}

	correctPathCoverage(
		bitmap: Bitmap,
		path: GlyphPath,
		scaleX: number,
		scaleY: number,
		offsetX: number,
		offsetY: number,
		fillRule: FillRule,
	): void {
		if (
			fillRule === FillRuleEnum.NonZero &&
			((path.flags ?? 0) & STROKE_LOCAL_OVERLAP) !== 0
		) {
			this.renderOverlaidStroke(
				bitmap,
				path,
				scaleX,
				scaleY,
				offsetX,
				offsetY,
				true,
			);
			return;
		}
		correctFillCoverage(
			path,
			bitmap.width,
			bitmap.rows,
			scaleX,
			scaleY,
			offsetX,
			offsetY,
			fillRule,
			(x, y, coverage) => this.replaceCoverage(bitmap, x, y, coverage),
		);
	}

	renderTextGlyph(
		bitmap: Bitmap,
		path: GlyphPath,
		scale: number,
		offsetX: number,
		offsetY: number,
		composite: boolean,
	): void {
		let corrections: { x: number; y: number; coverage: number }[] | undefined;
		// Read the previous glyphs before the ordinary sweep touches these pixels.
		correctFillCoverage(
			path,
			bitmap.width,
			bitmap.rows,
			scale,
			-scale,
			offsetX,
			offsetY,
			FillRuleEnum.NonZero,
			(x, y, coverage) => {
				if (composite) {
					const row = y * bitmap.pitch;
					if (bitmap.pixelMode === PixelMode.Mono) {
						const dst = bitmap.buffer[row + (x >> 3)]!;
						if ((dst & (1 << (7 - (x & 7)))) !== 0) coverage = 255;
					} else {
						coverage = this.compositeCoverage(bitmap, row, x, coverage);
					}
				}
				corrections ??= [];
				corrections.push({ x, y, coverage });
			},
		);
		this.renderWithBands(
			bitmap,
			() => decomposePath(this, path, scale, offsetX, offsetY, true),
			undefined,
			FillRuleEnum.NonZero,
			composite,
		);
		if (corrections) {
			for (const { x, y, coverage } of corrections) {
				this.replaceCoverage(bitmap, x, y, coverage);
			}
		}
	}

	private replaceCoverage(
		bitmap: Bitmap,
		x: number,
		y: number,
		coverage: number,
	): void {
		const row = y * bitmap.pitch;
		if (bitmap.pixelMode === PixelMode.Mono && coverage < 128) {
			bitmap.buffer[row + (x >> 3)] &= ~(1 << (7 - (x & 7)));
		} else {
			this.setPixel(bitmap, row, x, coverage, false);
		}
	}

	beginRecord(): void {
		this.recording = true;
		this.recordFits = true;
		this.cmdLen = 0;
		this.x = 0;
		this.y = 0;
	}

	endRecord(): boolean {
		this.recording = false;
		return this.recordFits;
	}

	getCmd(): Int32Array {
		return this.cmd;
	}

	/** Number of (op,x,y) triples recorded. */
	getCmdCount(): number {
		return (this.cmdLen / 3) | 0;
	}

	private pushCmd(op: number, x: number, y: number): void {
		if (!fitsLineRange(x, y)) this.recordFits = false;
		const n = this.cmdLen;
		if (n + 3 > this.cmd.length) {
			const grown = new Int32Array(this.cmd.length * 2);
			grown.set(this.cmd);
			this.cmd = grown;
		}
		this.cmd[n] = op;
		this.cmd[n + 1] = x;
		this.cmd[n + 2] = y;
		this.cmdLen = n + 3;
	}

	/**
	 * Set clip rectangle (in pixels)
	 */
	setClip(minX: number, minY: number, maxX: number, maxY: number): void {
		this.minX = minX;
		this.minY = minY;
		this.maxX = maxX;
		this.maxY = maxY;
		this.cells.setClip(minX - 1, minY, maxX, maxY);
	}

	// Accumulate all edges left of the clip in one invisible cell per row.
	// The sweep needs their signed cover to know which visible spans are filled.
	private setCell(x: number, y: number): void {
		this.cells.setCurrentCellPixel(x < this.minX ? this.minX - 1 : x, y);
	}

	/**
	 * Set band bounds for current render pass
	 */
	setBandBounds(minY: number, maxY: number): void {
		this.cells.setBandBounds(minY, maxY);
	}

	/**
	 * Reset rasterizer state
	 */
	reset(): void {
		this.cells.reset();
		this.x = 0;
		this.y = 0;
	}

	/**
	 * Move to a new position (start new contour)
	 * Coordinates are in subpixel units (ONE_PIXEL per pixel)
	 */
	moveTo(x: number, y: number): void {
		this.x = x;
		this.y = y;
		if (this.recording) {
			this.pushCmd(0, x, y);
			return;
		}
		this.setCell(truncPixel(x), truncPixel(y));
	}

	/**
	 * Draw line to position
	 */
	lineTo(toX: number, toY: number): void {
		this.renderLine(toX, toY);
		this.x = toX;
		this.y = toY;
	}

	/**
	 * Render a line from current position to (toX, toY)
	 * This is the core rasterization algorithm.
	 */
	private renderLine(toX: number, toY: number): void {
		if (this.recording) {
			this.pushCmd(1, toX, toY);
			return;
		}
		if (!fitsLineRange(this.x, this.y) || !fitsLineRange(toX, toY)) {
			this.renderWideLine(toX, toY);
			return;
		}
		let ey1 = this.y >> PIXEL_BITS;
		const ey2 = toY >> PIXEL_BITS;

		// Vertical clipping
		if (
			(ey1 >= this.maxY && ey2 >= this.maxY) ||
			(ey1 < this.minY && ey2 < this.minY)
		) {
			return;
		}

		const fy1 = this.y & PIXEL_MASK;
		const fy2 = toY & PIXEL_MASK;

		// Single scanline case
		if (ey1 === ey2) {
			this.renderScanline(ey1, this.x, fy1, toX, fy2);
			return;
		}

		const dx = toX - this.x;
		const dy = toY - this.y;

		// Vertical line - optimized path
		if (dx === 0) {
			const exPix = this.x >> PIXEL_BITS;
			const twoFx = (this.x & PIXEL_MASK) * 2;

			let first: number;
			let incr: number;

			if (dy > 0) {
				first = ONE_PIXEL;
				incr = 1;
			} else {
				first = 0;
				incr = -1;
			}

			// First partial scanline
			let delta = first - fy1;
			this.setCell(exPix, ey1);
			this.cells.addArea(delta * twoFx, delta);
			ey1 += incr;

			// Full scanlines
			this.setCell(exPix, ey1);
			delta = first + first - ONE_PIXEL;
			while (ey1 !== ey2) {
				this.cells.addArea(delta * twoFx, delta);
				ey1 += incr;
				this.setCell(exPix, ey1);
			}

			// Last partial scanline
			delta = fy2 - ONE_PIXEL + first;
			this.cells.addArea(delta * twoFx, delta);
			return;
		}

		// General case: line crosses multiple scanlines
		let x = this.x;
		let incr: number;
		let first: number;
		let p: number;
		const absDy = dy < 0 ? -dy : dy;

		if (dy > 0) {
			first = ONE_PIXEL;
			incr = 1;
			p = (ONE_PIXEL - fy1) * dx;
		} else {
			first = 0;
			incr = -1;
			p = fy1 * dx;
		}

		// First partial scanline - use FT_DIV_MOD style for accuracy.
		// mod = p - delta*absDy is bit-identical to (p % absDy) by the
		// ECMAScript definition of %, and saves a second division.
		let delta = Math.trunc(p / absDy);
		let mod = p - delta * absDy;
		if (mod < 0) {
			delta--;
			mod += absDy;
		}

		let x2 = x + delta;
		this.renderScanline(ey1, x, fy1, x2, first);
		x = x2;
		ey1 += incr;

		this.setCell(x >> PIXEL_BITS, ey1);

		// Full scanlines - use modular arithmetic to accumulate remainder
		if (ey1 !== ey2) {
			p = ONE_PIXEL * dx;
			let lift = Math.trunc(p / absDy);
			let rem = p - lift * absDy;
			// FT_DIV_MOD: ensure non-negative remainder (floored division)
			if (rem < 0) {
				lift--;
				rem += absDy;
			}

			while (ey1 !== ey2) {
				delta = lift;
				mod += rem;
				if (mod >= absDy) {
					mod -= absDy;
					delta++;
				}

				x2 = x + delta;
				this.renderScanline(ey1, x, ONE_PIXEL - first, x2, first);
				x = x2;
				ey1 += incr;
				this.setCell(x >> PIXEL_BITS, ey1);
			}
		}

		// Last partial scanline
		this.renderScanline(ey1, x, ONE_PIXEL - first, toX, fy2);
	}

	// For wide coordinates jump directly to the visible rows and cells.
	// Walking every offscreen pixel would also wrap the normal 32-bit shifts.
	private renderWideLine(x: number, y: number): void {
		const x0 = this.x;
		const y0 = this.y;
		if (y === y0 || !Number.isFinite(x - x0) || !Number.isFinite(y - y0))
			return;
		const first = Math.max(this.minY, truncPixel(Math.min(y0, y)));
		const end = Math.min(this.maxY, Math.ceil(Math.max(y0, y) / ONE_PIXEL));
		const direction = y > y0 ? 1 : -1;
		for (let row = first; row < end; row++) {
			const top = Math.max(row * ONE_PIXEL, Math.min(y0, y));
			const bottom = Math.min((row + 1) * ONE_PIXEL, Math.max(y0, y));
			const a = interpolate(top, y0, y, x0, x);
			const b = interpolate(bottom, y0, y, x0, x);
			const left = Math.min(a, b);
			const right = Math.max(a, b);
			const firstX = truncPixel(left);
			if (firstX >= this.maxX) continue;
			if (a === b || right <= this.minX * ONE_PIXEL) {
				const delta = direction * (bottom - top);
				this.setCell(firstX, row);
				this.cells.addArea(delta * 2 * (a & PIXEL_MASK), delta);
				continue;
			}
			const sign = a < b ? direction : -direction;
			const start = Math.max(firstX, this.minX);
			const stop = Math.min(Math.ceil(right / ONE_PIXEL), this.maxX);
			let from = Math.max(start * ONE_PIXEL, left);
			let prev = interpolate(from, a, b, top, bottom);
			if (firstX < start) {
				// The invisible left cell carries winding into the clip.
				this.setCell(firstX, row);
				this.cells.addArea(0, sign * (prev - (a < b ? top : bottom)));
			}
			for (let col = start; col < stop; col++) {
				const to = Math.min((col + 1) * ONE_PIXEL, right);
				const next = interpolate(to, a, b, top, bottom);
				const delta = sign * (next - prev);
				this.setCell(col, row);
				this.cells.addArea(delta * (from + to - 2 * col * ONE_PIXEL), delta);
				from = to;
				prev = next;
			}
		}
	}

	/**
	 * Render a line segment within a single scanline
	 */
	private renderScanline(
		ey: number,
		x1: number,
		y1: number,
		x2: number,
		y2: number,
	): void {
		const ex1 = x1 >> PIXEL_BITS;
		const ex2 = x2 >> PIXEL_BITS;

		// Trivial case: horizontal line
		if (y1 === y2) {
			this.setCell(ex2, ey);
			return;
		}

		const fx1 = x1 & PIXEL_MASK;
		const fx2 = x2 & PIXEL_MASK;

		// Single cell case
		if (ex1 === ex2) {
			const delta = y2 - y1;
			this.setCell(ex1, ey);
			this.cells.addArea(delta * (fx1 + fx2), delta);
			return;
		}

		// Multiple cells
		const dx = x2 - x1;
		const dy = y2 - y1;
		const absDx = dx < 0 ? -dx : dx;

		let first: number;
		let incr: number;
		let p: number; // x distance to cell boundary * dy (FreeType formula)

		if (dx > 0) {
			first = ONE_PIXEL;
			incr = 1;
			p = (ONE_PIXEL - fx1) * dy; // Distance from fx1 to right edge
		} else {
			first = 0;
			incr = -1;
			p = fx1 * dy; // Distance from fx1 to left edge
		}

		// First cell - use FT_DIV_MOD style for accuracy.
		// mod = p - delta*absDx is bit-identical to (p % absDx) and saves a div.
		let delta = Math.trunc(p / absDx);
		let mod = p - delta * absDx;
		if (mod < 0) {
			delta--;
			mod += absDx;
		}
		this.setCell(ex1, ey);
		this.cells.addArea(delta * (fx1 + first), delta);

		let y = y1 + delta;
		let ex = ex1 + incr;
		this.setCell(ex, ey);

		// Middle cells (full width) - use modular arithmetic
		if (ex !== ex2) {
			p = ONE_PIXEL * dy;
			let lift = Math.trunc(p / absDx);
			let rem = p - lift * absDx;
			// FT_DIV_MOD: ensure non-negative remainder (floored division)
			if (rem < 0) {
				lift--;
				rem += absDx;
			}

			while (ex !== ex2) {
				delta = lift;
				mod += rem;
				if (mod >= absDx) {
					mod -= absDx;
					delta++;
				}
				this.cells.addArea(delta * ONE_PIXEL, delta);
				y += delta;
				ex += incr;
				this.setCell(ex, ey);
			}
		}

		// Last cell
		delta = y2 - y;
		this.cells.addArea(delta * (fx2 + ONE_PIXEL - first), delta);
	}

	/**
	 * Draw a quadratic Bezier curve using adaptive subdivision
	 * Uses flatness test to minimize line segments at small font sizes
	 */
	conicTo(cx: number, cy: number, toX: number, toY: number): void {
		this.subdivConic(this.x, this.y, cx, cy, toX, toY, 0);
		this.x = toX;
		this.y = toY;
	}

	/**
	 * Recursive quadratic subdivision with flatness test
	 * Uses FreeType's exact flatness metric: |P0 + P2 - 2*P1| (second derivative)
	 */
	private subdivConic(
		x1: number,
		y1: number,
		cx: number,
		cy: number,
		x3: number,
		y3: number,
		level: number,
	): void {
		// Max recursion depth
		if (level > 16) {
			this.renderLine(x3, y3);
			this.x = x3;
			this.y = y3;
			return;
		}

		// FreeType flatness test: |P0 + P2 - 2*P1| <= ONE_PIXEL/4
		// This measures the second derivative (how curved the quadratic is)
		let dx = abs(x1 + x3 - 2 * cx);
		const dy = abs(y1 + y3 - 2 * cy);
		if (dx < dy) dx = dy;

		if (dx <= ONE_PIXEL >> 2) {
			// Flat enough - render as line
			this.renderLine(x3, y3);
			this.x = x3;
			this.y = y3;
			return;
		}

		// De Casteljau subdivision at t=0.5
		const x12 = Math.floor((x1 + cx) / 2);
		const y12 = Math.floor((y1 + cy) / 2);
		const x23 = Math.floor((cx + x3) / 2);
		const y23 = Math.floor((cy + y3) / 2);
		const x123 = Math.floor((x12 + x23) / 2);
		const y123 = Math.floor((y12 + y23) / 2);

		// Recurse on both halves
		this.subdivConic(x1, y1, x12, y12, x123, y123, level + 1);
		this.subdivConic(x123, y123, x23, y23, x3, y3, level + 1);
	}

	/**
	 * Draw a cubic Bezier curve
	 */
	cubicTo(
		cx1: number,
		cy1: number,
		cx2: number,
		cy2: number,
		x: number,
		y: number,
	): void {
		this.subdivCubic(this.x, this.y, cx1, cy1, cx2, cy2, x, y, 0);
		this.x = x;
		this.y = y;
	}

	private subdivCubic(
		x1: number,
		y1: number,
		cx1: number,
		cy1: number,
		cx2: number,
		cy2: number,
		x4: number,
		y4: number,
		level: number,
	): void {
		if (level > 16) {
			this.renderLine(x4, y4);
			this.x = x4;
			this.y = y4;
			return;
		}

		// FreeType flatness test: check if control points are close to
		// chord trisection points. Uses ONE_PIXEL/2 threshold.
		// |2*P3 - 3*P2 + P0| and |P3 - 3*P1 + 2*P0| for each axis
		if (
			abs(2 * x4 - 3 * cx2 + x1) > ONE_PIXEL >> 1 ||
			abs(2 * y4 - 3 * cy2 + y1) > ONE_PIXEL >> 1 ||
			abs(x4 - 3 * cx1 + 2 * x1) > ONE_PIXEL >> 1 ||
			abs(y4 - 3 * cy1 + 2 * y1) > ONE_PIXEL >> 1
		) {
			// Need to subdivide
			// De Casteljau midpoints
			const x12 = Math.floor((x1 + cx1) / 2);
			const y12 = Math.floor((y1 + cy1) / 2);
			const x23 = Math.floor((cx1 + cx2) / 2);
			const y23 = Math.floor((cy1 + cy2) / 2);
			const x34 = Math.floor((cx2 + x4) / 2);
			const y34 = Math.floor((cy2 + y4) / 2);
			const x123 = Math.floor((x12 + x23) / 2);
			const y123 = Math.floor((y12 + y23) / 2);
			const x234 = Math.floor((x23 + x34) / 2);
			const y234 = Math.floor((y23 + y34) / 2);
			const x1234 = Math.floor((x123 + x234) / 2);
			const y1234 = Math.floor((y123 + y234) / 2);

			this.subdivCubic(x1, y1, x12, y12, x123, y123, x1234, y1234, level + 1);
			this.subdivCubic(x1234, y1234, x234, y234, x34, y34, x4, y4, level + 1);
			return;
		}

		// Flat enough - render as line
		this.renderLine(x4, y4);
		this.x = x4;
		this.y = y4;
	}

	/**
	 * Sweep all cells and render to bitmap
	 *
	 * Supports both top-down (positive pitch) and bottom-up (negative pitch) bitmaps.
	 * For positive pitch: y=0 is at top of image (first row in buffer)
	 * For negative pitch: y=0 is at bottom of image (last row in buffer)
	 */
	sweep(
		bitmap: Bitmap,
		fillRule: FillRule = FillRuleEnum.NonZero,
		composite = false,
	): void {
		// Calculate origin offset for pitch direction
		// Positive pitch (top-down): origin at start of buffer
		// Negative pitch (bottom-up): origin at (rows-1)*|pitch| for y=0 to be at bottom
		const pitch = bitmap.pitch;
		const origin = pitch < 0 ? (bitmap.rows - 1) * -pitch : 0;
		const left = Math.max(0, this.minX);
		const bitmapWidth = Math.min(bitmap.width, this.maxX);
		const bitmapRows = bitmap.rows;

		// Get interleaved cell array and ycells for direct iteration (avoids
		// generator overhead and object property access). Cell layout per index
		// i: [i*4]=x, [i*4+1]=area, [i*4+2]=cover, [i*4+3]=next.
		const cells = this.cells.getCells();
		const nullIndex = this.cells.getNullIndex();
		const ycells = this.cells.getYCells();
		const bandMinY = this.cells.getBandMinY();

		// Tighten the sweep to the non-empty cell row range. Cells are only ever
		// created inside [minY, maxY]; every row outside that is guaranteed null,
		// so skipping it is bit-identical to walking the full band.
		const cMinY = this.cells.minY;
		const cMaxY = this.cells.maxY;
		if (cMaxY < cMinY) return; // no cells
		const bandHeight = this.cells.getBandHeight();
		let startRow = cMinY - bandMinY;
		if (startRow < 0) startRow = 0;
		let endRow = cMaxY - bandMinY + 1;
		if (endRow > bandHeight) endRow = bandHeight;

		for (let i = startRow; i < endRow; i++) {
			const firstCellIndex = ycells[i]!;
			if (firstCellIndex === nullIndex) continue;

			const y = bandMinY + i;
			if (y < 0 || y >= bitmapRows) continue;

			let cover = 0;
			let x = left;
			// For positive pitch: row = y * pitch (y=0 at top)
			// For negative pitch: row = origin - y * |pitch| (y=0 at bottom)
			const row = pitch < 0 ? origin - y * -pitch : y * pitch;

			// Walk linked list directly through the interleaved cell array
			let cellIndex = firstCellIndex;
			while (cellIndex !== nullIndex) {
				const base = cellIndex << 2;
				const cx = cells[base]!;

				// Fill span from previous x to current cell
				if (cx > x && cover !== 0) {
					const gray = this.applyFillRule(cover, fillRule);
					if (gray > 0) {
						// Inline Math.max/min with ternary
						const start = x < left ? left : x;
						const end = cx > bitmapWidth ? bitmapWidth : cx;
						this.fillSpan(bitmap, row, start, end, gray, composite);
					}
				}

				// Compute anti-aliased coverage for this edge cell
				// Keep cover in subpixel units. Shifting the scaled sum
				// would wrap it to zero at a winding count of 32,768.
				cover += cells[base + 2]!;
				const area = cover - cells[base + 1]! / (ONE_PIXEL * 2);
				const gray = this.applyFillRule(Math.floor(area), fillRule);

				if (gray > 0 && cx >= left && cx < bitmapWidth) {
					this.setPixel(bitmap, row, cx, gray, composite);
				}

				x = cx + 1;
				cellIndex = cells[base + 3]!;
			}

			// Fill remaining span
			if (x < bitmapWidth && cover !== 0) {
				const gray = this.applyFillRule(cover, fillRule);
				if (gray > 0) {
					this.fillSpan(
						bitmap,
						row,
						Math.max(x, left),
						bitmapWidth,
						gray,
						composite,
					);
				}
			}
		}
	}

	private applyFillRule(value: number, fillRule: FillRule): number {
		let v = value;
		if (v < 0) v = -v;

		if (fillRule === FillRuleEnum.EvenOdd) {
			v &= 511;
			if (v > 256) v = 512 - v;
		}

		return v > 255 ? 255 : v;
	}

	private fillSpan(
		bitmap: Bitmap,
		row: number,
		start: number,
		end: number,
		gray: number,
		composite: boolean,
	): void {
		// A span entirely left of the bitmap can have a negative end.
		// TypedArray.fill treats a negative index as relative to the buffer end.
		if (start >= end) return;
		if (composite && gray < 255) {
			for (let x = start; x < end; x++) {
				this.setPixel(bitmap, row, x, gray, true);
			}
		} else if (bitmap.pixelMode === PixelMode.Gray) {
			// Use native TypedArray.fill() for contiguous spans
			bitmap.buffer.fill(gray, row + start, row + end);
		} else if (bitmap.pixelMode === PixelMode.Mono) {
			if (gray >= 128) {
				for (let x = start; x < end; x++) {
					const byteIdx = row + (x >> 3);
					const bitIdx = 7 - (x & 7);
					bitmap.buffer[byteIdx] |= 1 << bitIdx;
				}
			}
		} else if (
			bitmap.pixelMode === PixelMode.LCD ||
			bitmap.pixelMode === PixelMode.LCD_V
		) {
			// LCD/LCD_V: 3 bytes per pixel (RGB subpixels)
			// For now, write same coverage to all 3 subpixels
			// A proper implementation would use subpixel positioning/orientation
			for (let x = start; x < end; x++) {
				const idx = row + x * 3;
				bitmap.buffer[idx] = gray;
				bitmap.buffer[idx + 1] = gray;
				bitmap.buffer[idx + 2] = gray;
			}
		} else if (bitmap.pixelMode === PixelMode.RGBA) {
			// RGBA: encode coverage in alpha, leave RGB black (mask texture)
			for (let x = start; x < end; x++) {
				const idx = row + x * 4;
				bitmap.buffer[idx] = 0;
				bitmap.buffer[idx + 1] = 0;
				bitmap.buffer[idx + 2] = 0;
				bitmap.buffer[idx + 3] = gray;
			}
		}
	}

	private setPixel(
		bitmap: Bitmap,
		row: number,
		x: number,
		gray: number,
		composite: boolean,
	): void {
		// Source-over for overlapping glyphs. The two LCD modes store equal
		// channel coverage here. Packed monochrome already combines with OR.
		if (composite && gray < 255 && bitmap.pixelMode !== PixelMode.Mono) {
			gray = this.compositeCoverage(bitmap, row, x, gray);
		}
		if (bitmap.pixelMode === PixelMode.Gray) {
			bitmap.buffer[row + x] = gray;
		} else if (bitmap.pixelMode === PixelMode.Mono) {
			if (gray >= 128) {
				const byteIdx = row + (x >> 3);
				const bitIdx = 7 - (x & 7);
				bitmap.buffer[byteIdx] |= 1 << bitIdx;
			}
		} else if (
			bitmap.pixelMode === PixelMode.LCD ||
			bitmap.pixelMode === PixelMode.LCD_V
		) {
			// LCD/LCD_V: 3 bytes per pixel (RGB subpixels)
			const idx = row + x * 3;
			bitmap.buffer[idx] = gray;
			bitmap.buffer[idx + 1] = gray;
			bitmap.buffer[idx + 2] = gray;
		} else if (bitmap.pixelMode === PixelMode.RGBA) {
			const idx = row + x * 4;
			bitmap.buffer[idx] = 0;
			bitmap.buffer[idx + 1] = 0;
			bitmap.buffer[idx + 2] = 0;
			bitmap.buffer[idx + 3] = gray;
		}
	}

	private compositeCoverage(
		bitmap: Bitmap,
		row: number,
		x: number,
		gray: number,
	): number {
		const offset =
			bitmap.pixelMode === PixelMode.Gray
				? x
				: bitmap.pixelMode === PixelMode.RGBA
					? x * 4 + 3
					: x * 3;
		const dst = bitmap.buffer[row + offset]!;
		return gray + Math.floor((dst * (255 - gray) + 127) / 255);
	}

	/**
	 * Sweep and call span callback (unbuffered)
	 * @param callback Span callback function
	 * @param fillRule Fill rule to apply
	 * @param userData User data passed to callback (like FreeType's render_span_data)
	 */
	sweepSpans<T = void>(
		callback: (y: number, spans: Span[], userData: T) => void,
		fillRule: FillRule = FillRuleEnum.NonZero,
		userData?: T,
	): void {
		this.sweepRows(
			callback,
			fillRule,
			this.minX,
			this.maxX,
			Infinity,
			userData,
		);
	}

	/**
	 * Sweep with span buffering (like FreeType's gray_sweep_direct)
	 * Buffers up to 16 spans before flushing for better performance
	 * @param callback Span callback function
	 * @param fillRule Fill rule to apply
	 * @param minX Minimum X clip bound
	 * @param maxX Maximum X clip bound
	 * @param userData User data passed to callback (like FreeType's render_span_data)
	 */
	sweepDirect<T = void>(
		callback: (y: number, spans: Span[], userData: T) => void,
		fillRule: FillRule = FillRuleEnum.NonZero,
		minX: number = 0,
		maxX: number = Infinity,
		userData?: T,
	): void {
		this.sweepRows(
			callback,
			fillRule,
			Math.max(this.minX, minX),
			Math.min(this.maxX, maxX),
			MAX_GRAY_SPANS,
			userData,
		);
	}

	private sweepRows<T>(
		callback: (y: number, spans: Span[], userData: T) => void,
		fillRule: FillRule,
		minX: number,
		maxX: number,
		limit: number,
		userData?: T,
	): void {
		if (minX >= maxX) return;
		const spanBuffer: Span[] = [];
		const ycells = this.cells.getYCells();
		const cells = this.cells.getCells();
		const nullIndex = this.cells.getNullIndex();
		const bandMinY = this.cells.getBandMinY();

		for (let i = 0; i < this.cells.getBandHeight(); i++) {
			let cellIndex = ycells[i]!;
			if (cellIndex === nullIndex) continue;

			const y = bandMinY + i;
			let cover = 0;
			let x = minX;

			while (cellIndex !== nullIndex) {
				const base = cellIndex << 2;
				const cx = cells[base]!;
				// Fill span from previous x to current cell
				const end = Math.min(maxX, cx);
				if (cover !== 0 && end > x) {
					const gray = this.applyFillRule(cover, fillRule);
					if (gray > 0) {
						spanBuffer.push({ x, len: end - x, coverage: gray });
						if (spanBuffer.length >= limit) {
							callback(
								y,
								spanBuffer.splice(0, spanBuffer.length),
								userData as T,
							);
						}
					}
				}

				// Edge cell - update cover BEFORE calculating area (FreeType order)
				cover += cells[base + 2]!;
				const area = cover - cells[base + 1]! / (ONE_PIXEL * 2);
				const gray = this.applyFillRule(Math.floor(area), fillRule);
				if (gray > 0 && cx >= minX && cx < maxX) {
					spanBuffer.push({ x: cx, len: 1, coverage: gray });
					if (spanBuffer.length >= limit) {
						callback(y, spanBuffer.splice(0, spanBuffer.length), userData as T);
					}
				}

				x = Math.max(minX, cx + 1);
				cellIndex = cells[base + 3]!;
			}

			// Fill remaining span
			if (cover !== 0 && x < maxX) {
				const gray = this.applyFillRule(cover, fillRule);
				if (gray > 0) {
					spanBuffer.push({
						x,
						len: maxX - x,
						coverage: gray,
					});
				}
			}

			// Flush remaining spans for this row
			if (spanBuffer.length > 0) {
				callback(y, spanBuffer.splice(0, spanBuffer.length), userData as T);
			}
		}
	}

	/**
	 * Render with band processing for bounded memory.
	 * Divides large glyphs into bands, retries with bisection on overflow.
	 * If one row is still too dense, bisect it horizontally.
	 *
	 * @param bitmap Target bitmap
	 * @param decomposeFn Function that decomposes outline to rasterizer commands
	 * @param bounds Glyph bounds (minY, maxY, optionally minX, maxX)
	 * @param fillRule Fill rule to apply
	 * @param composite Combine coverage with previously drawn text
	 */
	renderWithBands(
		bitmap: Bitmap,
		decomposeFn: () => void,
		bounds?: { minY: number; maxY: number; minX?: number; maxX?: number },
		fillRule: FillRule = FillRuleEnum.NonZero,
		composite = false,
	): void {
		const minX = Math.max(0, bounds?.minX ?? 0);
		const maxX = Math.min(bitmap.width, bounds?.maxX ?? bitmap.width);
		if (minX >= maxX) return;
		const top = Math.max(0, bounds?.minY ?? 0);
		const bottom = Math.min(bitmap.rows, bounds?.maxY ?? bitmap.rows);
		for (let minY = top; minY < bottom; minY += RASTER_BAND_HEIGHT) {
			const maxY = Math.min(minY + RASTER_BAND_HEIGHT, bottom);
			if (
				this.renderBand(
					bitmap,
					decomposeFn,
					minY,
					maxY,
					fillRule,
					minX,
					maxX,
					composite,
				)
			)
				continue;

			// Only failed regions allocate retry bounds. Each split halves one
			// dimension, down to a single pixel and its left winding cell.
			const first = { minX, minY, maxX, maxY };
			const second = { ...first };
			if (maxY - minY > 1) {
				first.maxY = second.minY = Math.floor((minY + maxY) / 2);
			} else if (maxX - minX > 1) {
				first.maxX = second.minX = Math.floor((minX + maxX) / 2);
			} else {
				throw new PoolOverflowError();
			}
			this.renderWithBands(bitmap, decomposeFn, first, fillRule, composite);
			this.renderWithBands(bitmap, decomposeFn, second, fillRule, composite);
		}
	}

	/**
	 * Render a single vertical band.
	 * @returns true on success, false on pool overflow
	 */
	private renderBand(
		bitmap: Bitmap,
		decomposeFn: () => void,
		minY: number,
		maxY: number,
		fillRule: FillRule,
		minX: number,
		maxX: number,
		composite: boolean,
	): boolean {
		this.setClip(minX, minY, maxX, maxY);
		this.cells.setBandBounds(minY, maxY);
		this.x = 0;
		this.y = 0;

		try {
			// Decompose outline (may throw PoolOverflowError)
			decomposeFn();

			// Sweep and render to bitmap.
			this.sweep(bitmap, fillRule, composite);
			return true;
		} catch (e) {
			if (e instanceof PoolOverflowError) {
				return false; // Need to bisect
			}
			throw e; // Re-throw other errors
		}
	}
}
