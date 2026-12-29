import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
	ClusterLevel,
	Direction,
	Font,
	GlyphBuffer,
	UnicodeBuffer,
	createShapePlan,
	feature,
	shape,
	shapeInto,
} from "../../src/index.ts";

const load = (name: string) =>
	Font.load(
		Uint8Array.from(
			readFileSync(new URL(`../fixtures/${name}.ttf`, import.meta.url)),
		).buffer,
	);
const reversed = load("arabic-joining-stages");
const forward = load("arabic-joining-stages-ordered");
const origin = 2 ** 32 + 17;
const input = new UnicodeBuffer();
const reused = new GlyphBuffer();
const capture = (run: GlyphBuffer) =>
	[...run].map(({ info, position }) => [
		info.glyphId,
		info.cluster,
		position.xAdvance,
		position.yAdvance,
		position.xOffset,
		position.yOffset,
	]);

function check(
	font: Font,
	text: string,
	script: string,
	language: string | null,
	setting: string | null,
	glyphs: number[],
	clusters: number[],
) {
	const features = setting ? [feature(setting, false)] : [];
	const expected = glyphs.map((id, i) => {
		const adjustment =
			id === 9
				? [-9, 11, 17]
				: id === 16 && language === "URD" && setting !== "rclt"
					? [-11, 5, -7]
					: [0, 0, 0];
		return [
			id,
			origin + clusters[i]!,
			200 + id * 20 + adjustment[0]!,
			0,
			adjustment[1],
			adjustment[2],
		];
	});
	for (const level of [
		ClusterLevel.MonotoneGraphemes,
		ClusterLevel.MonotoneCharacters,
		ClusterLevel.Characters,
	]) {
		input
			.clear()
			.addStr(text, origin)
			.setScript(script)
			.setLanguage(language)
			.setDirection(Direction.RTL)
			.setClusterLevel(level);
		const fresh = shape(font, input, { features });
		shapeInto(font, input, reused, { features });
		expect(capture(reused)).toEqual(expected);
		expect(capture(fresh)).toEqual(expected);
	}
}

test("Arabic stages produce joining forms before the ligatures that consume them", () => {
	const plan = createShapePlan(reversed, "arab", null, "rtl");
	// Lookup 8 is shared by calt and liga. It runs once in each stage.
	expect(plan.gsubLookups.map(({ index }) => index)).toEqual([
		6, 7, 5, 3, 2, 1, 8, 0, 8,
	]);
	for (const font of [reversed, forward]) {
		check(
			font,
			"بت د ج و",
			"Arab",
			null,
			null,
			[16, 1, 15, 1, font === reversed ? 12 : 11, 1, 9],
			[7, 6, 5, 4, 3, 2, 0],
		);
		check(font, "بت", "Arab", null, "fina", [3, 4], [1, 0]);
		check(font, "بت", "Arab", null, "init", [5, 4], [1, 0]);
		check(font, "بت", "Arab", null, "rlig", [5, 6], [1, 0]);
		check(font, "بت", "Arab", null, "calt", [7], [0]);
		check(font, "بت", "Arab", null, "liga", [8], [0]);
	}
});

test("Arabic calt shares lookup order when the selected language provides rclt", () => {
	for (const setting of [null, "rclt"]) {
		check(
			reversed,
			"بت ج و",
			"Arab",
			"FAR",
			setting,
			[setting ? 16 : 17, 1, 14, 1, 8],
			[5, 4, 3, 2, 0],
		);
		check(
			reversed,
			"بت ج و",
			"Arab",
			"URD",
			setting,
			[16, 1, 14, 1, 8],
			[5, 4, 3, 2, 0],
		);
	}
	check(
		reversed,
		"بت ج و",
		"Arab",
		"ROM",
		null,
		[16, 1, 15, 1, 9],
		[5, 4, 3, 2, 0],
	);
});

test("Syriac shares the required and contextual stage in font lookup order", () => {
	check(reversed, "ܒܛ ܓ", "Syrc", null, null, [15, 1, 7], [3, 2, 0]);
	check(forward, "ܒܛ ܓ", "Syrc", null, null, [15, 1, 9], [3, 2, 0]);
	check(reversed, "BT J", "Latn", null, null, [14, 1, 3, 4], [3, 2, 1, 0]);
});
