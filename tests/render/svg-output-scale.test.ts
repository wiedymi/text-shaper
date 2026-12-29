import { expect, test } from "bun:test";
import {
	$toSVG,
	type GlyphPath,
	PathBuilder,
	pathToSVG,
} from "../../src/index.ts";

function contour(unit: number): GlyphPath {
	return {
		commands: [
			{ type: "M", x: 0, y: 0 },
			{ type: "L", x: 2 * unit, y: -unit },
			{ type: "Q", x1: 4 * unit, y1: 6 * unit, x: 5 * unit, y: 2 * unit },
			{
				type: "C",
				x1: 3 * unit,
				y1: unit,
				x2: -2 * unit,
				y2: 4 * unit,
				x: 0,
				y: 0,
			},
			{ type: "Z" },
		],
		bounds: null,
	};
}

for (const [sign, flipY, expected] of [
	[1, false, "M 0 0 L 20 -10 Q 40 60 50 20 C 30 10 -20 40 0 0 Z"],
	[1, true, "M 0 0 L 20 10 Q 40 -60 50 -20 C 30 -10 -20 -40 0 0 Z"],
	[-1, false, "M 0 0 L -20 10 Q -40 -60 -50 -20 C -30 -10 20 -40 0 0 Z"],
	[-1, true, "M 0 0 L -20 -10 Q -40 60 -50 20 C -30 10 20 40 0 0 Z"],
] as const) {
	for (const [name, draw] of [
		["direct", pathToSVG],
		["builder", (path, options) => PathBuilder.fromPath(path).toSVG(options)],
		["pipe", (path, options) => $toSVG(options)(path)],
	] satisfies [
		string,
		(path: GlyphPath, options: { scale: number; flipY: boolean }) => string,
	][]) {
		test(`${name} SVG preserves the rendered path at a finite large scale (${sign}, ${flipY})`, () => {
			const scale = 2 ** 1023;
			const path = contour(1 / scale);
			expect(draw(contour(1), { scale: sign, flipY })).toBe(expected);
			expect(draw(path, { scale: sign * scale, flipY })).toBe(expected);
		});
	}
}

for (const sign of [1, -1]) {
	for (const flipY of [false, true]) {
		test(`Canvas applies the coordinate transform before an overflowing scale (${sign}, ${flipY})`, () => {
			const record = (draw: (ctx: CanvasRenderingContext2D) => void) => {
				const trace: unknown[][] = [];
				const ctx = new Proxy({} as CanvasRenderingContext2D, {
					get:
						(_, method) =>
						(...args: unknown[]) =>
							trace.push([method, ...args]),
				});
				draw(ctx);
				return trace;
			};
			const scale = 2 ** 1023;
			const options = { flipY, offsetX: 12, offsetY: 12, scale: sign };
			const expected = PathBuilder.fromPath(contour(1))
				.scale(2, 3)
				.translate(1, -2);
			const path = PathBuilder.fromPath(contour(1 / scale))
				.scale(2, 3)
				.translate(1 / scale, -2 / scale);
			const control = record((ctx) => expected.toCanvas(ctx, options));
			expect(control).toContainEqual([
				"moveTo",
				12 + sign,
				12 + 2 * sign * (flipY ? 1 : -1),
			]);
			expect(
				record((ctx) =>
					path.toCanvas(ctx, { ...options, scale: sign * scale }),
				),
			).toEqual(control);
		});
	}
}
