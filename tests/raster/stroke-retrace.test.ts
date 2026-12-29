import { expect, test } from "bun:test";
import { rasterizePath, strokePath } from "../../src/index.ts";
import type { GlyphPath } from "../../src/render/path.ts";

const start = { x: 25.25, y: 25.5 };
const end = { x: 33.25, y: 31.5 };

function raster(commands: GlyphPath["commands"], width: number) {
	return rasterizePath(
		strokePath(
			{ commands, bounds: null },
			{ width, lineCap: "round", lineJoin: "round" },
		),
		{ width: 48, height: 48, scale: 1, flipY: false },
	).buffer;
}

for (const width of [4, 8]) {
	test(`a diagonal retraced at width ${width} covers one capsule`, () => {
		const line = [
			{ type: "M", ...start },
			{ type: "L", ...end },
		] as const;
		const retraced = raster([...line, { type: "L", ...start }], width);
		const single = raster([...line], width);
		if (width === 4) {
			expect([single[28 * 48 + 25], single[31 * 48 + 29]]).toEqual([54, 54]);
		} else {
			expect(single[25 * 48 + 21]).toBe(188);
		}
		expect(retraced).toEqual(single);
	});
}

test("a round stroke keeps both extrema of a collinear retrace", () => {
	const left = { x: 9.25, y: 13.5 };
	const stroke: GlyphPath["commands"] = [
		{ type: "M", ...start },
		{ type: "L", ...end },
		{ type: "L", ...left },
		{ type: "L", ...start },
	];
	const single = raster(
		[
			{ type: "M", ...left },
			{ type: "L", ...end },
		],
		8,
	);
	expect(raster(stroke, 8)).toEqual(single);
	const reverse = raster(
		[
			{ type: "M", ...end },
			{ type: "L", ...left },
		],
		8,
	);
	expect(
		raster(
			[
				{ type: "M", ...end },
				{ type: "L", ...start },
				{ type: "L", ...left },
				{ type: "L", ...end },
			],
			8,
		),
	).toEqual(reverse);
});

test("a returning collinear quadratic keeps the round pen sweep", () => {
	const first: GlyphPath["commands"][number] = { type: "M", ...start };
	const single = raster([first, { type: "L", ...end }], 8);
	const curve = raster(
		[
			first,
			{
				type: "Q",
				x1: 2 * end.x - start.x,
				y1: 2 * end.y - start.y,
				...start,
			},
		],
		8,
	);
	expect(curve).toEqual(single);
});
