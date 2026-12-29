import { expect, test } from "bun:test";
import { Face, Font } from "../../../src/index.ts";

test("Recursive interpolates sparse gvar deltas before rounding a midpoint", async () => {
	const font = await Font.fromFile("docs/public/fonts/Recursive-Variable.ttf");
	const face = new Face(font, {
		MONO: 1,
		CASL: 1,
		wght: 1000,
		slnt: 0,
		CRSV: 1,
	});
	// lacute.simple point 13 is halfway between y=123 and y=739.
	// Its deltas are 4 + 14 + 49 - 4 - 4 - 42 + 5.5 = 22.5.
	const contours = font.getGlyphContoursWithVariation(
		1260,
		face.normalizedCoords,
	);
	expect(contours?.[0]?.[13]).toMatchObject({ x: 405, y: 454 });
});
