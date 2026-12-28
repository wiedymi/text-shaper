/**
 * High-level rasterization API
 */

import {
	applyAdvanceDelta,
	variationAdvanceDelta,
	variationLeftBearing,
} from "../font/face.ts";
import { contourBounds, type Font } from "../font/font.ts";
import {
	applyVariationDeltas,
	CompositeFlag,
	type CompositeGlyph,
	type Contour,
	type SimpleGlyph,
	shouldScaleComponentOffset,
} from "../font/tables/glyf.ts";
import { applyCvar, type PointDelta, parseCvar } from "../font/tables/gvar.ts";
import { HeadFlags } from "../font/tables/head.ts";
import { getVerticalMetrics } from "../font/tables/vmtx.ts";
import { getAdvanceHeightDelta, getTsbDelta } from "../font/tables/vvar.ts";
import {
	createHintingEngine,
	type HintedGlyph,
	type HintingEngine,
	hintGlyphWithMetrics,
	loadCVTProgram,
	loadFontProgram,
	prepareSize,
	verticalPhantomX,
} from "../hinting/programs.ts";
import { scaleFUnits } from "../hinting/scale.ts";
import { getTwilightSelections } from "../hinting/types.ts";
import {
	type Matrix2D,
	type Matrix3x3,
	resolvePathBounds,
	scaleOutline,
} from "../render/outline-transform.ts";
import {
	contourToPath,
	type GlyphPath,
	getGlyphPath,
	getVariationContours,
	STROKE_OVERLAP,
} from "../render/path.ts";
import {
	buildGlyphPoints26,
	GlyphVariation,
	getRasterDeltas,
	glyphVariation,
	scaleComponentOffset,
	transformAxis,
} from "../render/truetype.ts";
import { type GlyphId, tag } from "../types.ts";
import {
	ensureAssRasterWasmReady,
	fillAssPathWasm,
	isAssRasterWasmEnabled,
} from "./ass-wasm/index.ts";
import { transformBitmap2D, transformBitmap3D } from "./bitmap-utils.ts";
import {
	ensureFillWasmReady,
	fillGlyphGrayWasm,
	isFillWasmEnabled,
} from "./fill-wasm/index.ts";
import { ONE_PIXEL } from "./fixed-point.ts";
import { GrayRaster, RASTER_BAND_HEIGHT } from "./gray-raster.ts";
import {
	decomposeContours,
	decomposePath,
	getFillRuleFromFlags,
} from "./outline-decompose.ts";
import { resolveFontHeight, resolveFontSize } from "./size.ts";
import {
	type Bitmap,
	createBitmap,
	FillRule,
	type GlyphRasterizeOptions,
	type HintTarget,
	PixelMode,
	type RasterizedGlyph,
	type RasterizeOptions,
	type TextRasterizeOptions,
} from "./types.ts";

/** Cached hinting engines per font */
type FontHintingEngine = HintingEngine & {
	cvar?: ReturnType<typeof parseCvar>;
};
const hintingEngineCache = new WeakMap<Font, FontHintingEngine>();
const cvarTag = tag("cvar");

/** Shared GrayRaster instance for reuse (avoids 2KB allocation per glyph) */
let sharedRaster: GrayRaster | null = null;

/** One-time init of the optional WASM fill fast path (idempotent, self-verifies). */
let fillWasmInitDone = false;
function initFillWasm(): void {
	if (fillWasmInitDone) return;
	fillWasmInitDone = true;
	ensureFillWasmReady();
}

let assRasterWasmInitDone = false;
function initAssRasterWasm(): void {
	if (assRasterWasmInitDone) return;
	assRasterWasmInitDone = true;
	ensureAssRasterWasmReady();
}

// --- optional fill profiler (dev/bench only; default off, one branch when off).
// Accumulates wall time + call count for the single-band gray fill (subdivision
// + wasm/scalar sweep) so callers can report "fill ms/frame".
let fillProfileOn = false;
let fillProfileMs = 0;
let fillProfileCount = 0;
export function setFillProfiling(on: boolean): void {
	fillProfileOn = on;
}
export function resetFillProfile(): void {
	fillProfileMs = 0;
	fillProfileCount = 0;
}
export function getFillProfile(): { ms: number; count: number } {
	return { ms: fillProfileMs, count: fillProfileCount };
}

/** Get or create shared rasterizer */
function getSharedRaster(): GrayRaster {
	if (!sharedRaster) sharedRaster = new GrayRaster();
	return sharedRaster;
}

function resolveHintLightMode(
	hintTarget: HintTarget,
	pixelMode: PixelMode,
): boolean {
	if (hintTarget === "light") return true;
	if (hintTarget === "normal") return false;
	return pixelMode === PixelMode.Gray;
}

/** Shared bitmap buffer for reuse */
let sharedBuffer: Uint8Array | null = null;
let sharedBufferSize = 0;

/** Get or create shared buffer, reusing if possible */
function getSharedBuffer(size: number): Uint8Array {
	if (size <= sharedBufferSize && sharedBuffer) {
		sharedBuffer.fill(0, 0, size);
		return sharedBuffer;
	}
	// Allocate new buffer (with some extra capacity for future reuse)
	const allocSize = Math.max(size, 4096);
	sharedBuffer = new Uint8Array(allocSize);
	sharedBufferSize = allocSize;
	return sharedBuffer;
}

/** Create bitmap with shared buffer */
function createBitmapShared(
	width: number,
	height: number,
	pixelMode: PixelMode,
): Bitmap {
	width = Math.ceil(width);
	height = Math.ceil(height);
	const bytesPerPixel =
		pixelMode === PixelMode.RGBA
			? 4
			: pixelMode === PixelMode.LCD || pixelMode === PixelMode.LCD_V
				? 3
				: pixelMode === PixelMode.Mono
					? 0.125
					: 1;
	const pitch =
		pixelMode === PixelMode.Mono
			? Math.ceil(width / 8)
			: Math.ceil(width * bytesPerPixel);
	const size = pitch * height;
	const buffer = getSharedBuffer(size);

	return {
		width,
		rows: height,
		pitch,
		buffer: buffer.subarray(0, size),
		pixelMode,
		numGrays: pixelMode === PixelMode.Mono ? 2 : 256,
	};
}

type FittedGlyph = ReturnType<typeof hintGlyphWithMetrics>;

interface CachedHint {
	glyphId: GlyphId;
	bearing: number;
	advance: number;
	vertical: ReturnType<typeof verticalMetrics>;
	outline: FittedGlyph | null;
	components?: CachedHint[];
}

const hintedGlyphCache = new WeakMap<Font, Map<string, CachedHint | null>>();

// Keep device outlines at different sizes under one per-font limit.
// A font can stay live while a document visits thousands of glyphs.
const MAX_COVERAGE_PATHS = 256;
const glyphCoveragePaths = new WeakMap<
	Font,
	Map<string, { outline: HintedGlyph | null; path: GlyphPath }>
>();

// Metric tables can be edited after fitting. Even a blank component can
// supply the parent with phantom points.
function hasCurrentMetrics(font: Font, cached: CachedHint): boolean {
	if (
		font.leftSideBearing(cached.glyphId) !== cached.bearing ||
		font.advanceWidth(cached.glyphId) !== cached.advance
	)
		return false;
	// The glyph header is unchanged, so compare the vertical inputs without yMax.
	const vertical = verticalMetrics(font, cached.glyphId, 0);
	if (
		vertical.top !== cached.vertical.top ||
		vertical.height !== cached.vertical.height
	)
		return false;
	if (cached.components) {
		for (const component of cached.components) {
			if (!hasCurrentMetrics(font, component)) return false;
		}
	}
	return true;
}

function roundOffsetToGrid(value26: number): number {
	return Math.round(value26 / 64) * 64;
}

// TrueType vertical phantom positions in design units. Without vmtx, use
// the typographic ascender and descender, falling back to hhea.
function verticalMetrics(
	font: Font,
	glyphId: GlyphId,
	yMax: number,
	axisCoords?: number[],
	deltas?: PointDelta[],
) {
	const vmtx = font.vmtx;
	const os2 = vmtx ? null : font.os2;
	const metric = vmtx && getVerticalMetrics(vmtx, glyphId);
	let top = metric
		? yMax + metric.topSideBearing
		: (os2?.sTypoAscender ?? font.ascender ?? 0);
	const height = metric
		? metric.advanceHeight
		: Math.abs(top - (os2?.sTypoDescender ?? font.descender ?? 0));
	let heightDelta: number | undefined;
	if (metric && axisCoords && font.vvar) {
		top += getTsbDelta(font.vvar, glyphId, axisCoords);
		heightDelta = getAdvanceHeightDelta(font.vvar, glyphId, axisCoords);
	} else if (deltas) {
		// The final two gvar deltas move the top and bottom independently.
		const dy = deltas[deltas.length - 2]!.y;
		top += dy;
		heightDelta = dy - deltas[deltas.length - 1]!.y;
	}
	return {
		top,
		height: metric
			? applyAdvanceDelta(height, heightDelta)
			: height + (heightDelta ?? 0),
	};
}

function scalePhantoms(
	engine: HintingEngine,
	font: Font,
	glyphId: GlyphId,
	xMin: number | undefined,
	yMax: number,
	deltas: PointDelta[] | undefined,
	axisCoords?: number[],
) {
	const lsb = font.leftSideBearing(glyphId);
	const phantoms = deltas && !font.hvar ? deltas : undefined;
	const first = phantoms ? phantoms.length - 4 : 0;
	const leftDelta = phantoms?.[first]?.x ?? 0;
	const origin = (xMin ?? lsb) - lsb + leftDelta;
	const baseAdvance = font.advanceWidth(glyphId);
	const advance = applyAdvanceDelta(
		baseAdvance,
		phantoms
			? phantoms[first + 1]!.x - leftDelta
			: axisCoords && variationAdvanceDelta(font, glyphId, axisCoords),
	);
	const { ctx } = engine;
	const vertical = verticalMetrics(font, glyphId, yMax, axisCoords, deltas);
	const x = scaleFUnits(
		verticalPhantomX(ctx, phantoms ? baseAdvance : advance),
		ctx.scaleFix,
	);
	return {
		left: scaleFUnits(origin, ctx.scaleFix),
		right: scaleFUnits(origin + advance, ctx.scaleFix),
		top: { x, y: scaleFUnits(vertical.top, ctx.scaleFix) },
		bottom: { x, y: scaleFUnits(vertical.top - vertical.height, ctx.scaleFix) },
	};
}

function hintCompositeGlyph(
	engine: HintingEngine,
	font: Font,
	glyphId: GlyphId,
	glyph: CompositeGlyph,
	fontSize: number,
	pointSize: number,
	depth: number,
	axisCoords?: number[],
	componentHints?: CachedHint[],
): FittedGlyph | null {
	if (depth > 16 || glyph.components.length === 0) return null;

	const deltas = getRasterDeltas(font, glyphId, glyph, axisCoords);
	let { left, right, top, bottom } = scalePhantoms(
		engine,
		font,
		glyphId,
		glyph.xMin,
		glyph.yMax,
		deltas,
		axisCoords,
	);
	const control = engine.ctx.defaultGS.instructControl;
	const light = engine.ctx.lightMode && !(control & 4);
	const xCoords: number[] = [];
	const yCoords: number[] = [];
	const flags: number[] = [];
	const contourEnds: number[] = [];
	const parentPoints: { x: number; y: number }[] = [];
	let pointIndex = 0;

	for (let i = 0; i < glyph.components.length; i++) {
		const component = glyph.components[i]!;
		const hinted = getCachedHintedGlyph(
			engine,
			font,
			component.glyphId,
			fontSize,
			pointSize,
			depth + 1,
			axisCoords,
			componentHints,
		);
		if (!hinted) {
			// Fall back to the complete unhinted outline, including this component.
			return null;
		}

		if (component.flags & CompositeFlag.UseMyMetrics) {
			left = hinted.left;
			right = hinted.right;
			top = hinted.top;
			bottom = hinted.bottom;
		}
		if (hinted.xCoords.length === 0) continue;
		const [a, b, c, d] = component.transform;
		const hasXY = (component.flags & CompositeFlag.ArgsAreXYValues) !== 0;

		let dx26 = 0;
		let dy26 = 0;

		if (hasXY) {
			const dx = component.arg1 + (deltas?.[i]?.x ?? 0);
			const dy = component.arg2 + (deltas?.[i]?.y ?? 0);
			const scaleFix = engine.ctx.scaleFix;
			if (shouldScaleComponentOffset(component.flags)) {
				dx26 = scaleComponentOffset(a * dx + c * dy, scaleFix);
				dy26 = scaleComponentOffset(b * dx + d * dy, scaleFix);
			} else {
				dx26 = scaleFUnits(dx, scaleFix);
				dy26 = scaleFUnits(dy, scaleFix);
			}
			if (!(control & 1) && component.flags & CompositeFlag.RoundXYToGrid) {
				if (!light) dx26 = roundOffsetToGrid(dx26);
				dy26 = roundOffsetToGrid(dy26);
			}
		} else {
			const parentIndex = component.arg1;
			const compIndex = component.arg2;
			if (
				parentIndex >= 0 &&
				parentIndex < parentPoints.length &&
				compIndex >= 0 &&
				compIndex < hinted.xCoords.length
			) {
				const parentPoint = parentPoints[parentIndex]!;
				const x = hinted.xCoords[compIndex]! + hinted.left;
				const y = hinted.yCoords[compIndex]!;
				const compX = transformAxis(a, x, c, y);
				const compY = transformAxis(b, x, d, y);
				dx26 = parentPoint.x - compX;
				dy26 = parentPoint.y - compY;
			}
		}

		for (let j = 0; j < hinted.xCoords.length; j++) {
			// Components are placed before subtracting the final glyph origin.
			const hx = hinted.xCoords[j]! + hinted.left;
			const hy = hinted.yCoords[j]!;
			const x = transformAxis(a, hx, c, hy) + dx26;
			const y = transformAxis(b, hx, d, hy) + dy26;
			xCoords.push(x);
			yCoords.push(y);
			flags.push(hinted.flags[j] ?? 0);
			parentPoints.push({ x, y });
		}

		for (let j = 0; j < hinted.contourEnds.length; j++) {
			contourEnds.push(pointIndex + hinted.contourEnds[j]!);
		}
		pointIndex += hinted.xCoords.length;
	}

	const points = {
		xCoords,
		yCoords,
		flags: new Uint8Array(flags),
		contourEnds,
	};
	if (xCoords.length > 0 && glyph.instructions.length > 0) {
		return hintGlyphWithMetrics(
			engine,
			{ ...points, instructions: glyph.instructions, isComposite: true },
			{ left, right, top, bottom },
		);
	}
	if (left) {
		for (let i = 0; i < xCoords.length; i++) xCoords[i] -= left;
	}
	return { ...points, left, right, top, bottom, error: null };
}

function prepareVariation(
	engine: FontHintingEngine,
	font: Font,
	coords: number[],
	axisCoords?: number[],
): void {
	let i = 0;
	while (i < coords.length && coords[i] === (axisCoords?.[i] ?? 0)) i++;
	if (i === coords.length) return;

	const values = engine.cvtOriginal;
	if (values?.length && !engine.cvar) {
		const reader = font.getTableReader(cvarTag);
		engine.cvar = reader ? parseCvar(reader, coords.length, values.length) : [];
	}
	// Callers may reuse and mutate the same array for the next glyph.
	for (; i < coords.length; i++) coords[i] = axisCoords?.[i] ?? 0;
	if (values && engine.cvar?.length) {
		values.set(font.cvtTable!.values);
		if (axisCoords) applyCvar(engine.cvar, coords, values);
	}
	// PREP can read the axes even when the font has no cvar table.
	engine.cvtBase = undefined;
}

/** Get cached hinted glyph or compute and cache it */
function getCachedHintedGlyph(
	engine: FontHintingEngine,
	font: Font,
	glyphId: GlyphId,
	fontSize: number,
	pointSize: number,
	depth: number = 0,
	axisCoords?: number[],
	parentHints?: CachedHint[],
): FittedGlyph | null {
	const ppem = Math.round(fontSize);
	const roundedScale = (ppem * 64) / font.unitsPerEm;
	const scale =
		(font.head?.flags ?? 0) & HeadFlags.ForcePPEMToInteger
			? roundedScale
			: (fontSize * 64) / font.unitsPerEm;
	const scaleFix = Math.round(scale * 0x10000);
	// MPS writes the size to an Int32Array, truncating fractional 26.6 units.
	const pointKey = Math.trunc(pointSize * 64);
	const key = `${glyphId}:${ppem}:${scaleFix}:${pointKey}:${engine.ctx.renderMode}:${engine.ctx.lightMode ? "light" : "full"}`;
	// A nondefault instance must neither read nor replace the default outline.
	let cache = axisCoords ? undefined : hintedGlyphCache.get(font);
	if (!axisCoords && !cache) {
		cache = new Map();
		hintedGlyphCache.set(font, cache);
	}

	const cached = cache?.get(key);
	const useCache =
		cached === null || (cached && hasCurrentMetrics(font, cached));
	const { ctx } = engine;
	// A size change runs PREP and resets the twilight zone. A cached outline
	// cannot skip that change once this font has used the zone.
	if (!depth && (!useCache || getTwilightSelections(ctx))) {
		if (ctx.variationCoords) {
			prepareVariation(engine, font, ctx.variationCoords, axisCoords);
		}
		if (prepareSize(engine, ppem, pointSize, scale)) return null;
	}
	if (useCache) {
		if (cached) parentHints?.push(cached);
		return cached?.outline ?? null;
	}

	// When PREP disables fitting, keep the requested scale unless the font
	// explicitly requires integer ppem.
	if (
		(ctx.defaultGS.instructControl & 1) !== 0 &&
		scaleFix !== Math.round(roundedScale * 0x10000)
	) {
		return null;
	}

	const glyph = font.getGlyph(glyphId);
	if (!glyph) {
		cache?.set(key, null);
		return null;
	}

	const twilightSelections = getTwilightSelections(ctx);
	let hinted: FittedGlyph | null;
	let componentHints: CachedHint[] | undefined;
	if (glyph.type === "composite") {
		if (cache) componentHints = [];
		hinted = hintCompositeGlyph(
			engine,
			font,
			glyphId,
			glyph,
			fontSize,
			pointSize,
			depth,
			axisCoords,
			componentHints,
		);
	} else if (glyph.type === "empty" || glyph.contours.length === 0) {
		// A blank child can supply all four phantom points to a composite.
		const deltas = getRasterDeltas(font, glyphId, glyph, axisCoords);
		hinted = {
			...scalePhantoms(engine, font, glyphId, 0, 0, deltas, axisCoords),
			xCoords: [],
			yCoords: [],
			flags: new Uint8Array(0),
			contourEnds: [],
			error: null,
		};
	} else {
		const outline = glyphToOutline(font, glyphId, glyph, axisCoords);
		hinted =
			outline &&
			hintGlyphWithMetrics(
				engine,
				outline,
				axisCoords ? "variable" : undefined,
			);
	}
	if (hinted?.error) hinted = null;
	// Readers depend on earlier glyphs, and writers must run on each draw.
	// The same restriction applies if a composite's component used the zone.
	if (cache && getTwilightSelections(ctx) === twilightSelections) {
		const entry = {
			glyphId,
			bearing: font.leftSideBearing(glyphId),
			advance: font.advanceWidth(glyphId),
			vertical: verticalMetrics(font, glyphId, 0),
			outline: hinted,
			components: componentHints,
		};
		cache.set(key, entry);
		parentHints?.push(entry);
	}
	return hinted;
}

/** Get or create hinting engine for a font */
function getHintingEngine(font: Font): FontHintingEngine | null {
	if (!font.isTrueType || !font.hasHinting) return null;

	let engine = hintingEngineCache.get(font);
	if (engine) return engine;

	const cvt = font.cvtTable;
	const cvtValues = cvt ? new Int32Array(cvt.values) : undefined;

	const maxp = font.maxp;
	engine = createHintingEngine(
		font.unitsPerEm,
		// Some fonts report zero but still push operands in PREP. FreeType
		// reserves an extra 32 slots beyond the declared stack size.
		"maxStackElements" in maxp ? maxp.maxStackElements + 32 : 256,
		"maxStorage" in maxp ? maxp.maxStorage : 64,
		// The engine reserves the same capacity for FDEF and IDEF.
		// FreeType keeps at least 64 slots for fonts that understate the count.
		"maxFunctionDefs" in maxp
			? Math.max(64, maxp.maxFunctionDefs, maxp.maxInstructionDefs ?? 0)
			: 64,
		"maxTwilightPoints" in maxp ? maxp.maxTwilightPoints : 16,
		cvtValues,
	);

	const axes = font.fvar?.axes.length;
	if (axes) engine.ctx.variationCoords = new Array<number>(axes).fill(0);

	const fpgm = font.fpgm;
	if (fpgm) loadFontProgram(engine, fpgm.instructions);

	const prep = font.prep;
	if (prep) loadCVTProgram(engine, prep.instructions);

	hintingEngineCache.set(font, engine);
	return engine;
}

/** Convert TrueType glyph to outline for hinting */
function glyphToOutline(
	font: Font,
	glyphId: GlyphId,
	glyph: SimpleGlyph,
	axisCoords?: number[],
) {
	const deltas = getRasterDeltas(font, glyphId, glyph, axisCoords);
	const contours = deltas
		? applyVariationDeltas(glyph.contours, deltas)
		: glyph.contours;
	if (!contours?.length) return null;

	const xCoords: number[] = [];
	const yCoords: number[] = [];
	const flags: number[] = [];
	const contourEnds: number[] = [];

	// Without HVAR the first two gvar phantoms can each move by a
	// fraction of a font unit. Keep both displacements until scaling.
	let horizontalOrigin: number | undefined;
	let horizontalEnd: number | undefined;
	let advanceWidth = font.advanceWidth(glyphId);
	let lsb: number;
	if (deltas && !font.hvar) {
		const left = deltas[deltas.length - 4]!.x;
		lsb = font.leftSideBearing(glyphId);
		horizontalOrigin = (glyph.xMin ?? lsb) - lsb + left;
		// The vertical phantoms still use the original advance for centering.
		horizontalEnd =
			horizontalOrigin +
			applyAdvanceDelta(advanceWidth, deltas[deltas.length - 3]!.x - left);
	} else {
		lsb = axisCoords
			? variationLeftBearing(font, glyphId, axisCoords, contours)
			: font.leftSideBearing(glyphId);
		if (axisCoords) {
			advanceWidth = applyAdvanceDelta(
				advanceWidth,
				variationAdvanceDelta(font, glyphId, axisCoords),
			);
		}
	}

	let pointIndex = 0;
	for (let i = 0; i < contours.length; i++) {
		const contour = contours[i]!;
		for (let j = 0; j < contour.length; j++) {
			const point = contour[j]!;
			xCoords.push(point.x);
			yCoords.push(point.y);
			flags.push(point.onCurve ? 1 : 0);
			pointIndex++;
		}
		contourEnds.push(pointIndex - 1);
	}

	const vertical = verticalMetrics(
		font,
		glyphId,
		glyph.yMax,
		axisCoords,
		deltas,
	);
	return {
		xCoords,
		yCoords,
		flags: new Uint8Array(flags),
		contourEnds,
		instructions: glyph.instructions,
		lsb,
		advanceWidth,
		horizontalOrigin,
		horizontalEnd,
		verticalOrigin: vertical.top,
		advanceHeight: vertical.height,
	};
}

/**
 * Decompose hinted glyph to rasterizer.
 * Mirrors FT_Outline_Decompose: a contour starting with an off-curve point
 * begins at the last point (if on-curve) or at the first/last midpoint
 * (both off-curve), and every contour closes back to its start point so
 * no winding leaks across scanlines.
 */
function decomposeHintedGlyph(
	raster: Pick<GrayRaster, "moveTo" | "lineTo" | "conicTo">,
	hinted: HintedGlyph,
	offsetX: number,
	offsetY: number,
): void {
	const { xCoords, yCoords, flags, contourEnds } = hinted;
	const offX = Math.round(offsetX * 256);
	const offY = Math.round(offsetY * 256);

	let first = 0;
	for (let c = 0; c < contourEnds.length; c++) {
		const last = contourEnds[c]!;
		if (last < first) {
			first = last + 1;
			continue;
		}

		// Convert 26.6 to rasterizer format (shift left 2 for 26.8), flip Y
		let start = first;
		let limit = last;
		let startX: number;
		let startY: number;

		if ((flags[first]! & 1) !== 0) {
			startX = ((xCoords[first]! << 2) | 0) + offX;
			startY = ((-yCoords[first]! << 2) | 0) + offY;
			start = first + 1;
		} else if ((flags[last]! & 1) !== 0) {
			// First point is off-curve: start at the on-curve last point,
			// which is consumed as the start instead of walked
			startX = ((xCoords[last]! << 2) | 0) + offX;
			startY = ((-yCoords[last]! << 2) | 0) + offY;
			limit = last - 1;
		} else {
			// First and last both off-curve: start at their midpoint
			startX = (((xCoords[first]! + xCoords[last]!) << 1) | 0) + offX;
			startY = (((-yCoords[first]! - yCoords[last]!) << 1) | 0) + offY;
		}

		raster.moveTo(startX, startY);

		let closed = false;
		let i = start;
		while (i <= limit) {
			if ((flags[i]! & 1) !== 0) {
				raster.lineTo(
					((xCoords[i]! << 2) | 0) + offX,
					((-yCoords[i]! << 2) | 0) + offY,
				);
				i++;
				continue;
			}

			// Off-curve conic control: consume following points until an
			// on-curve endpoint; past the contour end, close back to start
			let cx = ((xCoords[i]! << 2) | 0) + offX;
			let cy = ((-yCoords[i]! << 2) | 0) + offY;
			i++;
			for (;;) {
				if (i > limit) {
					raster.conicTo(cx, cy, startX, startY);
					closed = true;
					break;
				}
				const onCurve = (flags[i]! & 1) !== 0;
				const nx = ((xCoords[i]! << 2) | 0) + offX;
				const ny = ((-yCoords[i]! << 2) | 0) + offY;
				i++;
				if (onCurve) {
					raster.conicTo(cx, cy, nx, ny);
					break;
				}
				// Two consecutive off-curve points: split at implicit midpoint
				raster.conicTo(cx, cy, (cx + nx) >> 1, (cy + ny) >> 1);
				cx = nx;
				cy = ny;
			}
			if (closed) break;
		}

		if (!closed) {
			raster.lineTo(startX, startY);
		}

		first = last + 1;
	}
}

function sameGlyphGeometry(a: HintedGlyph, b: HintedGlyph): boolean {
	return (
		a === b ||
		(a.xCoords.length === b.xCoords.length &&
			a.contourEnds.length === b.contourEnds.length &&
			a.xCoords.every(
				(x, i) =>
					x === b.xCoords[i] &&
					a.yCoords[i] === b.yCoords[i] &&
					a.flags[i] === b.flags[i],
			) &&
			a.contourEnds.every((end, i) => end === b.contourEnds[i]))
	);
}

function glyphCoveragePath(
	font: Font,
	glyphId: GlyphId,
	size: number,
	outline: HintedGlyph | Contour[],
): GlyphPath {
	let paths = glyphCoveragePaths.get(font);
	if (!paths) {
		paths = new Map();
		glyphCoveragePaths.set(font, paths);
	}
	const key = `${glyphId}:${size}`;
	let cached = paths.get(key);
	if (!cached) {
		if (paths.size >= MAX_COVERAGE_PATHS) {
			const oldest = paths.keys().next().value;
			if (oldest !== undefined) paths.delete(oldest);
		}
		cached = { outline: null, path: { commands: [], bounds: null } };
		paths.set(key, cached);
	}

	const isVariation = Array.isArray(outline);
	if (
		!isVariation &&
		cached.outline &&
		sameGlyphGeometry(outline, cached.outline)
	)
		return cached.path;

	const { commands } = cached.path;
	cached.outline = null;
	commands.length = 0;
	if (isVariation) {
		// Rebuild from the current variation, even when the axes are unchanged.
		// The coverage cache checks all coordinates on this stable array before
		// reusing a frame, so changes to source contours are visible too.
		for (const contour of outline) {
			for (const command of contourToPath(contour)) commands.push(command);
		}
		return cached.path;
	}

	// Use the same implied conics and subpixel positions as the ordinary sweep.
	decomposeHintedGlyph(
		{
			moveTo: (x, y) => commands.push({ type: "M", x, y }),
			lineTo: (x, y) => commands.push({ type: "L", x, y }),
			conicTo: (x1, y1, x, y) => commands.push({ type: "Q", x1, y1, x, y }),
		},
		outline,
		0,
		0,
	);
	cached.outline = outline;
	return cached.path;
}

function renderGlyphOutline(
	raster: GrayRaster,
	bitmap: Bitmap,
	outline: HintedGlyph,
	font: Font,
	glyphId: GlyphId,
	size: number,
	offsetX: number,
	offsetY: number,
): void {
	raster.renderWithBands(bitmap, () =>
		decomposeHintedGlyph(raster, outline, offsetX, offsetY),
	);
	const scale = 1 / ONE_PIXEL;
	raster.correctPathCoverage(
		bitmap,
		glyphCoveragePath(font, glyphId, size, outline),
		scale,
		scale,
		offsetX,
		offsetY,
		FillRule.NonZero,
	);
}

/**
 * Rasterize a glyph path to a bitmap
 * @param path Glyph path to rasterize
 * @param options Rasterization options including dimensions, scale, and pixel mode
 * @returns Rendered bitmap of the glyph
 * @throws {RangeError} If a required number is missing or a dimension, scale, or offset is non-finite.
 */
export function rasterizePath(
	path: GlyphPath,
	options: RasterizeOptions,
): Bitmap {
	const {
		width: widthPx,
		height: heightPx,
		offsetX = 0,
		offsetY = 0,
	} = options;
	let scale = options.scale;
	if (
		!Number.isFinite(widthPx) ||
		!Number.isFinite(heightPx) ||
		!Number.isFinite(scale) ||
		!Number.isFinite(offsetX) ||
		!Number.isFinite(offsetY)
	) {
		throw new RangeError(
			"Raster dimensions, scale, and offsets must be finite",
		);
	}
	if (!Number.isFinite(scale * ONE_PIXEL)) {
		// Keep the device coordinates unchanged when the subpixel scale overflows.
		path = scaleOutline(path, ONE_PIXEL);
		scale /= ONE_PIXEL;
	}
	const width = Math.ceil(widthPx);
	const height = Math.ceil(heightPx);
	const {
		pixelMode = PixelMode.Gray,
		fillRule = getFillRuleFromFlags(path),
		flipY = true,
		rasterizer = "freetype",
		out,
	} = options;

	// Create bitmap (non-shared since this is a public API and callers keep
	// references). A caller-owned zeroed `out` buffer of the exact size is
	// reused when supplied, letting hot paths pool transient raster buffers.
	let bitmap: Bitmap;
	if (out !== undefined) {
		const bytesPerPixel =
			pixelMode === PixelMode.RGBA
				? 4
				: pixelMode === PixelMode.LCD || pixelMode === PixelMode.LCD_V
					? 3
					: pixelMode === PixelMode.Mono
						? 0.125
						: 1;
		const pitch =
			pixelMode === PixelMode.Mono
				? Math.ceil(width / 8)
				: Math.ceil(width * bytesPerPixel);
		if (out.length === pitch * height) {
			bitmap = {
				width,
				rows: height,
				pitch,
				buffer: out,
				pixelMode,
				numGrays: pixelMode === PixelMode.Mono ? 2 : 256,
			};
		} else {
			bitmap = createBitmap(width, height, pixelMode);
		}
	} else {
		bitmap = createBitmap(width, height, pixelMode);
	}

	const scaleY = flipY ? -scale : scale;

	if (
		fillRule === FillRule.NonZero &&
		((path.flags ?? 0) & STROKE_OVERLAP) !== 0
	) {
		const profile = height <= RASTER_BAND_HEIGHT && fillProfileOn;
		const start = profile ? performance.now() : 0;
		if (
			getSharedRaster().renderOverlaidStroke(
				bitmap,
				path,
				scale,
				scaleY,
				offsetX,
				offsetY,
			)
		) {
			if (profile) {
				fillProfileMs += performance.now() - start;
				fillProfileCount++;
			}
			return bitmap;
		}
	}

	if (
		rasterizer === "libass" &&
		pixelMode === PixelMode.Gray &&
		fillRule === FillRule.NonZero &&
		bitmap.pitch === width
	) {
		const profile = fillProfileOn;
		const start = profile ? performance.now() : 0;
		initAssRasterWasm();
		if (
			isAssRasterWasmEnabled() &&
			fillAssPathWasm(
				path,
				width,
				height,
				scale,
				offsetX,
				offsetY,
				flipY,
				bitmap.buffer,
			)
		) {
			getSharedRaster().correctPathCoverage(
				bitmap,
				path,
				scale,
				scaleY,
				offsetX,
				offsetY,
				fillRule,
			);
			if (profile) {
				fillProfileMs += performance.now() - start;
				fillProfileCount++;
			}
			return bitmap;
		}
	}

	const raster = getSharedRaster();
	const singleBand = height <= RASTER_BAND_HEIGHT;
	const profile = singleBand && fillProfileOn;
	const tp = profile ? performance.now() : 0;
	// Record the flattened polyline for the optional gray WebAssembly kernel.
	// A dense path may need more cells than the kernel can hold.
	let filled = false;
	if (singleBand && pixelMode === PixelMode.Gray && bitmap.pitch === width) {
		initFillWasm();
		if (isFillWasmEnabled()) {
			let fits: boolean;
			raster.beginRecord();
			try {
				decomposePath(raster, path, scale, offsetX, offsetY, flipY);
			} finally {
				fits = raster.endRecord();
			}
			filled =
				fits &&
				fillGlyphGrayWasm(
					raster.getCmd(),
					raster.getCmdCount(),
					width,
					height,
					fillRule,
					bitmap.buffer,
				);
		}
	}
	if (!filled) {
		raster.renderWithBands(
			bitmap,
			() => decomposePath(raster, path, scale, offsetX, offsetY, flipY),
			undefined,
			fillRule,
		);
	}
	raster.correctPathCoverage(
		bitmap,
		path,
		scale,
		scaleY,
		offsetX,
		offsetY,
		fillRule,
	);
	if (profile) {
		fillProfileMs += performance.now() - tp;
		fillProfileCount++;
	}

	return bitmap;
}

// Match decomposePath and decomposeContours. A 26.6 control box can cut off
// the last subpixel when the outline itself is drawn on the finer raster grid.
function unhintedBounds(box: GlyphPath["bounds"], scale: number) {
	if (!box) return null;
	const s = scale * ONE_PIXEL;
	return {
		minX: Math.floor(Math.round(box.xMin * s) / ONE_PIXEL),
		minY: Math.floor(Math.round(-box.yMax * s) / ONE_PIXEL),
		maxX: Math.ceil(Math.round(box.xMax * s) / ONE_PIXEL),
		maxY: Math.ceil(Math.round(-box.yMin * s) / ONE_PIXEL),
	};
}

/**
 * Rasterize a glyph from a font
 * @param font Font containing the glyph
 * @param glyphId ID of the glyph to rasterize
 * @param fontSize Font size in pixels
 * @param options Optional rendering settings (pixel mode, padding, hinting)
 * @returns A bitmap with bearings, or null when the outline lookup fails.
 * A blank glyph can return a 1 × 1 bitmap with zero bearings.
 */
export function rasterizeGlyph(
	font: Font,
	glyphId: GlyphId,
	fontSize: number,
	options?: GlyphRasterizeOptions,
): RasterizedGlyph | null {
	const padding = options?.padding ?? 0;
	const pixelMode = options?.pixelMode ?? PixelMode.Gray;
	const useHinting = options?.hinting ?? false;
	const hintTarget = options?.hintTarget ?? "auto";
	const sizeMode = options?.sizeMode;
	const effectiveSize = resolveFontSize(font, fontSize, sizeMode);

	// Try hinted rendering if requested
	// Below one rounded pixel per em there is no grid to fit.
	if (useHinting && Math.round(effectiveSize) > 0 && font.hasHinting) {
		const pointSize = sizeMode === "height" ? fontSize : effectiveSize;
		const result = rasterizeHintedGlyph(
			font,
			glyphId,
			effectiveSize,
			padding,
			pixelMode,
			pointSize,
			hintTarget,
		);
		if (result) return result;
	}

	// Fall back to unhinted rendering
	const trueType = rasterizeUnhintedTrueType(
		font,
		glyphId,
		effectiveSize,
		padding,
		pixelMode,
	);
	if (trueType) return trueType;

	const path = getGlyphPath(font, glyphId);
	if (!path) return null;

	const scale = effectiveSize / font.unitsPerEm;

	const bounds = unhintedBounds(resolvePathBounds(path), scale);
	if (!bounds) {
		return {
			bitmap: createBitmap(1, 1, pixelMode),
			bearingX: 0,
			bearingY: 0,
		};
	}

	const width = bounds.maxX - bounds.minX + padding * 2;
	const height = bounds.maxY - bounds.minY + padding * 2;

	if (width <= 0 || height <= 0) {
		return {
			bitmap: createBitmap(1, 1, pixelMode),
			bearingX: 0,
			bearingY: 0,
		};
	}

	const offsetX = -bounds.minX + padding;
	const offsetY = -bounds.minY + padding;

	const bitmap = rasterizePath(path, {
		width,
		height,
		scale,
		offsetX,
		offsetY,
		pixelMode,
		flipY: true,
	});

	return {
		bitmap,
		bearingX: bounds.minX - padding,
		bearingY: -(bounds.minY - padding),
	};
}

/**
 * Rasterize a glyph at normalized coordinates in fvar axis order.
 * A blank outline returns a 1 × 1 bitmap with zero bearings.
 */
export function rasterizeGlyphWithVariation(
	font: Font,
	glyphId: GlyphId,
	fontSize: number,
	axisCoords: number[],
	options?: GlyphRasterizeOptions,
): RasterizedGlyph | null {
	const useHinting = options?.hinting ?? false;
	const hintTarget = options?.hintTarget ?? "auto";
	let hasVariation = false;
	for (let i = 0; i < axisCoords.length; i++) {
		if (axisCoords[i] !== 0) {
			hasVariation = true;
			break;
		}
	}
	if (!hasVariation) {
		return rasterizeGlyph(font, glyphId, fontSize, options);
	}

	const padding = options?.padding ?? 0;
	const pixelMode = options?.pixelMode ?? PixelMode.Gray;
	const sizeMode = options?.sizeMode;
	const effectiveSize = resolveFontSize(font, fontSize, sizeMode);

	if (useHinting && Math.round(effectiveSize) > 0 && font.hasHinting) {
		const pointSize = sizeMode === "height" ? fontSize : effectiveSize;
		const result = rasterizeHintedGlyph(
			font,
			glyphId,
			effectiveSize,
			padding,
			pixelMode,
			pointSize,
			hintTarget,
			axisCoords,
		);
		if (result) return result;
	}

	const trueType = rasterizeUnhintedTrueType(
		font,
		glyphId,
		effectiveSize,
		padding,
		pixelMode,
		axisCoords,
	);
	if (trueType) return trueType;

	const contours = getVariationContours(font, glyphId, axisCoords);
	if (!contours) return null;

	const scale = effectiveSize / font.unitsPerEm;
	const bounds = unhintedBounds(contourBounds(contours), scale);
	if (!bounds) {
		return {
			bitmap: createBitmap(1, 1, pixelMode),
			bearingX: 0,
			bearingY: 0,
		};
	}

	const width = bounds.maxX - bounds.minX + padding * 2;
	const height = bounds.maxY - bounds.minY + padding * 2;
	if (width <= 0 || height <= 0) {
		return {
			bitmap: createBitmap(1, 1, pixelMode),
			bearingX: 0,
			bearingY: 0,
		};
	}

	const bitmap = createBitmap(width, height, pixelMode);
	const raster = getSharedRaster();
	const offsetX = -bounds.minX + padding;
	const offsetY = -bounds.minY + padding;
	raster.renderWithBands(bitmap, () =>
		decomposeContours(raster, contours, scale, offsetX, offsetY, true),
	);

	raster.correctPathCoverage(
		bitmap,
		glyphCoveragePath(font, glyphId, effectiveSize, contours),
		scale,
		-scale,
		offsetX,
		offsetY,
		FillRule.NonZero,
	);

	return {
		bitmap,
		bearingX: bounds.minX - padding,
		bearingY: -(bounds.minY - padding),
	};
}

/**
 * Rasterize a glyph and apply a bitmap transform (2D or 3D)
 */
export function rasterizeGlyphWithTransform(
	font: Font,
	glyphId: GlyphId,
	fontSize: number,
	matrix: Matrix2D | Matrix3x3,
	options?: GlyphRasterizeOptions & {
		/** Translation offset in 26.6 units (applied after matrix) */
		offsetX26?: number;
		/** Translation offset in 26.6 units (applied after matrix) */
		offsetY26?: number;
	},
): RasterizedGlyph | null {
	const raster = rasterizeGlyph(font, glyphId, fontSize, options);
	if (!raster) return null;

	const transformOptions = {
		bearingX: raster.bearingX,
		bearingY: raster.bearingY,
		offsetX26: options?.offsetX26,
		offsetY26: options?.offsetY26,
	};

	if (Array.isArray(matrix[0])) {
		const result = transformBitmap3D(
			raster.bitmap,
			matrix as Matrix3x3,
			transformOptions,
		);
		return result;
	}

	const result = transformBitmap2D(
		raster.bitmap,
		matrix as Matrix2D,
		transformOptions,
	);
	return result;
}

/** Rasterize a glyph with TrueType hinting */
function rasterizeHintedGlyph(
	font: Font,
	glyphId: GlyphId,
	fontSize: number,
	padding: number,
	pixelMode: PixelMode,
	pointSize: number = fontSize,
	hintTarget: HintTarget = "auto",
	axisCoords?: number[],
): RasterizedGlyph | null {
	const engine = getHintingEngine(font);
	if (!engine) return null;

	engine.ctx.lightMode = resolveHintLightMode(hintTarget, pixelMode);
	engine.ctx.renderMode =
		pixelMode === PixelMode.Mono
			? "mono"
			: pixelMode === PixelMode.LCD
				? "lcd"
				: pixelMode === PixelMode.LCD_V
					? "lcd_v"
					: "gray";
	engine.ctx.grayscale =
		engine.ctx.renderMode !== "mono" && !engine.ctx.lightMode;

	// Get cached hinted glyph (includes outline computation and hinting)
	const hinted = getCachedHintedGlyph(
		engine,
		font,
		glyphId,
		fontSize,
		pointSize,
		0,
		axisCoords,
	);
	if (!hinted) return null;

	// Calculate bounds from hinted coordinates (26.6 fixed point)
	// Keep in 26.6 format, divide once at end (batch conversion)
	const xCoords = hinted.xCoords;
	const yCoords = hinted.yCoords;
	let minX26 = xCoords[0];
	let minY26 = yCoords[0];
	let maxX26 = xCoords[0];
	let maxY26 = yCoords[0];
	for (let i = 1; i < xCoords.length; i++) {
		const x = xCoords[i];
		const y = yCoords[i];
		if (x < minX26) minX26 = x;
		if (x > maxX26) maxX26 = x;
		if (y < minY26) minY26 = y;
		if (y > maxY26) maxY26 = y;
	}

	if (!Number.isFinite(minX26)) {
		return { bitmap: createBitmap(1, 1, pixelMode), bearingX: 0, bearingY: 0 };
	}

	const glyphBounds = axisCoords ? null : font.getGlyphBounds(glyphId);
	if (glyphBounds) {
		const scale = fontSize / font.unitsPerEm;
		const unhintedWidth = (glyphBounds.xMax - glyphBounds.xMin) * scale;
		const unhintedHeight = (glyphBounds.yMax - glyphBounds.yMin) * scale;
		const maxWidth = Math.max(
			unhintedWidth * 8,
			fontSize * 8,
			unhintedWidth + 64,
		);
		const maxHeight = Math.max(
			unhintedHeight * 8,
			fontSize * 8,
			unhintedHeight + 64,
		);

		const hintedWidth = (maxX26 - minX26) / 64;
		const hintedHeight = (maxY26 - minY26) / 64;
		if (hintedWidth > maxWidth || hintedHeight > maxHeight) {
			return null;
		}
	}

	const bMinX = Math.floor(minX26 / 64);
	const bMinY = Math.floor(minY26 / 64);
	const bMaxX = Math.floor((maxX26 + 63) / 64);
	const bMaxY = Math.floor((maxY26 + 63) / 64);
	const width = bMaxX - bMinX + padding * 2;
	const height = bMaxY - bMinY + padding * 2;
	if (width <= 0 || height <= 0) {
		return { bitmap: createBitmap(1, 1, pixelMode), bearingX: 0, bearingY: 0 };
	}

	// Render to shared buffer first, then copy to output bitmap
	const tempBitmap = createBitmapShared(width, height, pixelMode);

	// Reuse shared rasterizer
	const raster = getSharedRaster();

	const offsetX = -bMinX + padding;
	const offsetY = bMaxY + padding;

	renderGlyphOutline(
		raster,
		tempBitmap,
		hinted,
		font,
		glyphId,
		fontSize,
		offsetX,
		offsetY,
	);

	// Copy to owned buffer (shared buffer will be reused on next call)
	const bitmap = createBitmap(width, height, pixelMode);
	bitmap.buffer.set(tempBitmap.buffer);

	return {
		bitmap,
		bearingX: bMinX - padding,
		bearingY: bMaxY + padding,
	};
}

function rasterizeUnhintedTrueType(
	font: Font,
	glyphId: GlyphId,
	effectiveSize: number,
	padding: number,
	pixelMode: PixelMode,
	axisCoords?: number[],
): RasterizedGlyph | null {
	if (!font.isTrueType) return null;
	let coords = axisCoords;
	if (coords) {
		const variation = glyphVariation(font, glyphId, coords);
		if (variation === GlyphVariation.Active) return null;
		// With no active region, use the same points and grid as the default.
		if (variation === GlyphVariation.Inactive) coords = undefined;
	}
	const scale26 = (effectiveSize * 64) / font.unitsPerEm;
	const points = buildGlyphPoints26(
		font,
		glyphId,
		Math.round(scale26 * 0x10000),
		coords,
	);
	if (!points?.xCoords.length) return null;
	const { xCoords, yCoords } = points;
	// Translate once, after placing every component in the parent frame.
	if (points.left) {
		for (let i = 0; i < xCoords.length; i++) xCoords[i] -= points.left;
	}

	let minX26 = xCoords[0]!;
	let minY26 = yCoords[0]!;
	let maxX26 = xCoords[0]!;
	let maxY26 = yCoords[0]!;
	for (let i = 1; i < xCoords.length; i++) {
		const x = xCoords[i]!;
		const y = yCoords[i]!;
		if (x < minX26) minX26 = x;
		if (x > maxX26) maxX26 = x;
		if (y < minY26) minY26 = y;
		if (y > maxY26) maxY26 = y;
	}

	if (!Number.isFinite(minX26)) {
		return { bitmap: createBitmap(1, 1, pixelMode), bearingX: 0, bearingY: 0 };
	}

	const bMinX = Math.floor(minX26 / 64);
	const bMinY = Math.floor(minY26 / 64);
	const bMaxX = Math.floor((maxX26 + 63) / 64);
	const bMaxY = Math.floor((maxY26 + 63) / 64);
	const width = bMaxX - bMinX + padding * 2;
	const height = bMaxY - bMinY + padding * 2;
	if (width <= 0 || height <= 0) {
		return { bitmap: createBitmap(1, 1, pixelMode), bearingX: 0, bearingY: 0 };
	}

	const tempBitmap = createBitmapShared(width, height, pixelMode);
	const raster = getSharedRaster();

	const offsetX = -bMinX + padding;
	const offsetY = bMaxY + padding;
	const hinted: HintedGlyph = {
		xCoords: points.xCoords,
		yCoords: points.yCoords,
		flags: points.flags,
		contourEnds: points.contourEnds,
		error: null,
	};

	renderGlyphOutline(
		raster,
		tempBitmap,
		hinted,
		font,
		glyphId,
		effectiveSize,
		offsetX,
		offsetY,
	);

	const bitmap = createBitmap(width, height, pixelMode);
	bitmap.buffer.set(tempBitmap.buffer);

	return {
		bitmap,
		bearingX: bMinX - padding,
		bearingY: bMaxY + padding,
	};
}

/**
 * Rasterize text using the font's character-to-glyph mapping and nominal advances.
 * @param font Font to use for rendering
 * @param text Text string to rasterize
 * @param fontSize Font size in pixels
 * @param options Optional rendering settings (pixel mode, padding)
 * @returns Bitmap containing rendered text, or null if no glyphs
 */
export function rasterizeText(
	font: Font,
	text: string,
	fontSize: number,
	options?: TextRasterizeOptions,
): Bitmap | null {
	// This would integrate with the shaper
	// For now, simple glyph-by-glyph rendering

	const sizeUnits =
		resolveFontHeight(font, fontSize, options?.sizeMode) ?? font.unitsPerEm;
	const scale = fontSize / sizeUnits;
	// Add nominal advances before scaling. Multiply before dividing so an
	// exact pixel boundary does not pick up error from a precomputed scale.
	const toPixels = (units: number) => (units * fontSize) / sizeUnits;
	const padding = options?.padding ?? 0;
	const pixelMode = options?.pixelMode ?? PixelMode.Gray;

	// Get glyphs for text
	const glyphs: { glyphId: GlyphId; advance: number }[] = [];
	let totalAdvance = 0;
	let minX = 0;
	let maxX = 0;
	let minY = 0;
	let maxY = 0;

	const textArray = [...text];
	for (let i = 0; i < textArray.length; i++) {
		const char = textArray[i]!;
		const codepoint = char.codePointAt(0);
		if (codepoint === undefined) continue;

		const glyphId = font.glyphId(codepoint);
		if (glyphId === undefined) continue;

		const advance = font.advanceWidth(glyphId);
		const path = getGlyphPath(font, glyphId);

		if (path?.bounds) {
			minX = Math.min(minX, totalAdvance + path.bounds.xMin);
			maxX = Math.max(maxX, totalAdvance + path.bounds.xMax);
			minY = Math.min(minY, path.bounds.yMin);
			maxY = Math.max(maxY, path.bounds.yMax);
		}

		glyphs.push({ glyphId, advance });
		totalAdvance += advance;
	}

	if (glyphs.length === 0) return null;

	// Create bitmap
	// Include the nominal advance and overhanging ink. A negative scale
	// reverses the projected edges.
	const startX = toPixels(Math.min(minX, totalAdvance));
	const endX = toPixels(Math.max(maxX, totalAdvance));
	const left = Math.floor(Math.min(startX, endX));
	const width = Math.ceil(Math.max(startX, endX)) - left + padding * 2;
	const height = Math.ceil(Math.abs(toPixels(maxY - minY))) + padding * 2;

	const bitmap = createBitmap(width, height, pixelMode);
	const raster = getSharedRaster();

	// Render each glyph
	let pen = 0;
	const baseline = Math.max(toPixels(minY), toPixels(maxY)) + padding;

	for (let i = 0; i < glyphs.length; i++) {
		const glyph = glyphs[i]!;
		const path = getGlyphPath(font, glyph.glyphId);
		if (path) {
			const x = padding - left + toPixels(pen);
			raster.renderTextGlyph(bitmap, path, scale, x, baseline, i > 0);
		}
		pen += glyph.advance;
	}

	return bitmap;
}

/**
 * Export bitmap to raw RGBA pixels (for WebGL textures, etc.)
 * @param bitmap Source bitmap to convert
 * @returns RGBA pixel array (4 bytes per pixel)
 */
export function bitmapToRGBA(bitmap: Bitmap): Uint8Array {
	// bitmap.width is always the pixel width
	// For LCD mode, pitch = width * 3 (3 bytes per pixel for R, G, B subpixels)
	const isLCD = bitmap.pixelMode === PixelMode.LCD;
	const isLCDV = bitmap.pixelMode === PixelMode.LCD_V;
	const rgba = new Uint8Array(bitmap.width * bitmap.rows * 4);
	const pitch = bitmap.pitch;
	const absPitch = Math.abs(pitch);
	const origin = pitch < 0 ? (bitmap.rows - 1) * absPitch : 0;

	for (let y = 0; y < bitmap.rows; y++) {
		const srcRow = origin + y * pitch;
		for (let x = 0; x < bitmap.width; x++) {
			const dstIdx = (y * bitmap.width + x) * 4;

			if (bitmap.pixelMode === PixelMode.Gray) {
				const srcIdx = srcRow + x;
				const alpha = bitmap.buffer[srcIdx] ?? 0;
				// Black text on white background
				rgba[dstIdx] = 255 - alpha;
				rgba[dstIdx + 1] = 255 - alpha;
				rgba[dstIdx + 2] = 255 - alpha;
				rgba[dstIdx + 3] = 255;
			} else if (bitmap.pixelMode === PixelMode.Mono) {
				const byteIdx = srcRow + (x >> 3);
				const bitIdx = 7 - (x & 7);
				const alpha = ((bitmap.buffer[byteIdx] ?? 0) >> bitIdx) & 1 ? 255 : 0;
				rgba[dstIdx] = 255 - alpha;
				rgba[dstIdx + 1] = 255 - alpha;
				rgba[dstIdx + 2] = 255 - alpha;
				rgba[dstIdx + 3] = 255;
			} else if (isLCD || isLCDV) {
				// LCD/LCD_V: 3 bytes per pixel (R, G, B subpixel coverage)
				const srcIdx = srcRow + x * 3;
				const r = bitmap.buffer[srcIdx] ?? 0;
				const g = bitmap.buffer[srcIdx + 1] ?? 0;
				const b = bitmap.buffer[srcIdx + 2] ?? 0;
				// Black text on white background with subpixel colors
				rgba[dstIdx] = 255 - r;
				rgba[dstIdx + 1] = 255 - g;
				rgba[dstIdx + 2] = 255 - b;
				rgba[dstIdx + 3] = 255;
			} else if (bitmap.pixelMode === PixelMode.RGBA) {
				const srcIdx = srcRow + x * 4;
				rgba[dstIdx] = bitmap.buffer[srcIdx] ?? 0;
				rgba[dstIdx + 1] = bitmap.buffer[srcIdx + 1] ?? 0;
				rgba[dstIdx + 2] = bitmap.buffer[srcIdx + 2] ?? 0;
				rgba[dstIdx + 3] = bitmap.buffer[srcIdx + 3] ?? 0;
			} else {
				// Fallback for other modes (treat as gray mask)
				const srcIdx = srcRow + x;
				const alpha = bitmap.buffer[srcIdx] ?? 0;
				rgba[dstIdx] = 255 - alpha;
				rgba[dstIdx + 1] = 255 - alpha;
				rgba[dstIdx + 2] = 255 - alpha;
				rgba[dstIdx + 3] = 255;
			}
		}
	}

	return rgba;
}

/**
 * Export bitmap to grayscale array
 * @param bitmap Source bitmap to convert
 * @returns Grayscale pixel array (1 byte per pixel)
 */
export function bitmapToGray(bitmap: Bitmap): Uint8Array {
	if (bitmap.pixelMode === PixelMode.Gray && bitmap.pitch === bitmap.width) {
		const size = bitmap.width * bitmap.rows;
		if (bitmap.buffer.length === size) return bitmap.buffer;
		if (bitmap.buffer.length > size) return bitmap.buffer.subarray(0, size);
	}

	const gray = new Uint8Array(bitmap.width * bitmap.rows);
	const pitch = bitmap.pitch;
	const absPitch = Math.abs(pitch);
	const origin = pitch < 0 ? (bitmap.rows - 1) * absPitch : 0;

	for (let y = 0; y < bitmap.rows; y++) {
		const srcRow = origin + y * pitch;
		for (let x = 0; x < bitmap.width; x++) {
			const dstIdx = y * bitmap.width + x;

			if (bitmap.pixelMode === PixelMode.Gray) {
				gray[dstIdx] = bitmap.buffer[srcRow + x] ?? 0;
			} else if (bitmap.pixelMode === PixelMode.Mono) {
				const byteIdx = srcRow + (x >> 3);
				const bitIdx = 7 - (x & 7);
				gray[dstIdx] = ((bitmap.buffer[byteIdx] ?? 0) >> bitIdx) & 1 ? 255 : 0;
			} else if (
				bitmap.pixelMode === PixelMode.LCD ||
				bitmap.pixelMode === PixelMode.LCD_V
			) {
				const srcIdx = srcRow + x * 3;
				const r = bitmap.buffer[srcIdx] ?? 0;
				const g = bitmap.buffer[srcIdx + 1] ?? 0;
				const b = bitmap.buffer[srcIdx + 2] ?? 0;
				gray[dstIdx] = Math.round((r + g + b) / 3);
			} else if (bitmap.pixelMode === PixelMode.RGBA) {
				const srcIdx = srcRow + x * 4;
				// Use alpha as coverage
				gray[dstIdx] = bitmap.buffer[srcIdx + 3] ?? 0;
			}
		}
	}

	return gray;
}

// Re-export bbox
export {
	type BBox,
	evaluateCubic,
	evaluateQuadratic,
	getCubicExtrema,
	getExactBounds,
	getQuadraticExtrema,
} from "./bbox.ts";
// Re-export bitmap utilities
export {
	blendBitmap,
	convertBitmap,
	copyBitmap,
	emboldenBitmap,
	resizeBitmap,
	resizeBitmapBilinear,
} from "./bitmap-utils.ts";
// Re-export blur filters
export {
	blurBitmap,
	boxBlur,
	createGaussianKernel,
	gaussianBlur,
} from "./blur.ts";
// Re-export gradient
export {
	type ColorStop,
	createGradientBitmap,
	type Gradient,
	interpolateGradient,
	type LinearGradient,
	type RadialGradient,
	rasterizePathWithGradient,
} from "./gradient.ts";
// Re-export SDF
export { renderSdf, type SdfOptions } from "./sdf.ts";
// Re-export stroker
export {
	type LineCap,
	type LineJoin,
	type StrokerOptions,
	strokePath,
} from "./stroker.ts";
// Re-export synthetic effects
export {
	condensePath,
	emboldenPath,
	obliquePath,
	transformPath,
} from "./synth.ts";
// Re-export types
export {
	type Bitmap,
	clearBitmap,
	createBitmap,
	createBottomUpBitmap,
	FillRule,
	PixelMode,
	type RasterizedGlyph,
	type RasterizeOptions,
	type Span,
} from "./types.ts";
