import { expect, test } from "bun:test";
import {
	processContextual,
	processInsertion,
	processRearrangement,
} from "../../src/aat/state-machine.ts";
import { GlyphBuffer } from "../../src/buffer/glyph-buffer.ts";
import { UnicodeBuffer } from "../../src/buffer/unicode-buffer.ts";
import { Reader } from "../../src/font/binary/reader.ts";
import { Font } from "../../src/font/font.ts";
import {
	type MorxContextualSubtable,
	type MorxInsertionSubtable,
	type MorxRearrangementSubtable,
	MorxSubtableType,
	parseMorx,
} from "../../src/font/tables/morx.ts";
import { __testing, shape, shapeInto } from "../../src/shaper/shaper.ts";
import { BufferFlags, ClusterLevel, Direction } from "../../src/types.ts";

const coverage = { vertical: false, descending: false, logical: false };
const base = { coverage, subFeatureFlags: 1 };

function glyphs(...ids: number[]) {
	return ids.map((glyphId, cluster) => ({
		glyphId,
		cluster,
		codepoint: glyphId,
		mask: 42,
	}));
}

function rearrangement(flags: number[]): MorxRearrangementSubtable {
	return {
		...base,
		type: MorxSubtableType.Rearrangement,
		stateTable: {
			nClasses: 5,
			classTable: { format: 0, classArray: Array(10).fill(4) },
			stateArray: flags.map((flags, i) =>
				Array(5).fill({ newState: i + 1, flags }),
			),
		},
	};
}

test("AAT verbs move the whole middle run and leave outside glyphs untouched", () => {
	// x in Apple's morx verb table can stand for any number of glyphs.
	const expected = [
		"123456",
		"234561",
		"612345",
		"623451",
		"345612",
		"345621",
		"561234",
		"651234",
		"562341",
		"652341",
		"634512",
		"634521",
		"563412",
		"563421",
		"653412",
		"653421",
	];
	for (const [verb, result] of expected.entries()) {
		const input = glyphs(0, 1, 2, 3, 4, 5, 6, 7);
		processRearrangement(
			rearrangement([0, 0x8000, 0, 0, 0, 0, 0x2000 | verb, 0]),
			input,
		);
		expect(input.map((g) => g.glyphId).join(""), `verb ${verb}`).toBe(
			`0${result}7`,
		);
	}
});

test("short marked ranges cannot overwrite adjacent glyphs or lose components", () => {
	for (const verb of [4, 6, 8, 10, 12, 15]) {
		const input = glyphs(1, 2, 3, 4);
		processRearrangement(rearrangement([0, 0x8000, 0x2000 | verb, 0]), input);
		expect(
			input.map((g) => g.glyphId),
			`verb ${verb}`,
		).toEqual([1, 2, 3, 4]);
	}
});

test("DontAdvance reprocesses the current position in the new state", () => {
	const input = glyphs(1, 2, 3);
	processRearrangement(rearrangement([0x8000, 0x4000, 0x2003, 0]), input);
	expect(input.map((g) => g.glyphId)).toEqual([2, 1, 3]);
});

const keep = { newState: 0, flags: 0, markIndex: 0xffff, currentIndex: 0xffff };
function contextual(actions: (typeof keep)[]): MorxContextualSubtable {
	return {
		...base,
		type: MorxSubtableType.Contextual,
		stateTable: {
			nClasses: 5,
			classTable: { format: 0, classArray: [1, 4, 4, 4] },
			stateArray: actions.map((action) => [keep, keep, keep, keep, action]),
		},
		substitutionTable: [
			new Map([
				[1, 2],
				[2, 3],
				[3, 0],
			]),
		],
	};
}

test("context substitutions use the old mark before setting the new mark", () => {
	const input = glyphs(1, 2);
	processContextual(
		contextual([
			{ ...keep, newState: 1, flags: 0x8000 },
			{ ...keep, flags: 0x8000, markIndex: 0 },
		]),
		input,
	);
	expect(input.map((g) => g.glyphId)).toEqual([2, 2]);
});

test("contextual substitutions honor DontAdvance and ignore zero replacements", () => {
	const input = glyphs(1, 3);
	processContextual(
		contextual([
			{ ...keep, newState: 1, flags: 0x4000, currentIndex: 0 },
			{ ...keep, currentIndex: 0 },
		]),
		input,
	);
	expect(input.map((g) => g.glyphId)).toEqual([3, 3]);
});

test("contextual substitution starts with the first glyph marked", async () => {
	const font = await Font.fromFile(
		"reference/rustybuzz/tests/fonts/text-rendering-tests/TestMORXEighteen.ttf",
	);
	const cases = [
		{ text: "ACDE", ids: [7, 4, 15, 6], advances: [1000, 596, 1000, 556] },
		{ text: "D", ids: [10], advances: [1000] },
		{ text: "ABDE", ids: [2, 8, 15, 6], advances: [639, 1000, 1000, 556] },
	];
	const reused = new GlyphBuffer();
	for (const { text, ids, advances } of cases) {
		for (const direction of [Direction.LTR, Direction.RTL]) {
			const rtl = direction === Direction.RTL;
			const characters = Array.from(text);
			for (const level of [
				ClusterLevel.MonotoneGraphemes,
				ClusterLevel.MonotoneCharacters,
				ClusterLevel.Characters,
			]) {
				const input = new UnicodeBuffer()
					.addStr(rtl ? characters.toReversed().join("") : text, 4)
					.setScript("latn")
					.setDirection(direction)
					.setClusterLevel(level);
				const fresh = shape(font, input);
				shapeInto(font, input, reused);
				expect(fresh.glyphIds()).toEqual(ids);
				expect(fresh.clusters()).toEqual(
					characters.map((_, i) => 4 + (rtl ? characters.length - 1 - i : i)),
				);
				expect(fresh.positions.map(({ xAdvance }) => xAdvance)).toEqual(
					advances,
				);
				expect(reused.infos).toEqual(fresh.infos);
				expect(reused.positions).toEqual(fresh.positions);
			}
		}
	}
});

const none = {
	newState: 0,
	flags: 0,
	markedInsertIndex: 0xffff,
	currentInsertIndex: 0xffff,
};
function insertion(actions: (typeof none)[]): MorxInsertionSubtable {
	return {
		...base,
		type: MorxSubtableType.Insertion,
		stateTable: {
			nClasses: 5,
			classTable: { format: 0, classArray: [1, 4, 4] },
			stateArray: actions.map((entry) => [none, none, none, none, entry]),
		},
		insertionGlyphs: [7, 8, 9],
	};
}

test("morx inserts independent counts before a marked glyph and after the current glyph", () => {
	const table = insertion([
		{ ...none, newState: 1, flags: 0x8000 },
		{
			...none,
			flags: 0x1000 | 0x0400 | (2 << 5) | 1,
			currentInsertIndex: 1,
			markedInsertIndex: 0,
		},
	]);
	const result = processInsertion(table, glyphs(1, 2));
	expect(result.map((g) => g.glyphId)).toEqual([7, 1, 2, 8, 9]);
});

test("a truncated insertion list is ignored without inserting a partial run", () => {
	const table = insertion([
		{ ...none, flags: (2 << 5) | 2, currentInsertIndex: 2 },
	]);
	expect(processInsertion(table, glyphs(1))).toEqual(glyphs(1));
});

test("DontAdvance makes a newly inserted glyph available to the next state", () => {
	const table = insertion([
		{
			...none,
			flags: 0x4000 | 0x0800 | (1 << 5),
			newState: 1,
			currentInsertIndex: 0,
		},
		none,
		none,
	]);
	table.stateTable.classTable.classArray[7] = 1;
	table.stateTable.stateArray[1][1] = {
		...none,
		flags: 1 << 5,
		currentInsertIndex: 1,
		newState: 2,
	};
	const result = processInsertion(table, glyphs(1));
	expect(result.map((g) => g.glyphId)).toEqual([7, 8, 1]);
});

test("DontAdvance keeps the current glyph when inserting after it", async () => {
	const font = await Font.fromFile(
		"reference/rustybuzz/tests/fonts/text-rendering-tests/TestMORXThirtyfive.ttf",
	);
	const reused = new GlyphBuffer();
	for (const direction of [Direction.LTR, Direction.RTL]) {
		const rtl = direction === Direction.RTL;
		for (const level of [
			ClusterLevel.MonotoneGraphemes,
			ClusterLevel.MonotoneCharacters,
			ClusterLevel.Characters,
		]) {
			const input = new UnicodeBuffer()
				.addStr(rtl ? "YAX" : "XAY", 4)
				.setScript("latn")
				.setDirection(direction)
				.setClusterLevel(level);
			const fresh = shape(font, input);
			shapeInto(font, input, reused);
			expect(fresh.glyphIds()).toEqual([7, 2, 3, 4, 6, 8]);
			expect(fresh.clusters()).toEqual(
				rtl ? [6, 5, 5, 5, 5, 4] : [4, 5, 5, 5, 5, 6],
			);
			expect(fresh.positions.map(({ xAdvance }) => xAdvance)).toEqual([
				586, 639, 626, 596, 556, 566,
			]);
			expect(reused.infos).toEqual(fresh.infos);
			expect(reused.positions).toEqual(fresh.positions);
		}
	}
});

test("repeated current-after insertions remain in slot order", () => {
	const table = insertion([
		{ ...none, newState: 1, flags: 0x6020, currentInsertIndex: 0 },
		{ ...none, newState: 2, flags: 0x6020, currentInsertIndex: 1 },
		{ ...none, flags: 0x2020, currentInsertIndex: 2 },
	]);
	table.stateTable.classTable.classArray[2] = 1;
	const output = processInsertion(table, glyphs(1, 2));
	expect(output.map(({ glyphId }) => glyphId)).toEqual([1, 9, 8, 7, 2]);
	expect(output.map(({ cluster }) => cluster)).toEqual([0, 0, 0, 0, 1]);
});

test("marked split-vowel insertions keep the cluster of the vowel", () => {
	const table = insertion([
		{ ...none, newState: 1, flags: 0x8000 },
		{ ...none, flags: 0x0400 | (1 << 5) | 1, markedInsertIndex: 0 },
	]);
	const result = processInsertion(table, glyphs(1, 2));
	expect(result.find((g) => g.glyphId === 7)?.cluster).toBe(1);
});

test("AAT uses the first traversal glyph for an insertion before any mark is set", () => {
	const table = insertion([{ ...none, flags: 0x0403, markedInsertIndex: 0 }]);
	table.stateTable.classTable.classArray[2] = 1;
	const font = {
		morx: { chains: [{ defaultFlags: 1, subtables: [table] }] },
		glyphId: (cp: number) => (cp === 0x41 ? 1 : 2),
		advanceWidth: (glyphId: number) => glyphId * 10,
	} as unknown as Font;
	const reused = new GlyphBuffer();
	const cases: [string, Direction, number[]][] = [
		["ZZA", Direction.LTR, [6, 6, 6, 4, 5, 6]],
		["AZZ", Direction.RTL, [4, 4, 4, 6, 5, 4]],
	];
	for (const [text, direction, characterClusters] of cases) {
		for (const level of [
			ClusterLevel.MonotoneGraphemes,
			ClusterLevel.MonotoneCharacters,
			ClusterLevel.Characters,
		]) {
			const input = new UnicodeBuffer()
				.addStr(text, 4)
				.setDirection(direction)
				.setClusterLevel(level);
			const fresh = shape(font, input);
			shapeInto(font, input, reused);
			expect(fresh.glyphIds()).toEqual([7, 8, 9, 2, 2, 1]);
			expect(fresh.clusters()).toEqual(
				level === ClusterLevel.Characters
					? characterClusters
					: [4, 4, 4, 4, 4, 4],
			);
			expect(fresh.positions.map(({ xAdvance }) => xAdvance)).toEqual([
				70, 80, 90, 20, 20, 10,
			]);
			expect(reused.infos).toEqual(fresh.infos);
			expect(reused.positions).toEqual(fresh.positions);
			expect(input.clusters).toEqual([4, 5, 6]);
		}
	}
});

test("AAT can insert after an implicit mark before its glyph is emitted", () => {
	const table = insertion([{ ...none, flags: 0x1001, markedInsertIndex: 0 }]);
	table.stateTable.classTable.classArray[2] = 1;
	const output = processInsertion(table, glyphs(1, 2));
	expect(output.map((glyph) => glyph.glyphId)).toEqual([1, 7, 2]);
	expect(output.map((glyph) => glyph.cluster)).toEqual([0, 0, 1]);
});

test("AAT keeps the mark index when the same action inserts at the old mark", () => {
	const table = insertion([none]);
	table.stateTable.classTable = { format: 0, classArray: [1, 4, 5, 6, 1] };
	table.stateTable.nClasses = 7;
	table.stateTable.stateArray[0].push(
		{ ...none, flags: 0x8403, markedInsertIndex: 0 },
		{ ...none, flags: 0x8003, markedInsertIndex: 0 },
	);
	table.stateTable.stateArray[0][4] = { ...none, flags: 0x8000 };
	const idsByChar: Record<string, number> = { M: 1, A: 2, B: 3, X: 4 };
	const font = {
		morx: { chains: [{ defaultFlags: 1, subtables: [table] }] },
		glyphId: (cp: number) => idsByChar[String.fromCodePoint(cp)]!,
		advanceWidth: (glyphId: number) => glyphId * 10,
	} as unknown as Font;
	const cases = [
		{
			text: "XXAA",
			ids: [7, 8, 7, 8, 9, 9, 4, 4, 2, 2],
			sources: [2, 2, 3, 3, 3, 2, 0, 1, 2, 3],
		},
		{
			text: "XXBB",
			ids: [4, 7, 8, 7, 8, 9, 9, 4, 3, 3],
			sources: [0, 2, 2, 3, 3, 3, 2, 1, 2, 3],
		},
		{
			text: "MAB",
			ids: [7, 8, 7, 8, 9, 9, 1, 2, 3],
			sources: [1, 1, 2, 2, 2, 1, 0, 1, 2],
		},
	];
	const reused = new GlyphBuffer();
	for (const { text, ids, sources } of cases) {
		for (const direction of [Direction.LTR, Direction.RTL]) {
			const rtl = direction === Direction.RTL;
			for (const level of [
				ClusterLevel.MonotoneGraphemes,
				ClusterLevel.MonotoneCharacters,
				ClusterLevel.Characters,
			]) {
				const logical = rtl ? Array.from(text).reverse().join("") : text;
				const input = new UnicodeBuffer()
					.addStr(logical, 4)
					.setDirection(direction)
					.setClusterLevel(level);
				const fresh = shape(font, input);
				shapeInto(font, input, reused);
				expect(fresh.glyphIds()).toEqual(ids);
				const sourceClusters = sources.map(
					(index) => 4 + (rtl ? text.length - 1 - index : index),
				);
				const monotone = ids.map(() => 4);
				if (text === "XXBB") {
					// Insertion after the mark leaves the first X in its own cluster.
					if (rtl) monotone[0] = 7;
					else monotone.fill(5, 1);
				}
				expect(fresh.clusters()).toEqual(
					level === ClusterLevel.Characters ? sourceClusters : monotone,
				);
				expect(fresh.positions.map(({ xAdvance }) => xAdvance)).toEqual(
					ids.map((id) => id * 10),
				);
				expect(reused.infos).toEqual(fresh.infos);
				expect(reused.positions).toEqual(fresh.positions);
				expect(input.clusters).toEqual(
					Array.from(text, (_, index) => index + 4),
				);
			}
		}
	}
});

test("AAT keeps the marked output index across insertions before it", () => {
	const cases = [
		{ secondFlags: 0x1001, ids: [7, 9, 8, 1, 2, 3] },
		{ secondFlags: 0x1401, ids: [9, 7, 8, 1, 2, 3] },
	];
	for (const mark of [0, 0x8000]) {
		for (const { secondFlags, ids } of cases) {
			const table = insertion([
				{ ...none, newState: 1, flags: mark },
				{ ...none, newState: 2, flags: 0x1402, markedInsertIndex: 0 },
				{ ...none, flags: secondFlags, markedInsertIndex: 2 },
			]);
			table.stateTable.classTable.classArray[3] = 4;
			table.stateTable.stateArray[2][0] = table.stateTable.stateArray[2][4]!;
			const output = processInsertion(table, glyphs(1, 2, 3));
			expect(output.map((g) => g.glyphId)).toEqual(ids);
			expect(output.map((g) => g.cluster)).toEqual([0, 0, 0, 0, 1, 2]);
			const end = processInsertion(table, glyphs(1, 2));
			expect(end.map((g) => g.glyphId)).toEqual(ids.slice(0, -1));
			expect(end.map((g) => g.cluster)).toEqual([0, 0, 0, 0, 1]);
		}
	}
});

test("AAT SetMark keeps the output index when inserting before the current glyph", () => {
	const table = insertion([
		{ ...none, newState: 1, flags: 0xa840, currentInsertIndex: 0 },
		{ ...none, flags: 0x1001, markedInsertIndex: 2 },
	]);
	const font = {
		morx: { chains: [{ defaultFlags: 1, subtables: [table] }] },
		glyphId: (cp: number) => cp - 0x40,
		advanceWidth: (glyphId: number) => glyphId * 10,
	} as unknown as Font;
	const reused = new GlyphBuffer();
	for (const direction of [Direction.LTR, Direction.RTL]) {
		for (const level of [
			ClusterLevel.MonotoneGraphemes,
			ClusterLevel.MonotoneCharacters,
			ClusterLevel.Characters,
		]) {
			const input = new UnicodeBuffer()
				.addStr(direction === Direction.RTL ? "BA" : "AB", 4)
				.setDirection(direction)
				.setClusterLevel(level);
			const fresh = shape(font, input);
			shapeInto(font, input, reused);
			expect(fresh.glyphIds()).toEqual([7, 9, 8, 1, 2]);
			expect(fresh.clusters()).toEqual(
				direction === Direction.RTL ? [5, 5, 5, 5, 4] : [4, 4, 4, 4, 5],
			);
			expect(fresh.positions.map(({ xAdvance }) => xAdvance)).toEqual([
				70, 90, 80, 10, 20,
			]);
			expect(reused.infos).toEqual(fresh.infos);
			expect(reused.positions).toEqual(fresh.positions);
			expect(input.clusters).toEqual([4, 5]);
		}
	}
});

test("horizontal shaping skips vertical-only morx substitutions", () => {
	const table = contextual([{ ...keep, currentIndex: 0 }]);
	table.coverage = { ...coverage, vertical: true };
	const buffer = new GlyphBuffer();
	buffer.initFromInfos(glyphs(1));
	__testing.applyMorx(
		{ morx: { chains: [{ defaultFlags: 1, subtables: [table] }] } } as Font,
		buffer,
	);
	expect(buffer.glyphIds()).toEqual([1]);
});

test("morx respects descending, logical and visual order independently", () => {
	for (const direction of [Direction.LTR, Direction.RTL]) {
		for (const logical of [true, false]) {
			for (const descending of [true, false]) {
				const table = contextual([
					{ ...keep, newState: 1 },
					{ ...keep, currentIndex: 0 },
				]);
				table.coverage = { ...coverage, logical, descending };
				const buffer = new GlyphBuffer();
				buffer.direction = direction;
				buffer.initFromInfos(glyphs(1, 2));
				__testing.applyMorx(
					{
						morx: { chains: [{ defaultFlags: 1, subtables: [table] }] },
					} as Font,
					buffer,
				);
				const reverse =
					descending !== (!logical && direction === Direction.RTL);
				expect(buffer.glyphIds()).toEqual(reverse ? [2, 2] : [1, 3]);
			}
		}
	}
});

// One contextual action substitutes glyph 2 if preceded by glyph 1.
// Offsets to the substitution lookups are relative to the directory itself.
function contextualData() {
	const view = new DataView(new ArrayBuffer(36 + 104));
	view.setUint16(0, 2);
	view.setUint32(4, 1);
	view.setUint32(8, 1);
	view.setUint32(12, view.byteLength - 8);
	view.setUint32(20, 1);
	view.setUint32(24, view.byteLength - 24);
	view.setUint32(28, 1);
	view.setUint32(32, 1);
	[6, 20, 28, 64, 88].forEach((v, i) => view.setUint32(36 + 4 * i, v));
	[
		0, 1, 4, 5, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 2, 0, 0,
		0xffff, 0xffff, 2, 0, 0xffff, 0xffff, 0, 0, 0xffff, 0, 0, 4, 8, 2, 1, 9,
	].forEach((v, i) => view.setUint16(36 + 20 + 2 * i, v));
	return view;
}

test("parsed morx contextual substitutions reach shape and shapeInto", () => {
	const font = {
		morx: parseMorx(new Reader(contextualData())),
		glyphId: (cp: number) => cp - 64,
		advanceWidth: (id: number) => id * 10,
	} as Font;
	const text = new UnicodeBuffer().addStr("BAB");
	const pooled = new GlyphBuffer();
	shapeInto(font, text, pooled);
	for (const buffer of [shape(font, text), pooled]) {
		expect(buffer.glyphIds()).toEqual([2, 1, 9]);
		expect(buffer.positions.map((p) => p.xAdvance)).toEqual([20, 10, 90]);
	}
});

test("morx chain lengths skip version 3 coverage data before another chain", () => {
	const data = new DataView(new ArrayBuffer(8 + 36 + 16));
	data.setUint16(0, 3);
	data.setUint32(4, 2);
	data.setUint32(12, 36);
	data.setUint32(20, 1);
	data.setUint32(24, 16);
	data.setUint32(28, MorxSubtableType.NonContextual);
	// A format 0 lookup followed by a zero coverage offset at byte 40.
	data.setUint32(44, 42);
	data.setUint32(48, 16);
	expect(parseMorx(new Reader(data)).chains[1].defaultFlags).toBe(42);
});

test("a malformed subtable cannot read beyond its chain", () => {
	const data = contextualData();
	data.setUint32(12, 16);
	expect(() => parseMorx(new Reader(data))).toThrow();
});

test("the subtable length must include its full header", () => {
	const data = contextualData();
	data.setUint32(24, 0);
	data.setUint32(28, 3); // unsupported subtable
	expect(() => parseMorx(new Reader(data))).toThrow();
});

test("morx coverage can opt into both vertical and horizontal layouts", () => {
	const data = contextualData();
	data.setUint32(28, 0xa0000001);
	const morx = parseMorx(new Reader(data));
	for (const direction of [Direction.TTB, Direction.LTR]) {
		const buffer = new GlyphBuffer();
		buffer.direction = direction;
		buffer.initFromInfos(glyphs(1, 2));
		__testing.applyMorx({ morx } as Font, buffer);
		expect(buffer.glyphIds()).toEqual([1, 9]);
	}
});

test("a format 0 contextual lookup ends before a second lookup", () => {
	const data = contextualData();
	data.setUint16(36 + 86, 0);
	data.setUint32(36 + 88, 8);
	data.setUint32(36 + 92, 12);
	data.setUint32(36 + 96, 42);
	data.setUint32(36 + 100, 43);
	const table = parseMorx(new Reader(data)).chains[0]
		.subtables[0] as MorxContextualSubtable;
	expect(table.stateTable.classTable.classArray).toEqual([1, 4, 5]);
	expect(table.substitutionTable[0]).toEqual(new Map([[0, 42]]));
});

test("morx rearrangement merges clusters only for monotone runs", () => {
	const table = rearrangement([0, 0x8000, 0, 0x2001, 0]);
	for (const level of [
		ClusterLevel.MonotoneGraphemes,
		ClusterLevel.MonotoneCharacters,
		ClusterLevel.Characters,
	]) {
		const buffer = new GlyphBuffer();
		buffer.initFromInfos(glyphs(1, 2, 3, 4, 5));
		buffer.clusterLevel = level;
		__testing.applyMorx(
			{ morx: { chains: [{ defaultFlags: 1, subtables: [table] }] } } as Font,
			buffer,
		);
		expect(buffer.glyphIds()).toEqual([1, 3, 4, 2, 5]);
		expect(buffer.infos.map((g) => g.cluster)).toEqual(
			level === ClusterLevel.Characters ? [0, 2, 3, 1, 4] : [0, 1, 1, 1, 4],
		);
	}
});

test("a mark set with DontAdvance can receive an insertion on the next transition", () => {
	for (const before of [true, false]) {
		const table = insertion([
			{ ...none, newState: 1, flags: 0xc000 },
			{ ...none, flags: (before ? 0x400 : 0) | 1, markedInsertIndex: 0 },
		]);
		const result = processInsertion(table, glyphs(1));
		expect(result.map((g) => g.glyphId)).toEqual(before ? [7, 1] : [1, 7]);
	}
});

test("a marked end-of-text action also substitutes the final input glyph", () => {
	const table = contextual([
		{ ...keep, flags: 0x8000, newState: 1 },
		{ ...keep, newState: 1 },
	]);
	table.stateTable.stateArray[1][0] = {
		...keep,
		markIndex: 0,
		currentIndex: 0,
	};
	const input = glyphs(1, 2);
	processContextual(table, input);
	expect(input.map((g) => g.glyphId)).toEqual([2, 3]);
});

test("end-of-text substitutions require an explicit mark", () => {
	const table = contextual([keep]);
	table.stateTable.stateArray[0][0] = {
		...keep,
		markIndex: 0,
		currentIndex: 0,
	};
	const input = glyphs(1, 2);
	processContextual(table, input);
	expect(input.map((g) => g.glyphId)).toEqual([1, 2]);
	processContextual(table, []);
});

const noLigature = { newState: 0, flags: 0, ligActionIndex: 0 };
function ligatureTable(descending = false) {
	const actions = [
		{ ...noLigature, newState: 1, flags: 0x8000 },
		{ ...noLigature, newState: 2 },
		{ ...noLigature, newState: 3, flags: 0xa000 },
		noLigature,
	];
	return {
		...base,
		coverage: { ...coverage, descending },
		type: MorxSubtableType.Ligature,
		stateTable: {
			nClasses: 5,
			classTable: { format: 0, classArray: [1, 4, 4, 4] },
			stateArray: actions.map((entry) => Array(5).fill(entry)),
		},
		ligatureActions: [0, 0x80000000],
		components: [0, 0, 0, 0],
		ligatures: [7],
	};
}

function morxBuffer(level: ClusterLevel, ...subtables: unknown[]) {
	const buffer = new GlyphBuffer();
	buffer.initFromInfos(glyphs(1, 2, 3));
	buffer.clusterLevel = level;
	__testing.applyMorx(
		{ morx: { chains: [{ defaultFlags: 1, subtables }] } } as Font,
		buffer,
	);
	return buffer;
}

for (const level of [
	ClusterLevel.MonotoneGraphemes,
	ClusterLevel.MonotoneCharacters,
	ClusterLevel.Characters,
]) {
	test(`a morx ligature keeps skipped glyphs inside its source span at level ${level}`, () => {
		const forward = morxBuffer(level, ligatureTable());
		const reverse = morxBuffer(level, ligatureTable(true));
		expect(forward.glyphIds()).toEqual([7, 2]);
		expect(reverse.glyphIds()).toEqual([2, 7]);
		expect(forward.clusters()).toEqual(
			level === ClusterLevel.Characters ? [0, 1] : [0, 0],
		);
		expect(reverse.clusters()).toEqual(
			level === ClusterLevel.Characters ? [1, 2] : [0, 0],
		);
	});
	test(`a split vowel inserted at the mark respects cluster level ${level}`, () => {
		const table = insertion([
			{ ...none, newState: 1, flags: 0x8000 },
			{ ...none, flags: 0x0400 | 1, markedInsertIndex: 0 },
		]);
		const result = morxBuffer(level, table);
		expect(result.glyphIds()).toEqual([7, 1, 2, 3]);
		expect(result.clusters()).toEqual(
			level === ClusterLevel.Characters ? [1, 0, 1, 2] : [0, 0, 0, 2],
		);
	});
	test(`a split vowel inserted at the current glyph respects cluster level ${level}`, () => {
		const table = insertion([
			{ ...none, newState: 1, flags: 0x8000 },
			{ ...none, flags: 1 << 5, currentInsertIndex: 0 },
		]);
		const result = morxBuffer(level, table);
		expect(result.glyphIds()).toEqual([1, 2, 7, 3]);
		expect(result.clusters()).toEqual(
			level === ClusterLevel.Characters ? [0, 1, 0, 2] : [0, 0, 0, 2],
		);
	});
}

for (const [name, flags, expected] of [
	["at the mark", 0x0401, [7, 1, 2, 2, 3]],
	["after the current glyph", 0x0020, [1, 2, 7, 2, 3]],
	["before a second member of the cluster", 0x0820, [1, 2, 7, 2, 3]],
] as const) {
	test(`a split vowel inserted ${name} keeps the whole source cluster`, () => {
		const before = !!(flags & 0x0800);
		const table = insertion([
			{ ...none, newState: 1, flags: 0x8000 },
			...(before ? [{ ...none, newState: 2 }] : []),
			{
				newState: before ? 3 : 2,
				flags,
				markedInsertIndex: 0,
				currentInsertIndex: 0,
			},
			none,
		]);
		for (const merge of [false, true]) {
			const input = glyphs(1, 2, 2, 3);
			input[2]!.cluster = 1;
			const result = processInsertion(table, input, merge);
			expect(result.map((g) => g.glyphId)).toEqual([...expected]);
			expect(result.map((g) => g.cluster)).toEqual(
				merge ? [0, 0, 0, 0, 3] : flags & 1 ? [1, 0, 1, 1, 3] : [0, 1, 0, 1, 3],
			);
		}
	});
}

test("a split vowel crossing a pending insertion retains all parts of that insertion", () => {
	const table = insertion([
		{ ...none, newState: 1, flags: 0x8000 },
		{ ...none, newState: 2, flags: 0x6840, currentInsertIndex: 0 },
		{ ...none, newState: 3, flags: 0x0401, markedInsertIndex: 2 },
		none,
	]);
	table.stateTable.classTable = {
		format: 0,
		classArray: [1, 4, 4, 1, 1, 1, 1, 4],
	};
	const result = processInsertion(table, glyphs(1, 2, 3), true);
	expect(result.map((g) => g.glyphId)).toEqual([9, 1, 7, 8, 2, 3]);
	expect(result.map((g) => g.cluster)).toEqual([0, 0, 0, 0, 0, 2]);
});

test("later morx states can still see components deleted by a ligature", () => {
	const context = contextual([{ ...keep, flags: 0x8000 }]);
	context.stateTable.stateArray[0][2] = { ...keep, markIndex: 0 };
	const result = morxBuffer(
		ClusterLevel.MonotoneGraphemes,
		ligatureTable(),
		context,
	);
	expect(result.glyphIds()).toEqual([7, 3]);
});

function checkInsertedRun(count: number, revisit = false) {
	// Insert B...C before A. Pass through every B, then insert D after C.
	const run = [...Array(count - 1).fill(2), 3];
	const table = insertion([]);
	table.insertionGlyphs = [...run, 4];
	table.stateTable.classTable.classArray = [1, 4, 5, 6, 1];
	table.stateTable.nClasses = 7;
	const begin = {
		...none,
		newState: 2,
		flags: 0x6800 | (count << 5),
		currentInsertIndex: 0,
	};
	const pass = { ...none, newState: 2 };
	const finish = { ...pass, flags: 0x2020, currentInsertIndex: count };
	const inspect = revisit ? { ...none, flags: 0x4000, newState: 3 } : pass;
	const start = [none, none, none, none, begin, none, none];
	table.stateTable.stateArray = [
		start,
		start,
		[none, none, none, none, none, inspect, finish],
		[none, none, none, none, none, pass, finish],
	];
	const result = processInsertion(table, glyphs(1), true);
	expect(result.map((g) => g.glyphId)).toEqual([...run, 4, 1]);
	expect(result.every((g) => g.cluster === 0 && g.mask === 42)).toBe(true);
}

for (const count of [3, 22, 23, 24, 25, 31]) {
	test(`DontAdvance can act on the last of ${count} inserted glyphs`, () => {
		checkInsertedRun(count);
	});
}
test("a new state may inspect each inserted glyph before advancing", () => {
	checkInsertedRun(31, true);
});

for (const insert of [false, true]) {
	test(`a DontAdvance cycle stops and retains the input, insertion=${insert}`, () => {
		const table = insertion([none]);
		table.insertionGlyphs = [1];
		let visits = 0;
		table.stateTable.stateArray[0][4] = {
			...none,
			flags: insert ? 0x6820 : 0x4000,
			get currentInsertIndex() {
				if (++visits > 24)
					throw new Error("repeated the same transition too often");
				return 0;
			},
		};
		const original = glyphs(1);
		const output = processInsertion(table, original);
		expect(output.at(-1)).toBe(original[0]);
		expect(output.length).toBe(insert ? visits + 1 : 1);
	});
}

function stays<T extends { flags: number; newState: number }>(
	empty: T,
	start: number,
	count: number,
) {
	return Array.from({ length: count }, (_, i) => ({
		...empty,
		flags: 0x4000,
		newState: start + i + 1,
	}));
}

test("context substitutions can traverse distinct states without advancing", () => {
	const table = contextual([
		...stays(keep, 0, 24),
		{ ...keep, currentIndex: 0 },
	]);
	const input = glyphs(1, 1, 1);
	processContextual(table, input);
	expect(input.map((g) => g.glyphId)).toEqual([2, 2, 2]);
});

test("a final insertion can follow a long series of distinct states", () => {
	const table = insertion([
		...stays(none, 0, 24),
		{ ...none, flags: 0x2020, currentInsertIndex: 0 },
	]);
	expect(processInsertion(table, glyphs(1)).map((g) => g.glyphId)).toEqual([
		1, 7,
	]);
});

test("a rearrangement can visit distinct states before moving the marked span", () => {
	const input = glyphs(1, 2);
	processRearrangement(
		rearrangement([0x8000, ...Array(27).fill(0x4000), 0x2003]),
		input,
	);
	expect(input.map((g) => g.glyphId)).toEqual([2, 1]);
});

test("a ligature action can follow distinct states at its second glyph", () => {
	const table = ligatureTable();
	table.stateTable.stateArray = [
		{ ...noLigature, newState: 1, flags: 0x8000 },
		...stays(noLigature, 1, 27),
		{ ...noLigature, flags: 0xa000 },
	].map((entry) => Array(5).fill(entry));
	const buffer = new GlyphBuffer();
	buffer.initFromInfos(glyphs(1, 2));
	__testing.applyMorx(
		{ morx: { chains: [{ defaultFlags: 1, subtables: [table] }] } } as Font,
		buffer,
	);
	expect(buffer.glyphIds()).toEqual([7]);
});

test("distinct insertion states still have a bounded output size", () => {
	const table = insertion([
		...stays(none, 0, 60).map((entry) => ({
			...entry,
			flags: 0x6800 | (31 << 5),
			currentInsertIndex: 0,
		})),
		none,
	]);
	table.insertionGlyphs = Array(31).fill(1);
	const original = glyphs(1);
	const out = processInsertion(table, original);
	// At most 24 actions worth of two full 31-glyph insertion lists.
	expect(out.length).toBeLessThanOrEqual(1 + 24 * 2 * 31);
	expect(out.at(-1)).toBe(original[0]);
});

test("AAT alone moves an Indic left vowel exactly once", () => {
	const table = rearrangement([0x8000, 0x2002]);
	const font = {
		morx: { chains: [{ defaultFlags: 1, subtables: [table] }] },
		glyphId: (cp: number) => (cp === 0x0d15 ? 1 : 2),
		advanceWidth: () => 100,
	} as unknown as Font;
	const output = new GlyphBuffer();
	for (const level of [
		ClusterLevel.MonotoneGraphemes,
		ClusterLevel.MonotoneCharacters,
		ClusterLevel.Characters,
	]) {
		const input = new UnicodeBuffer().addStr("കെ", 5).setClusterLevel(level);
		shapeInto(font, input, output, { script: "mlym" });
		expect(output.glyphIds()).toEqual([2, 1]);
		expect(output.clusters()).toEqual(
			level === ClusterLevel.Characters ? [6, 5] : [5, 5],
		);
		expect(shape(font, input).infos).toEqual(output.infos);
	}
});

test("AAT receives Khmer vowels in logical order and with no added vowel parts", () => {
	const table = rearrangement([0x8000, 0x2002]);
	const glyphs: Record<number, number> = {
		0x1780: 1,
		0x17c1: 2,
		0x17c4: 3,
		0x25cc: 4,
	};
	const font = {
		morx: { chains: [{ defaultFlags: 1, subtables: [table] }] },
		glyphId: (cp: number) => glyphs[cp] ?? 0,
		advanceWidth: () => 100,
	} as unknown as Font;
	const output = new GlyphBuffer();
	const origin = 0x100000005;
	for (const level of [0, 1, 2] as const) {
		for (const [vowel, id] of [
			[0x17c1, 2],
			[0x17c4, 3],
		] as const) {
			const input = new UnicodeBuffer()
				.addCodepoints([0x1780, vowel], origin)
				.setScript("khmr")
				.setClusterLevel(level);
			shapeInto(font, input, output);
			expect(output.glyphIds()).toEqual([id, 1]);
			expect(output.clusters()).toEqual(
				level === ClusterLevel.Characters
					? [origin + 1, origin]
					: [origin, origin],
			);
			const fresh = shape(font, input);
			expect(fresh.infos).toEqual(output.infos);
			expect(fresh.positions).toEqual(output.positions);
			expect(input.codepoints).toEqual([0x1780, vowel]);
			expect(input.clusters).toEqual([origin, origin + 1]);
		}
	}
});

const khmerSangam = "/System/Library/Fonts/Supplemental/Khmer Sangam MN.ttf";
test.skipIf(!(await Bun.file(khmerSangam).exists()))(
	"Khmer AAT applies its own split vowels, subscripts and dotted circle forms",
	async () => {
		const font = await Font.fromFile(khmerSangam);
		// Test the AAT route with all of the face's morx and GPOS lookups intact.
		Object.defineProperty(font, "gsub", { value: null });
		const origin = 17;
		const cases = [
			[
				[0x1780, 0x17c4],
				[[367, 1, 827], [280, 0, 1946]],
			],
			[
				[0x1780, 0x17be],
				[[364, 1, 827], [114, 0, 1229], [369, 1, 0]],
			],
			[
				[0x1780, 0x17d2, 0x179a, 0x17b6],
				[[254, 1, 860], [280, 0, 1946]],
			],
			[[0x17b7], [[581, 0, 1141]]],
		] as const;
		for (const level of [0, 1, 2] as const) {
			for (const [points, expected] of cases) {
				const input = new UnicodeBuffer()
					.addCodepoints([...points], origin)
					.setClusterLevel(level);
				const run = shape(font, input, { script: "khmr" });
				expect(
					run.infos.map(({ glyphId, cluster }, i) => [
						glyphId,
						cluster - origin,
						run.positions[i]!.xAdvance,
					]),
				).toEqual(
					expected.map(([id, cluster, advance]) => [
						id,
						level === ClusterLevel.Characters ? cluster : 0,
						advance,
					]),
				);
			}
		}
		const orphan = new UnicodeBuffer().addStr("ិ").setScript("khmr");
		orphan.setFlags(BufferFlags.BeginningOfText);
		expect(shape(font, orphan).glyphIds()).toEqual([108, 581]);
		orphan.setFlags(
			BufferFlags.BeginningOfText | BufferFlags.DoNotInsertDottedCircle,
		);
		expect(shape(font, orphan).glyphIds()).toEqual([581]);
	},
);

const malayalam = "/System/Library/Fonts/Supplemental/Malayalam MN.ttc";
test.skipIf(!(await Bun.file(malayalam).exists()))(
	"Malayalam MN receives its left vowel in logical order",
	async () => {
		const font = await Font.fromFile(malayalam);
		for (const [text, ids] of [
			["കെ", [177, 132]],
			["കൊ", [177, 132, 170]],
			["കൊ", [177, 132, 170]],
		] as const) {
			const run = shape(font, new UnicodeBuffer().addStr(text));
			expect(run.glyphIds()).toEqual([...ids]);
		}
	},
);

test("AAT composes a supported Indic vowel before morx", () => {
	const font = {
		morx: { chains: [] },
		glyphId: (cp: number) => cp,
		advanceWidth: () => 100,
	} as unknown as Font;
	const input = new UnicodeBuffer()
		.addStr("കൌക")
		.setClusterLevel(ClusterLevel.Characters);
	const run = shape(font, input);
	expect(run.glyphIds()).toEqual([0x0d15, 0x0d4c, 0x0d15]);
	expect(run.clusters()).toEqual([0, 1, 3]);
});

test("a morx move preserves both parts of a split vowel in monotone clusters", () => {
	for (const backwards of [false, true]) {
		const input = glyphs(1, 2, 3, 4);
		input[2]!.cluster = 1;
		if (backwards) input.reverse();
		const steps = backwards ? [0, 0, 0x8000, 0x2002] : [0x8000, 0x2002, 0, 0];
		processRearrangement(rearrangement(steps), input, true);
		expect(input.map((g) => g.cluster)).toEqual(
			backwards ? [3, 0, 0, 0] : [0, 0, 0, 3],
		);
	}
});

test("kerx positioning leaves an AAT mark at its own origin", () => {
	const font = {
		morx: { chains: [] },
		kerx: { subtables: [] },
		glyphId: (cp: number) => cp,
		advanceWidth: (id: number) => (id === 0x0d4d ? 0 : 600),
		unitsPerEm: 1000,
	} as unknown as Font;
	const run = shape(font, new UnicodeBuffer().addStr("സ്"));
	expect(run.positions[1]).toEqual({
		xAdvance: 0,
		yAdvance: 0,
		xOffset: 0,
		yOffset: 0,
	});
});

test.skipIf(!(await Bun.file(malayalam).exists()))(
	"Malayalam MN keeps both forms of au together and positions its own virama",
	async () => {
		const font = await Font.fromFile(malayalam);
		for (const text of ["കൌ", "കൌ"]) {
			for (const level of [
				ClusterLevel.MonotoneGraphemes,
				ClusterLevel.MonotoneCharacters,
				ClusterLevel.Characters,
			]) {
				const input = new UnicodeBuffer().addStr(text).setClusterLevel(level);
				const run = shape(font, input);
				expect(run.glyphIds()).toEqual([177, 132, 184]);
				expect(run.clusters()).toEqual(
					level === ClusterLevel.Characters ? [1, 0, 1] : [0, 0, 0],
				);
			}
		}
		const run = shape(font, new UnicodeBuffer().addStr("നമസ്കാരം"));
		expect(run.positions[3]!.xOffset).toBe(0);
		expect(run.positions[3]!.yOffset).toBe(0);
	},
);

test("BTT applies vertical morx in the same visual order as GSUB", async () => {
	const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	const subtable = rearrangement([0x8000, 0x2003, 0, 0]);
	subtable.coverage = { ...coverage, vertical: true };
	const morx = { chains: [{ defaultFlags: 1, subtables: [subtable] }] };
	Object.defineProperties(font, { gsub: { value: null }, morx: { value: morx } });
	const input = new UnicodeBuffer().addStr("ABC").setDirection(Direction.BTT);
	// The visual order CBA becomes BCA after swapping the first two glyphs.
	expect(shape(font, input).glyphIds()).toEqual(
		[66, 67, 65].map((cp) => font.glyphId(cp)),
	);
});

test("an AAT-only font receives Newa vowels in logical order", () => {
	const font = {
		morx: {
			chains: [
				{ defaultFlags: 1, subtables: [rearrangement([0x8000, 0x2002])] },
			],
		},
		glyphId: (cp: number) => (cp === 0x1140e ? 1 : 2),
		advanceWidth: () => 100,
	} as unknown as Font;
	const input = new UnicodeBuffer()
		.addCodepoints([0x1140e, 0x11436], 7)
		.setClusterLevel(ClusterLevel.Characters);
	const output = new GlyphBuffer();
	shapeInto(font, input, output);
	expect(output.glyphIds()).toEqual([2, 1]);
	expect(output.clusters()).toEqual([8, 7]);
	expect(shape(font, input).infos).toEqual(output.infos);
});

test("AAT receives the same Balinese split vowel for both canonical spellings", () => {
	const font = {
		morx: { chains: [] },
		glyphId: (cp: number) => cp,
		advanceWidth: () => 100,
	} as unknown as Font;
	for (const text of ["ᬓᭀ", "ᬓᭀ"]) {
		const input = new UnicodeBuffer()
			.addStr(text)
			.setClusterLevel(ClusterLevel.Characters);
		const output = shape(font, input);
		expect(output.glyphIds()).toEqual([0x1b13, 0x1b40]);
		expect(output.clusters()).toEqual([0, 1]);
	}
});

for (const direction of [
	Direction.LTR,
	Direction.RTL,
	Direction.TTB,
	Direction.BTT,
]) {
	test(`morx removal keeps source clusters in ${Direction[direction]}`, () => {
		const table = {
			...base,
			coverage: { ...coverage, allDirections: true },
			type: MorxSubtableType.NonContextual,
			lookupTable: { format: 8, mapping: new Map([[1, 0xffff]]) },
		};
		const font = {
			morx: { chains: [{ defaultFlags: 1, subtables: [table] }] },
			glyphId: (cp: number) => cp - 64,
			advanceWidth: () => 500,
			ascender: 800,
			descender: -200,
			getGlyphBounds: () => null,
		} as unknown as Font;
		const out = new GlyphBuffer();
		const reverse = direction === Direction.BTT || direction === Direction.RTL;
		const input = new UnicodeBuffer()
			.addStr("AABAB", 4)
			.setDirection(direction);
		const merged = reverse ? [7, 4] : [4, 8];
		const separate = reverse ? [8, 6] : [6, 8];
		for (const level of [
			ClusterLevel.MonotoneGraphemes,
			ClusterLevel.MonotoneCharacters,
			ClusterLevel.Characters,
		]) {
			input.setClusterLevel(level);
			shapeInto(font, input, out);
			expect(out.glyphIds()).toEqual([2, 2]);
			expect(out.clusters()).toEqual(
				level === ClusterLevel.Characters ? separate : merged,
			);
			expect(shape(font, input).infos).toEqual(out.infos);
		}
		const partial = new UnicodeBuffer()
			.addCodepoint(65, 4)
			.addCodepoint(66, 4)
			.addCodepoint(66, 6)
			.setDirection(direction);
		expect(shape(font, partial).clusters()).toEqual(reverse ? [6, 4] : [4, 6]);
		shapeInto(font, new UnicodeBuffer().addStr("AAA"), out);
		expect(out.length).toBe(0);
		expect(out.positions).toHaveLength(0);
		if (direction === Direction.RTL) {
			// With GPOS the deletion takes place in logical order,
			// before positioning and the final reversal.
			out.initFromCodepoints([1, 1, 2, 1, 2], [4, 5, 6, 7, 8], (cp) => cp);
			out.direction = direction;
			__testing.applyMorx({ morx: font.morx, gpos: {} } as Font, out);
			expect(out.clusters()).toEqual([4, 8]);
		}
	});
}
