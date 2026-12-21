import { expect, test } from "bun:test";
import { GlyphBuffer } from "../../src/buffer/glyph-buffer.ts";
import { UnicodeBuffer } from "../../src/buffer/unicode-buffer.ts";
import { shape, shapeInto } from "../../src/shaper/shaper.ts";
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

test("fresh and reused runs honor edited metrics and custom widths", async () => {
	const font = await Font.fromFile(fixture);
	const input = new UnicodeBuffer().addStr("AA");
	const options = { script: "latn" };
	const id = font.glyphId(65);
	const reused = new GlyphBuffer();
	function check(width: number) {
		const fresh = shape(font, input, options);
		shapeInto(font, input, reused, options);
		expect(fresh.positions.map((p) => p.xAdvance)).toEqual([width, width]);
		expect(reused.positions).toEqual(fresh.positions);
		expect(fresh.positions[0]).not.toBe(fresh.positions[1]);
		reused.positions[0]!.xOffset = 12;
	}
	const original = font.advanceWidth;
	check(font.advanceWidth(id));
	font.advanceWidth = () => 123;
	check(123);
	font.advanceWidth = original;
	const metrics = font.hmtx.hMetrics;
	metrics[Math.min(id, metrics.length - 1)]!.advanceWidth = 65535;
	check(65535);
});
