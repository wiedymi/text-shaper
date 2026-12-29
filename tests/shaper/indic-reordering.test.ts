import { expect, test } from "bun:test";
import {
	IndicFeatureMask,
	reorderIndic,
	setupIndicMasks,
	shapeIndic,
} from "../../src/shaper/complex/indic.ts";
test("pre-base vowel groups move in reverse order without duplicating or dropping marks", () => {
	const infos = [0x915, 0x93f, 0x93f, 0x902, 0x916, 0x93f].map(
		(codepoint, cluster) => ({ codepoint, cluster, glyphId: cluster, mask: 0 }),
	);
	reorderIndic(infos);
	expect(infos.map((g) => g.glyphId)).toEqual([2, 1, 0, 3, 5, 4]);
});

test("streaming Indic analysis preserves masks and clusters across syllables", () => {
	const codes = [
		0x915, 0x93f, 0x20, 0x930, 0x94d, 0x916, 0x93f, 0x902, 0x25cc, 0x94d,
		0x200d, 0x91f, 0x93f,
	];
	for (const merge of [true, false]) {
		const infos = codes.map((codepoint, i) => ({
			codepoint,
			cluster: i + 7,
			glyphId: i,
			mask: 0xffffffff,
		}));
		const expected = infos.map((g) => ({ ...g }));
		setupIndicMasks(expected);
		reorderIndic(expected, merge);
		shapeIndic(infos, merge);
		expect(infos).toEqual(expected);
	}
});

test("the initial vowel mask follows the left sign at a word boundary", () => {
	const infos = Array.from("কেকে কে ককে।কে", (c, cluster) => ({
		codepoint: c.charCodeAt(0),
		cluster,
		glyphId: cluster,
		mask: 0,
	}));
	shapeIndic(infos, false);
	expect(
		infos
			.filter((info) => info.mask & IndicFeatureMask.init)
			.map((info) => info.cluster),
	).toEqual([1, 6, 13]);
});
