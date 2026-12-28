import { expect, test } from "bun:test";
import { strokeAsymmetric } from "../../src/raster/asymmetric-stroke.ts";
import { rasterizePath } from "../../src/raster/rasterize.ts";
import { emboldenPath } from "../../src/raster/synth.ts";
import {
	type GlyphPath,
	OutlineFlags,
	type PathCommand,
} from "../../src/render/path.ts";

function box(x: number, size: number, reverse = false): PathCommand[] {
	const corners: PathCommand[] = [
		{ type: "L", x: x + size, y: x },
		{ type: "L", x: x + size, y: x + size },
		{ type: "L", x, y: x + size },
	];
	return [
		{ type: "M", x, y: x },
		...(reverse ? corners.reverse() : corners),
		{ type: "Z" },
	];
}

const mask = (path: GlyphPath) =>
	rasterizePath(path, { width: 40, height: 40, scale: 1, flipY: false }).buffer;

for (const reversed of [false, true]) {
	const path: GlyphPath = {
		commands: [...box(4, 12, reversed), ...box(20, 8, !reversed)],
		bounds: null,
	};

	test(`disjoint contours both grow regardless of winding (reversed ${reversed})`, () => {
		const result = mask(emboldenPath(path, 1));
		expect(result[8 * 40 + 3]).toBe(255);
		expect(result[24 * 40 + 19]).toBe(255);
	});

	test(`disjoint contours both shrink regardless of winding (reversed ${reversed})`, () => {
		const result = mask(emboldenPath(path, -1));
		expect(result[8 * 40 + 4]).toBe(0);
		expect(result[24 * 40 + 20]).toBe(0);
	});

	test(`the outer border expands both disjoint shapes (reversed ${reversed})`, () => {
		const { outer, inner } = strokeAsymmetric(path, {
			xBorder: 2,
			yBorder: 1,
			lineJoin: "miter",
		});
		expect(outer.bounds?.xMax).toBe(30);
		expect(inner.bounds?.xMax).toBe(26);
	});
}

for (const reverseHole of [false, true]) {
	test(`an even-odd hole shrinks when emboldened (reversed ${reverseHole})`, () => {
		const path: GlyphPath = {
			commands: [...box(4, 28), ...box(10, 16, reverseHole), ...box(15, 6)],
			bounds: null,
			flags: OutlineFlags.EvenOddFill,
		};
		const result = mask(emboldenPath(path, 1));
		expect(result[18 * 40 + 3]).toBe(255);
		expect(result[18 * 40 + 10]).toBe(255);
		expect(result[18 * 40 + 11]).toBe(0);
		expect(result[18 * 40 + 14]).toBe(255);
	});
}

for (const reversed of [false, true]) {
	test(`a large translation preserves stroke orientation (reversed ${reversed})`, () => {
		const n = 1_000_000_000;
		const square = { commands: box(n + 5, 8, reversed), bounds: null };
		// The 8×8 box grows by one pixel on each side.
		expect(emboldenPath(square, 1).bounds).toEqual({
			xMin: n + 4,
			yMin: n + 4,
			xMax: n + 14,
			yMax: n + 14,
		});
	});
}

test("a wide closed stroke keeps the outside border far from the origin", () => {
	const n = 1_000_000_000;
	const square = { commands: box(n + 5, 8), bounds: null };
	const result = strokeAsymmetric(square, {
		xBorder: 6,
		yBorder: 6,
		lineJoin: "miter",
	});
	expect(result.outer.bounds?.xMin).toBe(n - 1);
	expect(result.inner.commands).toHaveLength(0);
});

for (const flags of [OutlineFlags.None, OutlineFlags.EvenOddFill]) {
	test(`a different starting corner still cancels fractional loops (flags ${flags})`, () => {
		const other = box(6.1, 10, flags === OutlineFlags.None);
		// Move to the opposite corner and traverse the same four sides.
		const commands: PathCommand[] = [
			...box(6.1, 10),
			{ type: "M", x: 16.1, y: 16.1 },
			other[3]!,
			{ type: "L", x: 6.1, y: 6.1 },
			other[1]!,
			{ type: "Z" },
		];
		for (const strength of [1, -1]) {
			const path = emboldenPath({ commands, bounds: null, flags }, strength);
			expect(path.commands).toHaveLength(0);
		}
	});
}

test("coincident polygons can have different rounded signed areas", () => {
	const a = { x: 0.1, y: 0.1 };
	const b = { x: 11.1, y: 0.1 };
	const c = { x: 11.2, y: 10.1 };
	const d = { x: 0.1, y: 12.5 };
	const loop = (points: (typeof a)[]): PathCommand[] => [
		...points.map((p, i) => ({
			type: i ? ("L" as const) : ("M" as const),
			...p,
		})),
		{ type: "Z" },
	];
	const commands = [...loop([a, b, c, d]), ...loop([c, b, a, d])];
	const shape = { commands, bounds: null };
	expect(emboldenPath(shape, 1).commands).toHaveLength(0);
});

for (const strength of [1, -1]) {
	const outer = box(4, 28);
	const inner = box(13, 10, true);
	const ring = [...outer, ...inner];
	const offset = (commands: PathCommand[]) =>
		mask(emboldenPath({ commands, bounds: null }, strength));

	test(`repeating a nonzero ring keeps the hole at strength ${strength}`, () => {
		expect(offset([...ring, ...ring])).toEqual(offset(ring));
	});

	test(`only a transition to zero winding makes a hole at strength ${strength}`, () => {
		// The winding from the outside in is 0, 1, 2, 1, 0.
		const contours = [...inner, ...box(7, 22), ...outer, ...box(10, 16, true)];
		expect(offset(contours)).toEqual(offset(ring));
	});
}

test("a bar crossing a ring is a visible part of the fill", () => {
	const commands: PathCommand[] = [
		...box(4, 28),
		...box(10, 16, true),
		{ type: "M", x: 7, y: 16 },
		{ type: "L", x: 29, y: 16 },
		{ type: "L", x: 29, y: 20 },
		{ type: "L", x: 7, y: 20 },
		{ type: "Z" },
	];
	// Both ends are in the filled sides. The bar crosses the hole twice.
	for (const strength of [-1, 1]) {
		const path = emboldenPath({ commands, bounds: null }, strength);
		expect(mask(path)[18 * 40 + 18]).toBe(255);
	}
});
