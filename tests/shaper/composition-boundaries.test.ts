import { expect, test } from "bun:test";
import {
	BufferFlags,
	Face,
	Font,
	shape,
	UnicodeBuffer,
} from "../../src/index.ts";

const points = (...cps: number[]) => new UnicodeBuffer().addCodepoints(cps);
const arabic = { script: "arab", direction: "rtl" } as const;

test("hamza below does not prevent shadda and kasra from composing", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoNaskhArabic[wght].ttf");
	const composed = shape(font, points(0x625, 0x651, 0x650), arabic);
	expect(composed.glyphIds()).toEqual([376, 331, 8]);
	for (const marks of [
		[0x655, 0x651, 0x650],
		[0x650, 0x651, 0x655],
	]) {
		const decomposed = shape(font, points(0x627, ...marks), arabic);
		expect(decomposed.glyphIds()).toEqual(composed.glyphIds());
		expect(decomposed.positions).toEqual(composed.positions);
	}
});

async function macFont(
	file: string,
	name: string,
	check: (font: Font) => void,
) {
	const path = "/System/Library/Fonts/" + file;
	test.skipIf(!(await Bun.file(path).exists()))(name, async () =>
		check(await Font.fromFile(path)),
	);
}

await macFont(
	"SFHebrew.ttf",
	"a base composition leaves the vowel available for accent attachment",
	(font) => {
		const out = shape(font, points(0x5d1, 0x5b7, 0x5bc, 0x591), {
			script: "hebr",
			direction: "rtl",
		});
		expect(out.positions.map((p) => p.xOffset)).toEqual([-211, 119, 0]);
	},
);

await macFont(
	"Kohinoor.ttc",
	"a reph followed by RA and virama can take another consonant",
	(font) => {
		const run = (...tail: number[]) =>
			shape(font, points(0x930, 0x94d, 0x930, 0x94d, ...tail), {
				script: "deva",
			});
		expect(run().glyphIds()).toEqual([77, 132, 161]);
		expect(run(0x200d).glyphIds()).toEqual([77, 163, 132, 1]);
		const out = run(0x915);
		expect(out.glyphIds()).toEqual([162, 51, 161]);
		expect(out.clusters()).toEqual([0, 0, 0]);
		expect(out.positions.map((p) => p.xAdvance)).toEqual([194, 770, 0]);
	},
);

await macFont(
	"Supplemental/Arial Unicode.ttf",
	"Arabic standard ligatures stop at an implicit ZWJ",
	(font) => {
		expect(
			shape(font, points(0x627, 0x651, 0x200d, 0x64e), arabic).glyphIds(),
		).toEqual([1229, 3, 1232, 1195]);
	},
);
await macFont(
	"NotoNastaliq.ttc",
	"Arabic required ligatures stop at an implicit ZWJ",
	(font) => {
		expect(
			shape(font, points(0x640, 0x200d, 0x640), arabic).glyphIds(),
		).toEqual([834, 3, 834]);
	},
);

await macFont(
	"Supplemental/Arial.ttf",
	"the grapheme joiner blocks composition across the sorting limit",
	(font) => {
		for (const count of [31, 32, 33]) {
			const out = shape(
				font,
				new UnicodeBuffer().addStr("a\u034f" + "\u0301".repeat(count)),
				{ script: "latn" },
			);
			expect(out.length).toBe(count + 2);
			expect(out.infos[0]!.glyphId).toBe(font.glyphId(0x61));
		}
	},
);
await macFont(
	"Supplemental/Arial.ttf",
	"leading marks get a dotted circle in either canonical order",
	(font) => {
		for (const marks of [
			[0x323, 0x301],
			[0x301, 0x323],
		]) {
			const input = points(...marks).setFlags(BufferFlags.BeginningOfText);
			expect(shape(font, input, { script: "latn" }).glyphIds()).toEqual(
				[0x25cc, 0x323, 0x301].map((cp) => font.glyphId(cp)),
			);
		}
	},
);
for (const [file, wght, char, width] of [
	["SFCompact.ttf", 605, "%", 1577],
	["SFCompactItalic.ttf", 530, "f", 773],
] as const) {
	await macFont(
		file,
		file + " rounds the interpolated advance at weight " + wght,
		(font) => {
			expect(
				new Face(font, { wght }).advanceWidth(font.glyphId(char.charCodeAt(0))),
			).toBe(width);
		},
	);
}

const notoDeva =
	"reference/rustybuzz/benches/fonts/NotoSansDevanagari-Regular.ttf";
test.skipIf(!(await Bun.file(notoDeva).exists()))(
	"a visible RA virama keeps the next consonant outside the reph cluster",
	async () => {
		const font = await Font.fromFile(notoDeva);
		const out = shape(font, points(0x930, 0x94d, 0x930, 0x94d, 0x915), {
			script: "deva",
		});
		expect(out.glyphIds()).toEqual([52, 81, 181, 25]);
		expect(out.clusters()).toEqual([0, 0, 0, 4]);
	},
);

test("avar interpolation preserves the F2DOT14 boundary before HVAR", async () => {
	const font = await Font.fromFile(
		"docs/public/fonts/NotoSansArabic-Variable.ttf",
	);
	const face = new Face(font, { wght: 808 });
	expect(face.normalizedCoords).toEqual([13219 / 16384, 0]);
	expect(face.advanceWidth(234)).toBe(1252);
	expect(face.advanceWidth(1089)).toBe(1456);
});

await macFont(
	"SFHebrew.ttf",
	"uncomposed dagesh and vowel use the same order in both spellings",
	(font) => {
		const hebr = { script: "hebr", direction: "rtl" } as const;
		const input = points(0x5d7, 0x5b0, 0x5bc, 0x591);
		const a = shape(font, input, hebr);
		const b = shape(font, points(0x5d7, 0x5bc, 0x5b0, 0x591), hebr);
		expect(a.glyphIds()).toEqual([110, 141, 156, 19]);
		expect(a.glyphIds()).toEqual(b.glyphIds());
		expect(a.positions).toEqual(b.positions);
		expect(input.codepoints).toEqual([0x5d7, 0x5b0, 0x5bc, 0x591]);
	},
);

await macFont(
	"Kohinoor.ttc",
	"a precomposed nukta consonant places the reph before a final joiner",
	(font) => {
		const run = (...cps: number[]) =>
			shape(font, points(0x930, 0x94d, 0x930, 0x94d, ...cps, 0x200d), {
				script: "deva",
			});
		const decomposed = run(0x915, 0x93c);
		expect(decomposed.glyphIds()).toEqual([162, 87, 161, 1]);
		expect(run(0x958).glyphIds()).toEqual(decomposed.glyphIds());
	},
);
