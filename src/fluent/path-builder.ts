/**
 * PathBuilder: Fluent builder for vector path operations
 *
 * Transforms are lazy by default - accumulated as matrix until rasterization or .apply()
 */

import type { Font } from "../font/font.ts";
import {
	type AsymmetricStrokeOptions,
	strokeAsymmetric,
	strokeAsymmetricCombined,
} from "../raster/asymmetric-stroke.ts";
import type { Gradient } from "../raster/gradient.ts";
import { type MsdfOptions, renderMsdf } from "../raster/msdf.ts";
import { getPathBounds } from "../raster/outline-decompose.ts";
import {
	rasterizePath,
	rasterizePathWithGradient,
} from "../raster/rasterize.ts";
import { renderSdf, type SdfOptions } from "../raster/sdf.ts";
import {
	type LineCap,
	type LineJoin,
	type StrokerOptions,
	strokePath,
} from "../raster/stroker.ts";
import { condensePath, emboldenPath, obliquePath } from "../raster/synth.ts";
import { PixelMode } from "../raster/types.ts";
import {
	clonePath,
	combinePaths,
	computeControlBox,
	computeDrawableTightBounds,
	computeTightBounds,
	createPointProjection,
	hasPathSegments,
	identity2D,
	type Matrix2D,
	type Matrix3x3,
	multiply2D,
	multiply3x3,
	multiplyProjections,
	perspectiveMatrix,
	projectPositionedOutline,
	rotate2D,
	scale2D,
	shear2D,
	transformOutline2D,
	transformPoint2D,
	translate2D,
} from "../render/outline-transform.ts";
import {
	createPath2D,
	escapeSVGAttribute,
	type GlyphPath,
	type GlyphPathSizeMode,
	getGlyphPath,
	getGlyphPathAtSize,
	getGlyphPathWithVariation,
	includeSVGMiters,
	isNonePaint,
	OutlineFlags,
	pathToCanvas,
	pathToCanvasWithMatrix,
	pathToSVG,
	projectedPathToCanvas,
	SVG_SCALE,
	svgStrokeRadius,
} from "../render/path.ts";
import type { GlyphId } from "../types.ts";
import { BitmapBuilder } from "./bitmap-builder.ts";
import type {
	AutoRasterOptions,
	CanvasOptions,
	RasterOptions,
	SVGElementOptions,
	SVGOptions,
	TransformState,
} from "./types.ts";

function isIdentity2D(m: Matrix2D): boolean {
	return (
		m[0] === 1 &&
		m[1] === 0 &&
		m[2] === 0 &&
		m[3] === 1 &&
		m[4] === 0 &&
		m[5] === 0
	);
}

function affine3x3(m: Matrix2D): Matrix3x3 {
	return [
		[m[0], m[2], m[4]],
		[m[1], m[3], m[5]],
		[0, 0, 1],
	];
}

/**
 * PathBuilder provides a fluent interface for path transformations and rendering
 */
export class PathBuilder {
	private constructor(
		private readonly _path: GlyphPath,
		private readonly _transform: TransformState,
		private readonly _font: Font | null,
		private readonly _afterProjection?: Matrix2D,
		private readonly _previousProjection?: PathBuilder,
		private readonly _leadingAffine = false,
	) {}

	// === Static Factory Methods ===

	/**
	 * Create PathBuilder from a font glyph
	 */
	static fromGlyph(font: Font, glyphId: GlyphId): PathBuilder | null {
		const path = getGlyphPath(font, glyphId);
		if (!path) return null;
		return new PathBuilder(
			path,
			{ matrix2D: identity2D(), matrix3D: null },
			font,
		);
	}

	/**
	 * Create a path from an outline scaled and rounded like FreeType.
	 */
	static fromGlyphAtSize(
		font: Font,
		glyphId: GlyphId,
		sizePx: number,
		mode: GlyphPathSizeMode = "em",
	): PathBuilder | null {
		const path = getGlyphPathAtSize(font, glyphId, sizePx, mode);
		if (!path) return null;
		return new PathBuilder(
			path,
			{ matrix2D: identity2D(), matrix3D: null },
			null, // Coordinates are already in pixels.
		);
	}

	/**
	 * Create PathBuilder from a font glyph with variable font coordinates
	 */
	static fromGlyphWithVariation(
		font: Font,
		glyphId: GlyphId,
		axisCoords: number[],
	): PathBuilder | null {
		const path = getGlyphPathWithVariation(font, glyphId, axisCoords);
		if (!path) return null;
		return new PathBuilder(
			path,
			{ matrix2D: identity2D(), matrix3D: null },
			font,
		);
	}

	/**
	 * Create PathBuilder from an existing GlyphPath
	 */
	static fromPath(path: GlyphPath): PathBuilder {
		return new PathBuilder(
			clonePath(path),
			{ matrix2D: identity2D(), matrix3D: null },
			null,
		);
	}

	/**
	 * Combine multiple PathBuilders into one
	 */
	static combine(...builders: PathBuilder[]): PathBuilder {
		const paths: GlyphPath[] = [];
		let font: Font | null | undefined;
		for (const builder of builders) {
			if (!builder._path.commands.length) continue;
			if (hasPathSegments(builder._path)) {
				font =
					font === undefined || font === builder._font ? builder._font : null;
			}
			paths.push(builder.toPath());
		}
		return new PathBuilder(
			combinePaths(paths),
			{ matrix2D: identity2D(), matrix3D: null },
			font ?? null,
		);
	}

	// === 2D Affine Transforms (Lazy - accumulates matrix) ===

	/**
	 * Scale uniformly or non-uniformly
	 */
	scale(sx: number, sy: number = sx): PathBuilder {
		return this.matrix(scale2D(sx, sy));
	}

	/**
	 * Translate by offset
	 */
	translate(dx: number, dy: number): PathBuilder {
		return this.matrix(translate2D(dx, dy));
	}

	/**
	 * Rotate by angle in radians around origin
	 */
	rotate(angle: number): PathBuilder {
		return this.matrix(rotate2D(angle));
	}

	/**
	 * Rotate by angle in degrees around origin
	 */
	rotateDeg(angleDeg: number): PathBuilder {
		return this.rotate((angleDeg * Math.PI) / 180);
	}

	/**
	 * Shear/skew transformation
	 */
	shear(shearX: number, shearY: number): PathBuilder {
		return this.matrix(shear2D(shearX, shearY));
	}

	/**
	 * Apply italic slant (angle in degrees, typically 12-15 for italic)
	 */
	italic(angleDeg: number): PathBuilder {
		const shearX = Math.tan((angleDeg * Math.PI) / 180);
		return this.shear(shearX, 0);
	}

	/**
	 * Apply custom 2D affine matrix
	 */
	matrix(m: Matrix2D): PathBuilder {
		// A translation folded into a projection is multiplied by the
		// original w, which may differ from the divisor after clamping.
		if (this._transform.matrix3D) {
			const afterProjection: Matrix2D = this._afterProjection
				? multiply2D(m, this._afterProjection)
				: [...m];
			// An identity must not split two consecutive projections.
			return new PathBuilder(
				this._path,
				this._transform,
				this._font,
				isIdentity2D(afterProjection) ? undefined : afterProjection,
				this._previousProjection,
				this._leadingAffine,
			);
		}
		const newMatrix = multiply2D(m, this._transform.matrix2D);
		return new PathBuilder(
			this._path,
			{ ...this._transform, matrix2D: newMatrix },
			this._font,
		);
	}

	/**
	 * Reset transform to identity
	 */
	resetTransform(): PathBuilder {
		return new PathBuilder(
			this._path,
			{ matrix2D: identity2D(), matrix3D: null },
			this._font,
		);
	}

	// === 3D Perspective Transforms (Lazy) ===

	/**
	 * Apply 3x3 perspective matrix
	 */
	perspective(m: Matrix3x3): PathBuilder {
		const [[a, c, tx], [b, d, ty], [u, v, w]] = m;
		const affine = u === 0 && v === 0 && w > 0;
		if (this._transform.matrix3D && affine) {
			return this.matrix([a / w, b / w, c / w, d / w, tx / w, ty / w]);
		}
		// Keep affine placement separate from the projection that follows it.
		// An affine product of real projections still belongs to their stage.
		const separate = this._afterProjection !== undefined || this._leadingAffine;
		const previous = separate ? null : this._transform.matrix3D;
		const newMatrix3D = previous
			? multiplyProjections(m, previous)
			: (m.map((row) => [...row]) as Matrix3x3);
		return new PathBuilder(
			this._path,
			{ ...this._transform, matrix3D: newMatrix3D },
			this._font,
			undefined,
			separate ? this : this._previousProjection,
			affine,
		);
	}

	/**
	 * Translate by the negative vanishing point coordinates times the strength.
	 */
	perspectiveVanish(
		vanishingPointX: number,
		vanishingPointY: number,
		strength: number,
	): PathBuilder {
		const m = perspectiveMatrix(vanishingPointX, vanishingPointY, strength);
		return this.perspective(m);
	}

	// === Path Effects (Eager - applies transform first, modifies path) ===

	/**
	 * Force application of pending transforms
	 * Returns new PathBuilder with transforms applied and reset
	 */
	apply(): PathBuilder {
		const transformed = this.applyTransformToPath();
		return new PathBuilder(
			transformed,
			{ matrix2D: identity2D(), matrix3D: null },
			this._font,
		);
	}

	/**
	 * Synthetic bold/embolden
	 */
	embolden(strength: number): PathBuilder {
		const transformed = this.applyTransformToPath();
		const emboldened = emboldenPath(transformed, strength);
		return new PathBuilder(
			emboldened,
			{ matrix2D: identity2D(), matrix3D: null },
			this._font,
		);
	}

	/**
	 * Horizontal condensing (factor < 1) or expansion (factor > 1)
	 */
	condense(factor: number): PathBuilder {
		const transformed = this.applyTransformToPath();
		const condensed = condensePath(transformed, factor);
		return new PathBuilder(
			condensed,
			{ matrix2D: identity2D(), matrix3D: null },
			this._font,
		);
	}

	/**
	 * Oblique/slant transformation
	 */
	oblique(slant: number): PathBuilder {
		const transformed = this.applyTransformToPath();
		const obliqued = obliquePath(transformed, slant);
		return new PathBuilder(
			obliqued,
			{ matrix2D: identity2D(), matrix3D: null },
			this._font,
		);
	}

	/**
	 * Convert to stroked outline
	 */
	stroke(options: StrokerOptions): PathBuilder;
	stroke(width: number, cap?: LineCap, join?: LineJoin): PathBuilder;
	stroke(
		optionsOrWidth: StrokerOptions | number,
		cap?: LineCap,
		join?: LineJoin,
	): PathBuilder {
		const transformed = this.applyTransformToPath();
		const opts: StrokerOptions =
			typeof optionsOrWidth === "number"
				? { width: optionsOrWidth, lineCap: cap, lineJoin: join }
				: optionsOrWidth;
		const stroked = strokePath(transformed, opts);
		return new PathBuilder(
			stroked,
			{ matrix2D: identity2D(), matrix3D: null },
			this._font,
		);
	}

	/**
	 * Asymmetric stroke with independent X/Y border widths
	 * Returns outer and inner paths
	 */
	strokeAsymmetric(options: AsymmetricStrokeOptions): {
		outer: PathBuilder;
		inner: PathBuilder;
	} {
		const transformed = this.applyTransformToPath();
		const { outer, inner } = strokeAsymmetric(transformed, options);
		return {
			outer: new PathBuilder(
				outer,
				{ matrix2D: identity2D(), matrix3D: null },
				this._font,
			),
			inner: new PathBuilder(
				inner,
				{ matrix2D: identity2D(), matrix3D: null },
				this._font,
			),
		};
	}

	/**
	 * Asymmetric stroke combined (both inner and outer as single fillable path)
	 */
	strokeAsymmetricCombined(options: AsymmetricStrokeOptions): PathBuilder {
		const transformed = this.applyTransformToPath();
		const combined = strokeAsymmetricCombined(transformed, options);
		return new PathBuilder(
			combined,
			{ matrix2D: identity2D(), matrix3D: null },
			this._font,
		);
	}

	// === Bounds & Metrics ===

	/**
	 * Get control box (bounding box of control points)
	 * Note: Returns bounds AFTER applying transforms
	 */
	controlBox(): { xMin: number; yMin: number; xMax: number; yMax: number } {
		const transformed = this.applyTransformToPath();
		return computeControlBox(transformed);
	}

	/**
	 * Get tight bounds (exact bounds considering curve extrema)
	 * Note: Returns bounds AFTER applying transforms
	 */
	tightBounds(): { xMin: number; yMin: number; xMax: number; yMax: number } {
		const transformed = this.applyTransformToPath();
		return computeTightBounds(transformed);
	}

	/**
	 * Get the accumulated 2D transform matrix
	 */
	getTransformMatrix(): Matrix2D {
		return [...this._transform.matrix2D] as Matrix2D;
	}

	/**
	 * Get the accumulated 3D matrix coefficients, before clamped division.
	 */
	getTransformMatrix3D(): Matrix3x3 | null {
		if (!this._transform.matrix3D) return null;
		const stages = this.projectionStages();
		let product: Matrix3x3 | null = null;
		while (stages.length) {
			const stage = stages.pop()!;
			const matrix = stage._transform.matrix3D!;
			product = product ? multiply3x3(matrix, product) : matrix;
			if (stage._afterProjection) {
				product = multiply3x3(affine3x3(stage._afterProjection), product);
			}
		}
		return product!.map((row) => [...row]) as Matrix3x3;
	}

	// === Rasterization (Transition to BitmapBuilder) ===

	/**
	 * Rasterize to bitmap with explicit size
	 */
	rasterize(options: RasterOptions): BitmapBuilder {
		const transformedPath = this.pathForRaster();
		const {
			width = 100,
			height = 100,
			scale = 1,
			offsetX = 0,
			offsetY = 0,
			pixelMode = PixelMode.Gray,
			fillRule,
			flipY = true,
		} = options;

		const bitmap = rasterizePath(transformedPath, {
			width,
			height,
			scale,
			offsetX,
			offsetY,
			pixelMode,
			fillRule,
			flipY,
		});

		const result = BitmapBuilder.adoptBitmapWithBearing(bitmap, 0, 0);
		return options.padding ? result.pad(options.padding) : result;
	}

	/**
	 * Rasterize with auto-computed size from bounds
	 */
	rasterizeAuto(options?: AutoRasterOptions): BitmapBuilder {
		const transformedPath = this.pathForRaster();
		const {
			padding = 1,
			scale = 1,
			pixelMode = PixelMode.Gray,
			fillRule,
			flipY = true,
		} = options ?? {};

		const bounds = getPathBounds(transformedPath, scale, flipY);
		if (!bounds) {
			return BitmapBuilder.create(1, 1, pixelMode);
		}

		const width = bounds.maxX - bounds.minX + padding * 2;
		const height = bounds.maxY - bounds.minY + padding * 2;
		const offsetX = -bounds.minX + padding;
		const offsetY = -bounds.minY + padding;

		const bitmap = rasterizePath(transformedPath, {
			width,
			height,
			scale,
			offsetX,
			offsetY,
			pixelMode,
			fillRule,
			flipY,
		});

		// Freshly rasterized bitmap: adopt without copying.
		return BitmapBuilder.adoptBitmapWithBearing(
			bitmap,
			bounds.minX - padding,
			-(bounds.minY - padding),
		);
	}

	/**
	 * Rasterize with gradient fill
	 */
	rasterizeWithGradient(
		gradient: Gradient,
		options: RasterOptions,
	): BitmapBuilder {
		const transformedPath = this.pathForRaster();
		const {
			width = 100,
			height = 100,
			scale = 1,
			offsetX = 0,
			offsetY = 0,
			pixelMode = PixelMode.Gray,
			fillRule,
			flipY = true,
		} = options;

		const bitmap = rasterizePathWithGradient(transformedPath, gradient, {
			width,
			height,
			scale,
			offsetX,
			offsetY,
			pixelMode,
			fillRule,
			flipY,
		});

		const result = BitmapBuilder.adoptBitmapWithBearing(bitmap, 0, 0);
		return options.padding ? result.pad(options.padding) : result;
	}

	/**
	 * Render as Signed Distance Field (SDF)
	 * Useful for GPU text rendering at any scale
	 */
	toSdf(options: SdfOptions): BitmapBuilder {
		const transformedPath = this.applyTransformToPath();
		const bitmap = renderSdf(transformedPath, options);
		return BitmapBuilder.fromBitmap(bitmap);
	}

	/**
	 * Render as SDF with auto-computed size from bounds
	 */
	toSdfAuto(options?: {
		padding?: number;
		scale?: number;
		spread?: number;
		flipY?: boolean;
	}): BitmapBuilder {
		const transformedPath = this.applyTransformToPath();
		const { padding = 1, scale = 1, spread = 8, flipY = true } = options ?? {};

		const bounds = getPathBounds(transformedPath, scale, flipY);
		if (!bounds) {
			return BitmapBuilder.create(1, 1, PixelMode.Gray);
		}

		const extra = Math.ceil((padding + spread) * 2);
		const width = bounds.maxX - bounds.minX + extra;
		const height = bounds.maxY - bounds.minY + extra;
		const offsetX = -bounds.minX + padding + spread;
		const offsetY = -bounds.minY + padding + spread;

		const bitmap = renderSdf(transformedPath, {
			width,
			height,
			scale,
			offsetX,
			offsetY,
			flipY,
			spread,
		});

		return BitmapBuilder.fromBitmapWithBearing(
			bitmap,
			bounds.minX - padding - spread,
			-(bounds.minY - padding - spread),
		);
	}

	/**
	 * Render as Multi-channel Signed Distance Field (MSDF)
	 * Better quality than SDF for sharp corners
	 */
	toMsdf(options: MsdfOptions): BitmapBuilder {
		const transformedPath = this.applyTransformToPath();
		const bitmap = renderMsdf(transformedPath, options);
		return BitmapBuilder.fromBitmap(bitmap);
	}

	/**
	 * Render as MSDF with auto-computed size from bounds
	 */
	toMsdfAuto(options?: {
		padding?: number;
		scale?: number;
		spread?: number;
		flipY?: boolean;
	}): BitmapBuilder {
		const transformedPath = this.applyTransformToPath();
		const { padding = 1, scale = 1, spread = 8, flipY = true } = options ?? {};

		const bounds = getPathBounds(transformedPath, scale, flipY);
		if (!bounds) {
			return BitmapBuilder.create(1, 1, PixelMode.LCD);
		}

		const extra = Math.ceil((padding + spread) * 2);
		const width = bounds.maxX - bounds.minX + extra;
		const height = bounds.maxY - bounds.minY + extra;
		const offsetX = -bounds.minX + padding + spread;
		const offsetY = -bounds.minY + padding + spread;

		const bitmap = renderMsdf(transformedPath, {
			width,
			height,
			scale,
			offsetX,
			offsetY,
			flipY,
			spread,
		});

		return BitmapBuilder.fromBitmapWithBearing(
			bitmap,
			bounds.minX - padding - spread,
			-(bounds.minY - padding - spread),
		);
	}

	// === Direct Output (applies transforms) ===

	/**
	 * Convert to SVG path data with integer coordinates at 10 times the requested scale.
	 */
	toSVG(options?: SVGOptions): string {
		const { flipY = true, scale = 1 } = options ?? {};

		if (this.hasTransform()) {
			// Apply transform to path coordinates
			const transformed = this.applyTransformToPath();
			return pathToSVG(transformed, { flipY, scale });
		}

		return pathToSVG(this._path, { flipY, scale });
	}

	/**
	 * Convert to full SVG element string
	 */
	toSVGElement(options?: SVGElementOptions): string {
		const {
			fontSize = 100,
			fill = "currentColor",
			stroke,
			strokeWidth = 1,
		} = options ?? {};

		const transformed = this.applyTransformToPath();
		// Apply the same scale in the same order as pathToSVG at half steps.
		const scale =
			(this._font ? fontSize / this._font.unitsPerEm : 1) * SVG_SCALE;
		// Rounding each control point can move a curve past its original
		// extrema. Measure the same integer coordinates we serialize. The
		// transformed commands are private copies, even for the identity.
		for (const cmd of transformed.commands) {
			if (cmd.type === "Z") continue;
			cmd.x = Math.round(cmd.x * scale);
			cmd.y = Math.round(-cmd.y * scale);
			if (cmd.type === "Q" || cmd.type === "C") {
				cmd.x1 = Math.round(cmd.x1 * scale);
				cmd.y1 = Math.round(-cmd.y1 * scale);
			}
			if (cmd.type === "C") {
				cmd.x2 = Math.round(cmd.x2 * scale);
				cmd.y2 = Math.round(-cmd.y2 * scale);
			}
		}
		const bounds = hasPathSegments(transformed)
			? computeDrawableTightBounds(transformed)
			: computeTightBounds(transformed);
		const pad = svgStrokeRadius(stroke, strokeWidth) * SVG_SCALE;
		const box = {
			xMin: Math.floor(bounds.xMin) - pad,
			yMin: Math.floor(bounds.yMin) - pad,
			xMax: Math.ceil(bounds.xMax) + pad,
			yMax: Math.ceil(bounds.yMax) + pad,
		};
		if (pad) includeSVGMiters(box, transformed, pad, (x, y) => ({ x, y }));
		const width = Math.ceil((box.xMax - box.xMin) / SVG_SCALE);
		const height = Math.ceil((box.yMax - box.yMin) / SVG_SCALE);
		// Round only the canvas size. A smaller viewBox would enlarge the ink.
		const viewBox = [
			box.xMin,
			box.yMin,
			width * SVG_SCALE,
			height * SVG_SCALE,
		].join(" ");

		const pathData = pathToSVG(transformed, {
			flipY: false,
			scale: 1 / SVG_SCALE,
		});
		const fillRule =
			(transformed.flags ?? 0) & OutlineFlags.EvenOddFill
				? ' fill-rule="evenodd"'
				: "";
		const strokeAttr = stroke
			? ` stroke="${escapeSVGAttribute(stroke)}" stroke-width="${strokeWidth * SVG_SCALE}"`
			: "";

		return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${viewBox}">
  <path d="${pathData}" fill="${escapeSVGAttribute(fill)}"${fillRule}${strokeAttr}/>
</svg>`;
	}

	/**
	 * Render to canvas context
	 */
	toCanvas(ctx: CanvasRenderingContext2D, options?: CanvasOptions): void {
		const {
			flipY = true,
			scale = 1,
			offsetX = 0,
			offsetY = 0,
			fill = "black",
			stroke,
			strokeWidth = 1,
		} = options ?? {};

		ctx.beginPath();

		const { matrix2D, matrix3D } = this._transform;
		if (this._previousProjection) {
			pathToCanvas(ctx, this.applyTransformToPath(), {
				flipY,
				scale,
				offsetX,
				offsetY,
			});
		} else if (matrix3D) {
			// Canvas offsets must follow division by the clamped w. Baking
			// them into the matrix would multiply them by the original w.
			const project = createPointProjection(matrix3D);
			projectedPathToCanvas(ctx, this._path, (x, y) => {
				const placed = transformPoint2D(x, y, matrix2D);
				const projected = project(placed.x, placed.y);
				const p = this._afterProjection
					? transformPoint2D(projected.x, projected.y, this._afterProjection)
					: projected;
				p.x = p.x * scale + offsetX;
				p.y = (flipY ? -p.y : p.y) * scale + offsetY;
				return p;
			});
		} else if (!isIdentity2D(matrix2D)) {
			const canvas: Matrix2D = [
				scale,
				0,
				0,
				flipY ? -scale : scale,
				offsetX,
				offsetY,
			];
			const combined = multiply2D(canvas, matrix2D);
			if (combined.every(Number.isFinite)) {
				pathToCanvasWithMatrix(ctx, this._path, combined, { flipY: false });
			} else {
				// A combined coefficient can overflow before it reaches a small coordinate.
				pathToCanvas(ctx, this.applyTransformToPath(), {
					flipY,
					scale,
					offsetX,
					offsetY,
				});
			}
		} else {
			pathToCanvas(ctx, this._path, { flipY, scale, offsetX, offsetY });
		}

		if (!isNonePaint(fill)) {
			ctx.fillStyle = fill;
			ctx.fill(
				(this._path.flags ?? 0) & OutlineFlags.EvenOddFill
					? "evenodd"
					: "nonzero",
			);
		}
		if (stroke && strokeWidth > 0 && !isNonePaint(stroke)) {
			ctx.strokeStyle = stroke;
			ctx.lineWidth = strokeWidth;
			ctx.stroke();
		}
	}

	/**
	 * Get Path2D object for canvas
	 */
	toPath2D(options?: { flipY?: boolean; scale?: number }): Path2D {
		const transformed = this.applyTransformToPath();
		return createPath2D(transformed, options);
	}

	/**
	 * Extract the raw GlyphPath (with transforms applied)
	 */
	toPath(): GlyphPath {
		return this.applyTransformToPath();
	}

	/**
	 * Clone this builder
	 */
	clone(): PathBuilder {
		return new PathBuilder(
			clonePath(this._path),
			{
				matrix2D: [...this._transform.matrix2D] as Matrix2D,
				matrix3D: this._transform.matrix3D
					? (this._transform.matrix3D.map((row) => [...row]) as Matrix3x3)
					: null,
			},
			this._font,
			this._afterProjection,
			this._previousProjection,
			this._leadingAffine,
		);
	}

	// === Private Helpers ===

	// Rasterization only reads commands. Keep identity paths stable so
	// repeated draws can reuse their coverage calculations.
	private pathForRaster(): GlyphPath {
		return this.hasTransform() ? this.applyTransformToPath() : this._path;
	}

	/**
	 * Apply accumulated transforms to path
	 */
	private applyTransformToPath(): GlyphPath {
		const { matrix2D, matrix3D } = this._transform;
		if (!matrix3D) return transformOutline2D(this._path, matrix2D);
		if (!this._previousProjection) {
			return this.projectPath(this._path, matrix2D);
		}
		const stages = this.projectionStages();
		let path = stages.pop()!.projectPath(this._path, matrix2D);
		while (stages.length) path = stages.pop()!.projectPath(path);
		return path;
	}

	private projectionStages(): PathBuilder[] {
		const stages: PathBuilder[] = [];
		let stage: PathBuilder | undefined = this;
		while (stage) {
			stages.push(stage);
			stage = stage._previousProjection;
		}
		return stages;
	}

	private projectPath(path: GlyphPath, matrix2D?: Matrix2D): GlyphPath {
		const projected = projectPositionedOutline(
			path,
			this._transform.matrix3D!,
			matrix2D && affine3x3(matrix2D),
		);
		return this._afterProjection
			? transformOutline2D(projected, this._afterProjection)
			: projected;
	}

	/**
	 * Check if there's any non-identity transform
	 */
	private hasTransform(): boolean {
		return (
			this._transform.matrix3D !== null ||
			!isIdentity2D(this._transform.matrix2D)
		);
	}
}
