import { expect, test } from "bun:test";
import {
	createHintingEngine,
	type HintingEngine,
	hintGlyph,
	loadCVTProgram,
	setSize,
} from "../../src/hinting/index.ts";

// At 16 ppem, each design unit is one unit in 26.6 coordinates.
function prepare(ppem = 16, light = false, prep: number[] = []) {
	const engine = createHintingEngine(1024, 32, 4, 2, 4, Int32Array.of(42, 150));
	engine.ctx.lightMode = light;
	if (prep.length) loadCVTProgram(engine, Uint8Array.from(prep));
	expect(setSize(engine, ppem, ppem)).toBeNull();
	return engine;
}

function glyph(
	engine: HintingEngine,
	xCoords: number[],
	code: number[],
	flags = new Uint8Array(xCoords.length).fill(1),
) {
	const result = hintGlyph(engine, {
		xCoords,
		yCoords: xCoords.map(() => 0),
		flags,
		contourEnds: [xCoords.length - 1],
		advanceWidth: 256,
		instructions: Uint8Array.from(code),
	});
	expect(result.error).toBeNull();
	const { stack, stackTop } = engine.ctx;
	return { ...result, stack: [...stack.slice(0, stackTop)] };
}

test("ROUND preserves the smallest signed 26.6 number on the stack", () => {
	const program = [
		0xb8, 0x80, 0, // PUSHW -32768
		0x20, 0x63, 0x65, // DUP, MUL, NEG produce -16777216
		0xb8, 0x20, 0, 0x63, // Multiply by 128 to reach -2147483648
		0x68, // ROUND[0]
	];
	expect(glyph(prepare(), [64], program).stack).toEqual([-0x80000000]);
});

const interpolateMiddle = [0xb0, 0, 0x11, 0xb0, 2, 0x12, 0xb0, 1, 0x39];
for (const [name, program] of [
	["IUP", [0xb1, 0, 0, 0x38, 0xb1, 2, 0, 0x38, 0x31]],
	["IP", interpolateMiddle],
] as const) {
	test(`${name} keeps a midpoint between widely separated unchanged anchors`, () => {
		const points = [-0x40000000, 0, 0x40000000];
		const result = glyph(prepare(1), points, [...program]);
		expect(result.xCoords).toEqual([-0x4000000, 0, 0x4000000]);
	});
}

for (const [span, shift, expected] of [
	[0x80000000, -1, 0x1fffffff],
	[0x80000000, 1, 0x20000000],
	[0x7fffffff, 1, 0x20000000],
] as const) {
	test(`IP rounds a span of ${span} after an anchor moves by ${shift}`, () => {
		const program = [
			0xb0, 2, // Push the right anchor's index.
			0xb8, (shift >> 8) & 255, shift & 255, // Push the signed shift.
			0x38, // SHPIX
			...interpolateMiddle,
		];
		const right = span - 0x40000000;
		const result = glyph(prepare(8), [-0x40000000, right - 1, right], program);
		expect(result.xCoords).toEqual([-0x20000000, expected, 0x20000000 + shift]);
	});
}

test("IUP ignores glyf coordinate encoding flags when finding touched points", () => {
	const flags = Uint8Array.of(1, 0x13, 0x13);
	const result = glyph(
		prepare(),
		[0, 10, 20],
		[0xb1, 0, 64, 0x38, 0x31],
		flags,
	);
	expect(result.xCoords).toEqual([64, 74, 84]);
	expect(result.flags).toEqual(flags);
});

for (const opcode of [0xc5, 0xc6, 0xe5, 0xe6]) {
	test(`relative move 0x${opcode.toString(16)} respects ROFF for colored distances`, () => {
		const operands = opcode < 0xe0 ? [0xb0, 1] : [0xb1, 1, 0];
		expect(
			glyph(prepare(), [0, 42], [0x7a, ...operands, opcode]).xCoords,
		).toEqual([0, 42]);
	});
}

test("MD measures signed current and original distances in opcode order", () => {
	const code = [
		0xb1,
		1,
		64,
		0x48, // SCFS moves point 1 to 64.
		0xb1,
		0,
		1,
		0x49,
		0xb1,
		0,
		1,
		0x4a,
		0xb1,
		1,
		0,
		0x49,
		0xb1,
		1,
		0,
		0x4a,
	];
	expect(glyph(prepare(), [0, 42], code).stack).toEqual([-64, -42, 64, 42]);
});

test("MDRP scales the original distance once, even when endpoints coincide after scaling", () => {
	expect(glyph(prepare(8), [1, 2], [0xb0, 1, 0xc0]).xCoords).toEqual([1, 2]);
});

test("IP preserves the original design ratio at small sizes", () => {
	const code = [0xb1, 2, 64, 0x48, 0xb0, 2, 0x12, 0xb0, 1, 0x39];
	expect(glyph(prepare(8), [0, 1, 2], code).xCoords).toEqual([0, 32, 64]);
});

test("SHZ moves outline points without shifting the metric phantom points", () => {
	const code = [0xb1, 0, 16, 0x38, 0xb0, 1, 0x36, 0xb0, 3, 0x46];
	const result = glyph(prepare(), [0, 40], code);
	expect(result.xCoords).toEqual([16, 56]);
	expect(result.stack).toEqual([256]);
});

for (const opcode of [0x80, 0x81, 0x82]) {
	test(`suppressed flip 0x${opcode.toString(16)} still consumes its operands`, () => {
		const engine = prepare(16, true);
		const loop = opcode === 0x80 ? [0xb0, 2, 0x17] : [];
		const code = [0x30, 0x31, 0xb2, 7, 0, 1, ...loop, opcode];
		const result = glyph(engine, [0, 42], code);
		expect(result.flags).toEqual(Uint8Array.of(1, 1));
		expect(result.stack).toEqual([7]);
		expect(engine.ctx.GS.loop).toBe(1);
	});
}

test("twilight MIAP retains the unrounded CVT position separately from the grid position", () => {
	const code = [0xb0, 0, 0x16, 0xb1, 0, 1, 0x3f, 0xb0, 0, 0x46, 0xb0, 0, 0x47];
	expect(glyph(prepare(), [0], code).stack).toEqual([128, 150]);
});

test("twilight MIRP computes auto-flip after initializing the target", () => {
	const code = [
		0xb0,
		0,
		0x16,
		0xb1,
		0,
		1,
		0x3e, // MIAP sets rp0 to x=150.
		0xb1,
		1,
		0,
		0xe0,
		0xb0,
		1,
		0x46,
		0xb0,
		1,
		0x47,
	];
	expect(glyph(prepare(), [0], code).stack).toEqual([192, 192]);
});

test("shifts preserve an explicitly set twilight original", () => {
	const code = [
		0xb0, 0, 0x16, 0xb1, 0, 42, 0x48, 0xb1, 0, 10, 0x38, 0xb0, 0, 0x46, 0xb0, 0,
		0x47,
	];
	expect(glyph(prepare(), [0], code).stack).toEqual([52, 42]);
});

test("twilight MSIRP uses the original reference for the original target", () => {
	const code = [
		0xb1, 0, 10, 0x38, 0xb0, 0, 0x14, 0xb0, 0, 0x15, 0xb1, 1, 20, 0x3a, 0xb0, 1,
		0x46, 0xb0, 1, 0x47,
	];
	expect(glyph(prepare(), [100], code).stack).toEqual([130, 120]);
});

test("ALIGNPTS uses zp1 for the lower operand and zp0 for the upper operand", () => {
	const code = [0xb0, 0, 0x13, 0xb1, 1, 0, 0x27];
	expect(glyph(prepare(), [10, 80], code).xCoords).toEqual([10, 40]);
});

test("line vectors run from the first popped point to the second", () => {
	const code = [
		0xb1, 0, 1, 0x06, 0x0c, 0xb1, 0, 1, 0x08, 0x0d, 0xb1, 0, 1, 0x86, 0x0c,
	];
	expect(glyph(prepare(), [0, 80], code).stack).toEqual([
		-16384, 0, -16384, 0, -16384, 0,
	]);
});

test("a size change clears storage written by an earlier glyph", () => {
	const engine = prepare();
	glyph(engine, [0], [0xb1, 0, 55, 0x42]);
	expect(setSize(engine, 20, 20)).toBeNull();
	expect(glyph(engine, [0], [0xb0, 0, 0x43]).stack).toEqual([0]);
});

test("INSTCTRL selector 2 resets the graphics state for glyph programs", () => {
	const engine = prepare(16, false, [0x7a, 0xb1, 2, 2, 0x8e]);
	expect(glyph(engine, [42], [0xb0, 0, 0x2f]).xCoords).toEqual([64]);
});

test("INSTCTRL selector 3 in prep permits native horizontal moves in light mode", () => {
	const engine = prepare(16, true, [0xb1, 4, 3, 0x8e]);
	expect(glyph(engine, [42], [0xb0, 0, 0x2f]).xCoords).toEqual([64]);
});

// SPVFS sets a 45-degree projection. Positions 1 and 2 both project to 1,
// while the one-unit displacement also projects to 1.
const diagonal = [0xb9, 0x2d, 0x41, 0x2d, 0x41, 0x0a];

for (const [opcode, operand] of [
	[0x32, 1],
	[0x34, 0],
	[0x36, 1],
]) {
	test(`shift 0x${opcode.toString(16)} projects the displacement once`, () => {
		const code = [0xb1, 0, 1, 0x38, ...diagonal, 0xb0, operand, opcode];
		expect(glyph(prepare(), [1, 20], code).xCoords).toEqual([2, 21]);
	});
}

test("ALIGNRP projects the difference between both points", () => {
	expect(
		glyph(prepare(), [1, 2], [...diagonal, 0xb0, 1, 0x3c]).xCoords,
	).toEqual([1, 1]);
});

test("ALIGNPTS moves both points by equal amounts when the distance is odd", () => {
	expect(glyph(prepare(), [10, 15], [0xb1, 0, 1, 0x27]).xCoords).toEqual([
		12, 13,
	]);
});

test("a nearly perpendicular projection cannot amplify a one-pixel move", () => {
	// Projection vector (512, 16376) in 2.14, freedom along x.
	const code = [0xb9, 2, 0, 0x3f, 0xf8, 0x0a, 0xb1, 0, 64, 0x48];
	expect(glyph(prepare(), [0], code).xCoords).toEqual([0]);
});

test("ISECT truncates a negative parallel-line average toward zero", () => {
	const code = [0xb4, 4, 0, 1, 2, 3, 0x0f];
	expect(glyph(prepare(), [-4, -3, -2, 0, 10], code).xCoords[4]).toBe(-2);
});

test("diagonal motion applies a 16.16 movement vector before final rounding", () => {
	const code = [...diagonal, 0xb0, 0, 0xb8, 1, 18, 0x48];
	expect(glyph(prepare(), [0], code).xCoords).toEqual([387]);
});

test("line vector components truncate to 2.14 before use", () => {
	// Raise point 1 to y=1, then measure the vector from (4,1) to (0,0).
	const code = [0, 0xb1, 1, 1, 0x48, 0xb1, 0, 1, 0x06, 0x0c];
	expect(glyph(prepare(), [0, 4], code).stack).toEqual([-15894, -3973]);
});
