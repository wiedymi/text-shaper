import { expect, test } from "bun:test";
import {
	executeCffCharString,
	Font,
	getCffGlyphWidth,
	parseCff,
	Reader,
	Tags,
} from "../../../src/index.ts";

// These FontTools-generated CFF tables draw a rectangle from (10, 20) to
// (110, 120). The Top DICT shears it by half its Y coordinate. The second
// CID Font DICT first scales Y by one half and adds an offset of (10, 20).
const plain =
	"010004010001010110536c616e7465642d526567756c6172000101011d1e1c3f8b1e5c4f1e1c3f8b8b0c07959ff702f70c05c80f8edd12cb110000000000002200020101020d0e959f15ef8b8bef278b050ef88814";
const cid =
	"0100040100010101124349444d61747269782d526567756c6172000101012bf81bf81c8b0c1e1e1c3f8b1e5c4f1e1c3f8b8b0c07959ff702f70c058e0c22e90fed0c25f7180c24f11100020101060e41646f62654964656e746974790000010001010000000100030101020d180e959f15ef8b8bef278b050e959f15ef8b8bef278b050e0002010105138ef730128c8b8b1ea5ff959f0c078ef73312f88814f88814";
const cid2000 =
	"0100040100010101124349444d61747269782d526567756c6172000101011df81bf81c8b0c1e959ff702f70c058e0c22db0fdf0c25f70a0c24e31100020101060e41646f62654964656e746974790000010001010000000100030101020d180e959f15ef8b8bef278b050e959f15ef8b8bef278b050e0002010105188ef727121e5c4f8b1e25c5ff1e5c4f8b8b0c078ef72a12f88814f88814";

function fontWithCff(hex: string, unitsPerEm = 1000): Font {
	const table = Buffer.from(hex, "hex");
	const head = 44;
	const cff = head + 56;
	const bytes = new Uint8Array(cff + table.length);
	const view = new DataView(bytes.buffer);
	view.setUint32(0, 0x4f54544f);
	view.setUint16(4, 2);
	view.setUint32(12, Tags.CFF);
	view.setUint32(20, cff);
	view.setUint32(24, table.length);
	view.setUint32(28, Tags.head);
	view.setUint32(36, head);
	view.setUint32(40, 54);
	view.setUint16(head, 1);
	view.setUint32(head + 12, 0x5f0f3cf5);
	view.setUint16(head + 18, unitsPerEm);
	bytes.set(table, cff);
	return Font.load(bytes.buffer);
}

function corners(points: number[][]) {
	return [points.map(([x, y]) => ({ x, y, onCurve: true }))];
}

const sheared = corners([[20, 20], [120, 20], [170, 120], [70, 120]]);

test("CFF contours and bounds include the font matrix", () => {
	const font = fontWithCff(plain);
	const bounds = { xMin: 20, yMin: 20, xMax: 170, yMax: 120 };
	expect(font.getGlyphContours(1)).toEqual(sheared);
	expect(font.getGlyphBounds(1)).toEqual(bounds);
	expect(font.getGlyphContoursAndBounds(1)).toEqual({ contours: sheared, bounds });
	expect(font.getGlyphContoursWithVariation(1, [])).toEqual(sheared);
	expect(getCffGlyphWidth(font.cff!, 1)).toBe(500);
});

test("CFF applies the selected CID font matrix before the top matrix", () => {
	const font = fontWithCff(cid);
	const cff = font.cff!;
	expect(executeCffCharString(cff, 1)).toEqual(sheared);
	expect(executeCffCharString(cff, 2)).toEqual(
		corners([[35, 30], [135, 30], [160, 80], [60, 80]]),
	);
	expect(getCffGlyphWidth(cff, 2)).toBe(500);
});

test("CFF uses head units per em when only the CID Font DICT has a matrix", () => {
	const font = fontWithCff(cid2000, 2000);
	expect(executeCffCharString(font.cff!, 2)).toEqual(sheared);
	expect(font.getGlyphContours(2)).toEqual(sheared);
});

test("a CID table reader and shallow copies retain the font's em size lazily", () => {
	const font = fontWithCff(cid2000, 2000);
	let reads = 0;
	Object.defineProperty(font, "unitsPerEm", {
		get() {
			reads++;
			return 2000;
		},
	});
	const cff = parseCff(font.getTableReader(Tags.CFF)!);
	expect(reads).toBe(0);
	expect(executeCffCharString(cff, 2)).toEqual(sheared);
	expect(executeCffCharString({ ...cff }, 2)).toEqual(sheared);
	expect(executeCffCharString({ ...font.cff! }, 2)).toEqual(sheared);
});

test("a standalone CID reader uses the default 1000-unit em", () => {
	const bytes = Uint8Array.from(Buffer.from(cid2000, "hex"));
	const cff = parseCff(new Reader(bytes.buffer));
	expect(executeCffCharString(cff, 2)).toEqual(
		corners([[10, 10], [60, 10], [85, 60], [35, 60]]),
	);
});
