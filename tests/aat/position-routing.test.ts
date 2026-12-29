import { expect, test } from "bun:test";
import { Reader } from "../../src/font/binary/reader.ts";
import { parseMorx } from "../../src/font/tables/morx.ts";
import {
	ClusterLevel,
	Direction,
	Face,
	Font,
	feature,
	GlyphBuffer,
	type KerxSubtable,
	shape,
	shapeInto,
	tag,
	UnicodeBuffer,
} from "../../src/index.ts";

const fixture = await Bun.file(
	new URL("../fixtures/aat-position-routing.ttf", import.meta.url),
).arrayBuffer();
const origin = 0x100000005;

function aatFont(): Font {
	// This fixture has both substitution tables. Turn off GSUB to use morx.
	return Object.defineProperty(Font.load(fixture), "gsub", { value: null });
}

function setKerxSubtables(
	font: Font,
	subtables: KerxSubtable[],
	nTables = subtables.length,
): void {
	Object.defineProperty(font, "kerx", {
		value: { ...font.kerx, nTables, subtables },
	});
}

function records(run: GlyphBuffer): number[][] {
	return run.infos.map(({ glyphId, cluster }, i) => {
		const pos = run.positions[i]!;
		return [
			glyphId,
			cluster,
			pos.xAdvance,
			pos.yAdvance,
			pos.xOffset,
			pos.yOffset,
		];
	});
}

for (const [text, direction, ids, kerned, nominal] of [
	["AV", Direction.LTR, [3, 2], [540, 620], [630, 620]],
	["אב", Direction.RTL, [7, 8], [580, 680], [670, 680]],
] as const) {
	test(`morx uses supported horizontal kerx instead of GPOS for ${text}`, () => {
		const font = aatFont();
		const reused = new GlyphBuffer();
		for (const level of [
			ClusterLevel.MonotoneGraphemes,
			ClusterLevel.MonotoneCharacters,
			ClusterLevel.Characters,
		]) {
			const input = new UnicodeBuffer()
				.addStr(text, origin)
				.setDirection(direction)
				.setClusterLevel(level);
			for (const [enabled, widths] of [
				[true, kerned],
				[false, nominal],
			] as const) {
				const options = { features: enabled ? [] : [feature("kern", false)] };
				const clusters =
					direction === Direction.LTR
						? [origin, origin + 1]
						: [origin + 1, origin];
				const expected = ids.map((id, i) => [
					id,
					clusters[i],
					widths[i],
					0,
					0,
					0,
				]);
				shapeInto(font, input, reused, options);
				expect(records(reused)).toEqual(expected);
				expect(records(shape(font, input, options))).toEqual(expected);
			}
		}
	});
}

test("GSUB retains its GPOS positioning in the mixed font", () => {
	const font = Font.load(fixture);
	const input = new UnicodeBuffer().addStr("AV", origin);
	expect(records(shape(font, input))).toEqual([
		[4, origin, 620, 0, 0, 0],
		[2, origin + 1, 620, 0, 0, 0],
	]);
});

test("GPOS retains precedence when morx is absent", () => {
	const font = aatFont();
	Object.defineProperty(font, "morx", { value: null });
	const input = new UnicodeBuffer().addStr("AV", origin);
	expect(records(shape(font, input))).toEqual([
		[1, origin, 590, 0, 0, 0],
		[2, origin + 1, 620, 0, 0, 0],
	]);
});

test("morx output retains GPOS with unavailable horizontal kerx positioning", () => {
	const absent = aatFont();
	Object.defineProperty(absent, "kerx", { value: null });
	const empty = aatFont();
	setKerxSubtables(empty, []);
	const vertical = aatFont();
	const pair = vertical.kerx!.subtables[0]!;
	setKerxSubtables(vertical, [
		{ ...pair, coverage: { ...pair.coverage, vertical: true } },
	]);
	const perpendicular = aatFont();
	setKerxSubtables(perpendicular, [
		{ ...pair, coverage: { ...pair.coverage, crossStream: true } },
	]);
	const partial = aatFont();
	setKerxSubtables(partial, [pair], 2);
	const stateTable = aatFont();
	setKerxSubtables(stateTable, [
		pair,
		{
			format: 1,
			length: 32,
			coverage: pair.coverage,
			tupleCount: 0,
			stateHeader: {
				nClasses: 4,
				classTableOffset: 0,
				stateArrayOffset: 0,
				entryTableOffset: 0,
				valueTableOffset: 0,
			},
		},
	]);
	const input = new UnicodeBuffer().addStr("AV", origin);
	for (const font of [
		absent,
		empty,
		vertical,
		perpendicular,
		partial,
		stateTable,
	]) {
		expect(records(shape(font, input))).toEqual([
			[3, origin, 610, 0, 0, 0],
			[2, origin + 1, 620, 0, 0, 0],
		]);
	}
});

test("horizontal kerx does not replace vertical GPOS", () => {
	const withoutKerx = aatFont();
	Object.defineProperty(withoutKerx, "kerx", { value: null });
	const withKerx = aatFont();
	for (const direction of [Direction.TTB, Direction.BTT]) {
		const input = new UnicodeBuffer()
			.addStr("AV", origin)
			.setDirection(direction);
		const options = { features: [feature("vkrn")] };
		const want = records(shape(withoutKerx, input, options));
		expect(want).not.toEqual(records(shape(withoutKerx, input)));
		expect(records(shape(withKerx, input, options))).toEqual(want);
	}
});

test("kerx variation tuples take precedence only at the default coordinates", () => {
	const font = aatFont();
	const pair = font.kerx!.subtables[0]!;
	setKerxSubtables(font, [
		{ ...pair, tupleCount: 2, coverage: { ...pair.coverage, variation: true } },
	]);
	Object.defineProperty(font, "fvar", {
		value: {
			axes: [
				{ tag: tag("wght"), minValue: 100, defaultValue: 400, maxValue: 900 },
			],
		},
	});
	const face = new Face(font);
	const input = new UnicodeBuffer().addStr("AV", origin);
	for (const [wght, advance] of [
		[400, 540],
		[900, 610],
		[400, 540],
	] as const) {
		face.setVariations({ wght });
		expect(records(shape(face, input))).toEqual([
			[3, origin, advance, 0, 0, 0],
			[2, origin + 1, 620, 0, 0, 0],
		]);
	}
});

test("RTL morx deletions follow the effective horizontal positioning route", () => {
	// An AAT format 8 lookup deletes A and replaces alef with its alternate.
	const morx = new DataView(new ArrayBuffer(54));
	[0x20000, 1, 1, 46, 0, 1, 30, 0x20000004, 1].forEach((value, i) => {
		morx.setUint32(i * 4, value);
	});
	[8, 1, 6, 0xffff, 2, 3, 4, 5, 8].forEach((value, i) => {
		morx.setUint16(36 + i * 2, value);
	});
	const makeFont = () =>
		Object.defineProperty(aatFont(), "morx", {
			value: parseMorx(new Reader(morx)),
		});
	const mixed = makeFont();
	const kerxOnly = Object.defineProperty(makeFont(), "gpos", { value: null });
	const gposOnly = Object.defineProperty(makeFont(), "kerx", { value: null });
	const unsupported = makeFont();
	const pair = unsupported.kerx?.subtables[0];
	if (!pair) throw new Error("Missing fixture kerx pair subtable");
	setKerxSubtables(unsupported, [
		{ ...pair, coverage: { ...pair.coverage, vertical: true } },
	]);
	const reused = new GlyphBuffer();
	for (const level of [
		ClusterLevel.MonotoneGraphemes,
		ClusterLevel.MonotoneCharacters,
		ClusterLevel.Characters,
	]) {
		for (const direction of [
			Direction.RTL,
			Direction.LTR,
			Direction.BTT,
			Direction.TTB,
		]) {
			const input = new UnicodeBuffer()
				.addStr("AAאAב", origin)
				.setDirection(direction)
				.setClusterLevel(level);
			for (const kern of [true, false]) {
				const options = { script: "hebr", features: [feature("kern", kern)] };
				const control = direction === Direction.RTL ? kerxOnly : gposOnly;
				const expected = records(shape(control, input, options));
				if (direction === Direction.RTL) {
					const separate = level === ClusterLevel.Characters;
					expect(expected).toEqual([
						[7, origin + (separate ? 4 : 3), kern ? 580 : 670, 0, 0, 0],
						[8, origin + (separate ? 2 : 0), 680, 0, 0, 0],
					]);
					expect(records(shape(unsupported, input, options))).toEqual(
						records(shape(gposOnly, input, options)),
					);
					expect(shape(gposOnly, input, options).clusters()).toEqual([
						origin + 4,
						origin + (separate ? 2 : 0),
					]);
					expect(
						records(
							shape(mixed, input.setDirection(Direction.LTR), {
								...options,
								direction: "rtl",
							}),
						),
					).toEqual(expected);
					input.setDirection(direction);
				}
				const fresh = shape(mixed, input, options);
				expect(records(fresh)).toEqual(expected);
				shapeInto(mixed, input, reused, options);
				expect(records(reused)).toEqual(expected);
				expect(records(fresh)).toEqual(expected);
				expect(input.clusters).toEqual([0, 1, 2, 3, 4].map((i) => origin + i));
			}
		}
	}
});
