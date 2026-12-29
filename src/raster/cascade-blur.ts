/**
 * Cascade Blur Algorithm
 *
 * High-performance Gaussian blur for large radii using pyramid scaling.
 *
 * The key insight: to blur with large radius efficiently:
 * 1. Scale down the image by factor of 2 (with smooth kernel)
 * 2. Apply blur with smaller kernel on reduced image
 * 3. Scale back up (with smooth kernel)
 *
 * The shrink/expand kernels [1, 5, 10, 10, 5, 1]/32 provide sufficient
 * smoothness to maintain 8-bit precision through multiple cascade levels.
 *
 * Performance: O(n) per pixel regardless of blur radius
 * Traditional Gaussian: O(r) per pixel where r is radius
 */

import { convertBitmap, copyBitmap, getRowOffset } from "./bitmap-utils.ts";
import { gaussianBlurXY } from "./blur.ts";
import { type Bitmap, PixelMode } from "./types.ts";

const PI = Math.PI;

/**
 * Blur method parameters
 */
interface BlurMethod {
	level: number; // Number of cascade levels (shrink/expand)
	radius: number; // Blur kernel radius (4-8)
	coeff: Float32Array; // Kernel coefficients
}

/**
 * Calculate Gaussian distribution values
 */
function calcGauss(res: Float64Array, n: number, r2: number): void {
	const alpha = 0.5 / r2;
	let mul = Math.exp(-alpha);
	const mul2 = mul * mul;
	let cur = Math.sqrt(alpha / PI);

	res[0] = cur;
	cur *= mul;
	res[1] = cur;
	for (let i = 2; i < n; i++) {
		mul *= mul2;
		cur *= mul;
		res[i] = cur;
	}
}

/**
 * Apply coefficient filter (for frequency domain calculations)
 */
function coeffFilter(coeff: Float64Array, n: number, kernel: number[]): void {
	let prev1 = coeff[1];
	let prev2 = coeff[2];
	let prev3 = coeff[3];

	for (let i = 0; i < n; i++) {
		const res =
			coeff[i] * kernel[0] +
			(prev1 + coeff[i + 1]) * kernel[1] +
			(prev2 + coeff[i + 2]) * kernel[2] +
			(prev3 + coeff[i + 3]) * kernel[3];
		prev3 = prev2;
		prev2 = prev1;
		prev1 = coeff[i];
		coeff[i] = res;
	}
}

/**
 * Calculate and invert matrix for least-squares solution
 */
function calcMatrix(
	mat: Float64Array[],
	matFreq: Float64Array,
	n: number,
): void {
	// Build symmetric matrix
	for (let i = 0; i < n; i++) {
		mat[i][i] = matFreq[2 * i + 2] + 3 * matFreq[0] - 4 * matFreq[i + 1];
		for (let j = i + 1; j < n; j++) {
			mat[i][j] = mat[j][i] =
				matFreq[i + j + 2] +
				matFreq[j - i] +
				2 * (matFreq[0] - matFreq[i + 1] - matFreq[j + 1]);
		}
	}

	// Invert using Gauss-Jordan elimination
	for (let k = 0; k < n; k++) {
		const z = 1 / mat[k][k];
		mat[k][k] = 1;
		for (let i = 0; i < n; i++) {
			if (i === k) continue;
			const mul = mat[i][k] * z;
			mat[i][k] = 0;
			for (let j = 0; j < n; j++) {
				mat[i][j] -= mat[k][j] * mul;
			}
		}
		for (let j = 0; j < n; j++) {
			mat[k][j] *= z;
		}
	}
}

/**
 * Calculate optimal blur kernel coefficients
 * Uses least-squares fitting to match desired Gaussian
 */
function calcCoeff(mu: Float64Array, n: number, r2: number, mul: number): void {
	const w = 12096;
	const kernel = [
		(((+3280 / w) * mul + 1092 / w) * mul + 2520 / w) * mul + 5204 / w,
		(((-2460 / w) * mul - 273 / w) * mul - 210 / w) * mul + 2943 / w,
		(((+984 / w) * mul - 546 / w) * mul - 924 / w) * mul + 486 / w,
		(((-164 / w) * mul + 273 / w) * mul - 126 / w) * mul + 17 / w,
	];

	const matFreq = new Float64Array(17);
	matFreq[0] = kernel[0];
	matFreq[1] = kernel[1];
	matFreq[2] = kernel[2];
	matFreq[3] = kernel[3];
	coeffFilter(matFreq, 7, kernel);

	const vecFreq = new Float64Array(12);
	calcGauss(vecFreq, n + 4, r2 * mul);
	coeffFilter(vecFreq, n + 1, kernel);

	const mat: Float64Array[] = [];
	for (let i = 0; i < 8; i++) {
		mat.push(new Float64Array(8));
	}
	calcMatrix(mat, matFreq, n);

	const vec = new Float64Array(8);
	for (let i = 0; i < n; i++) {
		vec[i] = matFreq[0] - matFreq[i + 1] - vecFreq[0] + vecFreq[i + 1];
	}

	for (let i = 0; i < n; i++) {
		let res = 0;
		for (let j = 0; j < n; j++) {
			res += mat[i][j] * vec[j];
		}
		mu[i] = Math.max(0, res);
	}
}

/**
 * Find best blur method for given variance
 */
function findBestMethod(r2: number): BlurMethod {
	const mu = new Float64Array(8);
	let level: number;
	let radius: number;

	if (r2 < 0.5) {
		level = 0;
		radius = 4;
		mu[1] = 0.085 * r2 * r2 * r2;
		mu[0] = 0.5 * r2 - 4 * mu[1];
		mu[2] = mu[3] = 0;
	} else {
		// frexp equivalent: extract exponent
		const sqrtVal = Math.sqrt(0.11569 * r2 + 0.20591047);
		level = Math.floor(Math.log2(sqrtVal)) + 1;
		const frac = sqrtVal / 2 ** level; // frexp mantissa in [0.5, 1)

		const mul = 0.25 ** level;
		radius = 8 - Math.floor((10.1525 + 0.8335 * mul) * (1 - frac));
		radius = Math.max(radius, 4);
		radius = Math.min(radius, 8);
		calcCoeff(mu, radius, r2, mul);
	}

	const coeff = new Float32Array(8);
	for (let i = 0; i < radius; i++) {
		coeff[i] = mu[i];
	}

	return { level, radius, coeff };
}

/**
 * Shrink image horizontally by factor of 2
 * Uses smooth kernel [1, 5, 10, 10, 5, 1]/32
 */
const shrinkWeights = [1, 5, 10, 10, 5, 1];
function shrinkHorz(
	dst: Float32Array,
	src: Float32Array,
	w: number,
	h: number,
	srcStride: number,
	dstStride: number,
): void {
	const newW = Math.floor((w + 5) / 2);

	for (let y = 0; y < h; y++) {
		const srcRow = y * srcStride;
		const dstRow = y * dstStride;

		for (let x = 0; x < newW; x++) {
			// The expanded image is surrounded by transparent pixels.
			let sum = 0;
			for (let k = 0; k < shrinkWeights.length; k++) {
				const sx = x * 2 - 4 + k;
				if (sx >= 0 && sx < w) sum += src[srcRow + sx] * shrinkWeights[k];
			}

			dst[dstRow + x] = sum / 32;
		}
	}
}

/**
 * Shrink image vertically by factor of 2
 */
function shrinkVert(
	dst: Float32Array,
	src: Float32Array,
	w: number,
	h: number,
	srcStride: number,
	dstStride: number,
): void {
	const newH = Math.floor((h + 5) / 2);

	for (let x = 0; x < w; x++) {
		for (let y = 0; y < newH; y++) {
			let sum = 0;
			for (let k = 0; k < shrinkWeights.length; k++) {
				const sy = y * 2 - 4 + k;
				if (sy >= 0 && sy < h)
					sum += src[sy * srcStride + x] * shrinkWeights[k];
			}

			dst[y * dstStride + x] = sum / 32;
		}
	}
}

/**
 * Expand image horizontally by factor of 2
 */
function expandHorz(
	dst: Float32Array,
	src: Float32Array,
	w: number,
	h: number,
	srcStride: number,
	dstStride: number,
): void {
	const newW = w * 2 + 4;

	for (let y = 0; y < h; y++) {
		const srcRow = y * srcStride;
		const dstRow = y * dstStride;

		for (let x = 0; x < newW; x++) {
			const sx = Math.floor(x / 2);
			const prev = sx >= 2 ? src[srcRow + sx - 2] : 0;
			const center = sx >= 1 && sx <= w ? src[srcRow + sx - 1] : 0;
			const next = sx < w ? src[srcRow + sx] : 0;
			dst[dstRow + x] =
				(10 * center + (x & 1 ? prev + 5 * next : 5 * prev + next)) / 16;
		}
	}
}

/**
 * Expand image vertically by factor of 2
 */
function expandVert(
	dst: Float32Array,
	src: Float32Array,
	w: number,
	h: number,
	srcStride: number,
	dstStride: number,
): void {
	const newH = h * 2 + 4;

	for (let x = 0; x < w; x++) {
		for (let y = 0; y < newH; y++) {
			const sy = Math.floor(y / 2);
			const prev = sy >= 2 ? src[(sy - 2) * srcStride + x] : 0;
			const center = sy >= 1 && sy <= h ? src[(sy - 1) * srcStride + x] : 0;
			const next = sy < h ? src[sy * srcStride + x] : 0;
			dst[y * dstStride + x] =
				(10 * center + (y & 1 ? prev + 5 * next : 5 * prev + next)) / 16;
		}
	}
}

/**
 * Apply 1D blur horizontally with computed coefficients
 */
function blurHorz(
	dst: Float32Array,
	src: Float32Array,
	w: number,
	h: number,
	srcStride: number,
	dstStride: number,
	radius: number,
	coeff: Float32Array,
): void {
	const newW = w + 2 * radius;

	for (let y = 0; y < h; y++) {
		const srcRow = y * srcStride;
		const dstRow = y * dstStride;

		for (let x = 0; x < newW; x++) {
			const cx = x - radius;
			const center = cx >= 0 && cx < w ? src[srcRow + cx] : 0;
			let sum = center;
			// Center weight is one minus the sum of both sides.
			for (let i = 1; i <= radius; i++) {
				const left = cx >= i && cx - i < w ? src[srcRow + cx - i] : 0;
				const right = cx + i >= 0 && cx + i < w ? src[srcRow + cx + i] : 0;
				sum += (left + right - 2 * center) * coeff[i - 1];
			}

			dst[dstRow + x] = sum;
		}
	}
}

/**
 * Apply 1D blur vertically with computed coefficients
 */
function blurVert(
	dst: Float32Array,
	src: Float32Array,
	w: number,
	h: number,
	srcStride: number,
	dstStride: number,
	radius: number,
	coeff: Float32Array,
): void {
	const newH = h + 2 * radius;

	for (let x = 0; x < w; x++) {
		for (let y = 0; y < newH; y++) {
			const cy = y - radius;
			const center = cy >= 0 && cy < h ? src[cy * srcStride + x] : 0;
			let sum = center;
			for (let i = 1; i <= radius; i++) {
				const top = cy >= i && cy - i < h ? src[(cy - i) * srcStride + x] : 0;
				const bottom =
					cy + i >= 0 && cy + i < h ? src[(cy + i) * srcStride + x] : 0;
				sum += (top + bottom - 2 * center) * coeff[i - 1];
			}

			dst[y * dstStride + x] = sum;
		}
	}
}

/**
 * Cascade Gaussian blur with asymmetric X/Y radii
 * High-performance blur using pyramid scaling for large radii
 * Converts Mono to Gray. LCD, LCD_V, and RGBA use separable Gaussian blur on a copy.
 * @param bitmap Input bitmap to blur
 * @param radiusX Blur radius along X axis in pixels
 * @param radiusY Blur radius along Y axis in pixels (defaults to radiusX)
 * @returns The input when both radii are zero or less. Otherwise a new bitmap whose dimensions can change.
 */
export function cascadeBlur(
	bitmap: Bitmap,
	radiusX: number,
	radiusY: number = radiusX,
): Bitmap {
	return cascadeBlurWithPadding(bitmap, radiusX, radiusY).bitmap;
}

/** Retain the leading padding for callers that track a glyph origin. */
export function cascadeBlurWithPadding(
	bitmap: Bitmap,
	radiusX: number,
	radiusY: number,
): { bitmap: Bitmap; left: number; top: number } {
	if (radiusX <= 0 && radiusY <= 0) {
		return { bitmap, left: 0, top: 0 };
	}
	if (bitmap.pixelMode === PixelMode.Mono) {
		bitmap = convertBitmap(bitmap, PixelMode.Gray);
	} else if (bitmap.pixelMode !== PixelMode.Gray) {
		return {
			bitmap: gaussianBlurXY(copyBitmap(bitmap), radiusX, radiusY),
			left: 0,
			top: 0,
		};
	}

	const r2x = Math.max(radiusX, 0) ** 2;
	const r2y = Math.max(radiusY, 0) ** 2;
	const blurX = findBestMethod(r2x);
	const blurY = findBestMethod(r2y);

	let w = bitmap.width;
	let h = bitmap.rows;

	// Calculate output dimensions
	const scaleX = 2 ** blurX.level;
	const scaleY = 2 ** blurY.level;
	const endW =
		(Math.floor((w - 5) / scaleX) + 2 * blurX.radius + 9) * scaleX - 4;
	const endH =
		(Math.floor((h - 5) / scaleY) + 2 * blurY.radius + 9) * scaleY - 4;
	if (!Number.isSafeInteger(endW * endH)) {
		throw new RangeError("Cascade blur output is too large");
	}

	// Allocate working buffers (use Float32 for precision during cascade)
	const maxSize = Math.max(w * h, endW * endH) * 2;
	const buf0 = new Float32Array(maxSize);
	const buf1 = new Float32Array(maxSize);

	// Unpack bitmap to float buffer
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			buf0[y * w + x] = bitmap.buffer[getRowOffset(bitmap, y) + x] ?? 0;
		}
	}

	let src = buf0;
	let dst = buf1;
	let stride = w;

	// Cascade down: shrink vertically
	for (let i = 0; i < blurY.level; i++) {
		const newH = Math.floor((h + 5) / 2);
		shrinkVert(dst, src, w, h, stride, w);
		h = newH;
		[src, dst] = [dst, src];
	}

	// Cascade down: shrink horizontally
	for (let i = 0; i < blurX.level; i++) {
		const newW = Math.floor((w + 5) / 2);
		shrinkHorz(dst, src, w, h, stride, newW);
		w = newW;
		stride = newW;
		[src, dst] = [dst, src];
	}

	// Apply horizontal blur
	const blurredW = w + 2 * blurX.radius;
	blurHorz(dst, src, w, h, stride, blurredW, blurX.radius, blurX.coeff);
	w = blurredW;
	stride = blurredW;
	[src, dst] = [dst, src];

	// Apply vertical blur
	const blurredH = h + 2 * blurY.radius;
	blurVert(dst, src, w, h, stride, stride, blurY.radius, blurY.coeff);
	h = blurredH;
	[src, dst] = [dst, src];

	// Cascade up: expand horizontally
	for (let i = 0; i < blurX.level; i++) {
		const newW = w * 2 + 4;
		expandHorz(dst, src, w, h, stride, newW);
		w = newW;
		stride = newW;
		[src, dst] = [dst, src];
	}

	// Cascade up: expand vertically
	for (let i = 0; i < blurY.level; i++) {
		const newH = h * 2 + 4;
		expandVert(dst, src, w, h, stride, stride);
		h = newH;
		[src, dst] = [dst, src];
	}

	// Create output bitmap
	const outWidth = Math.min(w, endW);
	const outHeight = Math.min(h, endH);
	const outBuffer = new Uint8Array(outWidth * outHeight);

	// Pack float buffer back to uint8
	for (let y = 0; y < outHeight; y++) {
		for (let x = 0; x < outWidth; x++) {
			const val = src[y * stride + x] ?? 0;
			outBuffer[y * outWidth + x] = Math.max(0, Math.min(255, Math.round(val)));
		}
	}

	return {
		left: (blurX.radius + 4) * scaleX - 4,
		top: (blurY.radius + 4) * scaleY - 4,
		bitmap: {
			buffer: outBuffer,
			width: outWidth,
			rows: outHeight,
			pitch: outWidth,
			pixelMode: PixelMode.Gray,
			numGrays: 256,
		},
	};
}

/**
 * Fast Gaussian blur using cascade algorithm
 * Uses the same pixel-mode rules as cascadeBlur.
 * @param bitmap Input bitmap to blur
 * @param radius Blur radius in pixels
 * @returns The input when radius is zero or less. Otherwise a new bitmap whose dimensions can change.
 */
export function fastGaussianBlur(bitmap: Bitmap, radius: number): Bitmap {
	return cascadeBlur(bitmap, radius, radius);
}

/**
 * Adaptive blur that chooses the best algorithm based on radius
 * When both radii are at most 3, uses separable Gaussian blur. This modifies
 * the input unless it is Mono, which returns a new Gray bitmap.
 * Otherwise calls cascadeBlur.
 * @param bitmap Input bitmap to blur
 * @param radiusX Horizontal blur radius in pixels
 * @param radiusY Vertical blur radius in pixels (defaults to radiusX)
 * @returns Blurred bitmap using the optimal algorithm
 */
export function adaptiveBlur(
	bitmap: Bitmap,
	radiusX: number,
	radiusY?: number,
): Bitmap {
	const ry = radiusY ?? radiusX;
	const maxRadius = Math.max(radiusX, ry);

	if (maxRadius <= 3) {
		// For small radii, use simple Gaussian (more precise for small kernels)
		return gaussianBlurXY(bitmap, radiusX, ry);
	}
	return cascadeBlur(bitmap, radiusX, ry);
}
