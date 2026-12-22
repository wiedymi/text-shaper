import { expect, test } from "bun:test";
import { Reader } from "../../../src/font/binary/reader.ts";
import { parseContextPos } from "../../../src/font/tables/gpos-contextual.ts";
import { parseContextSubst } from "../../../src/font/tables/gsub-contextual.ts";

function context(words: number[], truncate = 0) {
	const bytes = new DataView(new ArrayBuffer(3 + words.length * 2));
	for (let i = 0; i < words.length; i++) bytes.setUint16(3 + i * 2, words[i]!);
	const reader = new Reader(bytes, 2, bytes.byteLength - 2 - truncate);
	reader.seek(1);
	return reader;
}

for (const [name, parse] of [
	["GPOS", parseContextPos],
	["GSUB", parseContextSubst],
] as const) {
	test(`${name} resolves each rule from its own set and preserves order`, () => {
		// Two rules in reverse file order, an absent set and a second set.
		const words = [
			1, 42, 3, 12, 0, 32, 2, 12, 6, 2, 0, 17, 1, 1, 0, 9, 1, 4, 2, 0, 19, 1, 3,
			1, 2, 3,
		];
		const reader = context(words);
		const [table] = parse(reader, [1]);
		expect(reader.offset).toBe(1);
		if (table?.format !== 1) throw new Error("Expected glyph rules");
		expect(table.coverage.glyphs()).toEqual([1, 2, 3]);
		expect(table.ruleSets).toEqual([
			[
				{
					glyphCount: 1,
					inputSequence: [],
					lookupRecords: [{ sequenceIndex: 0, lookupListIndex: 9 }],
				},
				{ glyphCount: 2, inputSequence: [17], lookupRecords: [] },
			],
			null,
			[{ glyphCount: 2, inputSequence: [19], lookupRecords: [] }],
		]);
	});
	test(`${name} checks class rules against the end of the table`, () => {
		const words = [
			2, 10, 16, 1, 24, 1, 1, 3, 1, 3, 1, 0, 1, 4, 2, 1, 7, 1, 0xffff,
		];
		const [table] = parse(context(words), [1]);
		if (table?.format !== 2) throw new Error("Expected class rules");
		expect(table.classRuleSets[0]).toEqual([
			{
				glyphCount: 2,
				inputClasses: [7],
				lookupRecords: [{ sequenceIndex: 1, lookupListIndex: 0xffff }],
			},
		]);
		expect(() => parse(context(words, 1), [1])).toThrow();
		words[14] = 0;
		expect(() => parse(context(words), [1])).toThrow();
	});
}
