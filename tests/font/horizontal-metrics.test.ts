import { expect, test } from "bun:test";
import { Font } from "../../src/font/font.ts";
import { Tags } from "../../src/types.ts";

const fixture = "tests/fixtures/NotoSansCoptic-Regular.ttf";

test("advance widths match the full table including shared trailing widths", async () => {
	const bytes = await Bun.file(fixture).arrayBuffer();
	const font = Font.load(bytes);
	const parsed = Font.load(bytes);
	const reference = parsed.hmtx;
	const metrics = reference.hMetrics;
	expect(metrics.length).toBeLessThan(font.numGlyphs);
	for (let id = 0; id <= font.numGlyphs; id++) {
		expect(font.leftSideBearing(id)).toBe(parsed.leftSideBearing(id));
		expect(font.advanceWidth(id)).toBe(
			metrics[Math.min(id, metrics.length - 1)]!.advanceWidth,
		);
	}

	// The first read fixes the metrics even if the caller reuses the input bytes.
	const record = font.getTableRecord(Tags.hmtx)!;
	new Uint8Array(bytes, record.offset, record.length).fill(0);
	expect(font.advanceWidth(0)).toBe(metrics[0]!.advanceWidth);
	expect(font.hmtx).toEqual(reference);
	font.hmtx.hMetrics[metrics.length - 1]!.advanceWidth = 65535;
	expect(font.advanceWidth(font.numGlyphs - 1)).toBe(65535);
});

test("a missing trailing bearing still fails on the first width read", async () => {
	const bytes = await Bun.file(fixture).arrayBuffer();
	const record = Font.load(bytes).getTableRecord(Tags.hmtx)!;
	const font = Font.load(bytes.slice(0, record.offset + record.length - 1));
	expect(() => font.advanceWidth(0)).toThrow(RangeError);
});

test("short hmtx records cannot borrow bytes from an adjacent table", async () => {
	const bytes = await Bun.file(fixture).arrayBuffer();
	for (const read of [
		(font: Font) => font.advanceWidth(0),
		(font: Font) => font.leftSideBearing(0),
		(font: Font) => font.hmtx,
	]) {
		const font = Font.load(bytes);
		font.getTableRecord(Tags.hmtx)!.length -= 2;
		expect(() => read(font)).toThrow(RangeError);
	}
});
