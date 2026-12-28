import { expect, test } from "bun:test";
import {
	type CffTable,
	executeCffCharString,
	Font,
	getCffGlyphWidth,
	parseCff,
	Reader,
	Tags,
} from "../../../src/index.ts";

const bytes = await Bun.file(
	"tests/fonts/STIXTwoMath-Regular.otf",
).arrayBuffer();
const stix = Font.load(bytes);

// FontTools Type 2 widths. The private dictionary has default 720 and nominal 579.
for (const [char, expected] of [
	["A", 718], // A local subroutine consumes the width operand.
	["G", 720], // No explicit width.
	["ħ", 579], // Explicit zero relative to the nominal width.
	[" ", 235], // A negative operand followed immediately by endchar.
	["\u0300", 0],
] as const) {
	test(`STIX Two Math gives a CFF width of ${expected} for ${char}`, () => {
		const id = stix.glyphIdForChar(char);
		expect(stix.advanceWidth(id)).toBe(expected);
		expect(getCffGlyphWidth(stix.cff!, id)).toBe(expected);
	});
}

test("CID glyph widths use the selected font dictionary", () => {
	const cff: CffTable = {
		version: { major: 1, minor: 0 },
		names: ["Example"],
		topDicts: [
			{ ros: { registry: "Adobe", ordering: "Identity", supplement: 0 } },
		],
		strings: [],
		globalSubrs: [],
		charStrings: [[Uint8Array.of(14), Uint8Array.of(149, 14)]],
		localSubrs: [[]],
		fdSelects: [{ format: 0, select: (id) => id }],
		fdArrays: [[{ defaultWidthX: 600 }, { nominalWidthX: 450 }]],
	};
	expect(getCffGlyphWidth(cff, 0)).toBe(600);
	expect(getCffGlyphWidth(cff, 1)).toBe(460);
	expect(getCffGlyphWidth(cff, 2)).toBe(0);
});

test("parseCff resolves the private dictionary from the table start", () => {
	const reader = new Reader(bytes);
	reader.seek(stix.getTableRecord(Tags.CFF)!.offset);
	const cff = parseCff(reader);
	expect(cff.localSubrs[0]?.length).toBe(1577);
	const id = stix.glyphIdForChar("A");
	expect(executeCffCharString(cff, id)).toEqual(stix.getGlyphContours(id));
});
