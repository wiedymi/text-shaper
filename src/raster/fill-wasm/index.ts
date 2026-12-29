// Optional WASM(+SIMD) fast path for the FreeType-style gray fill
// scan-conversion (renderLine + cell accumulate + single-band sweep).
//
// The pure-TS GrayRaster in ../gray-raster.ts stays the default/baseline. This
// module is used ONLY when: WebAssembly is present, the module compiles, and the
// compiled kernel is proven byte-identical to the JS scalar sweep over a
// self-verification corpus at init. Any failure leaves the JS path in place.
// The .wasm is base64-embedded (no runtime fetch, CSP-safe) and instantiated
// per module/worker.
//
// Kernel: freestanding wasm32 + SIMD128 (see fill.c / build.sh). It reproduces
// GrayRaster.renderLine + renderScanline + CellBuffer find/create/accumulate +
// sweep() for PixelMode.Gray exactly (i64 division intermediates, i32 cell
// storage with Int32Array wrap, `>> 9` on ToInt32 values, FreeType coverage +
// fill-rule math). The bezier subdivision (subdivConic/subdivCubic) stays in JS
// and is unchanged for scan conversion. The separate winding.c check
// samples quadratic curves at the same resolution as fill-coverage.ts.
// overlap.c reuses those samples for wide paths with mixed winding.

import { GrayRaster } from "../gray-raster.ts";
import { curveSamples, type extractEdges } from "../sdf.ts";
import { createBitmap, FillRule, PixelMode } from "../types.ts";
import { FILL_WASM_BASE64 } from "./wasm-bytes.ts";

/** Cell pool size (must match cell.ts DEFAULT_POOL_SIZE). */
const POOL_SIZE = 16384;

type Status = "uninit" | "ready" | "disabled";

let status: Status = "uninit";
let enabled = false; // only true once compiled + self-verified
let forceDisabled = false; // test/perf override

let memory: WebAssembly.Memory | null = null;
let heapBase = 0;
let overlapFn:
	| ((
			data: number,
			n: number,
			samplesEnd: number,
			width: number,
			height: number,
			rule: number,
			limit: number,
	  ) => number)
	| undefined;
let simpleFn: ((offset: number, count: number) => number) | undefined;
let fillFn: ((...a: number[]) => number) | null = null;
let u8view: Uint8Array | null = null;
let i32view: Int32Array | null = null;

// WebAssembly.Memory is grow-only. Very large transformed drawings can require
// a one-off scan-conversion workspace hundreds of MiB wide; decline those and
// use the byte-identical scalar GrayRaster path instead of pinning that memory
// for the lifetime of the worker/page realm.
const MAX_FILL_WASM_WORK_BYTES = 64 * 1024 * 1024;

export function isFillWasmEnabled(): boolean {
	return enabled && !forceDisabled;
}
export function setFillWasmEnabled(v: boolean): void {
	forceDisabled = !v;
}
export function fillWasmStatus(): {
	status: Status;
	enabled: boolean;
	forceDisabled: boolean;
} {
	return { status, enabled, forceDisabled };
}

function b64ToBytes(b64: string): Uint8Array {
	const bin = atob(b64);
	const n = bin.length;
	const out = new Uint8Array(n);
	for (let i = 0; i < n; i++) out[i] = bin.charCodeAt(i);
	return out;
}

function refreshViews(): void {
	if (!memory) return;
	u8view = new Uint8Array(memory.buffer);
	i32view = new Int32Array(memory.buffer);
}

function align16(n: number): number {
	return (n + 15) & ~15;
}

function ensureCapacity(bytesFromHeap: number): boolean {
	if (!memory) return false;
	const need = heapBase + bytesFromHeap;
	if (need <= memory.buffer.byteLength) return true;
	const pages = Math.ceil((need - memory.buffer.byteLength) / 65536);
	try {
		if (memory.grow(pages) === -1) return false;
	} catch {
		return false;
	}
	refreshViews();
	return need <= memory.buffer.byteLength;
}

function setupInstance(inst: WebAssembly.Instance): boolean {
	const ex = inst.exports as Record<string, unknown>;
	const mem = ex.memory as WebAssembly.Memory | undefined;
	const fn = ex.fill_glyph as ((...a: number[]) => number) | undefined;
	const hb = ex.__heap_base as WebAssembly.Global | undefined;
	if (!mem || !fn || !hb) return false;
	memory = mem;
	fillFn = fn;
	overlapFn = ex.overlap_fill as typeof overlapFn;
	simpleFn = ex.simple_fill as typeof simpleFn;
	heapBase = align16(Number(hb.value));
	refreshViews();
	return true;
}

/**
 * Return true for single winding, or when all required corrections were
 * computed. Without an output array, only check for single winding.
 * Leave the array untouched on failure so the scalar sweep can take over.
 * This reuses the fill workspace after the bitmap has been copied out.
 */
export function tryFillCoverageWasm(
	outline: ReturnType<typeof extractEdges>,
	corrections?: number[],
	width = 0,
	height = 0,
	rule = FillRule.NonZero,
): boolean {
	const count = outline.length;
	// At most 8192 arcs of 256 segments each. Limit retained scratch even
	// further for unusually large or highly curved paths.
	if (!simpleFn || !isFillWasmEnabled() || !memory || !count || count > 8192)
		return false;
	const arcBytes = 7 * Float64Array.BYTES_PER_ELEMENT * count;
	if (!ensureCapacity(arcBytes)) return false;
	const arcs = new Float64Array(memory.buffer, heapBase, 7 * count);
	let i = 0;
	let points = 0;
	for (const edge of outline) {
		if (edge.type === "cubic") return false;
		const end = edge.type === "line" ? edge.p1 : edge.p2;
		const samples = edge.type === "line" ? 1 : curveSamples(edge, 0.5);
		arcs[i++] = edge.p0.x;
		arcs[i++] = edge.p0.y;
		arcs[i++] = edge.p1.x;
		arcs[i++] = edge.p1.y;
		arcs[i++] = end.x;
		arcs[i++] = end.y;
		arcs[i++] = samples;
		points += samples + 1;
	}
	// Two runs and two ordering pointers per arc, followed by XY samples.
	const bytes = arcBytes + 2 * count * (40 + 4) + points * 16;
	if (bytes > 4 * 1024 * 1024 || !ensureCapacity(bytes)) return false;
	const result = simpleFn(heapBase, count);
	// Only zero leaves a complete set of samples suitable for the row sweep.
	if (result !== 0) return result === 1;
	if (
		!corrections ||
		!overlapFn ||
		!i32view ||
		!Number.isInteger(width) ||
		!Number.isInteger(height) ||
		width < 1 ||
		width > 4096 ||
		height < 1 ||
		height > 256
	)
		return false;

	// Fixed scratch plus room for two 32-byte row segments per sample.
	// Long edges can span more rows. The kernel checks the limit before each write.
	const size = bytes + Math.min(300000 + points * 2 * 32, 4 * 1024 * 1024);
	if (!ensureCapacity(size)) return false;
	const length = overlapFn(
		heapBase,
		count,
		heapBase + bytes,
		width,
		height,
		Number(rule === FillRule.EvenOdd),
		heapBase + size,
	);
	if (length < 0) return false;

	// Copy out after the last possible memory.grow and before any pixel
	// callback can reenter the rasterizer and reuse this workspace.
	for (let i = 0; i < length; i++)
		corrections.push(i32view[(heapBase >> 2) + i]!);
	return true;
}

/**
 * Run the kernel for one glyph command stream into `outBuffer` (length
 * width*height, PixelMode.Gray). Returns false (caller uses JS) when the kernel
 * is not enabled, memory can't grow, or the cell pool overflows.
 */
export function fillGlyphGrayWasm(
	cmd: Int32Array,
	cmdCount: number,
	width: number,
	height: number,
	fillRule: number,
	outBuffer: Uint8Array,
): boolean {
	if (!enabled || forceDisabled || !fillFn || !memory) return false;
	if (width <= 0 || height <= 0) return false;
	// One line can add up to 2 × 256² units to a cell. Let the scalar
	// rasterizer widen its sums if the i32 kernel could overflow.
	if (cmdCount >= 16384) return false;

	let p = heapBase;
	const cmdOff = p;
	p = align16(p + cmdCount * 3 * 4);
	const cellsOff = p;
	p = align16(p + POOL_SIZE * 4 * 4);
	const ycellsOff = p;
	p = align16(p + height * 2 * 4); // row heads and search cursors
	const outOff = p;
	p = align16(p + width * height);

	const workBytes = p - heapBase;
	if (workBytes > MAX_FILL_WASM_WORK_BYTES) return false;
	if (!ensureCapacity(workBytes)) return false;
	const u8 = u8view!;
	const i32 = i32view!;

	i32.set(cmd.subarray(0, cmdCount * 3), cmdOff >> 2);
	u8.fill(0, outOff, outOff + width * height);

	const ok = fillFn(
		cmdOff,
		cmdCount,
		width,
		height,
		fillRule,
		cellsOff,
		ycellsOff,
		outOff,
		POOL_SIZE,
	);
	if (!ok) return false;

	outBuffer.set(u8.subarray(outOff, outOff + width * height));
	return true;
}

// --- self-verification corpus ---------------------------------------------
// Random self-intersecting polylines exercise both fill rules, small + banded
// heights, and out-of-clip coordinates. Ground truth is GrayRaster's scalar
// replay + sweep; any byte mismatch disables the wasm path.

function selfVerify(): boolean {
	const raster = new GrayRaster();
	let seed = 0x1234_5678 >>> 0;
	const rnd = () => {
		seed = (seed * 1103515245 + 12345) & 0x7fffffff;
		return seed / 0x7fffffff;
	};

	// Exercise the optional winding check on a simple quadratic and on
	// the same contour twice. Keep the scalar check if either result is off.
	if (simpleFn) {
		const p0 = { x: 0, y: 0 };
		const p1 = { x: 1, y: 2 };
		const p2 = { x: 2, y: 0 };
		const arch: ReturnType<typeof extractEdges> = [
			{ type: "quadratic", p0, p1, p2 },
			{ type: "line", p0: p2, p1: p0 },
		];
		if (!tryFillCoverageWasm(arch) || tryFillCoverageWasm([...arch, ...arch]))
			simpleFn = undefined;
	}

	// Two overlapping half-pixel rectangles cover 3/4 of a pixel under
	// nonzero and 1/2 under even-odd. Disable only the optional overlap pass.
	if (simpleFn && overlapFn) {
		const outline: ReturnType<typeof extractEdges> = [];
		for (const x of [0.125, 0.375]) {
			const a = { x, y: 0 },
				b = { x: x + 0.5, y: 0 },
				c = { x: b.x, y: 1 },
				d = { x, y: 1 };
			for (const [p0, p1] of [
				[a, b],
				[b, c],
				[c, d],
				[d, a],
			])
				outline.push({ type: "line", p0, p1 });
		}
		for (const rule of [FillRule.NonZero, FillRule.EvenOdd]) {
			const writes: number[] = [];
			if (
				!tryFillCoverageWasm(outline, writes, 2, 1, rule) ||
				writes.length !== 1 ||
				writes[0] !== (rule === FillRule.NonZero ? 192 : 128)
			) {
				overlapFn = undefined;
				break;
			}
		}
	}

	// Reuse the largest gray buffers. The WASM kernel writes the complete
	// output, while the scalar sweep only touches covered pixels.
	const maxWidth = 160;
	const maxHeight = 320;
	const bmp = createBitmap(maxWidth, maxHeight, PixelMode.Gray);
	const ws = new Uint8Array(bmp.buffer.length);
	const jsWords = new Uint32Array(bmp.buffer.buffer);
	const wsWords = new Uint32Array(ws.buffer);

	for (let t = 0; t < 600; t++) {
		const width = 1 + Math.floor(rnd() * maxWidth);
		const height = 1 + Math.floor(rnd() * maxHeight);
		const fr = rnd() < 0.5 ? FillRule.NonZero : FillRule.EvenOdd;
		const nPts = 3 + Math.floor(rnd() * 20);
		const cmd: number[] = [];
		const sx = Math.floor(rnd() * width * 256);
		const sy = Math.floor(rnd() * height * 256);
		cmd.push(0, sx, sy);
		for (let i = 0; i < nPts; i++) {
			const over = rnd() < 0.2;
			const x =
				Math.floor(rnd() * (over ? 1.35 : 1) * width * 256) - (over ? 180 : 0);
			const y =
				Math.floor(rnd() * (over ? 1.35 : 1) * height * 256) - (over ? 180 : 0);
			cmd.push(1, x, y);
		}
		cmd.push(1, sx, sy);
		const cmdA = new Int32Array(cmd);
		const count = cmdA.length / 3;

		// wasm output
		let ok: boolean;
		try {
			ok = fillGlyphGrayWasm(cmdA, count, width, height, fr, ws);
		} catch {
			return false;
		}
		if (!ok) continue; // overflow / memory: not a correctness failure

		// scalar ground truth
		const size = width * height;
		bmp.width = bmp.pitch = width;
		bmp.rows = height;
		bmp.buffer.fill(0, 0, size);
		raster.setClip(0, 0, width, height);
		raster.setBandBounds(0, height);
		raster.reset();
		for (let c = 0; c < count; c++) {
			const op = cmdA[c * 3]!;
			const x = cmdA[c * 3 + 1]!;
			const y = cmdA[c * 3 + 2]!;
			if (op === 0) raster.moveTo(x, y);
			else raster.lineTo(x, y);
		}
		raster.sweep(bmp, fr);

		// Compare all pixels exactly, including an unaligned tail.
		const words = size >>> 2;
		for (let i = 0; i < words; i++) if (jsWords[i] !== wsWords[i]) return false;
		for (let i = words * 4; i < size; i++) {
			if (bmp.buffer[i] !== ws[i]) return false;
		}
	}
	return true;
}

/**
 * Idempotent: compiles + self-verifies once. The module is small enough that the
 * synchronous compile succeeds on the browser main thread too (no async path
 * needed, unlike the larger blur kernel).
 */
export function ensureFillWasmReady(): void {
	if (status !== "uninit") return;
	if (typeof WebAssembly === "undefined") {
		status = "disabled";
		return;
	}
	try {
		const bytes = b64ToBytes(FILL_WASM_BASE64) as Uint8Array<ArrayBuffer>;
		const mod = new WebAssembly.Module(bytes);
		const inst = new WebAssembly.Instance(mod, {});
		if (!setupInstance(inst)) {
			status = "disabled";
			return;
		}
		// Enable provisionally so fillGlyphGrayWasm runs inside selfVerify.
		// Ignore the external force-disable switch during verification; otherwise
		// disabling before first init could mark an unverified module as ready.
		const previousForceDisabled = forceDisabled;
		enabled = true;
		forceDisabled = false;
		let verified = false;
		try {
			verified = selfVerify();
		} finally {
			forceDisabled = previousForceDisabled;
		}
		if (verified) {
			status = "ready";
		} else {
			enabled = false;
			fillFn = null;
			overlapFn = undefined;
			simpleFn = undefined;
			memory = null;
			status = "disabled";
		}
	} catch {
		enabled = false;
		fillFn = null;
		overlapFn = undefined;
		simpleFn = undefined;
		memory = null;
		status = "disabled";
	}
}
