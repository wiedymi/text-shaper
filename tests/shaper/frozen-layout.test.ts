import { expect, test } from "bun:test";
import { Direction, Font, shape, UnicodeBuffer } from "../../src/index.ts";

test("frozen Syriac classes and chaining rules give the same glyphs before and after public reads", async () => {
	const path = "tests/fixtures/NotoSansSyriac-Regular.ttf";
	const run = (font: Font) =>
		shape(font, new UnicodeBuffer().addStr("ܫܠܡܐ ܥܠܝܟ").setScript("Syrc").setDirection(Direction.RTL));
	const expected = run(await Font.fromFile(path));
	const font = await Font.fromFile(path);
	Object.freeze(font.gdef!.glyphClassDef);
	const rules = [];
	for (const lookup of font.gsub!.lookups) {
		for (const row of lookup.subtables)
			if ("chainClassRuleSets" in row) rules.push(Object.freeze(row));
	}
	expect(rules.length).toBeGreaterThan(0);
	const before = run(font);
	expect(before.infos).toEqual(expected.infos);
	expect(before.positions).toEqual(expected.positions);
	for (const row of rules) {
		expect(row.chainClassRuleSets).toBeArray();
	}
	const after = run(font);
	expect(after.infos).toEqual(expected.infos);
	expect(after.positions).toEqual(expected.positions);
});

test("Syriac ligature sets remain readable when frozen before first use", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansSyriac-Regular.ttf");
	let count = 0;
	for (const lookup of font.gsub!.lookups) {
		for (const table of lookup.subtables) {
			if (!("ligatureSets" in table)) continue;
			Object.freeze(table);
			const sets = table.ligatureSets;
			expect(table.ligatureSets).toBe(sets);
			count += sets.length;
		}
	}
	expect(count).toBeGreaterThan(0);
});

test("Naskh mark positions survive reading frozen targets before mark arrays", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoNaskhArabic[wght].ttf");
	const run = () => shape(font, new UnicodeBuffer().addStr("بِسْمِ")
		.setScript("Arab").setDirection(Direction.RTL));
	const expected = run();
	expect(expected.positions.some((p) => p.xOffset !== 0 && p.yOffset !== 0)).toBe(true);
	const marks = [];
	for (const lookup of font.gpos!.lookups) {
		for (const table of lookup.subtables) {
			if ("baseArray" in table) {
				expect(Object.freeze(table).baseArray).toBeArray();
				marks.push(table.markArray);
			} else if ("ligatureArray" in table) {
				expect(Object.freeze(table).ligatureArray).toBeArray();
				marks.push(table.markArray);
			} else if ("mark2Array" in table) {
				expect(Object.freeze(table).mark2Array).toBeArray();
				marks.push(table.mark1Array);
			}
		}
	}
	expect(marks.length).toBeGreaterThan(0);
	for (const array of marks.reverse())
		expect(Object.freeze(array).markRecords).toBeArray();
	const after = run();
	expect(after.infos).toEqual(expected.infos);
	expect(after.positions).toEqual(expected.positions);
});
