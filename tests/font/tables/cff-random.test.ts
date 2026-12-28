import { expect, test } from "bun:test";
import {
	executeCffCharString,
	Font,
	getCffGlyphWidth,
	Tags,
} from "../../../src/index.ts";

// FontTools-generated CFF tables. Each rectangle starts at two random
// values scaled by 64. A global subroutine produces the second value.
const defaultSeed =
	"01000401000101010f5365656465642d526567756c6172000101010e8b8bf738f305c10f8edb12c411000000010101070c17cb0c180b0000220002010102120e0c17cb0c18201d15ef8b8bb3278b050ef88814";
const privateSeed =
	"01000401000101010f5365656465642d526567756c6172000101010e8b8bf738f305c10f95db12c411000000010101070c17cb0c180b0000220002010102120e0c17cb0c18201d15ef8b8bb3278b050e1d0000cccc0c13f88814";
const cidSeeds =
	"01000401000101010f5365656465642d526567756c6172000101011cf81bf81c8b0c1e8b8bf738f3058e0c22e00fe40c25f7190c24e81100020101060e41646f62654964656e7469747900010101070c17cb0c180b0100010100000001000301010212220e0c17cb0c18201d15ef8b8bb3278b050e0c17cb0c18201d15ef8b8bb3278b050e00020101050995f7271295f731121d000080000c13f888141d0000cccc0c13f88814";

function loadCff(hex: string): Font {
	const table = Buffer.from(hex, "hex");
	const bytes = new Uint8Array(28 + table.length);
	const view = new DataView(bytes.buffer);
	view.setUint32(0, 0x4f54544f);
	view.setUint16(4, 1);
	view.setUint32(12, Tags.CFF);
	view.setUint32(20, 28);
	view.setUint32(24, table.length);
	bytes.set(table, 28);
	return Font.load(bytes.buffer);
}

for (const [name, hex, first, second] of [
	["default seed", defaultSeed, 26802, 23030],
	["Private DICT seed", privateSeed, 52429, 16385],
] as const) {
	test(`CFF outline and bounds are repeatable with the ${name}`, () => {
		const font = loadCff(hex);
		const x = first / 1024;
		const y = second / 1024;
		const bounds = { xMin: x, yMin: y, xMax: x + 100, yMax: y + 40 };
		const contours = font.getGlyphContours(1)!;
		expect(contours[0]?.[0]).toEqual({ x, y, onCurve: true });
		expect(font.getGlyphBounds(1)).toEqual(bounds);
		expect(font.getGlyphContoursAndBounds(1)).toEqual({ contours, bounds });
		expect(font.getGlyphContoursWithVariation(1, [])).toEqual(contours);
		expect(getCffGlyphWidth(font.cff!, 1)).toBe(500);
	});
}

test("CFF random uses the CID glyph's private dictionary on every execution", () => {
	const font = loadCff(cidSeeds);
	const cff = font.cff!;
	for (const [glyph, x, y] of [
		[2, 52429 / 1024, 16385 / 1024],
		[1, 32769 / 1024, 34817 / 1024],
		[2, 52429 / 1024, 16385 / 1024],
	] as const) {
		expect(executeCffCharString(cff, glyph)?.[0]?.[0]).toEqual({
			x,
			y,
			onCurve: true,
		});
	}
});

test("CFF random excludes zero and includes one", () => {
	const cff = loadCff(cidSeeds).cff!;
	const dict = cff.fdArrays[0]![0]!;
	dict.initialRandomSeed = 65536;
	expect(executeCffCharString(cff, 1)?.[0]?.[0]?.x).toBe(1 / 1024);
	dict.initialRandomSeed = 65535;
	expect(executeCffCharString(cff, 1)?.[0]?.[0]?.x).toBe(64);
});
