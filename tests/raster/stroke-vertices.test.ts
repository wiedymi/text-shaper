import { expect, test } from "bun:test";
import { Font } from "../../src/font/font.ts";
import {
	getGlyphPath,
	getGlyphPathAtSize,
	type GlyphPath,
	type PathCommand,
} from "../../src/render/path.ts";
import { strokeAsymmetricCombined } from "../../src/raster/asymmetric-stroke.ts";
import { rasterizePath } from "../../src/raster/rasterize.ts";
import { strokePath } from "../../src/raster/stroker.ts";
import { emboldenPath } from "../../src/raster/synth.ts";

const corner: GlyphPath = {
	commands: [
		{ type: "M", x: 5, y: 5 },
		{ type: "L", x: 15, y: 5 },
		{ type: "L", x: 15, y: 15 },
	],
	bounds: { xMin: 5, yMin: 5, xMax: 15, yMax: 15 },
};
const repeated = {
	...corner,
	commands: [
		corner.commands[0],
		corner.commands[1],
		...corner.commands.slice(1),
	],
};

for (const lineJoin of ["miter", "round", "bevel"] as const) {
	test(`a repeated corner does not change a ${lineJoin} join`, () => {
		const stroke = (path: GlyphPath) =>
			strokePath(path, { width: 4, lineJoin });
		expect(stroke(repeated)).toEqual(stroke(corner));
	});
}

for (const curve of [
	{ type: "Q", x1: 15, y1: 5, x: 15, y: 5 },
	{ type: "C", x1: 15, y1: 5, x2: 15, y2: 5, x: 15, y: 5 },
] as const) {
	test(`a ${curve.type} collapsed to a point preserves the corner join`, () => {
		const square: GlyphPath = {
			...corner,
			commands: [...corner.commands, { type: "L", x: 5, y: 15 }, { type: "Z" }],
		};
		const withCurve = {
			...square,
			commands: square.commands.toSpliced(2, 0, curve),
		};
		const effects = (path: GlyphPath) => [
			strokePath(path, { width: 4 }),
			strokeAsymmetricCombined(path, { xBorder: 2, yBorder: 1 }),
			emboldenPath(path, 2),
		];
		const mask = (path: GlyphPath) =>
			rasterizePath(path, { width: 20, height: 20, flipY: false, scale: 1 });
		expect(mask(withCurve)).toEqual(mask(square));
		expect(effects(withCurve).map(mask)).toEqual(effects(square).map(mask));
	});
}

test("a pair of Inter curves collapsed by grid rounding keeps its stroke", async () => {
	const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	const path = getGlyphPathAtSize(font, 794, 9)!;
	const point = { x: 2.6875, y: 4.96875 };
	expect(path.commands[7]).toMatchObject(point);
	for (const cmd of path.commands.slice(8, 10)) {
		expect(cmd).toEqual({ type: "Q", x1: point.x, y1: point.y, ...point });
	}
	const simple = { ...path, commands: path.commands.toSpliced(8, 2) };
	expect(strokePath(path, { width: 1 })).toEqual(
		strokePath(simple, { width: 1 }),
	);
});

for (const curve of [
	{ type: "Q", x1: 14.875, y1: 5, x: 15, y: 5 },
	{ type: "C", x1: 14.875, y1: 5, x2: 14.875, y2: 5, x: 15, y: 5 },
] as const) {
	test(`a flattened ${curve.type} returning along an edge keeps the corner`, () => {
		const square: GlyphPath = {
			...corner,
			commands: [...corner.commands, { type: "L", x: 5, y: 15 }, { type: "Z" }],
		};
		const retraced = {
			...square,
			commands: square.commands.toSpliced(2, 0, curve),
		};
		const border = { xBorder: 2, yBorder: 1 };
		expect(emboldenPath(retraced, -1)).toEqual(emboldenPath(square, -1));
		expect(emboldenPath(retraced, 1)).toEqual(emboldenPath(square, 1));
		expect(strokeAsymmetricCombined(retraced, border)).toEqual(
			strokeAsymmetricCombined(square, border),
		);
	});
}

for (const [file, id] of [
	["NotoSansSyriac-Regular.ttf", 20],
	["AdobeVFPrototype.otf", 4],
] as const) {
	test(`${file} glyph ${id} ignores redundant line segments during stroking`, async () => {
		const font = await Font.fromFile(`tests/fixtures/${file}`);
		const original = getGlyphPath(font, id)!;
		const simplified = {
			...original,
			commands: original.commands.filter((cmd, i, all) => {
				const prev = all[i - 1];
				return (
					cmd.type !== "L" ||
					!prev ||
					prev.type === "Z" ||
					prev.x !== cmd.x ||
					prev.y !== cmd.y
				);
			}),
		};
		expect(simplified.commands.length).toBeLessThan(original.commands.length);
		const scale = 64 / font.unitsPerEm;
		const mask = (path: GlyphPath) =>
			rasterizePath(path, {
				width: 128,
				height: 128,
				offsetX: 30,
				offsetY: 80,
				scale,
			}).buffer;
		const difference = (effect: (path: GlyphPath) => GlyphPath) => {
			const a = mask(effect(original));
			const b = mask(effect(simplified));
			return a.reduce((sum, p, i) => sum + Math.abs(p - b[i]), 0);
		};
		expect(difference((path) => path)).toBe(0);
		expect([
			difference((path) => strokePath(path, { width: 4 / scale })),
			difference((path) =>
				strokeAsymmetricCombined(path, {
					xBorder: 2 / scale,
					yBorder: 1 / scale,
				}),
			),
			difference((path) => emboldenPath(path, 2 / scale)),
		]).toEqual([0, 0, 0]);
	});
}

for (const [name, curve] of [
	["returning quadratic", { type: "Q", x1: 54, y1: 30, x: 30, y: 30 }],
	["overshooting quadratic", { type: "Q", x1: 54.5, y1: 30, x: 29, y: 30 }],
	[
		"overshooting cubic",
		{ type: "C", x1: 46, y1: 30, x2: 46, y2: 30, x: 29, y: 30 },
	],
] as const) {
	test(`asymmetric stroking retains the ${name} on a straight line`, () => {
		const start: PathCommand = { type: "M", x: 30, y: 30 };
		const rest: PathCommand[] = [
			{ type: "L", x: 10, y: 30 },
			{ type: "L", x: 10, y: 50 },
			{ type: "L", x: 30, y: 50 },
			{ type: "Z" },
		];
		const fill = (segments: PathCommand[]) => {
			const path = { commands: [start, ...segments, ...rest], bounds: null };
			const outline = strokeAsymmetricCombined(path, {
				xBorder: 2,
				yBorder: 1,
				eps: 0.125,
				lineJoin: "miter",
			});
			return rasterizePath(outline, {
				width: 50,
				height: 55,
				scale: 1,
				flipY: false,
			});
		};
		const line = fill([
			{ type: "L", x: 42, y: 30 },
			{ type: "L", x: curve.x, y: 30 },
		]);
		const actual = fill([curve]);
		const inside = 30 * actual.pitch + 40;
		expect(line.buffer[inside]).toBe(255);
		expect(actual.buffer[inside]).toBe(line.buffer[inside]);
		if (curve.x === start.x) expect(actual).toEqual(line);
	});
}
