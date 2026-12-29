import { expect, test } from "bun:test";
import {
	CodeRange,
	createExecContext,
	type Font,
	rasterizeGlyphWithVariation,
	Reader,
	runProgram,
	setCodeRange,
	tag,
} from "../../src/index.ts";

// At 16 ppem and 1024 units per em, one unit is 1/64 pixel. Both top
// corners of this rectangle are positioned at control value 1.
const contours = [
	[
		{ x: 0, y: 0, onCurve: true },
		{ x: 512, y: 0, onCurve: true },
		{ x: 512, y: 512, onCurve: true },
		{ x: 0, y: 512, onCurve: true },
	],
];

function box(cvar?: Uint8Array, prep?: Uint8Array, fpgm?: Uint8Array): Font {
	const instructions = Uint8Array.from([
		0, // SVTCA[y]
		0xb1,
		2,
		1,
		0x45,
		0x48, // RCVT, SCFS
		0xb1,
		3,
		1,
		0x45,
		0x48,
	]);
	return {
		isTrueType: true,
		hasHinting: true,
		unitsPerEm: 1024,
		maxp: {},
		cvtTable: { values: Int16Array.of(128, 512) },
		fvar: { axes: fpgm ? [{}, {}] : [{}] },
		prep: prep && { instructions: prep },
		fpgm: fpgm && { instructions: fpgm },
		getTableReader: (key: number) =>
			cvar && key === tag("cvar")
				? new Reader(
						new DataView(cvar.buffer, cvar.byteOffset, cvar.byteLength),
					)
				: null,
		getGlyph: () => ({
			type: "simple",
			contours,
			instructions,
			xMin: 0,
			yMax: 512,
		}),
		getGlyphBounds: () => null,
		getGlyphContoursWithVariation: () => contours,
		advanceWidth: () => 512,
		leftSideBearing: () => 0,
	} as unknown as Font;
}

function height(font: Font, coords: number[], id = 1) {
	const glyph = rasterizeGlyphWithVariation(font, id, 16, coords, {
		hinting: true,
		hintTarget: "normal",
	});
	expect(glyph?.bitmap.rows).toBe(glyph?.bearingY);
	return glyph?.bitmap.rows;
}

// One embedded peak and two control values. The first delta is zero.
function allEntries(delta: number, peak = 0x4000) {
	return Uint8Array.from([
		0,
		1,
		0,
		0,
		0,
		1,
		0,
		14,
		0,
		4,
		0x80,
		0,
		peak >> 8,
		peak & 255,
		0x80,
		0x40,
		delta >> 8,
		delta & 255,
	]);
}

test("cvar applies all-entry deltas and resets at the default instance", () => {
	const font = box(allEntries(256));
	const coords = [0];
	for (const [i, axis] of [0, 1, 0.5, 1, 0, -1].entries()) {
		coords[0] = axis;
		expect(height(font, coords, i)).toBe(8 + Math.max(0, axis) * 4);
	}
	expect(font.cvtTable?.values[1]).toBe(512);
});

test("cvar combines shared and private entries before scaling", () => {
	const font = box(
		Uint8Array.from([
			0,
			1,
			0,
			0,
			0x80,
			2,
			0,
			20,
			0,
			3,
			0x80,
			0,
			0x40,
			0,
			0,
			6,
			0xa0,
			0,
			0x40,
			0,
			1,
			0,
			1, // shared index 1
			0x40,
			1,
			0, // +256
			1,
			0,
			1,
			0x40,
			0xff,
			0x80, // private index 1, -128
		]),
	);
	expect(height(font, [1])).toBe(10);
	expect(height(font, [0.5])).toBe(9);
});

test("intermediate cvar support tapers on both sides of its peak", () => {
	const font = box(
		Uint8Array.from([
			0, 1, 0, 0, 0, 1, 0, 18, 0, 4, 0xc0, 0, 0x20, 0, 0, 0, 0x40, 0, 0x80,
			0x40, 1, 0,
		]),
	);
	expect([0.25, 0.5, 0.75, 1].map((v) => height(font, [v]))).toEqual([
		10, 12, 10, 8,
	]);
});

test("GETVARIATION supplies signed axis values to PREP at the same size", () => {
	// With no axis support the font's IDEF supplies the two default values.
	const fallback = Uint8Array.of(0xb0, 0x91, 0x89, 0xb1, 0, 0, 0x2d);
	// Drop the second axis. Set CVT[1] to 512 + first axis * 256.
	const prep = Uint8Array.from([
		0xb0, 1, 0x91, 0x21, 0xb8, 16, 0, 0x62, 0xb8, 2, 0, 0x60, 0x44,
	]);
	const font = box(undefined, prep, fallback);
	const coords = [1, -1];
	for (const value of [1, -1, 0.5, 0]) {
		coords[0] = value;
		expect(height(font, coords)).toBe(8 + value * 4);
	}
	expect(height(font, [-0.25])).toBe(7);
});

test("GETINFO reports variation support to a variable font", () => {
	const prep = Uint8Array.from([
		0xb1, 1, 8, 0x88, 0x58, 0xb8, 3, 0, 0x1b, 0xb8, 2, 0, 0x59, 0x44,
	]);
	expect(height(box(undefined, prep), [1])).toBe(12);
});

test("GETVARIATION checks capacity before pushing an axis vector", () => {
	const ctx = createExecContext(2);
	ctx.variationCoords = [0.25, -0.5];
	setCodeRange(ctx, CodeRange.Glyph, Uint8Array.of(0xb0, 7, 0x91));
	runProgram(ctx, CodeRange.Glyph);
	expect(ctx.error).toBe("Instruction stack overflow");
	expect(ctx.stackTop).toBe(1);
	expect(ctx.stack[0]).toBe(7);
});

test("fractional control values use whole font units before pixel scaling", () => {
	const font = box(allEntries(129));
	// The half-weight value is 576.5 font units. PREP sees 576, or 9 pixels.
	expect(height(font, [0.5])).toBe(9);
	expect(height(font, [1])).toBe(11);
});

test("cvar keeps the tuple weight at TrueType 16.16 precision", () => {
	const font = box(allEntries(1539, 0x3000));
	// At 1/3 of the peak the weight is 21845/65536. The varied control
	// value truncates to 1024. A floating-point weight yields 1025.
	expect(height(font, [0.25])).toBe(16);
});
