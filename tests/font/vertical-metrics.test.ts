import { expect, test } from "bun:test";
import { Reader } from "../../src/font/binary/reader.ts";
import { Font } from "../../src/font/font.ts";
import { getVerticalMetrics, parseVmtx } from "../../src/font/tables/vmtx.ts";
import { Tags } from "../../src/types.ts";

const fixture = "tests/fixtures/variable-phantom-metrics.ttf";

for (const count of [0, 2]) {
	test(`vmtx rejects ${count} long metrics for one glyph`, async () => {
		const bytes = await Bun.file(fixture).arrayBuffer();
		const original = Font.load(bytes);
		const view = new DataView(bytes);
		view.setUint16(original.getTableRecord(Tags.maxp)!.offset + 4, 1);
		view.setUint16(original.getTableRecord(Tags.vhea)!.offset + 34, count);
		const lazy = Font.load(bytes);
		expect(() => lazy.vmtx).toThrow(RangeError);
		expect(() => Font.load(bytes, { eagerTables: [Tags.vmtx] })).toThrow(
			RangeError,
		);
	});
}

test("vmtx reads signed trailing bearings within the declared table", () => {
	const bytes = new Uint8Array([0, 3, 0, 0, 0, 100, 248, 0, 0]);
	const reader = new Reader(bytes.buffer, 1, 6);
	reader.seek(1);
	expect(() => parseVmtx(reader, 1, 2)).toThrow(RangeError);
	expect(reader.offset).toBe(1);

	const complete = new Reader(bytes.buffer, 1);
	complete.seek(1);
	const metrics = parseVmtx(complete, 1, 2);
	expect(getVerticalMetrics(metrics, 0)).toEqual({
		advanceHeight: 0,
		topSideBearing: 100,
	});
	expect(getVerticalMetrics(metrics, 1)).toEqual({
		advanceHeight: 0,
		topSideBearing: -2048,
	});
});
