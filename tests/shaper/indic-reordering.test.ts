import { expect, test } from "bun:test";
import { reorderIndic } from "../../src/shaper/complex/indic.ts";
test("multiple pre-base vowels move together without duplicating or dropping marks", () => {
	const infos = [0x915, 0x93f, 0x93f, 0x902, 0x916, 0x93f].map(
		(codepoint, cluster) => ({ codepoint, cluster, glyphId: cluster, mask: 0 }),
	);
	reorderIndic(infos);
	expect(infos.map((g) => g.glyphId)).toEqual([1, 2, 0, 3, 5, 4]);
});
