import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { type Font, GlyphBuffer } from "../../../src/index.ts";
import { Reader } from "../../../src/font/binary/reader.ts";
import { parseGsub, GsubLookupType } from "../../../src/font/tables/gsub.ts";
import {
	parseHvar,
	getAdvanceWidthDelta,
} from "../../../src/font/tables/hvar.ts";
import { createShapePlan } from "../../../src/shaper/shape-plan.ts";
import { __testing } from "../../../src/shaper/shaper.ts";

function words(data: number[]) {
	const bytes = new DataView(new ArrayBuffer(data.length * 2));
	data.forEach((v, i) => bytes.setUint16(i * 2, v));
	return new Reader(bytes);
}
function latinTable(...lookups: number[][]) {
	let offset = 2 + lookups.length * 2;
	const offsets = lookups.map((l) => {
		const at = offset;
		offset += l.length * 2;
		return at;
	});
	return parseGsub(
		words([
			1,
			0,
			10,
			30,
			44,
			1,
			0x6c61,
			0x746e,
			8,
			4,
			0,
			0,
			0xffff,
			1,
			0,
			1,
			0x6c69,
			0x6761,
			8,
			0,
			1,
			0,
			lookups.length,
			...offsets,
			...lookups.flat(),
		]),
	);
}
const single = (delta: number) => [1, 0, 1, 8, 1, 6, delta, 1, 1, 65];
function planFor(gsub: ReturnType<typeof parseGsub>) {
	const font = { gsub, gpos: null, gdef: null } as unknown as Font;
	const plan = createShapePlan(font, "latn", null, "ltr");
	return {
		plan,
		run() {
			const buffer = new GlyphBuffer();
			buffer.initFromCodepoints([65], [0], (cp) => cp);
			__testing.applyGsub(font, buffer, plan);
			return buffer.glyphIds();
		},
	};
}
test("reassigning a reversed subtable array changes cached rule order", () => {
	const rule = (index: number) => [3, 0, 1, 16, 0, 1, 0, index, 1, 1, 65];
	const chain = [6, 0, 3, 12, 34, 56, ...rule(1), ...rule(2), ...rule(3)];
	const table = latinTable(chain, single(1), single(2), single(3));
	const { run } = planFor(table);
	const lookup = table.lookups[0]!;
	if (lookup.type !== GsubLookupType.ChainingContext)
		throw Error("Expected a chain");
	expect(run()).toEqual([66]);
	lookup.subtables = lookup.subtables.reverse();
	expect(run()).toEqual([68]);
});
for (const key of ["gsubLookupMap", "gposLookupMap"] as const) {
	test("a replacement " + key + " overrides lazy lookup resolution", () => {
		const { plan } = planFor(latinTable(single(1)));
		const replacement = new Map();
		plan[key] = replacement;
		expect(plan[key]).toBe(replacement);
	});
}
test("editing a filtered lookup preserves the original indices for nested rules", () => {
	const rule = [6, 0, 1, 8, 3, 0, 1, 16, 0, 1, 0, 2, 1, 1, 65];
	const table = latinTable(rule, [99, 0, 0], single(1));
	expect(table.lookups.length).toBe(2);
	table.lookups[0] = { ...table.lookups[0]!, flag: 8 };
	table.lookups[1] = latinTable(single(3)).lookups[0]!;
	const { plan, run } = planFor(table);
	expect(plan.gsubLookups[0]!.lookup.flag).toBe(8);
	expect(run()).toEqual([68]);
	plan.gsubLookupMap = new Map();
	expect(run()).toEqual([65]);
});
test("shared HVAR offsets expose independent mutable records", () => {
	const hvar = parseHvar(
		words([
			1, 0, 0, 20, 0, 56, 0, 0, 0, 0, 1, 0, 16, 2, 0, 26, 0, 26, 1, 1, 0, 16384,
			16384, 1, 1, 1, 0, 20, 0, 2, 2,
		]),
	);
	const deltas = () => [0, 1].map((i) => getAdvanceWidthDelta(hvar, i, [1]));
	expect(deltas()).toEqual([20, 20]);
	hvar.itemVariationStore.itemVariationData[0]!.deltaSets[0]![0] = 99;
	expect(deltas()).toEqual([99, 20]);
});
test("a DataView from another realm preserves its own bounds", () => {
	const view = runInNewContext(
		"new DataView(Uint8Array.of(8,0,42,7).buffer,1,2)",
	);
	const r = new Reader(view);
	expect(r.uint16()).toBe(42);
	expect(() => r.uint8()).toThrow();
});

test("an unsupported trailing lookup keeps the visible slot writable", () => {
	const table = latinTable(single(1), [99, 0, 0]);
	const edited = { ...table.lookups[0]!, flag: 8 };
	table.lookups[0] = edited;
	expect(planFor(table).plan.gsubLookups[0]!.lookup).toBe(edited);
});
