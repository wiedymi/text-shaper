/**
 * Gradient fill rendering for paths
 */

import type { GlyphPath } from "../render/path.ts";
import { rasterizePath } from "./rasterize.ts";
import {
	type Bitmap,
	createBitmap,
	PixelMode,
	type RasterizeOptions,
} from "./types.ts";

/**
 * Color stop in a gradient (RGBA, 0-255 each)
 */
export interface ColorStop {
	/** Position along gradient, 0.0 to 1.0 */
	offset: number;
	/** RGBA color values, 0-255 each */
	color: [number, number, number, number];
}

/**
 * Linear gradient from point (x0,y0) to (x1,y1)
 */
export interface LinearGradient {
	type: "linear";
	/** Start X coordinate */
	x0: number;
	/** Start Y coordinate */
	y0: number;
	/** End X coordinate */
	x1: number;
	/** End Y coordinate */
	y1: number;
	/** Color stops */
	stops: ColorStop[];
}

/**
 * Radial gradient from center point with radius
 */
export interface RadialGradient {
	type: "radial";
	/** Center X coordinate */
	cx: number;
	/** Center Y coordinate */
	cy: number;
	/** Gradient radius */
	radius: number;
	/** Color stops */
	stops: ColorStop[];
}

/**
 * Gradient type union
 */
export type Gradient = LinearGradient | RadialGradient;

// Squared lengths below this limit lose precision as they approach zero.
const MIN_NORMAL = 2 ** -1022;

function linearPosition(
	gradient: LinearGradient,
	x: number,
	y: number,
): number {
	const { x0, y0, x1, y1 } = gradient;
	let dx = x1 - x0;
	let dy = y1 - y0;
	let px = x - x0;
	let py = y - y0;
	const lengthSquared = dx * dx + dy * dy;
	const dot = px * dx + py * dy;
	if (
		lengthSquared >= MIN_NORMAL &&
		Number.isFinite(lengthSquared) &&
		Number.isFinite(dot)
	) {
		return dot / lengthSquared;
	}

	// An axis perpendicular to the gradient has no effect on its position.
	if (dx === 0) px = 0;
	if (dy === 0) py = 0;

	// Halve before subtraction if a difference exceeds the finite range.
	if (
		!Number.isFinite(
			Math.max(Math.abs(dx), Math.abs(dy), Math.abs(px), Math.abs(py)),
		)
	) {
		px = dx === 0 ? 0 : x / 2 - x0 / 2;
		py = dy === 0 ? 0 : y / 2 - y0 / 2;
		dx = x1 / 2 - x0 / 2;
		dy = y1 / 2 - y0 / 2;
	}

	// Normalize both vectors before taking their dot product.
	const lineScale = Math.max(Math.abs(dx), Math.abs(dy));
	const pointScale = Math.max(Math.abs(px), Math.abs(py));
	if (pointScale === 0) return 0;
	const u = dx / lineScale;
	const v = dy / lineScale;
	const projection =
		(u * (px / pointScale) + v * (py / pointScale)) / (u * u + v * v);
	return pointScale <= lineScale
		? projection * (pointScale / lineScale)
		: (projection * pointScale) / lineScale;
}

/**
 * Interpolate color between two stops
 */
function lerpColor(
	color1: [number, number, number, number],
	color2: [number, number, number, number],
	t: number,
): [number, number, number, number] {
	return [
		Math.round(color1[0] + (color2[0] - color1[0]) * t),
		Math.round(color1[1] + (color2[1] - color1[1]) * t),
		Math.round(color1[2] + (color2[2] - color1[2]) * t),
		Math.round(color1[3] + (color2[3] - color1[3]) * t),
	];
}

/**
 * Get color at position in gradient
 *
 * @param gradient Linear or radial gradient definition
 * @param x X coordinate
 * @param y Y coordinate
 * @returns An independent RGBA color at the position (0-255 each).
 */
export function interpolateGradient(
	gradient: Gradient,
	x: number,
	y: number,
): [number, number, number, number] {
	return sampleGradientColor(gradient, x, y, true);
}

// Bitmap renderers read the stop colors directly to avoid a copy per pixel.
function sampleGradientColor(
	gradient: Gradient,
	x: number,
	y: number,
	copyStopColors = false,
): ColorStop["color"] {
	if (gradient.stops.length === 0) {
		return [0, 0, 0, 0];
	}

	if (gradient.stops.length === 1) {
		return stopColor(gradient.stops[0], copyStopColors);
	}

	let t: number;

	if (gradient.type === "linear") {
		if (gradient.x0 === gradient.x1 && gradient.y0 === gradient.y1) {
			return stopColor(gradient.stops[0], copyStopColors);
		}

		t = linearPosition(gradient, x, y);
	} else if (gradient.radius > 0) {
		const dx = x - gradient.cx;
		const dy = y - gradient.cy;
		const distanceSquared = dx * dx + dy * dy;
		t =
			distanceSquared >= MIN_NORMAL && Number.isFinite(distanceSquared)
				? Math.sqrt(distanceSquared) / gradient.radius
				: Math.hypot(dx / gradient.radius, dy / gradient.radius);
	} else {
		t = 0;
	}

	t = Math.max(0, Math.min(1, t));

	const sortedStops = [...gradient.stops].sort((a, b) => a.offset - b.offset);

	if (t <= sortedStops[0].offset) {
		return stopColor(sortedStops[0], copyStopColors);
	}

	if (t >= sortedStops[sortedStops.length - 1].offset) {
		return stopColor(sortedStops[sortedStops.length - 1], copyStopColors);
	}

	for (let i = 0; i < sortedStops.length - 1; i++) {
		const stop1 = sortedStops[i];
		const stop2 = sortedStops[i + 1];

		if (t >= stop1.offset && t <= stop2.offset) {
			const range = stop2.offset - stop1.offset;
			if (range === 0) {
				return stopColor(stop2, copyStopColors);
			}
			const localT = (t - stop1.offset) / range;
			return lerpColor(stop1.color, stop2.color, localT);
		}
	}

	return stopColor(sortedStops[sortedStops.length - 1], copyStopColors);
}

function stopColor(stop: ColorStop, copy: boolean): ColorStop["color"] {
	return copy ? [...stop.color] : stop.color;
}

/**
 * Create a bitmap filled with gradient (no path)
 *
 * @param width Width in pixels
 * @param height Height in pixels
 * @param gradient Linear or radial gradient definition
 * @returns RGBA bitmap filled with gradient
 */
export function createGradientBitmap(
	width: number,
	height: number,
	gradient: Gradient,
): Bitmap {
	const bitmap = createBitmap(width, height, PixelMode.RGBA);

	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const color = sampleGradientColor(gradient, x, y);
			const idx = y * bitmap.pitch + x * 4;
			bitmap.buffer[idx] = color[0];
			bitmap.buffer[idx + 1] = color[1];
			bitmap.buffer[idx + 2] = color[2];
			bitmap.buffer[idx + 3] = color[3];
		}
	}

	return bitmap;
}

/**
 * Rasterize path with gradient fill
 * First rasterizes path to get coverage mask, then fills with gradient.
 * The `flipY` option defaults to `false`.
 *
 * @param path Glyph path to rasterize
 * @param gradient Linear or radial gradient definition
 * @param options Rasterization options (width, height, scale, etc.)
 * @returns RGBA bitmap with gradient-filled path
 */
export function rasterizePathWithGradient(
	path: GlyphPath,
	gradient: Gradient,
	options: RasterizeOptions,
): Bitmap {
	const { out } = options;

	const coverageBitmap = rasterizePath(path, {
		...options,
		out: undefined,
		pixelMode: PixelMode.Gray,
		flipY: options.flipY ?? false,
	});
	const { width, rows: height } = coverageBitmap;

	const resultBitmap: Bitmap =
		out?.length === width * height * 4
			? {
					width,
					rows: height,
					pitch: width * 4,
					buffer: out,
					pixelMode: PixelMode.RGBA,
					numGrays: 256,
				}
			: createBitmap(width, height, PixelMode.RGBA);

	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const coverage = coverageBitmap.buffer[y * coverageBitmap.pitch + x] ?? 0;

			if (coverage > 0) {
				const color = sampleGradientColor(gradient, x, y);
				const idx = (y * width + x) * 4;

				const alpha = (color[3] * coverage) / 255;

				resultBitmap.buffer[idx] = color[0];
				resultBitmap.buffer[idx + 1] = color[1];
				resultBitmap.buffer[idx + 2] = color[2];
				resultBitmap.buffer[idx + 3] = Math.round(alpha);
			}
		}
	}

	return resultBitmap;
}
