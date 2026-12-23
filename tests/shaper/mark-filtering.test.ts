import { expect, test } from "bun:test";
import { Font, GlyphBuffer, shape, UnicodeBuffer } from "../../src/index.ts";
import {
	GposLookupType,
	type MarkMarkPosLookup,
} from "../../src/font/tables/gpos.ts";
import { Coverage } from "../../src/layout/structures/coverage.ts";
import { LookupFlag } from "../../src/layout/structures/layout-common.ts";
import { SetDigest } from "../../src/layout/structures/set-digest.ts";
import { __testing } from "../../src/shaper/shaper.ts";

function stack(
	ids: number[],
	flag: number,
	markFilteringSet?: number,
	target = -1,
) {
	const buffer = new GlyphBuffer();
	buffer.initFromCodepoints(
		ids,
		ids.map((_, i) => i),
		(cp) => cp,
	);
	const font = {
		gdef: {
			glyphClassDef: { get: (id: number) => (id === 1 ? 1 : 3) },
			markGlyphSets: {
				has: (set: number, id: number) => set === 0 && id !== 3,
			},
			markAttachClassDef: { get: (id: number) => (id === 3 ? 2 : 1) },
		},
	} as unknown as Font;
	const digest = new SetDigest();
	digest.add(4);
	const lookup = {
		type: GposLookupType.MarkToMark,
		flag,
		markFilteringSet,
		digest,
		subtables: [
			{
				mark1Coverage: Coverage.format1(Uint16Array.of(4)),
				mark2Coverage: Coverage.format1(Uint16Array.of(2, 4)),
				mark1Array: {
					markRecords: [
						{ markClass: 0, markAnchor: { xCoordinate: 0, yCoordinate: 10 } },
					],
				},
				mark2Array: [2, 4].map(() => ({
					mark2Anchors: [{ xCoordinate: 0, yCoordinate: 60 }],
				})),
			},
		],
	} as MarkMarkPosLookup;
	__testing.applyMarkMarkPosLookup(font, buffer, lookup, new Map(), target);
	return buffer.positions.map((p) => p.yOffset);
}

test("stack marks through excluded marks but never across a base", () => {
	const flag = LookupFlag.UseMarkFilteringSet;
	expect(stack([2, 3, 4, 3, 4], flag, 0)).toEqual([0, 0, 50, 0, 100]);
	expect(
		stack([2, 3, 4, 1, 3, 4], flag | LookupFlag.IgnoreBaseGlyphs, 0),
	).toEqual([0, 0, 50, 0, 0, 0]);
	expect(stack([2, 3, 4, 4], flag, 0, 2)).toEqual([0, 0, 50, 0]);
	expect(stack([2, 3, 4], 0)).toEqual([0, 0, 0]);
});

test("ignore marks takes priority over a filtering set, then attachment type", () => {
	const flag = LookupFlag.UseMarkFilteringSet;
	expect(stack([2, 3, 4], 0x100)).toEqual([0, 0, 50]);
	expect(stack([2, 4], flag | 0x200, 0)).toEqual([0, 50]);
	expect(stack([2, 4], flag | LookupFlag.IgnoreMarks, 0)).toEqual([0, 0]);
	expect(stack([2, 4], flag, 65535)).toEqual([0, 0]);
	expect(stack([2, 4], flag)).toEqual([0, 0]);
});

const path = "reference/rustybuzz/benches/fonts/NotoSans-Regular.ttf";
test.skipIf(!(await Bun.file(path).exists()))(
	"Noto Sans uses separate mark sets for dot removal and stacking",
	async () => {
		const font = await Font.fromFile(path);
		const input = new UnicodeBuffer().addCodepoints([
			0x69, 0x334, 0x350, 0x79, 0x30d, 0x315, 0x35d,
		]);
		const out = shape(font, input, { script: "latn" });
		expect(out.infos.map((g) => g.glyphId)).toEqual([
			1768, 2712, 2736, 92, 2674, 2682, 2748,
		]);
		expect(out.positions.map((p) => [p.xOffset, p.yOffset])).toEqual([
			[0, 0],
			[-135, -4],
			[-127, 0],
			[0, 0],
			[-255, 0],
			[84, -178],
			[46, 224],
		]);
	},
);

const khmer = "reference/rustybuzz/benches/fonts/NotoSansKhmer-Regular.ttf";
test.skipIf(!(await Bun.file(khmer).exists()))(
	"a filtered mark cannot stack on another ligature component",
	async () => {
		const font = await Font.fromFile(khmer);
		const input = new UnicodeBuffer().addCodepoints([
			0x1786, 0x17ca, 0x17d2, 0x1793, 0x17b6, 0x17c6,
		]);
		const out = shape(font, input, { script: "khmr" });
		expect(out.infos.map((g) => g.glyphId)).toEqual([248, 144, 209, 137]);
		expect(out.positions.map((p) => [p.xOffset, p.yOffset])).toEqual([
			[0, 0],
			[-324, -29],
			[-296, -26],
			[47, -29],
		]);
	},
);

test.skipIf(!(await Bun.file(khmer).exists()))(
	"a Khmer subscript ligature can itself attach as a mark",
	async () => {
		const font = await Font.fromFile(khmer);
		const input = new UnicodeBuffer().addCodepoints([
			0x1784, 0x17d2, 0x17a0, 0x17b6, 0x17d2, 0x1789,
		]);
		const out = shape(font, input, { script: "khmr" });
		expect(out.infos.map((g) => g.glyphId)).toEqual([244, 229, 194]);
		expect(out.positions.map((p) => [p.xOffset, p.yOffset])).toEqual([
			[0, 0],
			[-288, -26],
			[-291, -296],
		]);
	},
);

test.skipIf(!(await Bun.file(path).exists()))(
	"a mark follows its parent when a later lookup moves the stack",
	async () => {
		const font = await Font.fromFile(path);
		const out = shape(
			font,
			new UnicodeBuffer().addCodepoints([105, 0x36b, 0x362, 0x364]),
			{ script: "latn" },
		);
		expect(out.infos.map((g) => g.glyphId)).toEqual([1768, 2918, 2908, 2753]);
		expect(out.positions.map((p) => [p.xOffset, p.yOffset])).toEqual([
			[0, 0],
			[-129, 0],
			[-113, 298],
			[184, 918],
		]);
	},
);
