import { expect, test } from "bun:test";
import {
	createHintingEngine,
	type GlyphOutline,
	type HintingEngine,
	hintGlyph,
	loadCVTProgram,
	loadFontProgram,
	setSize,
} from "../../src/hinting/index.ts";

// One design unit equals one 26.6 unit at 16 ppem.
function prepare(prep: number[] = [], fontProgram: number[] = []) {
	const engine = createHintingEngine(1024, 32, 4, 2, 4);
	if (fontProgram.length) loadFontProgram(engine, Uint8Array.from(fontProgram));
	if (prep.length) loadCVTProgram(engine, Uint8Array.from(prep));
	expect(setSize(engine, 16, 16)).toBeNull();
	return engine;
}

function glyph(
	engine: HintingEngine,
	code: number[],
	metrics: Partial<GlyphOutline> = {},
) {
	const result = hintGlyph(engine, {
		xCoords: [0, 40, 80],
		yCoords: [0, 0, 80],
		flags: Uint8Array.of(1, 1, 1),
		contourEnds: [2],
		instructions: Uint8Array.from(code),
		lsb: 0,
		...metrics,
	});
	expect(result.error).toBeNull();
	return result;
}

// Approximately (4, -1) normalized to 2.14, as in Arial 4 at 8 ppem.
const slope = [0xb9, 0x3e, 0x17, 0xf0, 0x7a];

test("MDRP rejects a near-orthogonal move with a 4-to-1 projection", () => {
	const code = [...slope, 0x0a, 0x04, 0x7d, 0xb0, 1, 0xc4];
	expect(glyph(prepare(), code).yCoords).toEqual([0, 0, 80]);
});

test("a blocked direct move leaves its point available to IUP", () => {
	const code = [
		0xb1,
		0,
		16,
		0x38, // Shift point 0 by 16.
		0x02,
		0xb1,
		1,
		64,
		0x48, // Project on y with freedom along x.
		0x01,
		0x31, // IUP along x.
	];
	expect(glyph(prepare(), code).xCoords).toEqual([16, 56, 96]);
});

test("SHC shifts all twilight points in contour zero", () => {
	const code = [
		0xb1,
		0,
		16,
		0x38, // Shift glyph reference point 0 by 16.
		0xb0,
		0,
		0x15,
		0xb0,
		0,
		0x34, // SZP2 and SHC in zone zero.
		0xb1,
		1,
		1,
		0x46,
		0xb0,
		1,
		0x15,
		0x48, // Copy twilight x to glyph point 1.
	];
	expect(glyph(prepare(), code).xCoords).toEqual([16, 16, 80]);
});

for (const [set, get] of [
	[0x0a, 0x0c],
	[0x0b, 0x0d],
] as const) {
	test(`stack vector 0x${set.toString(16)} uses the same precision as a line vector`, () => {
		const engine = prepare();
		glyph(engine, [...slope, set, get]);
		expect([...engine.ctx.stack.slice(0, 2)]).toEqual([15894, -3973]);
	});

	test(`stack vector 0x${set.toString(16)} reads signed 2.14 components`, () => {
		const engine = prepare();
		// 16384 * 256 / 64 - 16384 = 49152, i.e. zero-padded 0xC000.
		const code = [
			0xb8,
			0x40,
			0,
			0xb8,
			1,
			0,
			0x63,
			0xb8,
			0x40,
			0,
			0x61,
			0xb0,
			0,
			set,
			get,
		];
		glyph(engine, code);
		expect([...engine.ctx.stack.slice(0, 2)]).toEqual([-16384, 0]);
	});
}

test("SDPVTL handles coincident originals before rotating the current line", () => {
	const engine = prepare();
	const code = [0xb1, 1, 64, 0x48, 0xb1, 0, 1, 0x87, 0x0c];
	glyph(engine, code, { xCoords: [0, 0, 80] });
	expect([...engine.ctx.stack.slice(0, 2)]).toEqual([-16384, 0]);
});

for (const fromPrep of [true, false]) {
	test(`INSTCTRL inside a font function follows its ${fromPrep ? "PREP" : "glyph"} caller`, () => {
		const call = [0xb0, 0, 0x2b];
		const fontProgram = [0xb0, 0, 0x2c, 0xb1, 4, 3, 0x8e, 0x2d];
		const engine = prepare(fromPrep ? call : [], fontProgram);
		engine.ctx.lightMode = true;
		expect(setSize(engine, 16, 16)).toBeNull();
		const move = [0xb1, 1, 100, 0x48];
		expect(glyph(engine, fromPrep ? move : [...call, ...move]).xCoords[1]).toBe(
			100,
		);
	});
}

test("PREP twilight coordinates survive until a size change", () => {
	const engine = prepare([0xb0, 0, 0x15, 0xb1, 0, 27, 0x48]);
	const read = [0xb0, 0, 0x15, 0xb1, 1, 0, 0x46, 0xb0, 1, 0x15, 0x48];
	expect(glyph(engine, read).xCoords[1]).toBe(27);
	glyph(engine, [0xb0, 0, 0x15, 0xb1, 0, 92, 0x48]);
	expect(glyph(engine, read).xCoords[1]).toBe(92);
	expect(setSize(engine, 20, 20)).toBeNull();
	expect(glyph(engine, read).xCoords[1]).toBe(27);
});

test("the hinted left phantom point sets the returned outline origin", () => {
	expect(glyph(prepare(), [0xb1, 3, 64, 0x38]).xCoords).toEqual([-64, -24, 16]);
	expect(glyph(prepare(), [0xb1, 4, 64, 0x38]).xCoords).toEqual([0, 40, 80]);
});

test("the supplied left bearing sets the initial outline origin", () => {
	expect(glyph(prepare(), [0x01], { lsb: -40 }).xCoords).toEqual([
		-64, -24, 16,
	]);
});

test("negative phantom half-pixels round up during glyph loading", () => {
	const engine = prepare();
	glyph(engine, [0xb0, 3, 0x46], { lsb: 32 });
	expect(engine.ctx.stack[0]).toBe(0);
});

test("line normalization preserves the 16.16 intermediate before conversion to 2.14", () => {
	const engine = prepare();
	glyph(engine, [0xb1, 1, 0, 0x06, 0x0c], {
		xCoords: [0, 3, 80],
		yCoords: [0, 7, 80],
	});
	expect([...engine.ctx.stack.slice(0, 2)]).toEqual([6454, 15059]);
});

test("disabling grid fitting leaves the horizontal origin unrounded", () => {
	const engine = prepare([0xb1, 1, 1, 0x8e]);
	expect(glyph(engine, [0xb1, 3, 64, 0x38], { lsb: -10 }).xCoords).toEqual([
		-10, 30, 70,
	]);
});

// The normalized line vector is (45, 16384). Its y component is exactly one.
const verticalLine = { xCoords: [0, 1, 220], yCoords: [0, 364, 0] };

test("a vertical direct move does not drift sideways after vector normalization", () => {
	const engine = prepare();
	const code = [0x00, 0xb1, 1, 0, 0x08, 0xb1, 2, 199, 0x48];
	const result = glyph(engine, code, verticalLine);
	expect(result.yCoords[2]).toBe(199);
	expect(result.xCoords[2]).toBe(220);
});

test("a unit y projection ignores the x component of a near-vertical line", () => {
	const engine = prepare();
	const code = [
		0xb1,
		1,
		0,
		0x86, // SDPVTL sets both projection vectors.
		0xb0,
		2,
		0x46,
		0xb0,
		2,
		0x47, // Current and original GC.
		0xb1,
		2,
		0,
		0x49,
		0xb1,
		2,
		0,
		0x4a, // Current and original MD.
	];
	glyph(engine, code, verticalLine);
	expect([...engine.ctx.stack.slice(0, 4)]).toEqual([0, 0, 0, 0]);
});

for (const afterIUP of [false, true]) {
	test(`light mode preserves a diagonal move with horizontal projection ${afterIUP ? "after" : "before"} IUP`, () => {
		const engine = prepare();
		engine.ctx.lightMode = true;
		expect(setSize(engine, 16, 16)).toBeNull();
		const code = [
			...(afterIUP ? [0x30, 0x31] : []),
			0xb1,
			2,
			0,
			0x08, // Freedom along the line from (0,0) to (80,80).
			0xb1,
			1,
			80,
			0x48, // Set x from 40 to 80.
		];
		const result = glyph(engine, code);
		expect([result.xCoords[1], result.yCoords[1]]).toEqual([80, 40]);
	});
}

test("omitting the bearing keeps the original coordinate space and phantom", () => {
	const engine = prepare();
	const result = glyph(engine, [0xb0, 3, 0x46], {
		xCoords: [40, 80, 120],
		lsb: undefined,
	});
	expect(result.xCoords).toEqual([40, 80, 120]);
	expect(engine.ctx.stack[0]).toBe(64);
});
