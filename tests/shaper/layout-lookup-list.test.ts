import { expect, test } from "bun:test";
import { Reader } from "../../src/font/binary/reader.ts";
import { parseGsub } from "../../src/font/tables/gsub.ts";
import { parseGpos } from "../../src/font/tables/gpos.ts";
import { createShapePlan } from "../../src/shaper/shape-plan.ts";
import type { Font } from "../../src/font/font.ts";

function table(second: number) {
	// Default language enables liga, which addresses lookup 1.
	const words = [
		1, 0, 10, 30, 44,
		1, 0x4446, 0x4c54, 8, 4, 0, 0, 0xffff, 1, 0,
		1, 0x6c69, 0x6761, 8, 0, 1, 1,
		2, 6, second, 99, 0, 0, 1, 0, 0,
	];
	const bytes = new DataView(new ArrayBuffer(words.length * 2));
	words.forEach((value, i) => bytes.setUint16(2 * i, value));
	return new Reader(bytes);
}

test("unsupported lookups do not renumber subsequent feature indices", () => {
	const gsub = parseGsub(table(12));
	const font = { gsub, gpos: null } as Font;
	const plan = createShapePlan(font, "latn", null, "ltr");
	expect(plan.gsubLookups.map(entry => entry.index)).toEqual([1]);
	expect(plan.gsubLookupMap.get(1)?.lookup).toBe(gsub.lookups[0]);
	expect(plan.gsubLookupMap.has(0)).toBe(false);
	expect(gsub.lookups).toHaveLength(1);
});

for (const parse of [parseGsub, parseGpos]) {
	test(`${parse.name} validates lookup offsets against the table`, () => {
		expect(() => parse(table(13))).toThrow();
	});
}

test("a disabled malformed lookup stays unread until requested", () => {
	const data = table(12);
	const view = new DataView(data.bytes(data.length).buffer);
	view.setUint16(50, 1);
	view.setUint16(54, 0xffff);
	const gsub = parseGsub(new Reader(view));
	const plan = createShapePlan({ gsub, gpos: null } as Font, "latn", null, "ltr");
	expect(plan.gsubLookups[0]?.index).toBe(1);
	expect(() => gsub.lookups).toThrow();
	expect(() => gsub.lookups).toThrow();
});
