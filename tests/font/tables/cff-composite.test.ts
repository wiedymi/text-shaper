import { expect, test } from "bun:test";
import {
	executeCffCharString,
	Font,
	getCffGlyphWidth,
	parseCff,
	Reader,
} from "../../../src/index.ts";

// The three CharStrings are A, acute, and a composite translated by (-4,25).
// StandardEncoding selects codes 65 and 194, whose SIDs are 34 and 125.
function compositeFont(charset: number[]) {
	const start = 23;
	// biome-ignore format: keep the four CharStrings on separate lines
	const data = Uint8Array.of(
		1, 0, 4, 1,
		0, 1, 1, 1, 2, 70, // Name INDEX
		0, 1, 1, 1, 5, 139 + start, 15, 139 + start + charset.length, 17,
		0, 0, 0, 0, // empty String and Global Subr INDEXes
		...charset,
		0, 4, 1, 1, 2, 9, 16, 23,
		14,
		139, 139, 21, 149, 139, 5, 14,
		139, 139, 21, 139, 144, 5, 14,
		239, 135, 164, 204, 247, 86, 14,
	);
	const bytes = new Uint8Array(data.length + 5);
	bytes.set(data, 5);
	return parseCff(new Reader(bytes.buffer, 5));
}

for (const charset of [
	[0, 0, 34, 0, 125, 0, 200],
	[1, 0, 34, 0, 0, 125, 0, 0, 200, 0],
	[2, 0, 34, 0, 0, 0, 125, 0, 0, 0, 200, 0, 0],
]) {
	test(`Type 2 composite resolves charset format ${charset[0]} and preserves width`, () => {
		const cff = compositeFont(charset);
		expect(getCffGlyphWidth(cff, 3)).toBe(100);
		const contours = executeCffCharString(cff, 3);
		expect(contours?.map((c) => c.map(({ x, y }) => [x, y]))).toEqual([
			[
				[0, 0],
				[10, 0],
			],
			[
				[-4, 25],
				[-4, 30],
			],
		]);
		expect(executeCffCharString(cff, 2)?.[0]?.[0]?.y).toBe(0);
	});
}

const abril = Bun.file(
	"reference/opentype.js/test/fonts/AbrilFatface-Regular.otf",
);
if (await abril.exists()) {
	const font = Font.load(await abril.arrayBuffer());
	for (const [char, width, count, box] of [
		["ä", 549, 4, [20, -10, 549, 706]],
		[";", 262, 2, [35, -156, 217, 495]],
	] as const) {
		test(`Abril Fatface preserves the composite outline of ${char}`, () => {
			const id = font.glyphIdForChar(char);
			expect(getCffGlyphWidth(font.cff!, id)).toBe(width);
			expect(font.getGlyphContours(id)).toHaveLength(count);
			const [xMin, yMin, xMax, yMax] = box;
			expect(font.getGlyphBounds(id)).toEqual({ xMin, yMin, xMax, yMax });
		});
	}
}

test("endchar exits the whole glyph even when reached through a shared subroutine", () => {
	const cff = compositeFont([0, 0, 34, 0, 125, 0, 200]);
	// Both glyphs pass a different local index into the same global subroutine.
	cff.localSubrs[0] = [Uint8Array.of(14), Uint8Array.of(11)];
	cff.globalSubrs = [Uint8Array.of(10, 139, 139, 21, 146, 139, 5, 11)];
	cff.charStrings[0]![1] = Uint8Array.of(32, 32, 29, 14);
	cff.charStrings[0]![2] = Uint8Array.of(33, 32, 29, 14);
	expect(executeCffCharString(cff, 2)?.[0]?.[1]?.x).toBe(7);
	expect(executeCffCharString(cff, 1)).toEqual([]);
});

test("predefined charsets resolve StandardEncoding names without a width operand", () => {
	for (const [charset, comma, period] of [
		[0, 13, 15],
		[1, 12, 14],
		[2, 8, 10],
	]) {
		const cff = compositeFont([0, 0, 34, 0, 125, 0, 200]);
		const strings = cff.charStrings[0]!;
		cff.topDicts[0]!.charset = charset;
		strings[comma] = strings[1]!;
		strings[period] = strings[2]!;
		// bchar and achar are codes 44 and 46, never glyph indices.
		strings[3] = Uint8Array.of(139, 149, 183, 185, 14);
		expect(getCffGlyphWidth(cff, 3)).toBe(0);
		expect(executeCffCharString(cff, 3)?.[1]?.[1]?.y).toBe(15);
	}
});

test("missing and nested CFF components cannot emit a partial composite", () => {
	const cff = compositeFont([0, 0, 34, 0, 125, 0, 200]);
	const strings = cff.charStrings[0]!;
	strings[1] = strings[3]!;
	expect(executeCffCharString(cff, 3)).toBeNull();
	strings[1] = Uint8Array.of(14);
	cff.topDicts[0]!.charset = 0;
	expect(executeCffCharString(cff, 3)).toBeNull();
});

test("CFF transforms composite components and their offsets together", () => {
	const cff = compositeFont([0, 0, 34, 0, 125, 0, 200]);
	cff.topDicts[0]!.fontMatrix = [0.001, 0, 0.0005, 0.001, 0.01, 0.02];
	const contours = executeCffCharString(cff, 3);
	expect(contours?.map((contour) => contour.map(({ x, y }) => [x, y]))).toEqual([
		[[10, 20], [20, 20]],
		[[18.5, 45], [21, 50]],
	]);
});
