import { expect, test } from "bun:test";
import { Font } from "../../src/font/font.ts";
import { emboldenPath } from "../../src/raster/synth.ts";
import { combinePaths } from "../../src/render/outline-transform.ts";
import {
	getGlyphPath,
	type GlyphPath,
	pathToSVG,
} from "../../src/render/path.ts";

test("default SVG output follows edits to a caller-owned path", () => {
	const move = { type: "M" as const, x: 1, y: 2 };
	const path: GlyphPath = { commands: [move], bounds: null };
	expect(pathToSVG(path)).toBe("M 10 -20");
	move.x = 4;
	expect(pathToSVG(path)).toBe("M 40 -20");
	path.commands.push({ type: "L", x: 5, y: 6 });
	expect(pathToSVG(path)).toBe("M 40 -20 L 50 -60");
	path.commands.length = 0;
	expect(pathToSVG(path)).toBe("");
});

for (const operation of ["embolden", "combine"] as const) {
	test(`editing the result of ${operation} leaves the cached Inter outline intact`, async () => {
		const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
		const id = font.glyphId(65);
		const glyph = getGlyphPath(font, id)!;
		const before = structuredClone(glyph);
		const output =
			operation === "combine"
				? combinePaths([glyph, glyph])
				: emboldenPath(glyph, 0);
		const move = output.commands[0];
		if (move.type !== "M") throw new Error("Missing move");
		move.x = 1234;
		output.bounds!.xMin = -50;
		expect(getGlyphPath(font, id)).toEqual(before);
		if (operation === "combine") {
			expect(output.commands[glyph.commands.length]).toEqual(
				before.commands[0],
			);
		}
	});
}
