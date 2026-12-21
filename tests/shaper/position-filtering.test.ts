import { expect, test } from "bun:test";
import { GlyphBuffer } from "../../src/buffer/glyph-buffer.ts";
import { UnicodeBuffer } from "../../src/buffer/unicode-buffer.ts";
import { Font } from "../../src/font/font.ts";
import { GposLookupType } from "../../src/font/tables/gpos.ts";
import { Coverage } from "../../src/layout/structures/coverage.ts";
import { LookupFlag } from "../../src/layout/structures/layout-common.ts";
import { SetDigest } from "../../src/layout/structures/set-digest.ts";
import { feature } from "../../src/shaper/features.ts";
import { __testing, shape } from "../../src/shaper/shaper.ts";
import { GlyphClass } from "../../src/types.ts";

test("the last kern setting also wins when only the legacy kern table is available", async () => {
	const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	const a = font.glyphId(65),
		v = font.glyphId(86);
	const pairs = new Map([[(a << 16) | v, -37]]);
	Object.defineProperties(font, {
		gpos: { value: null },
		kern: {
			value: {
				subtables: [{ format: 0, coverage: { horizontal: true }, pairs }],
			},
		},
	});
	const input = new UnicodeBuffer().addStr("AV");
	for (const enabled of [true, false]) {
		const features = [feature("kern", !enabled), feature("kern", enabled)];
		const result = shape(font, input, { features });
		expect(result.positions[0]!.xAdvance).toBe(
			font.advanceWidth(a) - (enabled ? 37 : 0),
		);
	}
});

// Glyph 2 is a ligature. The remaining glyphs are base letters.
function run(ids: number[]) {
	const font = {
		numGlyphs: 5,
		gdef: {
			glyphClassDef: {
				get: (id: number) => (id === 2 ? GlyphClass.Ligature : GlyphClass.Base),
			},
		},
	} as unknown as Font;
	const buffer = new GlyphBuffer();
	buffer.initFromCodepoints(
		ids,
		ids.map((_, i) => i),
		(id) => id,
	);
	const digest = new SetDigest();
	for (const id of ids) digest.add(id);
	const coverage = Coverage.format1(Uint16Array.of(1, 2, 3));
	return { buffer, font, digest, coverage };
}

test("single adjustments can ignore bases in text without marks", () => {
	const { font, buffer, digest, coverage } = run([1, 2, 3]);
	__testing.applySinglePosLookup(
		font,
		buffer,
		{
			type: GposLookupType.Single,
			flag: LookupFlag.IgnoreBaseGlyphs,
			digest,
			subtables: [
				{ format: 1, coverage, valueFormat: 4, value: { xAdvance: 10 } },
			],
		},
		false,
	);
	expect(buffer.positions.map((p) => p.xAdvance)).toEqual([0, 10, 0]);
});

test("pair positioning crosses skipped ligatures and join controls in order", () => {
	for (const control of [0, 0x200c, 0x200d]) {
		const { font, buffer, digest, coverage } = run([1, 2, 3, 2, 1]);
		if (control) buffer.infos[1]!.codepoint = control;
		__testing.applyPairPosLookup(
			font,
			buffer,
			{
				type: GposLookupType.Pair,
				flag: LookupFlag.IgnoreLigatures,
				digest,
				subtables: [
					{
						format: 1,
						coverage,
						valueFormat1: 4,
						valueFormat2: 1,
						pairSets: [3, 1, 1].map((secondGlyph) => ({
							pairValueRecords: [
								{
									secondGlyph,
									value1: { xAdvance: -10 },
									value2: { xPlacement: 4 },
								},
							],
						})),
					},
				],
			},
			false,
		);
		expect(buffer.positions.map((p) => p.xAdvance)).toEqual([
			-10, 0, -10, 0, 0,
		]);
		expect(buffer.positions.map((p) => p.xOffset)).toEqual([0, 0, 4, 0, 4]);
	}
});

test("cursive attachment skips ligatures even when no marks are present", () => {
	const { font, buffer, digest, coverage } = run([1, 2, 3]);
	const anchor = (yCoordinate: number) => ({ xCoordinate: 0, yCoordinate });
	__testing.applyCursivePosLookup(
		font,
		buffer,
		{
			type: GposLookupType.Cursive,
			flag: LookupFlag.IgnoreLigatures,
			digest,
			subtables: [
				{
					coverage,
					entryExitRecords: [
						{ exitAnchor: anchor(17), entryAnchor: null },
						{ exitAnchor: null, entryAnchor: null },
						{ exitAnchor: null, entryAnchor: anchor(5) },
					],
				},
			],
		},
		false,
	);
	expect(buffer.positions.map((p) => p.yOffset)).toEqual([0, 0, 12]);
});

test("an uncovered base ends a pair while an ignored ligature keeps it open", () => {
	// 4 cannot start a pair. It interrupts 1–3, but it can finish 3–4.
	const { font, buffer, coverage } = run([4, 1, 2, 4, 3, 1, 2, 3, 2, 4]);
	const digest = new SetDigest();
	digest.addCoverage(coverage);
	__testing.applyPairPosLookup(
		font,
		buffer,
		{
			type: GposLookupType.Pair,
			flag: LookupFlag.IgnoreLigatures,
			digest,
			subtables: [
				{
					format: 1,
					coverage,
					valueFormat1: 4,
					valueFormat2: 0,
					pairSets: [3, 4, 4].map((secondGlyph) => ({
						pairValueRecords: [
							{ secondGlyph, value1: { xAdvance: -5 }, value2: {} },
						],
					})),
				},
			],
		},
		false,
	);
	expect(buffer.positions.map((p) => p.xAdvance)).toEqual([
		0, 0, 0, 0, 0, -5, 0, -5, 0, 0,
	]);
});
