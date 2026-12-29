import { expect, test } from "bun:test";
import {
	strokeAsymmetric,
	strokeAsymmetricCombined,
} from "../../src/raster/asymmetric-stroke.ts";
import { rasterizePath } from "../../src/raster/rasterize.ts";
import { strokePath } from "../../src/raster/stroker.ts";
import { emboldenPath } from "../../src/raster/synth.ts";
import {
	type GlyphPath,
	OutlineFlags,
	type PathCommand,
} from "../../src/render/path.ts";

function box(x: number, reverse = false): PathCommand[] {
	const left = reverse ? x + 10 : x;
	const right = reverse ? x : x + 10;
	return [
		{ type: "M", x: left, y: 5 },
		{ type: "L", x: right, y: 5 },
		{ type: "L", x: right, y: 15 },
		{ type: "L", x: left, y: 15 },
		{ type: "Z" },
	];
}

const raster = (path: GlyphPath) =>
	rasterizePath(path, { width: 32, height: 20, scale: 1, flipY: false }).buffer;

test("open and closed strokes add ink where their edges coincide", () => {
	const edge: PathCommand[] = [
		{ type: "M", x: 5, y: 5 },
		{ type: "L", x: 15, y: 5 },
	];
	const stroke = (commands: PathCommand[]) =>
		raster(strokePath({ commands, bounds: null }, { width: 4 }));
	const expected = stroke(box(5));
	expect(expected[5 * 32 + 10]).toBe(255);
	for (const reversed of [false, true]) {
		const actual = stroke([...box(5, reversed), ...edge]);
		expect(actual.filter((pixel, i) => pixel !== expected[i])).toHaveLength(0);
	}
});

for (const flags of [OutlineFlags.None, OutlineFlags.EvenOddFill]) {
	test(`adjacent asymmetric strokes keep their overlap with source fill flags ${flags}`, () => {
		const stroke = (commands: PathCommand[]) =>
			raster(
				strokeAsymmetricCombined(
					{ commands, bounds: null, flags },
					{ xBorder: 2, yBorder: 1, lineJoin: "miter" },
				),
			);
		const a = stroke(box(5));
		const b = stroke(box(17));
		const expected = a.map((pixel, i) => Math.max(pixel, b[i]));
		expect(expected[10 * 32 + 16]).toBe(255);
		expect(expected[10 * 32 + 10]).toBe(0);
		for (const reversed of [false, true]) {
			const actual = stroke([...box(5), ...box(17, reversed)]);
			expect(actual.filter((pixel, i) => pixel !== expected[i])).toHaveLength(
				0,
			);
		}
	});
}

for (const flags of [OutlineFlags.None, OutlineFlags.EvenOddFill]) {
	const path = {
		commands: [...box(5), ...box(16, true)],
		flags,
		bounds: null,
	};

	test(`bold keeps existing ink when separate contours grow together (flags ${flags})`, () => {
		const bold = raster(emboldenPath(path, 2));
		// The gap at x=15 should close without erasing either neighbor.
		expect([...bold.slice(10 * 32 + 14, 10 * 32 + 17)]).toEqual([
			255, 255, 255,
		]);
	});

	test(`bold preserves cancellation of coincident contours (flags ${flags})`, () => {
		const doubled = {
			commands: [...box(5), ...box(5, flags === OutlineFlags.None)],
			flags,
			bounds: null,
		};
		expect(raster(doubled).some(Boolean)).toBe(false);
		expect(raster(emboldenPath(doubled, 2))[10 * 32 + 10]).toBe(0);
	});
}

test("the standalone asymmetric outer border covers an even-odd overlap", () => {
	const path = {
		commands: [...box(5), ...box(16)],
		flags: OutlineFlags.EvenOddFill,
		bounds: null,
	};
	const { outer } = strokeAsymmetric(path, { xBorder: 2, yBorder: 1 });
	const mask = raster(outer);
	expect([...mask.slice(10 * 32 + 14, 10 * 32 + 17)]).toEqual([255, 255, 255]);
});

for (const flags of [OutlineFlags.None, OutlineFlags.EvenOddFill]) {
	test(`coincident loops with different closing commands still cancel (flags ${flags})`, () => {
		const second = box(5, flags === OutlineFlags.None);
		const first = second[0]!;
		if (first.type !== "M") throw new Error("Missing move");
		second.splice(-1, 0, { type: "L", x: first.x, y: first.y });
		const path = { commands: [...box(5), ...second], flags, bounds: null };
		expect(raster(path).some(Boolean)).toBe(false);
		expect(
			[-1, 1].map((strength) =>
				raster(emboldenPath(path, strength)).some(Boolean),
			),
		).toEqual([false, false]);
	});
}

for (const flags of [OutlineFlags.None, OutlineFlags.EvenOddFill]) {
	test(`splitting a side does not undo cancellation (flags ${flags})`, () => {
		const second = box(5, flags === OutlineFlags.None);
		const x = flags === OutlineFlags.None ? 15 : 5;
		// Start halfway along the closing edge of the second square.
		second.splice(0, 1, { type: "M", x, y: 10 }, { type: "L", x, y: 5 });
		const path = { commands: [...box(5), ...second], flags, bounds: null };
		expect(raster(path).some(Boolean)).toBe(false);
		for (const strength of [1, -1])
			expect(raster(emboldenPath(path, strength)).some(Boolean)).toBe(false);
	});
}

for (const flags of [OutlineFlags.None, OutlineFlags.EvenOddFill]) {
	const cutout = (x: number, y: number, size: number): PathCommand[] => {
		const pts = [
			{ type: "L" as const, x: x + size, y },
			{ type: "L" as const, x: x + size, y: y + size },
			{ type: "L" as const, x, y: y + size },
		];
		return [
			{ type: "M", x, y },
			...(flags === OutlineFlags.None ? pts.reverse() : pts),
			{ type: "Z" },
		];
	};

	test(`thinning past the width of a hollow square cannot restore ink (flags ${flags})`, () => {
		const ring = {
			commands: [...box(5), ...cutout(6, 6, 8)],
			bounds: null,
			flags,
		};
		expect(raster(ring).filter(Boolean)).toHaveLength(36);
		for (const strength of [-2, -5]) {
			expect(raster(emboldenPath(ring, strength)).some(Boolean)).toBe(false);
		}
	});

	test(`a hole can grow through one side without adding ink there (flags ${flags})`, () => {
		const ring = {
			commands: [...cutout(6, 9, 2), ...box(5)],
			bounds: null,
			flags,
		};
		const thinned = raster(emboldenPath(ring, -2));
		// The outer square contracts to [7,13] and the hole expands to [4,10].
		expect([...thinned.slice(10 * 32 + 4, 10 * 32 + 13)]).toEqual([
			0, 0, 0, 0, 0, 0, 255, 255, 255,
		]);
	});
}
