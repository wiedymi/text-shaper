/**
 * Bitmap blur filters - Gaussian and Box blur
 */

import { convertBitmap } from "./bitmap-utils.ts";
import { type Bitmap, PixelMode } from "./types.ts";

/**
 * Generate 1D Gaussian kernel
 * Uses Gaussian function: exp(-x²/(2σ²))
 *
 * @param radius Blur radius (sigma value)
 * @returns Normalized Gaussian kernel weights
 */
export function createGaussianKernel(radius: number): Float32Array {
	if (radius <= 0) {
		return new Float32Array([1.0]);
	}

	// The kernel extends at least two standard deviations on each side.
	const size = Math.ceil(radius * 2) * 2 + 1;
	const kernel = new Float32Array(size);
	const center = Math.floor(size / 2);

	let sum = 0;

	// Calculate kernel weights
	for (let i = 0; i < size; i++) {
		const x = (i - center) / radius;
		const weight = Math.exp(-0.5 * x * x);
		kernel[i] = weight;
		sum += weight;
	}

	// Normalize to sum to 1.0
	for (let i = 0; i < size; i++) {
		kernel[i] /= sum;
	}

	return kernel;
}

function roundByte(value: number): number {
	return Math.min(255, Math.max(0, Math.round(value)));
}

function writeStraightRgba(
	buffer: Uint8Array,
	i: number,
	r: number,
	g: number,
	b: number,
	a: number,
	divisor = 1,
): void {
	buffer[i] = a > 0 ? roundByte(r / a) : 0;
	buffer[i + 1] = a > 0 ? roundByte(g / a) : 0;
	buffer[i + 2] = a > 0 ? roundByte(b / a) : 0;
	buffer[i + 3] = roundByte(a / divisor);
}

function gaussianBlurRgba(
	bitmap: Bitmap,
	horizontal: Float32Array,
	vertical: Float32Array,
): Bitmap {
	const { buffer, rows, width } = bitmap;
	const pitch = Math.abs(bitmap.pitch);
	const stride = width * 4;
	const radiusX = horizontal.length >> 1;
	const radiusY = vertical.length >> 1;
	const rowCount = Math.min(rows, vertical.length);
	// Keep only the horizontal rows that the vertical kernel can reach.
	const samples = new Float64Array(rowCount * stride);
	const offsets = new Float64Array(vertical.length);
	let nextRow = 0;
	for (let y = 0; y < rows; y++) {
		for (; nextRow <= Math.min(rows - 1, y + radiusY); nextRow++) {
			const srcRow = nextRow * pitch;
			const sampleRow = (nextRow % rowCount) * stride;
			for (let x = 0; x < width; x++) {
				let r = 0;
				let g = 0;
				let b = 0;
				let a = 0;
				for (let k = 0; k < horizontal.length; k++) {
					const sx = Math.max(0, Math.min(width - 1, x + k - radiusX));
					const i = srcRow + sx * 4;
					const alpha = buffer[i + 3] ?? 0;
					const weight = horizontal[k];
					r += (buffer[i] ?? 0) * alpha * weight;
					g += (buffer[i + 1] ?? 0) * alpha * weight;
					b += (buffer[i + 2] ?? 0) * alpha * weight;
					a += alpha * weight;
				}
				const i = sampleRow + x * 4;
				samples[i] = r;
				samples[i + 1] = g;
				samples[i + 2] = b;
				samples[i + 3] = a;
			}
		}
		for (let k = 0; k < vertical.length; k++) {
			const sy = Math.max(0, Math.min(rows - 1, y + k - radiusY));
			offsets[k] = (sy % rowCount) * stride;
		}
		for (let x = 0; x < stride; x += 4) {
			let r = 0;
			let g = 0;
			let b = 0;
			let a = 0;
			for (let k = 0; k < vertical.length; k++) {
				const i = offsets[k] + x;
				const weight = vertical[k];
				r += samples[i] * weight;
				g += samples[i + 1] * weight;
				b += samples[i + 2] * weight;
				a += samples[i + 3] * weight;
			}
			writeStraightRgba(buffer, y * pitch + x, r, g, b, a);
		}
	}
	return bitmap;
}

function addRgbaSample(
	sum: Float64Array,
	buffer: Uint8Array,
	i: number,
	sign: number,
): void {
	const alpha = (buffer[i + 3] ?? 0) * sign;
	sum[0] += (buffer[i] ?? 0) * alpha;
	sum[1] += (buffer[i + 1] ?? 0) * alpha;
	sum[2] += (buffer[i + 2] ?? 0) * alpha;
	sum[3] += alpha;
}

function boxBlurRgba(bitmap: Bitmap, radius: number): Bitmap {
	const { buffer, rows, width } = bitmap;
	const pitch = Math.abs(bitmap.pitch);
	const stride = width * 4;
	const rowCount = Math.min(rows, 2 * radius + 1);
	const samples = new Float64Array(rowCount * stride);
	const horizontal = new Float64Array(4);
	const vertical = new Float64Array(stride);
	let nextRow = 0;
	for (let y = 0; y < rows; y++) {
		const first = y - radius - 1;
		if (first >= 0) {
			const row = (first % rowCount) * stride;
			for (let i = 0; i < stride; i++) vertical[i] -= samples[row + i];
		}
		const last = Math.min(rows - 1, y + radius);
		for (; nextRow <= last; nextRow++) {
			const srcRow = nextRow * pitch;
			const sampleRow = (nextRow % rowCount) * stride;
			horizontal.fill(0);
			for (let x = 0; x < Math.min(radius, width); x++) {
				addRgbaSample(horizontal, buffer, srcRow + x * 4, 1);
			}
			for (let x = 0; x < width; x++) {
				if (x > radius)
					addRgbaSample(horizontal, buffer, srcRow + (x - radius - 1) * 4, -1);
				if (x + radius < width)
					addRgbaSample(horizontal, buffer, srcRow + (x + radius) * 4, 1);
				for (let c = 0; c < 4; c++) {
					const i = x * 4 + c;
					samples[sampleRow + i] = horizontal[c];
					vertical[i] += horizontal[c];
				}
			}
		}
		const windowHeight = last - Math.max(0, y - radius) + 1;
		for (let x = 0; x < width; x++) {
			const i = x * 4;
			const windowWidth =
				Math.min(width - 1, x + radius) - Math.max(0, x - radius) + 1;
			writeStraightRgba(
				buffer,
				y * pitch + i,
				vertical[i],
				vertical[i + 1],
				vertical[i + 2],
				vertical[i + 3],
				windowHeight * windowWidth,
			);
		}
	}
	return bitmap;
}

/**
 * Apply 1D convolution along a row (horizontal)
 */
function convolveHorizontal(
	src: Uint8Array,
	dst: Uint8Array,
	width: number,
	height: number,
	srcPitch: number,
	dstPitch: number,
	kernel: Float32Array,
	channels: number,
): void {
	const radius = Math.floor(kernel.length / 2);

	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			for (let c = 0; c < channels; c++) {
				let sum = 0;

				for (let k = 0; k < kernel.length; k++) {
					const sx = x + k - radius;

					// Clamp to edges
					const clampedX = Math.max(0, Math.min(width - 1, sx));
					const srcIdx = y * srcPitch + clampedX * channels + c;
					sum += (src[srcIdx] ?? 0) * kernel[k];
				}

				const dstIdx = y * dstPitch + x * channels + c;
				dst[dstIdx] = Math.min(255, Math.max(0, Math.round(sum)));
			}
		}
	}
}

/**
 * Apply 1D convolution along a column (vertical)
 */
function convolveVertical(
	src: Uint8Array,
	dst: Uint8Array,
	width: number,
	height: number,
	srcPitch: number,
	dstPitch: number,
	kernel: Float32Array,
	channels: number,
): void {
	const radius = Math.floor(kernel.length / 2);

	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			for (let c = 0; c < channels; c++) {
				let sum = 0;

				for (let k = 0; k < kernel.length; k++) {
					const sy = y + k - radius;

					// Clamp to edges
					const clampedY = Math.max(0, Math.min(height - 1, sy));
					const srcIdx = clampedY * srcPitch + x * channels + c;
					sum += (src[srcIdx] ?? 0) * kernel[k];
				}

				const dstIdx = y * dstPitch + x * channels + c;
				dst[dstIdx] = Math.min(255, Math.max(0, Math.round(sum)));
			}
		}
	}
}

/**
 * Gaussian blur implementation using separable 2-pass algorithm
 * Modifies and returns the input bitmap. Mono inputs return a new Gray bitmap.
 * RGBA color is weighted by alpha.
 *
 * @param bitmap Bitmap to blur
 * @param radius Blur radius in pixels
 * @returns The blurred bitmap
 */
export function gaussianBlur(bitmap: Bitmap, radius: number): Bitmap {
	return gaussianBlurXY(bitmap, radius, radius);
}

export function gaussianBlurXY(
	bitmap: Bitmap,
	radiusX: number,
	radiusY: number,
): Bitmap {
	// Handle Mono by converting to Gray first
	if (bitmap.pixelMode === PixelMode.Mono) {
		const converted = convertBitmap(bitmap, PixelMode.Gray);
		return gaussianBlurXY(converted, radiusX, radiusY);
	}

	if (
		bitmap.width === 0 ||
		bitmap.rows === 0 ||
		((radiusX <= 0 || bitmap.width === 1) &&
			(radiusY <= 0 || bitmap.rows === 1))
	) {
		return bitmap;
	}

	const horizontal = createGaussianKernel(radiusX);
	const vertical =
		radiusX === radiusY ? horizontal : createGaussianKernel(radiusY);
	if (
		!(horizontal[(horizontal.length >> 1) - 1] > 0) &&
		!(vertical[(vertical.length >> 1) - 1] > 0)
	) {
		// The byte output is unchanged when the kernels reduce to an impulse.
		return bitmap;
	}

	if (bitmap.pixelMode === PixelMode.RGBA)
		return gaussianBlurRgba(bitmap, horizontal, vertical);

	// Determine channels based on pixel mode
	let channels = 1;
	if (
		bitmap.pixelMode === PixelMode.LCD ||
		bitmap.pixelMode === PixelMode.LCD_V
	) {
		channels = 3;
	}

	// Create temporary buffer for intermediate results
	const temp = new Uint8Array(bitmap.buffer.length);
	// Both kernels are symmetric, so process rows in storage order.
	const pitch = Math.abs(bitmap.pitch);

	// Pass 1: Horizontal blur (src -> temp)
	convolveHorizontal(
		bitmap.buffer,
		temp,
		bitmap.width,
		bitmap.rows,
		pitch,
		pitch,
		horizontal,
		channels,
	);

	// Pass 2: Vertical blur (temp -> bitmap.buffer)
	convolveVertical(
		temp,
		bitmap.buffer,
		bitmap.width,
		bitmap.rows,
		pitch,
		pitch,
		vertical,
		channels,
	);

	return bitmap;
}

/**
 * Box blur using running sum for O(1) per pixel
 * Modifies and returns the input bitmap. Mono inputs return a new Gray bitmap.
 * RGBA color is weighted by alpha.
 *
 * @param bitmap Bitmap to blur
 * @param radius Blur radius in pixels
 * @returns The blurred bitmap
 */
export function boxBlur(bitmap: Bitmap, radius: number): Bitmap {
	// Handle Mono by converting to Gray first
	if (bitmap.pixelMode === PixelMode.Mono) {
		const converted = convertBitmap(bitmap, PixelMode.Gray);
		return boxBlur(converted, radius);
	}

	if (radius <= 0 || bitmap.width === 0 || bitmap.rows === 0) {
		return bitmap;
	}

	// Determine channels based on pixel mode
	let channels = 1;
	if (
		bitmap.pixelMode === PixelMode.LCD ||
		bitmap.pixelMode === PixelMode.LCD_V
	) {
		channels = 3;
	}

	const iRadius = Math.min(
		Math.floor(radius),
		Math.max(bitmap.width, bitmap.rows),
	);

	if (iRadius === 0 || (bitmap.width === 1 && bitmap.rows === 1)) return bitmap;
	if (bitmap.pixelMode === PixelMode.RGBA) return boxBlurRgba(bitmap, iRadius);

	// Create temporary buffer
	const temp = new Uint8Array(bitmap.buffer.length);
	// Both kernels are symmetric, so process rows in storage order.
	const pitch = Math.abs(bitmap.pitch);

	// Pass 1: Horizontal box blur using running sum
	for (let y = 0; y < bitmap.rows; y++) {
		for (let c = 0; c < channels; c++) {
			// Initialize running sum
			let sum = 0;
			let count = 0;

			// Initialize sum with first window
			for (let x = -iRadius; x <= iRadius; x++) {
				if (x >= 0 && x < bitmap.width) {
					const idx = y * pitch + x * channels + c;
					sum += bitmap.buffer[idx] ?? 0;
					count++;
				}
			}

			// First pixel
			const dstIdx0 = y * pitch + 0 * channels + c;
			temp[dstIdx0] = Math.round(sum / count);

			// Slide window across row
			for (let x = 1; x < bitmap.width; x++) {
				// Remove left pixel from sum
				const leftX = x - iRadius - 1;
				if (leftX >= 0) {
					const leftIdx = y * pitch + leftX * channels + c;
					sum -= bitmap.buffer[leftIdx] ?? 0;
					count--;
				}

				// Add right pixel to sum
				const rightX = x + iRadius;
				if (rightX < bitmap.width) {
					const rightIdx = y * pitch + rightX * channels + c;
					sum += bitmap.buffer[rightIdx] ?? 0;
					count++;
				}

				const dstIdx = y * pitch + x * channels + c;
				temp[dstIdx] = Math.round(sum / count);
			}
		}
	}

	// Pass 2: Vertical box blur using running sum
	for (let x = 0; x < bitmap.width; x++) {
		for (let c = 0; c < channels; c++) {
			// Initialize running sum
			let sum = 0;
			let count = 0;

			// Initialize sum with first window
			for (let y = -iRadius; y <= iRadius; y++) {
				if (y >= 0 && y < bitmap.rows) {
					const idx = y * pitch + x * channels + c;
					sum += temp[idx] ?? 0;
					count++;
				}
			}

			// First pixel
			const dstIdx0 = 0 * pitch + x * channels + c;
			bitmap.buffer[dstIdx0] = Math.round(sum / count);

			// Slide window down column
			for (let y = 1; y < bitmap.rows; y++) {
				// Remove top pixel from sum
				const topY = y - iRadius - 1;
				if (topY >= 0) {
					const topIdx = topY * pitch + x * channels + c;
					sum -= temp[topIdx] ?? 0;
					count--;
				}

				// Add bottom pixel to sum
				const bottomY = y + iRadius;
				if (bottomY < bitmap.rows) {
					const bottomIdx = bottomY * pitch + x * channels + c;
					sum += temp[bottomIdx] ?? 0;
					count++;
				}

				const dstIdx = y * pitch + x * channels + c;
				bitmap.buffer[dstIdx] = Math.round(sum / count);
			}
		}
	}

	return bitmap;
}

/**
 * Apply a blur filter. Mono inputs return a new Gray bitmap.
 * @param bitmap - Bitmap to blur
 * @param radius - Blur radius in pixels (can be fractional)
 * @param type - Blur type: 'gaussian' (default) or 'box'
 * @returns The blurred bitmap
 */
export function blurBitmap(
	bitmap: Bitmap,
	radius: number,
	type: "gaussian" | "box" = "gaussian",
): Bitmap {
	if (type === "box") {
		return boxBlur(bitmap, radius);
	} else {
		return gaussianBlur(bitmap, radius);
	}
}
