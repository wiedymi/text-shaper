import { expect, test } from "bun:test";
import {
	BufferFlags,
	ClusterLevel,
	Font,
	GlyphBuffer,
	MorxSubtableType,
	shape,
	shapeInto,
	UnicodeBuffer,
} from "../../src/index.ts";

const keep = { newState: 0, flags: 0, markIndex: 0xffff, currentIndex: 0xffff };
const seenBase = { ...keep, newState: 1 };

function contextualFont(glyphs: Record<number, number>): Font {
	// Only the logical base + sign sequence changes the sign from glyph 2 to 3.
	return {
		morx: {
			chains: [
				{
					defaultFlags: 1,
					subtables: [
						{
							type: MorxSubtableType.Contextual,
							coverage: { vertical: false, descending: false, logical: true },
							subFeatureFlags: 1,
							stateTable: {
								nClasses: 7,
								classTable: { format: 0, classArray: [1, 4, 5, 1, 1, 1, 6] },
								stateArray: [
									[keep, keep, keep, keep, seenBase, keep, keep],
									[
										keep,
										keep,
										keep,
										keep,
										seenBase,
										{ ...keep, currentIndex: 0 },
										seenBase,
									],
								],
							},
							substitutionTable: [new Map([[2, 3]])],
						},
					],
				},
			],
		},
		glyphId: (cp: number) => glyphs[cp] ?? 0,
		advanceWidth: (id: number) => id * 10,
	} as Font;
}

const origin = 0x100000005;
const levels = [
	ClusterLevel.MonotoneGraphemes,
	ClusterLevel.MonotoneCharacters,
	ClusterLevel.Characters,
];

function records(run: GlyphBuffer): readonly (readonly number[])[] {
	return run.infos.map(({ glyphId, cluster }, i) => [
		glyphId,
		cluster,
		run.positions[i]!.xAdvance,
		run.positions[i]!.xOffset,
		run.positions[i]!.yOffset,
	]);
}

for (const [script, base, tone, saraAm] of [
	["thai", 0xe19, 0xe49, 0xe33],
	["lao ", 0xe99, 0xec9, 0xeb3],
] as const) {
	test(`AAT receives the encoded SARA AM in ${script.trim()}`, () => {
		const font = contextualFont({
			[base]: 1,
			[saraAm]: 2,
			[saraAm + 0x1a]: 4,
			[saraAm - 1]: 5,
			[tone]: 6,
		});
		const pooled = new GlyphBuffer();
		for (const level of levels) {
			for (const points of [
				[base, saraAm],
				[base, tone, saraAm],
			]) {
				const input = new UnicodeBuffer()
					.addCodepoints(points, origin)
					.setScript(script)
					.setClusterLevel(level);
				shapeInto(font, input, pooled);
				expect(pooled.glyphIds()).toEqual(
					points.length === 2 ? [1, 3] : [1, 6, 3],
				);
				expect(pooled.clusters()).toEqual(
					points.length === 2
						? [origin, origin + 1]
						: [
								origin,
								origin + (level === ClusterLevel.MonotoneGraphemes ? 0 : 1),
								origin + 2,
							],
				);
				expect(pooled.positions.at(-1)!.xAdvance).toBe(30);
				expect(records(shape(font, input))).toEqual(records(pooled));
				expect(input.codepoints).toEqual(points);
				expect(input.clusters).toEqual(points.map((_, i) => origin + i));
			}
			const decomposed = new UnicodeBuffer()
				.addCodepoints([base, saraAm + 0x1a, saraAm - 1])
				.setScript(script)
				.setClusterLevel(level);
			expect(shape(font, decomposed).glyphIds()).toEqual([1, 4, 5]);
		}
	});
}

test("AAT receives logical Myanmar vowels and medial consonants", () => {
	const base = 0x1000;
	const font = contextualFont({ [base]: 1, 0x1031: 2, 0x103c: 2, 0x25cc: 4 });
	const pooled = new GlyphBuffer();
	for (const level of levels) {
		for (const sign of [0x1031, 0x103c]) {
			const input = new UnicodeBuffer()
				.addCodepoints([base, sign], origin)
				.setScript("mymr")
				.setClusterLevel(level);
			shapeInto(font, input, pooled);
			expect(pooled.glyphIds()).toEqual([1, 3]);
			expect(pooled.clusters()).toEqual([
				origin,
				level === ClusterLevel.MonotoneGraphemes ? origin : origin + 1,
			]);
			expect(pooled.positions.map(({ xAdvance }) => xAdvance)).toEqual([
				10, 30,
			]);
			expect(records(shape(font, input))).toEqual(records(pooled));
			expect(input.codepoints).toEqual([base, sign]);
			expect(input.clusters).toEqual([origin, origin + 1]);

			const orphan = new UnicodeBuffer()
				.addCodepoints([sign], origin)
				.setScript("mymr")
				.setClusterLevel(level);
			expect(shape(font, orphan).glyphIds()).toEqual([2]);
			orphan.setFlags(BufferFlags.BeginningOfText);
			expect(shape(font, orphan).glyphIds()).toEqual([4, 2]);
			orphan.setFlags(
				BufferFlags.BeginningOfText | BufferFlags.DoNotInsertDottedCircle,
			);
			expect(shape(font, orphan).glyphIds()).toEqual([2]);
		}
	}
});

test("Thai and Lao AAT retains the placement in its substituted mark glyph", () => {
	for (const [script, base, tone] of [
		["thai", 0xe01, 0xe48],
		["lao ", 0xe81, 0xec8],
	] as const) {
		const font = Object.assign(contextualFont({ [base]: 1, [tone]: 2 }), {
			unitsPerEm: 1000,
			advanceWidth: (id: number) => (id === 1 ? 120 : 0),
			getGlyphBounds: (id: number) =>
				id === 1
					? { xMin: 0, xMax: 110, yMin: 0, yMax: 500 }
					: { xMin: -50, xMax: -20, yMin: 650, yMax: 680 },
		});
		const input = new UnicodeBuffer()
			.addCodepoints([base, tone])
			.setScript(script)
			.setClusterLevel(ClusterLevel.Characters);
		expect(records(shape(font, input))).toEqual([
			[1, 0, 120, 0, 0],
			[3, 1, 0, 0, 0],
		]);
	}
});

for (const [script, base, mark] of [
	["tibt", 0x0f40, 0x0f72],
	["guru", 0x0a15, 0x0a71],
] as const) {
	test(`Horizontal ${script} AAT retains marks placed by the font`, () => {
		const font = Object.assign(contextualFont({ [base]: 1, [mark]: 2 }), {
			unitsPerEm: 1000,
			advanceWidth: (id: number) => (id === 1 ? 600 : 0),
			getGlyphBounds: (id: number) =>
				id === 1
					? { xMin: 10, xMax: 580, yMin: 0, yMax: 510 }
					: { xMin: -100, xMax: 20, yMin: 610, yMax: 690 },
		});
		const pooled = new GlyphBuffer();
		for (const level of levels) {
			const input = new UnicodeBuffer()
				.addCodepoints([base, mark], origin)
				.setScript(script)
				.setClusterLevel(level);
			const cluster =
				level === ClusterLevel.MonotoneGraphemes ? origin : origin + 1;
			const expected = [
				[1, origin, 600, 0, 0],
				[3, cluster, 0, 0, 0],
			];
			shapeInto(font, input, pooled);
			expect(records(pooled)).toEqual(expected);
			expect(records(shape(font, input))).toEqual(expected);
			expect(input.codepoints).toEqual([base, mark]);
			expect(input.clusters).toEqual([origin, origin + 1]);
		}
	});

	test(`Horizontal ${script} without AAT can still use fallback marks`, () => {
		const font = {
			morx: null,
			glyphId: (cp: number) => (cp === base ? 1 : cp === mark ? 2 : 0),
			advanceWidth: (id: number) => (id === 1 ? 600 : 0),
			unitsPerEm: 1000,
			getGlyphBounds: () => ({ xMin: -100, xMax: 20, yMin: 610, yMax: 690 }),
		} as unknown as Font;
		const input = new UnicodeBuffer()
			.addCodepoints([base, mark])
			.setScript(script);
		const result = shape(font, input);
		expect(result.glyphIds()).toEqual([1, 2]);
		expect(result.positions[1]!.xOffset).not.toBe(0);
	});
}

const system = "/System/Library/Fonts/Supplemental/";
for (const [name, script, disableGsub, cases] of [
	[
		"Thonburi.ttc",
		"thai",
		false,
		[
			["น้ำ", [[1092, 0, 2914, 0, 0]]],
			[
				"กำลัง",
				[
					[1195, 0, 2864, 0, 0],
					[1107, 2, 1492, 0, 0],
					[35, 4, 1220, 0, 0],
				],
			],
			[
				"กํา",
				[
					[2048, 0, 1537, 0, 0],
					[78, 2, 1296, 0, 0],
				],
			],
		],
	],
	[
		"Lao Sangam MN.ttf",
		"lao ",
		true,
		[
			[
				"ກຳ",
				[
					[113, 0, 1266, 0, 0],
					[187, 1, 0, 0, 0],
					[229, 1, 881, 0, 0],
				],
			],
			[
				"ນ້ຳ",
				[
					[124, 0, 1257, 0, 0],
					[224, 1, 0, 0, 0],
					[229, 2, 881, 0, 0],
				],
			],
			["ຳ", [[187, 0, 0, 0, 0]]],
		],
	],
	[
		"Myanmar Sangam MN.ttc",
		"mymr",
		true,
		[
			[
				"ကေ",
				[
					[236, 1, 1221, 0, 0],
					[114, 0, 2212, 0, 0],
				],
			],
			[
				"ကြံ",
				[
					[312, 1, 236, 0, 0],
					[114, 0, 2212, 0, 0],
					[238, 2, 0, 0, 0],
				],
			],
			[
				"သင်္ကြန်",
				[
					[144, 0, 2163, 0, 0],
					[312, 5, 236, 0, 0],
					[114, 4, 2212, 0, 0],
					[251, 1, 0, 0, 0],
					[134, 6, 1278, 0, 0],
					[241, 7, 0, 0, 0],
				],
			],
			["ါ", [[358, 0, 1477, 0, 0]]],
		],
	],
	[
		"Kokonor.ttf",
		"tibt",
		false,
		[
			[
				"ཀི",
				[
					[80, 0, 1713, 0, 0],
					[130, 1, 0, 0, 0],
				],
			],
			[
				"ཀྱི",
				[
					[306, 0, 1537, 0, 0],
					[130, 2, 0, 0, 0],
				],
			],
			[
				"བོད",
				[
					[102, 0, 1402, 0, 0],
					[140, 1, 0, 0, 0],
					[97, 2, 1390, 0, 0],
				],
			],
		],
	],
	[
		"Gurmukhi.ttf",
		"guru",
		false,
		[
			[
				"ਕੁੱਤਾ",
				[
					[60, 0, 1233, 0, 0],
					[146, 1, 0, 0, 0],
					[166, 2, 0, 0, 0],
					[75, 3, 1210, 0, 0],
					[92, 4, 504, 0, 0],
				],
			],
			[
				"ਕੱ",
				[
					[60, 0, 1233, 0, 0],
					[166, 1, 0, 0, 0],
				],
			],
		],
	],
	[
		"Ayuthaya.ttf",
		"thai",
		true,
		[
			[
				"กั",
				[
					[29, 0, 1248, 0, 0],
					[77, 1, 0, 0, 0],
				],
			],
			[
				"กุ",
				[
					[29, 0, 1248, 0, 0],
					[84, 1, 0, 0, 0],
				],
			],
			[
				"น้ำ",
				[
					[53, 0, 1248, 0, 0],
					[99, 1, 0, 0, 0],
					[103, 2, 0, 0, 0],
					[78, 2, 1248, 0, 0],
				],
			],
		],
	],
] as const) {
	test.skipIf(!(await Bun.file(system + name).exists()))(
		`${name} applies its own AAT shaping`,
		async () => {
			const font = await Font.fromFile(system + name);
			if (disableGsub) Object.defineProperty(font, "gsub", { value: null });
			for (const [text, expected] of cases) {
				const input = new UnicodeBuffer()
					.addStr(text)
					.setScript(script)
					.setClusterLevel(ClusterLevel.Characters);
				expect(records(shape(font, input)), text).toEqual(expected);
			}
		},
	);
}
