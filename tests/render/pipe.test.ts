import { expect, test } from "bun:test";
import {
	$boxBlur,
	$embolden,
	$pad,
	$rasterizeAuto,
	$rotate,
	$scale,
	$toRGBA,
	$translate,
	type GlyphPath,
	path,
	pipe,
} from "../../src/index.ts";

test("pipe accepts eight drawing steps and infers the result of the last one", () => {
	const outline: GlyphPath = {
		commands: [
			{ type: "M", x: 0, y: 0 },
			{ type: "L", x: 0, y: 500 },
			{ type: "L", x: 500, y: 0 },
			{ type: "Z" },
		],
		bounds: { xMin: 0, yMin: 0, xMax: 500, yMax: 500 },
	};
	const expected = path(outline)
		.scale(0.02)
		.rotate(0.1)
		.translate(0.25, -0.5)
		.rasterizeAuto({ padding: 2 })
		.boxBlur(1)
		.pad(2)
		.embolden(1, 0)
		.toRGBA();
	const actual: Uint8Array = pipe(
		outline,
		$scale(0.02),
		$rotate(0.1),
		$translate(0.25, -0.5),
		$rasterizeAuto({ padding: 2 }),
		$boxBlur(1),
		$pad(2),
		$embolden(1, 0),
		$toRGBA,
	);

	expect(actual).toEqual(expected);
	expect(actual.some((value, index) => index % 4 === 0 && value < 255)).toBe(
		true,
	);
});
