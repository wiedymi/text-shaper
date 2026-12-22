import { expect, test } from "bun:test";
import { Reader } from "../../../src/font/binary/reader.ts";
import { parseGpos } from "../../../src/font/tables/gpos.ts";
import { parseGsub } from "../../../src/font/tables/gsub.ts";
import { findScript } from "../../../src/layout/structures/layout-common.ts";

// Two script records with different tags. The second language system
// ends at the end of the table. The feature and lookup lists are empty.
function layout(short = false) {
	const words = [
		1, 0, 14, 10, 12, 0, 0,
		2, 0, 20, 14, 0, 10, 24,
		4, 0, 0, 8, 0,
		4, 0, 0, 9, 1, 3,
	];
	const data = new DataView(new ArrayBuffer(1 + 2 * words.length));
	words.forEach((word, i) => data.setUint16(1 + i * 2, word));
	return new Reader(data, 1, 2 * words.length - Number(short));
}

for (const parse of [parseGsub, parseGpos]) {
	test(parse.name + " defers unrelated scripts and bounds each language read", () => {
		const { scriptList } = parse(layout(true));
		expect(findScript(scriptList, 20)?.defaultLangSys?.requiredFeatureIndex).toBe(8);
		expect(findScript(scriptList, 99)).toBeNull();
		expect(() => findScript(scriptList, 10)).toThrow();
		expect(() => scriptList.scripts).toThrow();
		const replacement = [{ scriptTag: 42, script: { defaultLangSys: null, langSysRecords: [] } }];
		scriptList.scripts = replacement;
		expect(findScript(scriptList, 20)).toBeNull();
		expect(findScript(scriptList, 42)).toBe(replacement[0]!.script);
	});

	test(parse.name + " keeps script identity and exposes mutable records", () => {
		const { scriptList } = parse(layout());
		const script = findScript(scriptList, 10)!;
		expect(script.defaultLangSys?.featureIndices).toEqual([3]);
		expect(findScript(scriptList, 10)).toBe(script);
		const all = scriptList.scripts;
		expect(all[1]!.script).toBe(script);
		expect(all.map((row) => row.scriptTag)).toEqual([20, 10]);
		all[1]!.scriptTag = 20;
		expect(findScript(scriptList, 10)).toBeNull();
		expect(findScript(scriptList, 20)).toBe(all[0]!.script);
		expect(Object.keys(scriptList)).toEqual(["scripts"]);
	});
}

test("a frozen script list still decodes and exposes its editable records", () => {
	const { scriptList } = parseGsub(layout());
	Object.freeze(scriptList);
	const selected = findScript(scriptList, 10)!;
	const records = scriptList.scripts;
	expect(records[1]!.script).toBe(selected);
	records[1]!.scriptTag = 42;
	expect(findScript(scriptList, 42)).toBe(selected);
	expect(() => {
		scriptList.scripts = [];
	}).toThrow();
	expect(scriptList.scripts).toBe(records);
});
