import { expect, test } from "bun:test";
import {
	$emboldenPath,
	emboldenPath,
	type GlyphPath,
	PathBuilder,
	type PathCommand,
	rasterizePath,
} from "../../src/index.ts";

const outside = [
	[5, 5],
	[15, 5],
	[15, 14],
	[12, 14],
	[12, 19],
	[5, 19],
] as const;
const hole = [
	[7, 8],
	[7, 11],
	[10, 11],
	[10, 8],
] as const;
const largeSquare = [
	[25, 5],
	[41, 5],
	[41, 21],
	[25, 21],
] as const;
const options = { width: 48, height: 24, scale: 1, flipY: false };

function loop(
	points: ReadonlyArray<readonly [number, number]>,
	transpose = false,
	reverse = false,
): PathCommand[] {
	const ordered = reverse ? [...points].reverse() : points;
	const commands: PathCommand[] = ordered.map(([x, y], i) => ({
		type: i === 0 ? "M" : "L",
		x: transpose ? y : x,
		y: transpose ? x : y,
	}));
	commands.push({ type: "Z" });
	return commands;
}

for (const flags of [0, 1]) {
	for (const transpose of [false, true]) {
		test(`thinning removes the hole of a collapsed concave contour (${flags}, ${transpose})`, () => {
			for (const reverse of [false, true]) {
				const exterior = loop(outside, transpose, reverse);
				const interior = loop(hole, transpose, flags ? !reverse : reverse);
				const path: GlyphPath = {
					commands: reverse
						? [...exterior, ...interior]
						: [...interior, ...exterior],
					bounds: null,
					flags,
				};
				const source = rasterizePath(path, options);
				expect(source.buffer.filter(Boolean)).toHaveLength(116);
				for (const strength of [-5, -6]) {
					const direct = emboldenPath(path, strength);
					expect(direct.commands).toEqual([]);
					expect(direct.bounds).toBeNull();
					expect($emboldenPath(strength)(path)).toEqual(direct);
					const bitmap = PathBuilder.fromPath(path)
						.embolden(strength)
						.rasterizeAuto({ padding: 0, flipY: false })
						.toBitmap();
					expect([bitmap.width, bitmap.rows, ...bitmap.buffer]).toEqual([
						1, 1, 0,
					]);
				}
			}
		});
	}
}

test("a surviving sibling keeps precisely its own inset", () => {
	const path = { commands: loop(largeSquare), bounds: null };
	const together = {
		commands: [...loop(outside), ...path.commands, ...loop(hole)],
		bounds: null,
	};
	const expected = rasterizePath(emboldenPath(path, -5), options).buffer;
	expect(expected.filter(Boolean)).toHaveLength(36);
	expect(rasterizePath(emboldenPath(together, -5), options).buffer).toEqual(
		expected,
	);
});

test("a thick ring keeps its hole when thinned", () => {
	const path = {
		commands: [
			...loop(largeSquare),
			...loop([
				[31, 11],
				[31, 15],
				[35, 15],
				[35, 11],
			]),
		],
		bounds: null,
	};
	const bitmap = rasterizePath(emboldenPath(path, -1), options);
	expect(bitmap.buffer[6 * bitmap.pitch + 26]).toBe(255);
	expect(bitmap.buffer[12 * bitmap.pitch + 32]).toBe(0);
});

for (const flags of [0, 1]) {
	test(`a nested foreground island cannot leave ink after its outer contour collapses (${flags})`, () => {
		const island = loop([
			[8, 9],
			[9, 9],
			[9, 10],
			[8, 10],
		]);
		const path = {
			commands: [...island, ...loop(hole), ...loop(outside)],
			bounds: null,
			flags,
		};
		const source = rasterizePath(path, options);
		expect(source.buffer[9 * source.pitch + 8]).toBe(255);
		expect(source.buffer[8 * source.pitch + 8]).toBe(0);
		expect(emboldenPath(path, -5).commands).toEqual([]);
	});
}
