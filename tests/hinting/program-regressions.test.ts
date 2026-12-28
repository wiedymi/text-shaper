import { expect, test } from "bun:test";
import {
	CodeRange,
	createExecContext,
	createHintingEngine,
	executeFontProgram,
	hintGlyph,
	loadCVTProgram,
	loadFontProgram,
	runGlyphProgram,
	runProgram,
	setCodeRange,
	setSize,
} from "../../src/hinting/index.ts";

function run(code: number[], maxStack = 16) {
	const ctx = createExecContext(maxStack, 2, 2, 1);
	runGlyphProgram(ctx, Uint8Array.from(code));
	return ctx;
}

test("DIV truncates the signed fixed-point quotient toward zero", () => {
	expect(run([0xb1, 2, 3, 0x62]).stack[0]).toBe(42);
	expect(run([0xb0, 2, 0x65, 0xb0, 3, 0x62]).stack[0]).toBe(-42);
});

test("ODD and EVEN use the current rounding mode including negative ties", () => {
	expect(run([0x7a, 0xb0, 40, 0x56]).stack[0]).toBe(0);
	expect(run([0x7a, 0xb0, 40, 0x57]).stack[0]).toBe(1);
	expect(run([0xb0, 32, 0x65, 0x56]).stack[0]).toBe(1);
});

test("S45ROUND rounds to diagonal grid multiples and SROUND cannot invert a distance", () => {
	expect(run([0xb0, 0x48, 0x77, 0xb0, 64, 0x68]).stack[0]).toBe(45);
	expect(run([0xb0, 0x41, 0x76, 0xb0, 1, 0x68]).stack[0]).toBe(0);
});

test("truncated byte and word pushes cannot fabricate operands", () => {
	for (const code of [[0xb1, 1], [0xb8, 1], [0x40], [0x41, 2, 0, 1]]) {
		const ctx = run(code);
		expect(ctx.error).not.toBeNull();
		expect(ctx.stackTop).toBe(0);
	}
});

test("stack operations validate capacity and fixed or variable input counts", () => {
	for (const code of [
		[0x21],
		[0x23],
		[0x8a],
		[0xb0, 1, 0x20],
		[0xb1, 1, 2],
		[0xb0, 2, 0x5d],
		[0xb0, 2, 0x17, 0x80],
		[0x0c],
	]) {
		const ctx = run(code, 1);
		expect(ctx.error).toContain("stack");
		expect(ctx.stackTop).toBeGreaterThanOrEqual(0);
		expect(ctx.stackTop).toBeLessThanOrEqual(1);
	}
});

test("taken jumps report out-of-range targets without throwing or succeeding silently", () => {
	for (const code of [
		[0xb8, 0xff, 0xfc, 0x1c],
		[0xb1, 3, 1, 0x78],
		[0xb1, 3, 0, 0x79],
	]) {
		expect(run(code).error).not.toBeNull();
	}
	expect(run([0xb0, 1, 0x1c]).error).toBeNull();
});

for (const [name, definition, branch, call] of [
	["JMPR in CALL", [0xb0, 3, 0x2c], [0x1c], [0xb0, 3, 0x2b]],
	["JROT in LOOPCALL", [0xb0, 3, 0x2c], [0xb0, 1, 0x78], [0xb1, 2, 3, 0x2a]],
	["JROF in IDEF", [0xb0, 0x90, 0x89], [0xb0, 0, 0x79], [0x90]],
] as const) {
	test(`${name} can jump to ENDF but cannot skip the return`, () => {
		const ctx = createExecContext();
		for (const distance of [1, 2]) {
			const code = Uint8Array.of(
				...definition,
				0xb0,
				distance,
				...branch,
				0x2d,
			);
			setCodeRange(ctx, CodeRange.Font, code);
			runProgram(ctx, CodeRange.Font);
			expect(ctx.error).toBeNull();
			runGlyphProgram(ctx, Uint8Array.of(...call, 0xb0, 42));
			if (distance === 1) {
				expect(ctx.error).toBeNull();
				expect(ctx.stack[0]).toBe(42);
			} else {
				expect(ctx.error).not.toBeNull();
			}
		}
	});
}

test("one IDEF slot can define a sparse opcode", () => {
	const ctx = run([0xb0, 0x91, 0x89, 0xb0, 9, 0x2d, 0x91]);
	expect(ctx.error).toBeNull();
	expect(ctx.stack[0]).toBe(9);
});

test("unterminated definitions never become callable", () => {
	for (const op of [0x2c, 0x89]) {
		const ctx = run([0xb0, 0, op, 0xb0, 5]);
		expect(ctx.error).toContain("missing ENDF");
		expect(ctx.FDefs[0]?.active).toBe(false);
		expect(ctx.IDefs[0]?.active).toBe(false);
	}
});

test("failed font and size programs cannot be cached as successes", () => {
	const engine = createHintingEngine(1000);
	loadFontProgram(engine, Uint8Array.of(0x91));
	expect(executeFontProgram(engine)).toContain("Unknown opcode");
	expect(setSize(engine, 16, 12)).toContain("Unknown opcode");
	loadFontProgram(engine, Uint8Array.of(0xb0, 2));
	expect(executeFontProgram(engine)).toBeNull();
	expect(engine.ctx.stack[0]).toBe(2);
	loadCVTProgram(engine, Uint8Array.of(0x91));
	expect(setSize(engine, 16, 12)).toContain("Unknown opcode");
	expect(setSize(engine, 16, 12)).toContain("Unknown opcode");
	loadCVTProgram(engine, Uint8Array.of(0xb0, 3));
	expect(setSize(engine, 16, 12)).toBeNull();
	expect(engine.ctx.stack[0]).toBe(3);
});

for (const previous of ["size", "glyph"]) {
	test(`a replacement font program starts with default rounding after a ${previous} program`, () => {
		const engine = createHintingEngine(1024);
		const roundOff = Uint8Array.of(0x7a);
		if (previous === "size") loadCVTProgram(engine, roundOff);
		expect(setSize(engine, 16, 16)).toBeNull();
		if (previous === "glyph")
			hintGlyph(engine, { ...outline, instructions: roundOff });

		// Default ROUND maps 42 to the function number 64.
		loadFontProgram(engine, Uint8Array.of(0xb0, 42, 0x68, 0x2c, 0xb0, 77, 0x2d));
		expect(setSize(engine, 16, 16)).toBeNull();
		const result = hintGlyph(engine, {
			...outline,
			instructions: Uint8Array.of(0xb0, 0, 0xb0, 64, 0x2b, 0x48),
		});
		expect(result.error).toBeNull();
		expect(result.xCoords[0]).toBe(77);
	});
}

test("a replacement font program starts with clean storage", () => {
	const engine = createHintingEngine(1024);
	loadCVTProgram(engine, Uint8Array.of(0xb1, 0, 27, 0x42));
	expect(setSize(engine, 16, 16)).toBeNull();

	// The first storage slot supplies function number zero on a fresh load.
	loadFontProgram(engine, Uint8Array.of(0xb0, 0, 0x43, 0x2c, 0xb0, 77, 0x2d));
	expect(setSize(engine, 16, 16)).toBeNull();
	const result = hintGlyph(engine, {
		...outline,
		instructions: Uint8Array.of(0xb0, 0, 0xb0, 0, 0x2b, 0x48),
	});
	expect(result.error).toBeNull();
	expect(result.xCoords[0]).toBe(77);
});

test("same ppem with a different point size or render target reruns prep", () => {
	const engine = createHintingEngine(1000);
	loadCVTProgram(engine, Uint8Array.of(0x4c));
	expect(setSize(engine, 16, 11)).toBeNull();
	expect(setSize(engine, 16, 12)).toBeNull();
	expect(engine.ctx.stack[0]).toBe(12 * 64);
	engine.ctx.renderMode = "mono";
	expect(setSize(engine, 16, 12)).toBeNull();
	expect(engine.ctx.grayscale).toBe(false);
});

test("conditional prep starts each size from the original graphics state", () => {
	const engine = createHintingEngine(1000);
	loadCVTProgram(
		engine,
		Uint8Array.of(0x4b, 0xb0, 12, 0x54, 0x58, 0xb0, 9, 0x1a, 0x59),
	);
	expect(setSize(engine, 12, 12)).toBeNull();
	expect(engine.ctx.defaultGS.minimumDistance).toBe(9);
	expect(setSize(engine, 20, 20)).toBeNull();
	expect(engine.ctx.defaultGS.minimumDistance).toBe(64);
});

const outline = {
	xCoords: [120],
	yCoords: [400],
	flags: Uint8Array.of(1),
	contourEnds: [0],
	tsb: 100,
	advanceHeight: 1000,
	instructions: Uint8Array.of(0xb0, 0, 0x80),
};

test("hinted on-curve flags reflect FLIPPT without changing the input", () => {
	const engine = createHintingEngine(1000);
	setSize(engine, 10, 10);
	const result = hintGlyph(engine, outline);
	expect(result.error).toBeNull();
	expect(result.flags[0]).toBe(0);
	expect(outline.flags[0]).toBe(1);
});

test("top and bottom phantom points reflect the supplied vertical metrics", () => {
	const engine = createHintingEngine(1000);
	setSize(engine, 10, 10);
	hintGlyph(engine, {
		...outline,
		instructions: Uint8Array.of(0, 0xb0, 3, 0x46, 0xb0, 4, 0x46),
	});
	expect([...engine.ctx.stack.slice(0, 2)]).toEqual([320, -320]);
});

test("a fresh program recovers after an error in a preceding range", () => {
	const ctx = run([0x91]);
	expect(ctx.error).not.toBeNull();
	setCodeRange(ctx, CodeRange.Font, Uint8Array.of(0xb0, 11));
	runProgram(ctx, CodeRange.Font);
	expect(ctx.error).toBeNull();
	expect(ctx.stack[0]).toBe(11);
});

test("one glyph cannot overwrite prep storage for the next glyph", () => {
	const engine = createHintingEngine(1000);
	loadCVTProgram(engine, Uint8Array.of(0xb1, 0, 27, 0x42));
	setSize(engine, 10, 10);
	hintGlyph(engine, {
		...outline,
		instructions: Uint8Array.of(0xb1, 0, 55, 0x42),
	});
	hintGlyph(engine, { ...outline, instructions: Uint8Array.of(0xb0, 0, 0x43) });
	expect(engine.ctx.stack[0]).toBe(27);
});

for (const [name, define, id, call] of [
	["FDEF", 0x2c, 3, [0xb0, 3, 0x2b]],
	["IDEF", 0x89, 0x91, [0x91]],
] as const) {
	test(`replacing PREP restores the original font ${name}`, () => {
		const engine = createHintingEngine(1000, 16, 1, 1);
		const definition = (value: number) =>
			Uint8Array.of(0xb0, id, define, 0xb0, value, 0x2d);
		loadFontProgram(engine, definition(32));
		loadCVTProgram(engine, definition(96));
		const read = () => {
			expect(setSize(engine, 16, 16)).toBeNull();
			const result = hintGlyph(engine, {
				...outline,
				instructions: Uint8Array.of(0xb0, 0, ...call, 0x48),
			});
			expect(result.error).toBeNull();
			return result.xCoords[0];
		};
		expect(read()).toBe(96);
		loadCVTProgram(engine, new Uint8Array());
		expect(read()).toBe(32);
	});
}

test("replacing PREP releases slots used only by the old program", () => {
	const engine = createHintingEngine(1000, 16, 1, 1);
	for (const id of [3, 4]) {
		loadCVTProgram(engine, Uint8Array.of(0xb0, id, 0x2c, 0x2d));
		expect(setSize(engine, 16, 16)).toBeNull();
	}
});
