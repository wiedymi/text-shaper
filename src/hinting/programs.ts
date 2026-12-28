/**
 * TrueType Hinting Program Execution
 *
 * This module handles the setup and execution of TrueType hinting programs:
 * - fpgm: Font program (executed once when font is loaded)
 * - prep: CVT program (executed when size changes)
 * - glyph: Per-glyph instructions
 */

import {
	runCVTProgram,
	runFontProgram,
	runGlyphProgram,
	setCodeRange,
} from "./interpreter.ts";
import { scaleFUnits } from "./scale.ts";
import {
	CodeRange,
	createExecContext,
	createGlyphZone,
	type ExecContext,
	type Point,
} from "./types.ts";

/**
 * Hinting engine for a font
 */
export interface HintingEngine {
	/** Execution context */
	ctx: ExecContext;
	/** Units per EM from font */
	unitsPerEM: number;
	/** Original CVT values in font units */
	cvtOriginal?: Int32Array;
	/** Scaled CVT baseline after prep */
	cvtBase?: Int32Array;
	/** PREP runs with the render target and hint mode visible to GETINFO. */
	preparedMode?: ExecContext["renderMode"];
	preparedLightMode?: boolean;
	/** Per-size storage, before glyph instructions write to it. */
	storageBase?: Int32Array;
	/** Has fpgm been executed */
	fpgmExecuted: boolean;
	/** Current ppem (prep needs re-run if this changes) */
	currentPpem: number;
}

/**
 * Create a hinting engine for a font
 */
export function createHintingEngine(
	unitsPerEM: number,
	maxStack: number = 256,
	maxStorage: number = 64,
	maxFDefs: number = 64,
	maxTwilightPoints: number = 16,
	cvtValues?: Int32Array,
): HintingEngine {
	const ctx = createExecContext(
		maxStack,
		maxStorage,
		maxFDefs,
		maxFDefs, // maxIDefs
		32, // maxCallStack
		maxTwilightPoints,
	);

	let cvtOriginal: Int32Array | undefined;

	// Initialize CVT if provided
	if (cvtValues) {
		cvtOriginal = new Int32Array(cvtValues);
		ctx.cvt = new Int32Array(cvtValues);
		ctx.cvtSize = cvtValues.length;
	}

	// Initialize twilight zone with all points available
	// Required for fpgm/prep execution that references twilight points
	ctx.twilight.nPoints = maxTwilightPoints;

	// Set zone pointers to twilight zone for fpgm/prep execution
	// These will be redirected to glyph zone during hintGlyph
	ctx.zp0 = ctx.twilight;
	ctx.zp1 = ctx.twilight;
	ctx.zp2 = ctx.twilight;

	return {
		ctx,
		unitsPerEM,
		cvtOriginal,
		fpgmExecuted: false,
		currentPpem: 0,
	};
}

function resetDefinitions(engine: HintingEngine): void {
	engine.fpgmExecuted = false;
	for (const def of engine.ctx.FDefs) def.active = false;
	for (const def of engine.ctx.IDefs) def.active = false;
}

/**
 * Load font program (fpgm table)
 */
export function loadFontProgram(engine: HintingEngine, fpgm: Uint8Array): void {
	resetDefinitions(engine);
	engine.cvtBase = undefined;
	setCodeRange(engine.ctx, CodeRange.Font, fpgm);
}

/**
 * Load CVT program (prep table)
 */
export function loadCVTProgram(engine: HintingEngine, prep: Uint8Array): void {
	// PREP can override font definitions. Their offsets belong to the old
	// bytecode, so reconstruct the font definitions before the next size.
	const { codeRanges, FDefs, IDefs } = engine.ctx;
	if (
		codeRanges.has(CodeRange.CVT) &&
		(FDefs.some((def) => def.active && def.range === CodeRange.CVT) ||
			IDefs.some((def) => def.active && def.range === CodeRange.CVT))
	) {
		resetDefinitions(engine);
	}
	engine.cvtBase = undefined;
	setCodeRange(engine.ctx, CodeRange.CVT, prep);
}

/**
 * Execute fpgm (should be called once after font load)
 */
export function executeFontProgram(engine: HintingEngine): string | null {
	if (engine.fpgmExecuted) return null;

	engine.ctx.error = null;
	runFontProgram(engine.ctx);
	engine.fpgmExecuted = engine.ctx.error === null;

	return engine.ctx.error;
}

/**
 * Set up for a specific size and execute prep if needed
 */
export function setSize(
	engine: HintingEngine,
	ppem: number,
	pointSize: number,
): string | null {
	return prepareSize(engine, ppem, pointSize, (ppem * 64) / engine.unitsPerEM);
}

/** Prepare using a 26.6 scale that can differ from the interpreter's ppem. */
export function prepareSize(
	engine: HintingEngine,
	ppem: number,
	pointSize: number,
	scale: number,
): string | null {
	// Always run fpgm first if not done
	if (!engine.fpgmExecuted) {
		const fpgmError = executeFontProgram(engine);
		if (fpgmError) return fpgmError;
	}

	const scaleFix = Math.round(scale * 0x10000);
	if (
		engine.currentPpem === ppem &&
		(ppem === 0 ||
			(engine.cvtBase &&
				engine.ctx.scaleFix === scaleFix &&
				engine.ctx.pointSize === pointSize * 64 &&
				engine.preparedMode === engine.ctx.renderMode &&
				engine.preparedLightMode === engine.ctx.lightMode))
	)
		return null;

	engine.ctx.scale = scale;
	engine.ctx.scaleFix = scaleFix;
	engine.ctx.ppem = ppem;
	engine.ctx.pointSize = pointSize * 64;
	engine.ctx.grayscale =
		engine.ctx.renderMode !== "mono" && !engine.ctx.lightMode;

	// Scale CVT values from font units to pixels
	scaleCVT(engine.ctx, engine.cvtOriginal);

	// Run prep program
	engine.ctx.error = null;
	runCVTProgram(engine.ctx);
	if (engine.ctx.error) {
		engine.cvtBase = undefined;
		return engine.ctx.error;
	}
	engine.currentPpem = ppem;
	engine.preparedMode = engine.ctx.renderMode;
	engine.preparedLightMode = engine.ctx.lightMode;
	engine.cvtBase = new Int32Array(engine.ctx.cvt);
	engine.storageBase = engine.ctx.storage.slice();

	return engine.ctx.error;
}

/**
 * Scale CVT values from font units to 26.6 pixels
 */
function scaleCVT(ctx: ExecContext, original?: Int32Array): void {
	if (!original) {
		for (let i = 0; i < ctx.cvtSize; i++) {
			ctx.cvt[i] = scaleFUnits(ctx.cvt[i], ctx.scaleFix);
		}
		return;
	}

	for (let i = 0; i < ctx.cvtSize; i++) {
		ctx.cvt[i] = scaleFUnits(original[i]!, ctx.scaleFix);
	}
}

/**
 * Glyph outline for hinting
 */
export interface GlyphOutline {
	/** X coordinates in font units */
	xCoords: number[];
	/** Y coordinates in font units */
	yCoords: number[];
	/** Point flags (bit 0 = on-curve) */
	flags: Uint8Array;
	/** End point indices for each contour */
	contourEnds: number[];
	/** Glyph instructions */
	instructions: Uint8Array;
	/** Left side bearing in font units (for phantom point) */
	lsb?: number;
	/** Advance width in font units (for phantom point) */
	advanceWidth?: number;
	/** Top side bearing in font units (for vertical phantom point) */
	tsb?: number;
	/** Advance height in font units (for vertical phantom point) */
	advanceHeight?: number;
	/** True if glyph is composite */
	isComposite?: boolean;
}

/**
 * Hinted glyph result
 */
export interface HintedGlyph {
	/** Hinted X coordinates in 26.6 pixels */
	xCoords: number[];
	/** Hinted Y coordinates in 26.6 pixels */
	yCoords: number[];
	/** Point flags */
	flags: Uint8Array;
	/** Contour end indices */
	contourEnds: number[];
	/** Error message if hinting failed */
	error: string | null;
}

/**
 * Hint a glyph
 */
export function hintGlyph(
	engine: HintingEngine,
	outline: GlyphOutline,
): HintedGlyph {
	const {
		left: _left,
		right: _right,
		top: _top,
		bottom: _bottom,
		...result
	} = hintGlyphWithMetrics(engine, outline);
	return result;
}

// Preserve 26.6 design precision through scaling, then round to 26.6 pixels.
function scaleVariablePoint(value: number, scaleFix: number): number {
	return Math.floor((scaleFUnits(Math.round(value * 64), scaleFix) + 32) / 64);
}

// A component can supply all four fitted metrics to its parent.
interface PhantomMetrics {
	left: number;
	right: number;
	top: Point;
	bottom: Point;
}

// FreeType's grayscale subpixel interpreter centers both vertical phantoms.
export function verticalPhantomX(ctx: ExecContext, advance: number): number {
	return ctx.lightMode && ctx.renderMode === "gray"
		? Math.trunc(advance / 2)
		: 0;
}

export function hintGlyphWithMetrics(
	engine: HintingEngine,
	outline: GlyphOutline & {
		horizontalOrigin?: number;
		horizontalEnd?: number;
		verticalOrigin?: number;
	},
	source?: "variable" | PhantomMetrics,
): HintedGlyph & PhantomMetrics {
	const variable = source === "variable";
	const assembled = variable ? undefined : source;
	const ctx = engine.ctx;
	const nPoints = outline.xCoords.length;
	const nContours = outline.contourEnds.length;

	// Add phantom points (4 points after glyph points)
	const totalPoints = nPoints + 4;

	// Set up glyph zone
	const zone = createGlyphZone(totalPoints, nContours);
	zone.nPoints = totalPoints;
	zone.nContours = nContours;

	// Scale and copy point coordinates
	const scalePoint = variable ? scaleVariablePoint : scaleFUnits;
	for (let i = 0; i < nPoints; i++) {
		const x = assembled
			? outline.xCoords[i]
			: scalePoint(outline.xCoords[i], ctx.scaleFix);
		const y = assembled
			? outline.yCoords[i]
			: scalePoint(outline.yCoords[i], ctx.scaleFix);

		zone.org[i].x = x;
		zone.org[i].y = y;
		zone.cur[i].x = x;
		zone.cur[i].y = y;
		zone.orus[i].x = variable
			? Math.round(outline.xCoords[i])
			: outline.xCoords[i];
		zone.orus[i].y = variable
			? Math.round(outline.yCoords[i])
			: outline.yCoords[i];
		// The coordinate encoding bits in glyf overlap the interpreter's touch flags.
		zone.tags[i] = outline.flags[i] & 1;
	}

	// Set up phantom points (for horizontal/vertical metrics)
	// Point n: origin (xMin - lsb, 0)
	// Point n+1: advance width point (origin.x + advanceWidth, 0)
	// Point n+2: top origin (verticalX, yMax + tsb)
	// Point n+3: bottom point (verticalX, top - advanceHeight)

	// Calculate xMin from outline for phantom point positioning
	let xMin = Infinity;
	let yMax = -Infinity;
	for (let i = 0; i < nPoints; i++) {
		if (zone.orus[i].x < xMin) xMin = zone.orus[i].x;
		if (zone.orus[i].y > yMax) yMax = zone.orus[i].y;
	}
	if (!Number.isFinite(xMin)) xMin = 0;
	if (!Number.isFinite(yMax)) yMax = 0;

	const lsb = outline.lsb ?? 0;
	const advW = outline.advanceWidth ?? 0;
	const origin = outline.horizontalOrigin ?? xMin - lsb;
	const end = outline.horizontalEnd ?? origin + advW;

	// Phantom point 0: horizontal origin
	const pp0x = assembled?.left ?? scalePoint(origin, ctx.scaleFix);
	zone.org[nPoints].x = pp0x;
	zone.org[nPoints].y = 0;
	zone.cur[nPoints].x = pp0x;
	zone.cur[nPoints].y = 0;
	zone.orus[nPoints].x =
		assembled?.left ?? (variable ? Math.round(origin) : origin);
	zone.orus[nPoints].y = 0;
	zone.tags[nPoints] = 0;

	// Phantom point 1: advance width
	const pp1x = assembled?.right ?? scalePoint(end, ctx.scaleFix);
	zone.org[nPoints + 1].x = pp1x;
	zone.org[nPoints + 1].y = 0;
	zone.cur[nPoints + 1].x = pp1x;
	zone.cur[nPoints + 1].y = 0;
	zone.orus[nPoints + 1].x =
		assembled?.right ?? (variable ? Math.round(end) : end);
	zone.orus[nPoints + 1].y = 0;
	zone.tags[nPoints + 1] = 0;

	// Only use a vertical origin when vertical metrics are supplied.
	const verticalX = verticalPhantomX(ctx, advW);
	// For a font, the origin uses the original glyf header's yMax, before
	// variation or component fitting. A raw outline can instead supply a TSB.
	const verticalY =
		outline.verticalOrigin ??
		(outline.tsb === undefined && outline.advanceHeight === undefined
			? 0
			: yMax + (outline.tsb ?? 0));
	for (let i = nPoints + 2; i < totalPoints; i++) {
		const first = i === nPoints + 2;
		const point = first ? assembled?.top : assembled?.bottom;
		const x = point?.x ?? verticalX;
		const y =
			point?.y ??
			(first ? verticalY : verticalY - (outline.advanceHeight ?? 0));
		zone.orus[i].x = x;
		zone.orus[i].y = variable ? Math.round(y) : y;
		zone.org[i].x = zone.cur[i].x = point ? x : scaleFUnits(x, ctx.scaleFix);
		zone.org[i].y = zone.cur[i].y = point ? y : scalePoint(y, ctx.scaleFix);
	}

	// Pixel grid rounding during loading sends negative ties toward +infinity.
	zone.cur[nPoints].x = Math.round(pp0x / 64) * 64;
	zone.cur[nPoints + 1].x = Math.round(pp1x / 64) * 64;
	for (let i = nPoints + 2; i < totalPoints; i++) {
		zone.cur[i].y = Math.round(zone.cur[i].y / 64) * 64;
	}

	// Copy contour ends
	for (let i = 0; i < nContours; i++) {
		zone.contours[i] = outline.contourEnds[i];
	}

	// Set up context
	ctx.pts = zone;
	ctx.zp0 = zone;
	ctx.zp1 = zone;
	ctx.zp2 = zone;

	// PREP initializes the twilight zone once per size. Keep its points here.
	ctx.isComposite = outline.isComposite ?? false;
	ctx.backwardCompatibility =
		ctx.lightMode && !(ctx.defaultGS.instructControl & 4) ? 4 : 0;
	if (engine.cvtBase) {
		ctx.cvt.set(engine.cvtBase);
	}
	if (engine.storageBase) ctx.storage.set(engine.storageBase);
	ctx.error = null;
	const inhibitGridFitting = (ctx.defaultGS.instructControl & 1) !== 0;
	if (!inhibitGridFitting && outline.instructions.length > 0) {
		runGlyphProgram(ctx, outline.instructions);
	}

	// Outlines without a bearing retain their input coordinate space.
	// Otherwise measure from the left phantom, using the unrounded origin
	// when the program or the rendering mode suppresses horizontal fitting.
	const keepMetrics = inhibitGridFitting || ctx.backwardCompatibility;
	const left = keepMetrics ? pp0x : zone.cur[nPoints].x;
	const right = keepMetrics ? pp1x : zone.cur[nPoints + 1].x;
	const vertical = keepMetrics ? zone.org : zone.cur;
	const originX = assembled || outline.lsb !== undefined ? left : 0;
	let flags = outline.flags;
	const xCoords = new Array<number>(nPoints);
	const yCoords = new Array<number>(nPoints);

	for (let i = 0; i < nPoints; i++) {
		// Publish on-curve changes without leaking the interpreter's touch bits.
		if ((zone.tags[i]! ^ flags[i]!) & 1) {
			if (flags === outline.flags) flags = new Uint8Array(flags);
			flags[i] ^= 1;
		}
		xCoords[i] = zone.cur[i].x - originX;
		yCoords[i] = zone.cur[i]?.y;
	}

	return {
		left,
		right,
		top: vertical[nPoints + 2],
		bottom: vertical[nPoints + 3],
		xCoords,
		yCoords,
		flags,
		contourEnds: outline.contourEnds,
		error: ctx.error,
	};
}

/**
 * Convert hinted coordinates from 26.6 to floating point pixels
 */
export function hintedToPixels(coords: number[]): number[] {
	return coords.map((c) => c / 64);
}
