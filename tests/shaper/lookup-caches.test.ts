import { expect, test } from "bun:test";
import { GlyphBuffer } from "../../src/buffer/glyph-buffer.ts";
import { Reader } from "../../src/font/binary/reader.ts";
import type { Font } from "../../src/font/font.ts";
import { parseCmap } from "../../src/font/tables/cmap.ts";
import { GsubLookupType } from "../../src/font/tables/gsub.ts";
import type { ChainingContextSubstLookup } from "../../src/font/tables/gsub-contextual.ts";
import { Coverage } from "../../src/layout/structures/coverage.ts";
import { SetDigest } from "../../src/layout/structures/set-digest.ts";
import type { ShapePlan } from "../../src/shaper/shape-plan.ts";
import { __testing } from "../../src/shaper/shaper.ts";

test("short and wide filters never reject a shared 16-bit glyph", () => {
	for (let id = 0; id <= 0xffff; id++) {
		const lookup = new SetDigest();
		lookup.add(id);
		for (const length of [47, 48]) {
			const buffer = SetDigest.forBuffer(length);
			buffer.add(id);
			if (!buffer.mayHave(id) || !lookup.mayHave(id) ||
				!buffer.mayIntersect(lookup) || !lookup.mayIntersect(buffer)) {
				throw new Error(`Rejected glyph ${id} at length ${length}`);
			}
		}
	}
});

test("ranges crossing a bit boundary and saturated ranges retain every ID", () => {
	for (let start = 0; start <= 0xffff; start += 31) {
		for (const length of [1, 2, 31, 32, 33, 64, 1000]) {
			const end = Math.min(start + length - 1, 0xffff);
			const digest = new SetDigest();
			digest.addRange(start, end);
			for (let id = start; id <= end; id++) {
				if (!digest.mayHave(id)) throw new Error(`Missing ${id} from ${start}..${end}`);
			}
		}
	}
});

test("cmap slot collisions do not alias glyph zero, absent glyphs or other fonts", () => {
	function subtable(glyph: number) {
		// Windows full Unicode, format 12, two single-character groups.
		const data = new ArrayBuffer(52);
		const view = new DataView(data);
		[0, 1, 3, 10, 0, 12, 12, 0].forEach((v,i) => view.setUint16(i*2,v));
		[40, 0, 2, 0x100, 0x100, 0, 0x500, 0x500, glyph]
			.forEach((v,i) => view.setUint32(16+i*4,v));
		return parseCmap(new Reader(data), data.byteLength).bestSubtable!;
	}
	const a = subtable(52), b = subtable(71);
	for (let i = 0; i < 3; i++) {
		expect(a.lookup(0x100)).toBe(0);
		expect(a.lookup(0x300)).toBeUndefined();
		expect(a.lookup(0x500)).toBe(52);
		expect(b.lookup(0x500)).toBe(71);
	}
});

test("candidate filtering keeps rule order, checks context again and handles a full cache", () => {
	const glyphs = Coverage.format1(Uint16Array.from({ length: 65 }, (_, i) => i+1));
	const digest = new SetDigest();
	digest.addCoverage(glyphs);
	const rule = (index: number, next: number) => ({
		format: 3 as const,
		inputCoverages: [glyphs],
		backtrackCoverages: [],
		lookaheadCoverages: [Coverage.format1(Uint16Array.of(next))],
		lookupRecords: [{ sequenceIndex: 0, lookupListIndex: index }],
	});
	const lookup: ChainingContextSubstLookup = {
		type: GsubLookupType.ChainingContext, flag: 0, digest,
		subtables: [rule(1, 101), rule(2, 102), rule(3, 101)],
	};
	const plan = {
		gsubLookupMap: new Map([1,2,3].map(index => [index, {index,lookup:{
			type: GsubLookupType.Single, flag: 0, digest,
			subtables: [{ format: 1, coverage: glyphs, deltaGlyphId: 100*index }],
		}}])),
	} as unknown as ShapePlan;
	const font = { gdef: null } as Font;
	const buffer = new GlyphBuffer();
	for (const id of [...Array.from({length:65},(_,i)=>i+1), 1]) {
		for (const next of [101,102,103]) {
			buffer.initFromCodepoints([id,next],[0,1],cp => cp);
			__testing.applyChainingContextSubstLookup(font,buffer,lookup,plan);
			expect(buffer.infos[0]!.glyphId).toBe(id+(next===101?100:next===102?200:0));
		}
	}
});

test("positioning filter includes every glyph produced by nested substitutions", () => {
	const coverage = Coverage.format1(Uint16Array.of(5));
	const digest = new SetDigest();
	digest.addCoverage(coverage);
	const lookup: ChainingContextSubstLookup = {
		type: GsubLookupType.ChainingContext,
		flag: 0,
		digest,
		subtables: [
			{
				format: 3,
				inputCoverages: [coverage],
				backtrackCoverages: [],
				lookaheadCoverages: [],
				lookupRecords: [{ sequenceIndex: 0, lookupListIndex: 1 }],
			},
		],
	};
	const nested = {
		index: 1,
		lookup: {
			type: GsubLookupType.Multiple,
			flag: 0,
			digest,
			subtables: [{ coverage, sequences: [[31, 32, 1025]] }],
		},
	};
	const plan = {
		gsubLookups: [{ index: 0, lookup }],
		gsubLookupMap: new Map([[1, nested]]),
	} as unknown as ShapePlan;
	const font = { gdef: null } as Font;
	for (const length of [1, 47, 48]) {
		const buffer = new GlyphBuffer();
		const ids = Array.from({ length }, (_, i) => (i ? 9 : 5));
		buffer.initFromCodepoints(
			ids,
			ids.map((_, i) => i),
			(cp) => cp,
		);
		const filter = __testing.applyGsub(font, buffer, plan);
		expect(buffer.infos.slice(0, 3).map((g) => g.glyphId)).toEqual([
			31, 32, 1025,
		]);
		for (const glyph of buffer.infos)
			expect(filter?.mayHave(glyph.glyphId)).toBe(true);
	}
});

test("coverage indices preserve holes, duplicates and nonascending input", () => {
	for (const glyphs of [
		[0, 2, 4, 5],
		[65533, 65535],
		[5, 9, 6],
		[1, 3, 3, 4],
		[0, 65535],
		[],
	]) {
		const coverage = Coverage.format1(Uint16Array.from(glyphs));
		expect(coverage.glyphs()).toEqual(glyphs);
		for (const glyph of [
			0, 1, 2, 3, 4, 5, 6, 7, 9, 65532, 65533, 65534, 65535,
		]) {
			const index = glyphs.lastIndexOf(glyph);
			expect(coverage.get(glyph)).toBe(index === -1 ? null : index);
		}
	}
});

test("a coverage index at the 16-bit limit cannot wrap to a gap", () => {
	const glyphs = Uint16Array.from({ length: 65536 }, (_, i) => i);
	expect(Coverage.format1(glyphs).get(65535)).toBe(65535);
	const repeated = new Uint16Array(65535).fill(13);
	expect(Coverage.format1(repeated).get(13)).toBe(65534);
});

test("dense coverage ranges retain gaps and sparse coverage indices", () => {
	const ranges = [
		{ startGlyphId: 65528, endGlyphId: 65529, startCoverageIndex: 0 },
		{ startGlyphId: 65533, endGlyphId: 65535, startCoverageIndex: 2 },
	];
	const dense = Coverage.format2(ranges);
	expect(dense.glyphs()).toEqual([65528, 65529, 65533, 65534, 65535]);
	expect(dense.get(65529)).toBe(1);
	expect(dense.get(65530)).toBeNull();
	expect(dense.get(65535)).toBe(4);
	const sparse = Coverage.format2([
		ranges[0]!,
		{ ...ranges[1]!, startCoverageIndex: 65534 },
	]);
	expect(sparse.get(65535)).toBe(65536);
});

test("noninteger range bounds use the original range lookup", () => {
	const coverage = Coverage.format2([
		{ startGlyphId: 1, endGlyphId: 2, startCoverageIndex: 0 },
		{ startGlyphId: 3.5, endGlyphId: 4.5, startCoverageIndex: 2 },
	]);
	expect(coverage.get(3.5)).toBe(2);
	expect(coverage.covers(4.5)).toBe(true);
	expect(coverage.get(1.5)).toBeNull();
	expect(coverage.covers(NaN)).toBe(false);
});
