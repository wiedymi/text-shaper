import type { GlyphBuffer } from "../buffer/glyph-buffer.ts";
import type { Font } from "../font/font.ts";
import type { Contour, GlyphPoint } from "../font/tables/glyf.ts";
import { scaleFUnits } from "../hinting/scale.ts";
import type { GlyphId } from "../types.ts";
import {
	type BoundingBox,
	createPointProjection,
	type Matrix2D,
	type Matrix3x3,
	transformPoint2D,
	translateOutline,
} from "./outline-transform.ts";
import { buildGlyphPoints26, glyphOrigin } from "./truetype.ts";

/**
 * Path command types for glyph rendering
 */
export type PathCommand =
	| { type: "M"; x: number; y: number }
	| { type: "L"; x: number; y: number }
	| { type: "Q"; x1: number; y1: number; x: number; y: number }
	| {
			type: "C";
			x1: number;
			y1: number;
			x2: number;
			y2: number;
			x: number;
			y: number;
	  }
	| { type: "Z" };

/**
 * Outline flags (like FreeType's FT_OUTLINE_* flags)
 */
export enum OutlineFlags {
	/** No flags */
	None = 0,
	/** Use even-odd fill rule instead of non-zero winding */
	EvenOddFill = 1 << 0,
	/** Outline has been hinted */
	HighPrecision = 1 << 1,
	/** Single-pass metadata. The regular path fill rule still applies. */
	SinglePass = 1 << 2,
}

/** A generated stroke can have overlapping borders along a retraced side. */
export const STROKE_OVERLAP = 1 << 3;

/** Correct pixels where generated stroke borders can overlap. */
export const STROKE_LOCAL_OVERLAP = 1 << 4;

/**
 * A glyph path is a series of drawing commands
 */
export interface GlyphPath {
	commands: PathCommand[];
	bounds: { xMin: number; yMin: number; xMax: number; yMax: number } | null;
	/** Outline flags (like FreeType's FT_OUTLINE_* flags) */
	flags?: OutlineFlags;
}

/** Font-size interpretation used when extracting a scaled glyph outline. */
export type GlyphPathSizeMode = "em" | "height" | "freetype-real-dim";

function freeTypeRealDimension(font: Font): number {
	const os2 = font.os2;
	if (os2) {
		const winHeight = os2.usWinAscent + os2.usWinDescent;
		if (winHeight !== 0) return winHeight;
	}
	const faceHeight = font.ascender - font.descender;
	if (faceHeight !== 0 && font.height !== 0) return faceHeight;
	if (os2) {
		const typoHeight = os2.sTypoAscender - os2.sTypoDescender;
		if (typoHeight !== 0) return typoHeight;
	}
	const boundsHeight = font.head.yMax - font.head.yMin;
	return boundsHeight || font.unitsPerEm;
}

function glyphPathScaleDenominator(
	font: Font,
	mode: GlyphPathSizeMode,
): number {
	if (mode === "em") return font.unitsPerEm;
	if (mode === "height") return font.height || font.unitsPerEm;
	return freeTypeRealDimension(font);
}

function midpointFloor(a: number, b: number): number {
	return Math.floor((a + b) / 2);
}

// ass_outline_convert flips Y before calculating implied conic points. For a
// positive-Y public path that is flipped later at raster time, the equivalent
// midpoint is ceil((a + b) / 2), not floor((a + b) / 2).
function midpointFlippedY(a: number, b: number): number {
	return Math.ceil((a + b) / 2);
}

function scaledFreeTypeContourToPath(contour: Contour): PathCommand[] {
	if (contour.length === 0) return [];
	let cubic = false;
	for (let i = 0; i < contour.length; i++) {
		if (!contour[i]!.onCurve && contour[i]!.cubic) {
			cubic = true;
			break;
		}
	}
	if (cubic) {
		const pixelContour: Contour = new Array(contour.length);
		for (let i = 0; i < contour.length; i++) {
			const point = contour[i]!;
			pixelContour[i] = {
				...point,
				x: point.x / 64,
				y: point.y / 64,
			};
		}
		return contourToPathCubic(pixelContour);
	}

	const commands: PathCommand[] = [];
	const count = contour.length;
	let startIndex = -1;
	for (let i = 0; i < count; i++) {
		if (contour[i]!.onCurve) {
			startIndex = i;
			break;
		}
	}

	let startX: number;
	let startY: number;
	let index: number;
	if (startIndex >= 0) {
		const start = contour[startIndex]!;
		startX = start.x;
		startY = start.y;
		index = startIndex + 1;
		if (index === count) index = 0;
	} else {
		const first = contour[0]!;
		const last = contour[count - 1]!;
		startX = midpointFloor(first.x, last.x);
		startY = midpointFlippedY(first.y, last.y);
		index = 0;
	}
	commands.push({ type: "M", x: startX / 64, y: startY / 64 });

	const pointsToVisit = startIndex >= 0 ? count - 1 : count;
	let visited = 0;
	while (visited < pointsToVisit) {
		const point = contour[index]!;
		if (point.onCurve) {
			commands.push({ type: "L", x: point.x / 64, y: point.y / 64 });
		} else {
			const nextIndex = index + 1 === count ? 0 : index + 1;
			const next = contour[nextIndex]!;
			let endX: number;
			let endY: number;
			if (next.onCurve) {
				endX = next.x;
				endY = next.y;
				index = nextIndex;
				visited++;
			} else {
				endX = midpointFloor(point.x, next.x);
				endY = midpointFlippedY(point.y, next.y);
			}
			commands.push({
				type: "Q",
				x1: point.x / 64,
				y1: point.y / 64,
				x: endX / 64,
				y: endY / 64,
			});
		}
		index++;
		if (index === count) index = 0;
		visited++;
	}
	commands.push({ type: "Z" });
	return commands;
}

/**
 * Convert contours to path commands
 * Handles both TrueType (quadratic Béziers) and CFF (cubic Béziers)
 */
export function contourToPath(contour: Contour): PathCommand[] {
	if (contour.length === 0) return [];

	// Fast check: if first off-curve point is cubic, use cubic path
	// CFF glyphs always have cubic control points, TrueType never does
	for (let i = 0; i < contour.length; i++) {
		const p = contour[i]!;
		if (!p.onCurve) {
			return p.cubic
				? contourToPathCubic(contour)
				: contourToPathQuadratic(contour);
		}
	}

	// All points on-curve (rare, but possible) - use quadratic
	return contourToPathQuadratic(contour);
}

/**
 * Convert CFF contour (cubic beziers) to path commands
 */
function contourToPathCubic(contour: Contour): PathCommand[] {
	if (contour.length === 0) return [];

	const commands: PathCommand[] = [];
	let i = 0;

	// First point should be on-curve (moveto)
	const first = contour[0];
	if (!first) return [];

	commands.push({ type: "M", x: first.x, y: first.y });
	i = 1;

	while (i < contour.length) {
		const point = contour[i];
		if (!point) break;

		if (point.onCurve) {
			// Line to
			commands.push({ type: "L", x: point.x, y: point.y });
			i++;
		} else if (point.cubic) {
			// Cubic bezier: expect cp1, cp2, endpoint
			const cp1 = point;
			const cp2 = contour[i + 1];
			const end = contour[i + 2];

			if (!cp2 || !end) {
				// Malformed, skip
				i++;
				continue;
			}

			commands.push({
				type: "C",
				x1: cp1.x,
				y1: cp1.y,
				x2: cp2.x,
				y2: cp2.y,
				x: end.x,
				y: end.y,
			});
			i += 3;
		} else {
			// Quadratic bezier (shouldn't happen in CFF but handle anyway)
			const cp = point;
			const next = contour[i + 1];
			if (!next) {
				i++;
				continue;
			}

			let endPoint: GlyphPoint;
			if (next.onCurve) {
				endPoint = next;
				i += 2;
			} else {
				endPoint = {
					x: (cp.x + next.x) / 2,
					y: (cp.y + next.y) / 2,
					onCurve: true,
				};
				i++;
			}

			commands.push({
				type: "Q",
				x1: cp.x,
				y1: cp.y,
				x: endPoint.x,
				y: endPoint.y,
			});
		}
	}

	commands.push({ type: "Z" });
	return commands;
}

/**
 * Convert TrueType contour (quadratic beziers) to path commands
 */
function contourToPathQuadratic(contour: Contour): PathCommand[] {
	if (contour.length === 0) return [];

	const commands: PathCommand[] = [];

	// Find the first on-curve point to start
	let startIndex = 0;
	for (let i = 0; i < contour.length; i++) {
		const point = contour[i]!;
		if (point.onCurve) {
			startIndex = i;
			break;
		}
	}

	// If all points are off-curve, calculate implied on-curve point
	const allOffCurve = contour.every((p) => !p.onCurve);
	let startPoint: GlyphPoint;

	if (allOffCurve) {
		// Start at midpoint between first and last off-curve points
		const first = contour[0];
		const last = contour[contour.length - 1];
		if (!first || !last) return [];
		startPoint = {
			x: (first.x + last.x) / 2,
			y: (first.y + last.y) / 2,
			onCurve: true,
		};
		startIndex = 0;
	} else {
		const point = contour[startIndex];
		if (!point) return [];
		startPoint = point;
	}

	commands.push({ type: "M", x: startPoint.x, y: startPoint.y });

	const n = contour.length;
	// Replace modulo with conditional increment for better performance
	let i = allOffCurve ? 0 : startIndex + 1;
	if (i >= n) i = 0;
	let iterations = 0;

	while (iterations < n) {
		const point = contour[i];
		if (!point) break;

		if (point.onCurve) {
			// Line to on-curve point
			commands.push({ type: "L", x: point.x, y: point.y });
		} else {
			// Off-curve point - need to find the end point
			const nextIndex = i + 1 < n ? i + 1 : 0;
			const nextPoint = contour[nextIndex];
			if (!nextPoint) break;

			let endPoint: GlyphPoint;
			if (nextPoint.onCurve) {
				// Next point is on-curve, use it directly
				endPoint = nextPoint;
				i = nextIndex;
				iterations++;
			} else {
				// Next point is also off-curve, calculate implied on-curve point
				endPoint = {
					x: (point.x + nextPoint.x) / 2,
					y: (point.y + nextPoint.y) / 2,
					onCurve: true,
				};
			}

			// Quadratic Bézier curve
			commands.push({
				type: "Q",
				x1: point.x,
				y1: point.y,
				x: endPoint.x,
				y: endPoint.y,
			});
		}

		// Replace modulo with conditional increment
		i++;
		if (i >= n) i = 0;
		iterations++;
	}

	// Close the path
	commands.push({ type: "Z" });

	return commands;
}

/** @internal Keep the cached font contours in their original coordinates. */
export function getVariationContours(
	font: Font,
	glyphId: GlyphId,
	axisCoords: number[],
): Contour[] | null {
	const contours = font.getGlyphContoursWithVariation(glyphId, axisCoords);
	if (!contours?.length) return contours;
	const origin = glyphOrigin(font, glyphId, axisCoords)?.x;
	if (!origin) return contours;
	return contours.map((contour) =>
		contour.map((point) => ({ ...point, x: point.x - origin })),
	);
}

// The bearing can be edited through hmtx. Remember which glyph supplied it
// so a cache hit only needs a metric read, even if the glyph was evicted.
type CachedPath = {
	path: GlyphPath | null;
	origin: ReturnType<typeof glyphOrigin>;
};
// Cached paths own command arrays, which can retain raster coverage data.
// Bound both caches across glyphs and sizes while the font stays live.
const MAX_PATHS = 1024;
const pathCache = new WeakMap<Font, Map<GlyphId, CachedPath>>();
const sizedPathCache = new WeakMap<Font, Map<string, CachedPath>>();

function storePath<K>(
	cache: Map<K, CachedPath>,
	key: K,
	entry: CachedPath,
): void {
	if (cache.size >= MAX_PATHS && !cache.has(key)) {
		const oldest = cache.keys().next();
		if (!oldest.done) cache.delete(oldest.value);
	}
	cache.set(key, entry);
}

function isCurrent(font: Font, { origin }: CachedPath): boolean {
	return !origin || font.leftSideBearing(origin.id) === origin.bearing;
}

/** Get the glyph's outline in design units relative to its origin. */
export function getGlyphPath(font: Font, glyphId: GlyphId): GlyphPath | null {
	let fontCache = pathCache.get(font);
	if (!fontCache) {
		fontCache = new Map();
		pathCache.set(font, fontCache);
	}
	const cached = fontCache.get(glyphId);
	if (cached && isCurrent(font, cached)) return cached.path;

	const result = font.getGlyphContoursAndBounds(glyphId);
	if (!result) {
		storePath(fontCache, glyphId, { path: null, origin: null });
		return null;
	}

	const commands: PathCommand[] = [];
	for (const contour of result.contours) {
		for (const command of contourToPath(contour)) commands.push(command);
	}

	const outline: GlyphPath = { commands, bounds: result.bounds };
	const origin = glyphOrigin(font, glyphId);
	const path = origin?.x ? translateOutline(outline, -origin.x, 0) : outline;
	storePath(fontCache, glyphId, { path, origin });
	return path;
}

// A composite needs the same component transforms and 26.6 rounding as
// the unhinted bitmap. Rounding after flattening can change the pixel box.
function scaledContours(
	font: Font,
	glyphId: GlyphId,
	scaleFix: number,
	origin: CachedPath["origin"],
): Contour[] | null {
	if (origin && font.getGlyph(glyphId)?.type === "composite") {
		const points = buildGlyphPoints26(font, glyphId, scaleFix);
		if (!points) return [];
		let start = 0;
		return points.contourEnds.map((end) => {
			const contour: Contour = [];
			for (let i = start; i <= end; i++) {
				contour.push({
					x: points.xCoords[i]! - points.left,
					y: points.yCoords[i]!,
					onCurve: (points.flags[i]! & 1) !== 0,
				});
			}
			start = end + 1;
			return contour;
		});
	}

	const result = font.getGlyphContoursAndBounds(glyphId);
	if (!result) return null;
	const left = scaleFUnits(origin?.x ?? 0, scaleFix);
	return result.contours.map((contour) =>
		contour.map((point) => ({
			...point,
			x: scaleFUnits(point.x, scaleFix) - left,
			y: scaleFUnits(point.y, scaleFix),
		})),
	);
}

/**
 * Extract a glyph at a concrete size using FreeType-compatible 26.6 point
 * rounding before implied TrueType conic points are created.
 *
 * `freetype-real-dim` mirrors FT_SIZE_REQUEST_TYPE_REAL_DIM and libass's face
 * metric selection. It is useful when exact compatibility matters; normal UI
 * rendering should generally keep using `getGlyphPath` plus a transform.
 */
export function getGlyphPathAtSize(
	font: Font,
	glyphId: GlyphId,
	sizePx: number,
	mode: GlyphPathSizeMode = "em",
): GlyphPath | null {
	if (!Number.isFinite(sizePx) || sizePx <= 0) return null;
	const denominator = glyphPathScaleDenominator(font, mode);
	const scale16 = Math.round((sizePx * 64 * 0x10000) / denominator);
	const key = `${glyphId}|${scale16}`;
	let fontCache = sizedPathCache.get(font);
	if (!fontCache) {
		fontCache = new Map();
		sizedPathCache.set(font, fontCache);
	}
	const cached = fontCache.get(key);
	if (cached && isCurrent(font, cached)) return cached.path;
	const origin = glyphOrigin(font, glyphId);
	const contours = scaledContours(font, glyphId, scale16, origin);
	if (!contours) {
		storePath(fontCache, key, { path: null, origin });
		return null;
	}

	const commands: PathCommand[] = [];
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	for (const contour of contours) {
		for (const { x, y } of contour) {
			if (x < minX) minX = x;
			if (x > maxX) maxX = x;
			if (y < minY) minY = y;
			if (y > maxY) maxY = y;
		}
		for (const command of scaledFreeTypeContourToPath(contour))
			commands.push(command);
	}
	const bounds =
		minX === Number.POSITIVE_INFINITY
			? null
			: {
					xMin: minX / 64,
					yMin: minY / 64,
					xMax: maxX / 64,
					yMax: maxY / 64,
				};
	const path: GlyphPath = { commands, bounds };
	storePath(fontCache, key, { path, origin });
	return path;
}

/**
 * SVG coordinate scaling factor for sub-pixel precision.
 * Path data is output at 10x scale with integer coordinates,
 * viewBox is scaled to match, giving 0.1px precision with integer performance.
 */
export const SVG_SCALE = 10;

/**
 * Convert path commands to SVG path data string
 * Outputs at SVG_SCALE (10x) with integer coordinates for performance
 */
export function pathToSVG(
	path: GlyphPath,
	options?: { flipY?: boolean; scale?: number },
): string {
	const scale = options?.scale ?? 1;
	const flipY = options?.flipY ?? true;

	const s = scale * SVG_SCALE;
	if (!Number.isFinite(s) && Number.isFinite(scale)) {
		// Apply the scale to each point before converting a finite position to SVG units.
		const yScale = flipY ? -scale : scale;
		return projectedPathToSVG(path, (x, y) => ({
			x: Math.round(x * scale * SVG_SCALE),
			y: Math.round(y * yScale * SVG_SCALE),
		}));
	}
	const ys = flipY ? -s : s;

	let result = "";

	for (let i = 0; i < path.commands.length; i++) {
		const cmd = path.commands[i]!;
		if (i > 0) result += " ";
		switch (cmd.type) {
			case "M":
				result += "M " + Math.round(cmd.x * s) + " " + Math.round(cmd.y * ys);
				break;
			case "L":
				result += "L " + Math.round(cmd.x * s) + " " + Math.round(cmd.y * ys);
				break;
			case "Q":
				result +=
					"Q " +
					Math.round(cmd.x1 * s) +
					" " +
					Math.round(cmd.y1 * ys) +
					" " +
					Math.round(cmd.x * s) +
					" " +
					Math.round(cmd.y * ys);
				break;
			case "C":
				result +=
					"C " +
					Math.round(cmd.x1 * s) +
					" " +
					Math.round(cmd.y1 * ys) +
					" " +
					Math.round(cmd.x2 * s) +
					" " +
					Math.round(cmd.y2 * ys) +
					" " +
					Math.round(cmd.x * s) +
					" " +
					Math.round(cmd.y * ys);
				break;
			case "Z":
				result += "Z";
				break;
		}
	}

	return result;
}

/**
 * Render options for stroke/fill
 */
export interface RenderOptions {
	flipY?: boolean;
	scale?: number;
	offsetX?: number;
	offsetY?: number;
	fill?: string;
	stroke?: string;
	strokeWidth?: number;
	lineCap?: CanvasLineCap;
	lineJoin?: CanvasLineJoin;
	miterLimit?: number;
}

/**
 * Render path commands to a Canvas 2D context
 */
export function pathToCanvas(
	ctx: CanvasRenderingContext2D | Path2D,
	path: GlyphPath,
	options?: {
		flipY?: boolean;
		scale?: number;
		offsetX?: number;
		offsetY?: number;
	},
): void {
	const scale = options?.scale ?? 1;
	const flipY = options?.flipY ?? true;
	const offsetX = options?.offsetX ?? 0;
	const offsetY = options?.offsetY ?? 0;

	for (let i = 0; i < path.commands.length; i++) {
		const cmd = path.commands[i]!;
		switch (cmd.type) {
			case "M":
				ctx.moveTo(
					cmd.x * scale + offsetX,
					(flipY ? -cmd.y : cmd.y) * scale + offsetY,
				);
				break;
			case "L":
				ctx.lineTo(
					cmd.x * scale + offsetX,
					(flipY ? -cmd.y : cmd.y) * scale + offsetY,
				);
				break;
			case "Q":
				ctx.quadraticCurveTo(
					cmd.x1 * scale + offsetX,
					(flipY ? -cmd.y1 : cmd.y1) * scale + offsetY,
					cmd.x * scale + offsetX,
					(flipY ? -cmd.y : cmd.y) * scale + offsetY,
				);
				break;
			case "C":
				ctx.bezierCurveTo(
					cmd.x1 * scale + offsetX,
					(flipY ? -cmd.y1 : cmd.y1) * scale + offsetY,
					cmd.x2 * scale + offsetX,
					(flipY ? -cmd.y2 : cmd.y2) * scale + offsetY,
					cmd.x * scale + offsetX,
					(flipY ? -cmd.y : cmd.y) * scale + offsetY,
				);
				break;
			case "Z":
				ctx.closePath();
				break;
		}
	}
}

/**
 * Generate an SVG element for a glyph
 */
export function glyphToSVG(
	font: Font,
	glyphId: GlyphId,
	options?: {
		fontSize?: number;
		fill?: string;
		stroke?: string;
		strokeWidth?: number;
	},
): string | null {
	if (!getGlyphPath(font, glyphId)?.bounds) return null;
	return shapedTextToSVG(
		font,
		[{ glyphId, xOffset: 0, yOffset: 0, xAdvance: 0, yAdvance: 0 }],
		options,
	);
}

/**
 * Render shaped text to Canvas
 */
export interface ShapedGlyph {
	glyphId: GlyphId;
	xOffset: number;
	yOffset: number;
	xAdvance: number;
	yAdvance: number;
}

// Convert the design-unit sum without rounding the scale first. Fall back to
// scaling first if the intermediate product overflows.
function scaleDesignUnits(
	units: number,
	fontSize: number,
	unitsPerEm: number,
): number {
	const product = units * fontSize;
	return Number.isFinite(product)
		? product / unitsPerEm
		: units * (fontSize / unitsPerEm);
}

// Keep the pen in design units. For custom advances whose sum exceeds the
// number range, keep its scaled value instead.
type ShapedPen = number | { pixels: number };

function advanceShapedPen(
	pen: ShapedPen,
	advance: number,
	fontSize: number,
	unitsPerEm: number,
): ShapedPen {
	if (typeof pen !== "number") {
		pen.pixels += scaleDesignUnits(advance, fontSize, unitsPerEm);
		return pen;
	}
	const units = pen + advance;
	return Number.isFinite(units)
		? units
		: { pixels: shapedPenPixels(pen, advance, fontSize, unitsPerEm) };
}

function shapedPenPixels(
	pen: ShapedPen,
	offset: number,
	fontSize: number,
	unitsPerEm: number,
): number {
	if (typeof pen !== "number")
		return pen.pixels + scaleDesignUnits(offset, fontSize, unitsPerEm);
	const units = pen + offset;
	return Number.isFinite(units)
		? scaleDesignUnits(units, fontSize, unitsPerEm)
		: scaleDesignUnits(pen, fontSize, unitsPerEm) +
				scaleDesignUnits(offset, fontSize, unitsPerEm);
}

// Apply the glyph position before projection. Folding it into the matrix
// would change the scale used to clamp the perspective divisor.
function glyphProjection(
	project: (x: number, y: number) => SVGPoint,
	scale: number,
	x: number,
	y: number,
) {
	return (u: number, v: number) => project(u * scale + x, -v * scale + y);
}

export function renderShapedText(
	ctx: CanvasRenderingContext2D,
	font: Font,
	glyphs: ShapedGlyph[],
	options?: {
		fontSize?: number;
		x?: number;
		y?: number;
		fill?: string;
		stroke?: string;
		strokeWidth?: number;
		lineCap?: CanvasLineCap;
		lineJoin?: CanvasLineJoin;
		/** 2D affine matrix to apply to glyph coordinates */
		matrix?: Matrix2D;
		/** 3D perspective matrix to apply to glyph coordinates (takes precedence over matrix) */
		matrix3D?: Matrix3x3;
	},
): void {
	const fontSize = options?.fontSize ?? 16;
	const startX = options?.x ?? 0;
	const startY = options?.y ?? 0;
	const fill = options?.fill ?? "black";
	const drawFill = !isNonePaint(fill);
	const strokeWidth = options?.strokeWidth ?? 1;
	// Canvas ignores zero lineWidth assignments and keeps the previous pen.
	const stroke =
		strokeWidth > 0 && options?.stroke && !isNonePaint(options.stroke)
			? options.stroke
			: undefined;
	const matrix = options?.matrix;
	const matrix3D = options?.matrix3D;
	const projectGlyphPoint = matrix3D && createPointProjection(matrix3D);

	const unitsPerEm = font.unitsPerEm;
	const scale = fontSize / unitsPerEm;

	if (drawFill) ctx.fillStyle = fill;
	if (stroke) {
		ctx.strokeStyle = stroke;
		ctx.lineWidth = strokeWidth;
		if (options?.lineCap) ctx.lineCap = options.lineCap;
		if (options?.lineJoin) ctx.lineJoin = options.lineJoin;
	}

	let penX: ShapedPen = 0;
	let penY: ShapedPen = 0;

	for (let i = 0; i < glyphs.length; i++) {
		const glyph = glyphs[i]!;
		const path = getGlyphPath(font, glyph.glyphId);
		if (path) {
			const posX =
				startX + shapedPenPixels(penX, glyph.xOffset, fontSize, unitsPerEm);
			const posY =
				startY - shapedPenPixels(penY, glyph.yOffset, fontSize, unitsPerEm);
			ctx.beginPath();

			if (projectGlyphPoint) {
				const project = glyphProjection(projectGlyphPoint, scale, posX, posY);
				projectedPathToCanvas(ctx, path, project);
			} else if (matrix) {
				// Build combined 2D matrix: translate to position, scale, then apply matrix
				// Combined: matrix * [scale, 0, 0, scale, posX, posY]
				const combined: Matrix2D = [
					matrix[0] * scale,
					matrix[1] * scale,
					matrix[2] * scale,
					matrix[3] * scale,
					matrix[0] * posX + matrix[2] * posY + matrix[4],
					matrix[1] * posX + matrix[3] * posY + matrix[5],
				];
				pathToCanvasWithMatrix(ctx, path, combined);
			} else {
				pathToCanvas(ctx, path, {
					scale,
					flipY: true,
					offsetX: posX,
					offsetY: posY,
				});
			}

			if (drawFill) ctx.fill();
			if (stroke) ctx.stroke();
		}

		penX = advanceShapedPen(penX, glyph.xAdvance, fontSize, unitsPerEm);
		penY = advanceShapedPen(penY, glyph.yAdvance, fontSize, unitsPerEm);
	}
}

type SVGPoint = { x: number; y: number };

// A miter can project farther than half the stroke width. Use the endpoint
// tangents in the same coordinate system as the serialized, transformed path.
export function includeSVGMiters(
	box: BoundingBox,
	path: GlyphPath,
	radius: number,
	project: (x: number, y: number) => SVGPoint,
): void {
	let start = { x: 0, y: 0 };
	let point = start;
	let first: SVGPoint | undefined;
	let prevX = 0;
	let prevY = 0;
	let atVertex = true;

	function include(dx: number, dy: number) {
		const d = 1 + prevX * dx + prevY * dy;
		// SVG's default miter limit is four. Longer joins become bevels.
		if (d < 2 / (4 * 4)) return;
		const k = (prevX * dy > prevY * dx ? radius : -radius) / d;
		const x = point.x + (prevY + dy) * k;
		const y = point.y - (prevX + dx) * k;
		box.xMin = Math.min(box.xMin, x);
		box.yMin = Math.min(box.yMin, y);
		box.xMax = Math.max(box.xMax, x);
		box.yMax = Math.max(box.yMax, y);
	}

	function visit(next: SVGPoint, vertex: boolean) {
		const x = next.x - point.x;
		const y = next.y - point.y;
		const length = Math.hypot(x, y);
		if (length === 0) {
			// Coincident controls contribute no direction.
			atVertex ||= vertex;
			return;
		}
		const dx = x / length;
		const dy = y / length;
		if (!first) first = { x: dx, y: dy };
		else if (atVertex) include(dx, dy);
		prevX = dx;
		prevY = dy;
		point = next;
		atVertex = vertex;
	}

	for (const cmd of path.commands) {
		if (cmd.type === "M") {
			start = point = project(cmd.x, cmd.y);
			first = undefined;
			atVertex = true;
		} else if (cmd.type === "Z") {
			visit(start, true);
			if (first) include(first.x, first.y);
			first = undefined;
		} else {
			if (cmd.type === "Q" || cmd.type === "C")
				visit(project(cmd.x1, cmd.y1), false);
			if (cmd.type === "C") visit(project(cmd.x2, cmd.y2), false);
			visit(project(cmd.x, cmd.y), true);
		}
	}
}

/** @internal Encode a value for a double-quoted SVG attribute. */
export function escapeSVGAttribute(value: string): string {
	// XML normalizes literal tabs and line breaks to spaces. Character
	// references preserve them, including CSS escapes across line breaks.
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll('"', "&quot;")
		.replaceAll("\t", "&#9;")
		.replaceAll("\n", "&#10;")
		.replaceAll("\r", "&#13;");
}

// Match only a single paint keyword, with optional CSS whitespace or comments.
// A comment between two identifiers does not join them into one.
const svgPaintTrivia = /^(?:[ \t\r\n]|\/\*[\s\S]*?\*\/)*/;
const svgPaintEscape = /\\(?:([0-9a-f]{1,6})(?:\r\n|[ \t\r\n])?|([^\r\n]))/gi;
const svgPaintIdentifier = new RegExp(
	`^(?:[a-z]|${svgPaintEscape.source})+`,
	"i",
);

function paintKeyword(value: string): string | null {
	const paint = value.replace(svgPaintTrivia, "");
	const identifier = svgPaintIdentifier.exec(paint)?.[0];
	if (!identifier || paint.slice(identifier.length).replace(svgPaintTrivia, ""))
		return null;
	return identifier
		.replace(svgPaintEscape, (_, hex, character) => {
			if (!hex) return character;
			const code = Number.parseInt(hex, 16);
			return code < 128 ? String.fromCharCode(code) : "\uFFFD";
		})
		.toLowerCase();
}

/** @internal Canvas uses the SVG none keyword to disable fill or stroke. */
export function isNonePaint(value: string): boolean {
	return paintKeyword(value) === "none";
}

/** @internal Stroke radius in output pixels. */
export function svgStrokeRadius(
	stroke: string | undefined,
	width: number,
): number {
	if (!stroke || !width) return 0;
	const keyword = paintKeyword(stroke);
	// initial resets stroke to none, even when a parent specifies paint.
	return keyword === "none" || keyword === "initial" ? 0 : width / 2;
}

/**
 * Generate SVG for shaped text
 */
export function shapedTextToSVG(
	font: Font,
	glyphs: ShapedGlyph[],
	options?: {
		fontSize?: number;
		fill?: string;
		stroke?: string;
		strokeWidth?: number;
		lineCap?: "butt" | "round" | "square";
		lineJoin?: "miter" | "round" | "bevel";
		/** 2D affine matrix to apply to glyph coordinates */
		matrix?: Matrix2D;
		/** 3D perspective matrix to apply to glyph coordinates (takes precedence over matrix) */
		matrix3D?: Matrix3x3;
		/** If true, use native SVG transform attribute instead of transforming path data (2D only) */
		useNativeTransform?: boolean;
	},
): string {
	return textToSVG(font, glyphs, options);
}

function textToSVG(
	font: Font,
	glyphs: ShapedGlyph[],
	options: Parameters<typeof shapedTextToSVG>[2],
	axisCoords?: number[],
): string {
	const fontSize = options?.fontSize ?? 100;
	const fill = escapeSVGAttribute(options?.fill ?? "currentColor");
	const stroke = options?.stroke;
	const strokeWidth = options?.strokeWidth ?? 1;
	const matrix = options?.matrix;
	const matrix3D = options?.matrix3D;
	const projectGlyphPoint = matrix3D && createPointProjection(matrix3D);
	const nativeMatrix: Matrix2D | undefined =
		!matrix3D && matrix && options?.useNativeTransform
			? [matrix[0], matrix[1], matrix[2], matrix[3], 0, 0]
			: undefined;
	const unitsPerEm = font.unitsPerEm;
	const scale = fontSize / unitsPerEm;

	// The matrix serializers write pixel coordinates. Direct paths use 10x units.
	const units = matrix3D || (matrix && !nativeMatrix) ? 1 : SVG_SCALE;
	// Native transforms would scale the pen too. A non-scaling stroke is
	// specified in viewport pixels, independent of the matrix and viewBox.
	const strokeUnits = nativeMatrix ? 1 : units;
	const strokeAttr = stroke
		? ` stroke="${escapeSVGAttribute(stroke)}" stroke-width="${strokeWidth * strokeUnits}"${nativeMatrix ? ' vector-effect="non-scaling-stroke"' : ""}${options?.lineCap ? ` stroke-linecap="${options.lineCap}"` : ""}${options?.lineJoin ? ` stroke-linejoin="${options.lineJoin}"` : ""}`
		: "";

	// A native translation shifts the viewport origin without changing its size.
	const nativeX = nativeMatrix ? matrix![4] * units : 0;
	const nativeY = nativeMatrix ? matrix![5] * units : 0;
	const transformAttr =
		nativeMatrix && matrix
			? ` transform="${matrixToSVGTransform([matrix[0], matrix[1], matrix[2], matrix[3], nativeX, nativeY])}"`
			: "";

	const radius = svgStrokeRadius(stroke, strokeWidth) * units;
	const miters =
		radius && (options?.lineJoin ?? "miter") === "miter"
			? { xMin: Infinity, yMin: Infinity, xMax: -Infinity, yMax: -Infinity }
			: null;
	// Match pathToSVGDirect and keep its integer coordinates when measuring.
	// Converting each edge to pixels first can put an exact width over the next pixel.
	const coord = (v: number, offset: number) =>
		units === SVG_SCALE
			? Math.round(v * (scale * SVG_SCALE) + offset * SVG_SCALE)
			: v * scale + offset;
	let pathsStr = "";
	let penX: ShapedPen = 0;
	let penY: ShapedPen = 0;
	let minX = Infinity;
	let maxX = -Infinity;
	let minY = Infinity;
	let maxY = -Infinity;

	for (let i = 0; i < glyphs.length; i++) {
		const glyph = glyphs[i]!;
		const path = axisCoords
			? getGlyphPathWithVariation(font, glyph.glyphId, axisCoords)
			: getGlyphPath(font, glyph.glyphId);
		if (path?.bounds) {
			const offsetX = shapedPenPixels(
				penX,
				glyph.xOffset,
				fontSize,
				unitsPerEm,
			);
			const offsetY = -shapedPenPixels(
				penY,
				glyph.yOffset,
				fontSize,
				unitsPerEm,
			);

			let pathStr: string;

			if (projectGlyphPoint) {
				const project = glyphProjection(
					projectGlyphPoint,
					scale,
					offsetX,
					offsetY,
				);
				// Count the emitted endpoints and controls. Clamping the perspective
				// divisor can place a vertex outside all four projected corners.
				pathStr = projectedPathToSVG(path, (u, v) => {
					const p = project(u, v);
					minX = Math.min(minX, p.x);
					maxX = Math.max(maxX, p.x);
					minY = Math.min(minY, p.y);
					maxY = Math.max(maxY, p.y);
					return p;
				});
				if (miters) includeSVGMiters(miters, path, radius, project);
			} else if (matrix) {
				// Apply 2D matrix to path coordinates
				const combined: Matrix2D = [
					matrix[0] * scale,
					matrix[1] * scale,
					matrix[2] * scale,
					matrix[3] * scale,
					matrix[0] * offsetX + matrix[2] * offsetY + matrix[4],
					matrix[1] * offsetX + matrix[3] * offsetY + matrix[5],
				];
				pathStr = nativeMatrix
					? pathToSVGDirect(path, scale, offsetX, offsetY)
					: pathToSVGWithMatrix(path, combined);
				if (miters && !nativeMatrix)
					includeSVGMiters(miters, path, radius, (u, v) =>
						transformPoint2D(u, -v, combined),
					);

				// Update bounds with transformed corners
				const b = path.bounds;
				const left = coord(b.xMin, offsetX);
				const top = coord(-b.yMax, offsetY);
				const right = coord(b.xMax, offsetX);
				const bottom = coord(-b.yMin, offsetY);
				const boundsMatrix = nativeMatrix ?? matrix;
				const corners = [
					transformPoint2D(left, top, boundsMatrix),
					transformPoint2D(right, top, boundsMatrix),
					transformPoint2D(left, bottom, boundsMatrix),
					transformPoint2D(right, bottom, boundsMatrix),
				];
				for (let j = 0; j < corners.length; j++) {
					const c = corners[j]!;
					minX = Math.min(minX, c.x);
					maxX = Math.max(maxX, c.x);
					minY = Math.min(minY, c.y);
					maxY = Math.max(maxY, c.y);
				}
			} else {
				// Direct SVG serialization - no intermediate array allocation
				pathStr = pathToSVGDirect(path, scale, offsetX, offsetY);

				// Update bounds
				const b = path.bounds;
				minX = Math.min(minX, coord(b.xMin, offsetX));
				maxX = Math.max(maxX, coord(b.xMax, offsetX));
				minY = Math.min(minY, coord(-b.yMax, offsetY));
				maxY = Math.max(maxY, coord(-b.yMin, offsetY));
			}

			if (miters && units === SVG_SCALE) {
				includeSVGMiters(miters, path, radius, (u, v) => {
					// Native transforms act on rounded direct-path coordinates.
					const px = coord(u, offsetX);
					const py = coord(-v, offsetY);
					return nativeMatrix
						? transformPoint2D(px, py, nativeMatrix)
						: { x: px, y: py };
				});
			}

			// Keep contours together within a glyph, but fill and stroke each
			// glyph independently, just as Canvas does for overlapping marks.
			if (pathStr)
				pathsStr += `  <path d="${pathStr}" fill="${fill}"${strokeAttr}${transformAttr}/>\n`;
		}

		penX = advanceShapedPen(penX, glyph.xAdvance, fontSize, unitsPerEm);
		penY = advanceShapedPen(penY, glyph.yAdvance, fontSize, unitsPerEm);
	}

	if (!pathsStr) {
		return '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
	}

	const left = minX - radius;
	const top = minY - radius;
	const right = maxX + radius;
	const bottom = maxY + radius;
	const x0 = miters ? Math.min(left, miters.xMin) : left;
	const y0 = miters ? Math.min(top, miters.yMin) : top;
	const x1 = miters ? Math.max(right, miters.xMax) : right;
	const y1 = miters ? Math.max(bottom, miters.yMax) : bottom;
	const width = Math.ceil((x1 - x0) / units);
	const height = Math.ceil((y1 - y0) / units);
	const viewBox = `${x0 + nativeX} ${y0 + nativeY} ${width * units} ${height * units}`;

	return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${viewBox}">
${pathsStr}</svg>`;
}

/**
 * Convert GlyphBuffer output to ShapedGlyph array
 */
export function glyphBufferToShapedGlyphs(buffer: GlyphBuffer): ShapedGlyph[] {
	const result: ShapedGlyph[] = [];
	for (let i = 0; i < buffer.infos.length; i++) {
		const info = buffer.infos[i]!;
		const pos = buffer.positions[i];
		if (!pos) continue;
		result.push({
			glyphId: info.glyphId,
			xOffset: pos.xOffset,
			yOffset: pos.yOffset,
			xAdvance: pos.xAdvance,
			yAdvance: pos.yAdvance,
		});
	}
	return result;
}

/**
 * Get glyph path with variable font variation applied
 */
export function getGlyphPathWithVariation(
	font: Font,
	glyphId: GlyphId,
	axisCoords: number[],
): GlyphPath | null {
	const contours = getVariationContours(font, glyphId, axisCoords);
	if (!contours) return null;

	const commands: PathCommand[] = [];
	for (let i = 0; i < contours.length; i++) {
		const contour = contours[i]!;
		for (const command of contourToPath(contour)) commands.push(command);
	}

	let xMin = Infinity;
	let yMin = Infinity;
	let xMax = -Infinity;
	let yMax = -Infinity;
	for (let i = 0; i < contours.length; i++) {
		const contour = contours[i]!;
		for (let j = 0; j < contour.length; j++) {
			const point = contour[j]!;
			if (point.x < xMin) xMin = point.x;
			if (point.y < yMin) yMin = point.y;
			if (point.x > xMax) xMax = point.x;
			if (point.y > yMax) yMax = point.y;
		}
	}
	const bounds = xMin === Infinity ? null : { xMin, yMin, xMax, yMax };

	return { commands, bounds };
}

/**
 * Render shaped text using normalized variation coordinates in fvar axis order.
 */
export function renderShapedTextWithVariation(
	ctx: CanvasRenderingContext2D,
	font: Font,
	glyphs: ShapedGlyph[],
	axisCoords: number[],
	options?: {
		fontSize?: number;
		x?: number;
		y?: number;
		fill?: string;
		stroke?: string;
		strokeWidth?: number;
		lineCap?: CanvasLineCap;
		lineJoin?: CanvasLineJoin;
	},
): void {
	const fontSize = options?.fontSize ?? 16;
	const startX = options?.x ?? 0;
	const startY = options?.y ?? 0;
	const fill = options?.fill ?? "black";
	const drawFill = !isNonePaint(fill);
	const strokeWidth = options?.strokeWidth ?? 1;
	// Canvas ignores zero lineWidth assignments and keeps the previous pen.
	const stroke =
		strokeWidth > 0 && options?.stroke && !isNonePaint(options.stroke)
			? options.stroke
			: undefined;

	const unitsPerEm = font.unitsPerEm;
	const scale = fontSize / unitsPerEm;

	if (drawFill) ctx.fillStyle = fill;
	if (stroke) {
		ctx.strokeStyle = stroke;
		ctx.lineWidth = strokeWidth;
		if (options?.lineCap) ctx.lineCap = options.lineCap;
		if (options?.lineJoin) ctx.lineJoin = options.lineJoin;
	}

	let penX: ShapedPen = 0;
	let penY: ShapedPen = 0;

	for (let i = 0; i < glyphs.length; i++) {
		const glyph = glyphs[i]!;
		const path = getGlyphPathWithVariation(font, glyph.glyphId, axisCoords);
		if (path) {
			const posX =
				startX + shapedPenPixels(penX, glyph.xOffset, fontSize, unitsPerEm);
			const posY =
				startY - shapedPenPixels(penY, glyph.yOffset, fontSize, unitsPerEm);
			ctx.beginPath();
			pathToCanvas(ctx, path, {
				scale,
				flipY: true,
				offsetX: posX,
				offsetY: posY,
			});
			if (drawFill) ctx.fill();
			if (stroke) ctx.stroke();
		}

		penX = advanceShapedPen(penX, glyph.xAdvance, fontSize, unitsPerEm);
		penY = advanceShapedPen(penY, glyph.yAdvance, fontSize, unitsPerEm);
	}
}

/**
 * Generate SVG for shaped text with variable font support
 */
export function shapedTextToSVGWithVariation(
	font: Font,
	glyphs: ShapedGlyph[],
	axisCoords: number[],
	options?: {
		fontSize?: number;
		fill?: string;
		stroke?: string;
		strokeWidth?: number;
		lineCap?: "butt" | "round" | "square";
		lineJoin?: "miter" | "round" | "bevel";
	},
): string {
	return textToSVG(font, glyphs, options, axisCoords);
}

/**
 * Calculate the total advance width of shaped text
 */
export function getTextWidth(
	glyphs: ShapedGlyph[],
	font: Font,
	fontSize: number,
): number {
	const unitsPerEm = font.unitsPerEm;
	let width = 0;
	for (let i = 0; i < glyphs.length; i++) {
		const glyph = glyphs[i]!;
		width += glyph.xAdvance;
	}
	if (Number.isFinite(width))
		return scaleDesignUnits(width, fontSize, unitsPerEm);

	// Replay an overflowing sum with the renderer's pixel pen fallback.
	let pen: ShapedPen = 0;
	for (const glyph of glyphs) {
		pen = advanceShapedPen(pen, glyph.xAdvance, fontSize, unitsPerEm);
	}
	return shapedPenPixels(pen, 0, fontSize, unitsPerEm);
}

/**
 * Create a Path2D object from glyph path
 */
export function createPath2D(
	path: GlyphPath,
	options?: {
		flipY?: boolean;
		scale?: number;
		offsetX?: number;
		offsetY?: number;
	},
): Path2D {
	const p = new Path2D();
	pathToCanvas(p, path, options);
	return p;
}

/**
 * Render path to canvas with 2D affine matrix transformation applied to coordinates
 * The matrix transforms each point before drawing
 */
export function pathToCanvasWithMatrix(
	ctx: CanvasRenderingContext2D | Path2D,
	path: GlyphPath,
	matrix: Matrix2D,
	options?: { flipY?: boolean },
): void {
	const flipY = options?.flipY ?? true;
	const ySign = flipY ? -1 : 1;

	for (let i = 0; i < path.commands.length; i++) {
		const cmd = path.commands[i]!;
		switch (cmd.type) {
			case "M": {
				const p = transformPoint2D(cmd.x, cmd.y * ySign, matrix);
				ctx.moveTo(p.x, p.y);
				break;
			}
			case "L": {
				const p = transformPoint2D(cmd.x, cmd.y * ySign, matrix);
				ctx.lineTo(p.x, p.y);
				break;
			}
			case "Q": {
				const p1 = transformPoint2D(cmd.x1, cmd.y1 * ySign, matrix);
				const p = transformPoint2D(cmd.x, cmd.y * ySign, matrix);
				ctx.quadraticCurveTo(p1.x, p1.y, p.x, p.y);
				break;
			}
			case "C": {
				const p1 = transformPoint2D(cmd.x1, cmd.y1 * ySign, matrix);
				const p2 = transformPoint2D(cmd.x2, cmd.y2 * ySign, matrix);
				const p = transformPoint2D(cmd.x, cmd.y * ySign, matrix);
				ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p.x, p.y);
				break;
			}
			case "Z":
				ctx.closePath();
				break;
		}
	}
}

/**
 * Convert path to SVG with 2D affine matrix transformation applied to coordinates
 */
export function pathToSVGWithMatrix(
	path: GlyphPath,
	matrix: Matrix2D,
	options?: { flipY?: boolean },
): string {
	const flipY = options?.flipY ?? true;
	const ySign = flipY ? -1 : 1;
	let result = "";

	for (let i = 0; i < path.commands.length; i++) {
		const cmd = path.commands[i]!;
		if (i > 0) result += " ";
		switch (cmd.type) {
			case "M": {
				const p = transformPoint2D(cmd.x, cmd.y * ySign, matrix);
				result += "M " + p.x + " " + p.y;
				break;
			}
			case "L": {
				const p = transformPoint2D(cmd.x, cmd.y * ySign, matrix);
				result += "L " + p.x + " " + p.y;
				break;
			}
			case "Q": {
				const p1 = transformPoint2D(cmd.x1, cmd.y1 * ySign, matrix);
				const p = transformPoint2D(cmd.x, cmd.y * ySign, matrix);
				result += "Q " + p1.x + " " + p1.y + " " + p.x + " " + p.y;
				break;
			}
			case "C": {
				const p1 = transformPoint2D(cmd.x1, cmd.y1 * ySign, matrix);
				const p2 = transformPoint2D(cmd.x2, cmd.y2 * ySign, matrix);
				const p = transformPoint2D(cmd.x, cmd.y * ySign, matrix);
				result +=
					"C " +
					p1.x +
					" " +
					p1.y +
					" " +
					p2.x +
					" " +
					p2.y +
					" " +
					p.x +
					" " +
					p.y;
				break;
			}
			case "Z":
				result += "Z";
				break;
		}
	}

	return result;
}

/**
 * Render path to canvas with 3D perspective matrix transformation
 * Uses homogeneous coordinates for perspective projection
 */
export function pathToCanvasWithMatrix3D(
	ctx: CanvasRenderingContext2D | Path2D,
	path: GlyphPath,
	matrix: Matrix3x3,
	options?: { flipY?: boolean },
): void {
	const flipY = options?.flipY ?? true;
	const ySign = flipY ? -1 : 1;
	const project = createPointProjection(matrix);
	projectedPathToCanvas(ctx, path, (x, y) => project(x, y * ySign));
}

/** @internal Draw endpoints and control points in their projected positions. */
export function projectedPathToCanvas(
	ctx: CanvasRenderingContext2D | Path2D,
	path: GlyphPath,
	project: (x: number, y: number) => SVGPoint,
): void {
	for (let i = 0; i < path.commands.length; i++) {
		const cmd = path.commands[i]!;
		switch (cmd.type) {
			case "M": {
				const p = project(cmd.x, cmd.y);
				ctx.moveTo(p.x, p.y);
				break;
			}
			case "L": {
				const p = project(cmd.x, cmd.y);
				ctx.lineTo(p.x, p.y);
				break;
			}
			case "Q": {
				const p1 = project(cmd.x1, cmd.y1);
				const p = project(cmd.x, cmd.y);
				ctx.quadraticCurveTo(p1.x, p1.y, p.x, p.y);
				break;
			}
			case "C": {
				const p1 = project(cmd.x1, cmd.y1);
				const p2 = project(cmd.x2, cmd.y2);
				const p = project(cmd.x, cmd.y);
				ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p.x, p.y);
				break;
			}
			case "Z":
				ctx.closePath();
				break;
		}
	}
}

/**
 * Convert path to SVG with 3D perspective matrix transformation
 * Uses homogeneous coordinates for perspective projection
 */
export function pathToSVGWithMatrix3D(
	path: GlyphPath,
	matrix: Matrix3x3,
	options?: { flipY?: boolean },
): string {
	const flipY = options?.flipY ?? true;
	const ySign = flipY ? -1 : 1;
	const project = createPointProjection(matrix);
	return projectedPathToSVG(path, (x, y) => project(x, y * ySign));
}

function projectedPathToSVG(
	path: GlyphPath,
	project: (x: number, y: number) => SVGPoint,
): string {
	let result = "";

	for (let i = 0; i < path.commands.length; i++) {
		const cmd = path.commands[i]!;
		if (i > 0) result += " ";
		switch (cmd.type) {
			case "M": {
				const p = project(cmd.x, cmd.y);
				result += "M " + p.x + " " + p.y;
				break;
			}
			case "L": {
				const p = project(cmd.x, cmd.y);
				result += "L " + p.x + " " + p.y;
				break;
			}
			case "Q": {
				const p1 = project(cmd.x1, cmd.y1);
				const p = project(cmd.x, cmd.y);
				result += "Q " + p1.x + " " + p1.y + " " + p.x + " " + p.y;
				break;
			}
			case "C": {
				const p1 = project(cmd.x1, cmd.y1);
				const p2 = project(cmd.x2, cmd.y2);
				const p = project(cmd.x, cmd.y);
				result +=
					"C " +
					p1.x +
					" " +
					p1.y +
					" " +
					p2.x +
					" " +
					p2.y +
					" " +
					p.x +
					" " +
					p.y;
				break;
			}
			case "Z":
				result += "Z";
				break;
		}
	}

	return result;
}

/**
 * Apply 2D affine matrix to canvas context using native transform
 * Use ctx.save() before and ctx.restore() after to preserve context state
 */
export function applyMatrixToContext(
	ctx: CanvasRenderingContext2D,
	matrix: Matrix2D,
): void {
	// Canvas transform: (a, b, c, d, e, f)
	// Matrix2D: [a, b, c, d, tx, ty]
	// Canvas expects: [a, b, c, d, e, f] where e=tx, f=ty
	ctx.transform(
		matrix[0],
		matrix[1],
		matrix[2],
		matrix[3],
		matrix[4],
		matrix[5],
	);
}

/**
 * Convert 2D affine matrix to SVG transform attribute string
 * Returns a string like "matrix(a, b, c, d, tx, ty)"
 */
export function matrixToSVGTransform(matrix: Matrix2D): string {
	return `matrix(${matrix[0]} ${matrix[1]} ${matrix[2]} ${matrix[3]} ${matrix[4]} ${matrix[5]})`;
}

/**
 * Direct SVG serialization with transform applied in single pass
 * Avoids creating intermediate PathCommand arrays
 * Outputs at SVG_SCALE (10x) with integer coordinates for performance
 */
export function pathToSVGDirect(
	path: GlyphPath,
	scale: number,
	offsetX: number,
	offsetY: number,
): string {
	let result = "";
	const s = scale * SVG_SCALE;
	const ns = -scale * SVG_SCALE;
	const ox = offsetX * SVG_SCALE;
	const oy = offsetY * SVG_SCALE;

	for (let i = 0; i < path.commands.length; i++) {
		const cmd = path.commands[i]!;
		if (i > 0) result += " ";
		switch (cmd.type) {
			case "M":
				result +=
					"M " + Math.round(cmd.x * s + ox) + " " + Math.round(cmd.y * ns + oy);
				break;
			case "L":
				result +=
					"L " + Math.round(cmd.x * s + ox) + " " + Math.round(cmd.y * ns + oy);
				break;
			case "Q":
				result +=
					"Q " +
					Math.round(cmd.x1 * s + ox) +
					" " +
					Math.round(cmd.y1 * ns + oy) +
					" " +
					Math.round(cmd.x * s + ox) +
					" " +
					Math.round(cmd.y * ns + oy);
				break;
			case "C":
				result +=
					"C " +
					Math.round(cmd.x1 * s + ox) +
					" " +
					Math.round(cmd.y1 * ns + oy) +
					" " +
					Math.round(cmd.x2 * s + ox) +
					" " +
					Math.round(cmd.y2 * ns + oy) +
					" " +
					Math.round(cmd.x * s + ox) +
					" " +
					Math.round(cmd.y * ns + oy);
				break;
			case "Z":
				result += "Z";
				break;
		}
	}

	return result;
}
