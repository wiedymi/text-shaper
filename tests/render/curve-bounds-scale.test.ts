import { expect, test } from "bun:test";
import {
	$rasterizeAuto,
	computeTightBounds,
	getExactBounds,
	type GlyphPath,
	PathBuilder,
	rasterizePath,
} from "../../src/index.ts";

function arch(unit: number): GlyphPath {
	return {
		commands: [
			{ type: "M", x: 0, y: 0 },
			{
				type: "C",
				x1: 4 * unit,
				y1: 20 * unit,
				x2: 8 * unit,
				y2: 12 * unit,
				x: 12 * unit,
				y: 8 * unit,
			},
			{ type: "Z" },
		],
		bounds: null,
	};
}

for (const exponent of [-1022, -600, 0, 520, 1018]) {
	const unit = 2 ** exponent;
	const path = arch(unit);

	test(`cubic bounds retain the interior maximum at scale 2^${exponent}`, () => {
		// The y derivative is zero at t = 1/2 and t = 5/4.
		// At the only interior root the curve reaches (6, 13) in these units.
		const expected = { xMin: 0, yMin: 0, xMax: 12 * unit, yMax: 13 * unit };
		expect(getExactBounds(path)).toEqual(expected);
		expect(computeTightBounds(path)).toEqual(expected);
	});
}

for (const exponent of [-600, 0, 520, 1018]) {
	const unit = 2 ** exponent;
	test(`measured cubic bounds keep all raster rows at scale 2^${exponent}`, () => {
		const options = { scale: 1 / unit, flipY: false, padding: 0 };
		const expected = rasterizePath(arch(1), {
			width: 12,
			height: 13,
			scale: 1,
			flipY: false,
		});
		const path = arch(unit);
		const boundedPath = { ...path, bounds: getExactBounds(path) };
		const builder = PathBuilder.fromPath(boundedPath).rasterizeAuto(options);
		expect(builder.toBitmap()).toEqual(expected);
		expect($rasterizeAuto(options)(boundedPath)).toEqual(expected);
	});
}

for (const sign of [1, -1]) {
	test(`quadratic bounds retain an interior extremum near the coordinate limit (${sign})`, () => {
		const unit = 2 ** 1023;
		const path: GlyphPath = {
			commands: [
				{ type: "M", x: 0, y: -sign * unit },
				{ type: "Q", x1: unit / 2, y1: sign * unit, x: unit, y: -sign * unit },
				{ type: "Z" },
			],
			bounds: null,
		};
		const expected = {
			xMin: 0,
			yMin: sign > 0 ? -unit : 0,
			xMax: unit,
			yMax: sign > 0 ? 0 : unit,
		};
		expect(getExactBounds(path)).toEqual(expected);
		expect(computeTightBounds(path)).toEqual(expected);
	});
}
