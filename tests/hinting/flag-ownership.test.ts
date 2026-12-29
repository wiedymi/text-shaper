import { expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import {
	createHintingEngine,
	type GlyphOutline,
	hintGlyph,
	setSize,
} from "../../src/hinting/index.ts";

const cases = [
	{
		name: "FLIPPT",
		before: [0x13, 0x01, 0x21, 0x01],
		after: [0x13, 0x00, 0x20, 0x01],
		program: [0xb0, 2, 0x17, 0xb1, 1, 2, 0x80],
	},
	{
		name: "FLIPRGON",
		before: [0x13, 0x00, 0x20, 0x01],
		after: [0x13, 0x01, 0x21, 0x01],
		program: [0xb1, 1, 2, 0x81],
	},
	{
		name: "FLIPRGOFF",
		before: [0x13, 0x01, 0x21, 0x01],
		after: [0x13, 0x00, 0x20, 0x01],
		program: [0xb1, 1, 2, 0x82],
	},
];

function makeOutline(flags: Uint8Array, program: number[]): GlyphOutline {
	return {
		xCoords: [0, 128, 128, 0],
		yCoords: [0, 0, 128, 128],
		flags,
		contourEnds: [3],
		instructions: Uint8Array.from(program),
	};
}

function makeEngine() {
	const engine = createHintingEngine(1024);
	expect(setSize(engine, 16, 16)).toBeNull();
	return engine;
}

for (const { name, before, after, program } of cases) {
	test(`${name} leaves reused Buffer flags intact`, () => {
		const backing = Buffer.from([0x7e, ...before, 0xaa]);
		const flags = backing.subarray(1, -1);
		const outline = makeOutline(flags, program);
		const engine = makeEngine();

		const first = hintGlyph(engine, outline);
		const firstSnapshot = [...first.flags];
		const second = hintGlyph(engine, outline);

		expect([first.error, second.error]).toEqual([null, null]);
		expect(firstSnapshot).toEqual(after);
		expect([...first.flags]).toEqual(after);
		expect([...second.flags]).toEqual(after);
		expect([...backing]).toEqual([0x7e, ...before, 0xaa]);
		expect(first.flags.buffer).not.toBe(flags.buffer);

		first.flags[1] ^= 1;
		expect([...second.flags]).toEqual(after);
		expect([...backing]).toEqual([0x7e, ...before, 0xaa]);
	});

	test(`${name} keeps the same result from ordinary Uint8Array flags`, () => {
		const flags = Uint8Array.from(before);
		const outline = makeOutline(flags, program);
		const engine = makeEngine();
		const first = hintGlyph(engine, outline);
		const second = hintGlyph(engine, outline);

		expect([first.error, second.error]).toEqual([null, null]);
		expect([...first.flags]).toEqual(after);
		expect([...second.flags]).toEqual(after);
		expect([...flags]).toEqual(before);
	});
}

test("hinting reuses point flags when no instruction changes them", () => {
	const flags = Uint8Array.of(1, 1, 1, 1);
	const outline = makeOutline(flags, [0xb1, 1, 2, 0x81]);
	const result = hintGlyph(makeEngine(), outline);

	expect(result.error).toBeNull();
	expect(result.flags).toBe(flags);
});
