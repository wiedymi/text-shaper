import { expect, test } from "bun:test";
import {
	assignEdgeColors,
	median,
	type MsdfEdge,
	renderMsdf,
	signedDistanceToCubic,
	signedDistanceToLine,
	signedDistanceToQuadratic,
} from "../../src/raster/msdf.ts";
import { renderSdf } from "../../src/raster/sdf.ts";
import type { GlyphPath } from "../../src/render/path.ts";

for (const curve of [
	{ type: "Q", x1: 256, y1: 512, x: 512, y: 0 },
	{
		type: "C",
		x1: 512 / 3,
		y1: 1024 / 3,
		x2: 1024 / 3,
		y2: 1024 / 3,
		x: 512,
		y: 0,
	},
] as const) {
	test(`SDF keeps pixel centers on the correct side of a large ${curve.type} arch`, () => {
		const path: GlyphPath = {
			commands: [{ type: "M", x: 0, y: 0 }, curve, { type: "Z" }],
			bounds: null,
		};
		const bitmap = renderSdf(path, {
			width: 16,
			height: 35,
			scale: 1,
			spread: 1,
		});
		// Both curves describe y = x(512-x)/256. At x = 8.5, the
		// boundary is at y = 16.718, between these two pixel centers.
		expect(bitmap.buffer[16 * bitmap.pitch + 8]).toBeGreaterThan(128);
		expect(bitmap.buffer[17 * bitmap.pitch + 8]).toBeLessThan(128);
	});
}

const a = { x: 0, y: 0 };
const b = { x: 512, y: 0 };

test("a nonuniform quadratic finds the same distance as a straight edge", () => {
	const result = signedDistanceToQuadratic(0.5, -0.5, a, a, b);
	expect(result.distance).toBeCloseTo(-0.5, 5);
	expect(result.t).toBeCloseTo(1 / 32, 5);
});

test("a nonuniform cubic finds the same distance as a straight edge", () => {
	const result = signedDistanceToCubic(1, -0.5, a, a, a, b);
	expect(result.distance).toBeCloseTo(-0.5, 5);
	expect(result.t).toBeCloseTo(1 / 8, 5);
});

for (const edge of [
	{ type: "Q", x1: 16, y1: 0, x: 512, y: 0 },
	{ type: "C", x1: 0, y1: 0, x2: 512, y2: 0, x: 512, y: 0 },
] as const) {
	test(`MSDF decodes the same half-pixel distance along a straight ${edge.type} edge`, () => {
		const path: GlyphPath = {
			commands: [
				{ type: "M", ...a },
				edge,
				{ type: "L", x: 512, y: 4 },
				{ type: "L", x: 0, y: 4 },
				{ type: "Z" },
			],
			bounds: null,
		};
		const { buffer } = renderMsdf(path, {
			width: 512,
			height: 1,
			scale: 1,
			spread: 1,
		});
		let worstError = 0;
		for (let i = 0; i < buffer.length; i += 3) {
			const decoded = median(buffer[i], buffer[i + 1], buffer[i + 2]);
			worstError = Math.max(worstError, Math.abs(decoded - 191.5));
		}
		expect(worstError).toBeLessThanOrEqual(0.5);
	});
}

for (const [start, end] of [
	[a, b],
	[b, a],
]) {
	const direction = Math.sign(end.x - start.x);
	test(`a repeated endpoint uses the limiting tangent (direction ${direction})`, () => {
		const from = signedDistanceToQuadratic(start.x, -1, start, start, end);
		const to = signedDistanceToCubic(end.x, -1, start, end, end, end);
		expect(from.distance).toBe(-direction);
		expect(to.distance).toBe(-direction);
	});
}

test("coincident control points do not add a corner to a straight line", () => {
	const box = { minX: 0, maxX: 1024, minY: 0, maxY: 0, color: 0 as const };
	const edges: MsdfEdge[] = [
		{ ...box, type: "quadratic", p0: a, p1: b, p2: b },
		{ ...box, type: "cubic", p0: b, p1: b, p2: b, p3: { x: 1024, y: 0 } },
	];
	assignEdgeColors([edges]);
	expect(edges[0].color).toBe(edges[1].color);
});

const turns = [
	{
		points: [
			[16, 16],
			[56, 64],
			[48, 48],
		],
		t: 15 / 16,
		x: 48.8125,
		y: 49.75,
	},
	{
		points: [
			[56, 48],
			[8, 32],
			[56, 56],
			[32, 64],
		],
		t: 1 / 16,
		x: 48.083984375,
		y: 45.455078125,
	},
	{
		points: [
			[64, 8],
			[32, 40],
			[64, 8],
			[48, 32],
		],
		t: 19 / 32,
		x: 51.24365234375,
		y: 22.430908203125,
	},
];
for (const { points, t, x, y } of turns) {
	const [a, b, c, d] = points.map(([x, y]) => ({ x, y }));
	test(`the nearest point on a turning curve is found at t = ${t}`, () => {
		// Evaluating the Bézier polynomial at t gives (x, y) exactly.
		const nearest = d
			? signedDistanceToCubic(x, y, a, b, c, d)
			: signedDistanceToQuadratic(x, y, a, b, c);
		expect(nearest.distance).toBeCloseTo(0, 6);
		expect(nearest.t).toBeCloseTo(t, 6);
	});

	test(`the MSDF median is 128 on a turning edge at t = ${t}`, () => {
		const path: GlyphPath = {
			commands: [
				{ type: "M", ...a },
				d
					? { type: "C", x1: b.x, y1: b.y, x2: c.x, y2: c.y, ...d }
					: { type: "Q", x1: b.x, y1: b.y, ...c },
				{ type: "Z" },
			],
			bounds: null,
		};
		const { buffer } = renderMsdf(path, {
			width: 1,
			height: 1,
			scale: 1,
			spread: 4,
			offsetX: 0.5 - x,
			offsetY: 0.5 - y,
		});
		expect(median(buffer[0], buffer[1], buffer[2])).toBe(128);
	});
}

test("both sides of an acute MSDF corner get distinct colors", () => {
	const points = [
		{ x: 0, y: 0 },
		{ x: 5, y: 40 },
		{ x: 10, y: 0 },
	];
	const edges: MsdfEdge[] = points.map((p0, i) => ({
		type: "line",
		p0,
		p1: points[(i + 1) % 3],
		minX: 0,
		maxX: 10,
		minY: 0,
		maxY: 40,
		color: 0,
	}));
	assignEdgeColors([edges]);
	// The two sides of the 14-degree tip turn through nearly 166 degrees.
	expect(edges[0].color).not.toBe(edges[1].color);
	expect(new Set(edges.map((edge) => edge.color)).size).toBe(3);
});

test("a short edge crossing a scanline still contributes to MSDF winding", () => {
	const delta = 2 ** -22;
	const path: GlyphPath = {
		bounds: null,
		commands: [
			{ type: "M", x: 2, y: 2 },
			{ type: "L", x: 12, y: 2 },
			{ type: "L", x: 12, y: 6.5 - delta },
			{ type: "L", x: 12, y: 6.5 + delta },
			{ type: "L", x: 12, y: 12 },
			{ type: "L", x: 2, y: 12 },
			{ type: "Z" },
		],
	};
	const { buffer, pitch } = renderMsdf(path, {
		width: 14,
		height: 14,
		scale: 1,
		spread: 4,
	});
	const at = (x: number) => {
		const i = pitch * 6 + x * 3;
		return median(buffer[i], buffer[i + 1], buffer[i + 2]);
	};
	expect([at(0), at(6)]).toEqual([80, 255]);
});

test("SDF samples the interior of a short line at zero distance", () => {
	const path: GlyphPath = {
		bounds: null,
		commands: [
			{ type: "M", x: 0.496, y: 0.5 },
			{ type: "L", x: 0.504, y: 0.5 },
			{ type: "L", x: 0.504, y: 2 },
			{ type: "L", x: 0.496, y: 2 },
			{ type: "Z" },
		],
	};
	const opts = { width: 1, height: 1, scale: 1, spread: 0.25 };
	expect(renderSdf(path, opts).buffer[0]).toBe(128);
});

for (const [name, render] of [
	["SDF", renderSdf],
	["MSDF", renderMsdf],
] as const) {
	test(`${name} keeps the same side of an edge when contour direction is reversed`, () => {
		const lower = { x: -4.5, y: -4.5 };
		const upper = { x: 6.75, y: 6.75 - 2 ** -49 };
		const options = { width: 1, height: 1, scale: 1, spread: 2 ** -55 };
		// At y = 0.5 the diagonal intersects just to the right of x = 0.5.
		// The third vertex selects which half of the diagonal is filled.
		const values = [];
		for (const x of [7.75, -5.5]) {
			for (const [first, last] of [[lower, upper], [upper, lower]]) {
				const path: GlyphPath = {
					commands: [
						{ type: "M", ...first },
						{ type: "L", ...last },
						{ type: "L", x, y: lower.y },
						{ type: "Z" },
					],
					bounds: null,
				};
				const { buffer } = render(path, options);
				values.push(
					name === "SDF" ? buffer[0] : median(buffer[0], buffer[1], buffer[2]),
				);
			}
		}
		expect(values).toEqual([0, 0, 255, 255]);
	});

	test(`${name} finds the crossing column for a far-reaching edge`, () => {
		const extent = 2 ** 54;
		const path: GlyphPath = {
			commands: [
				{ type: "M", x: -extent + 14, y: -extent + 4 },
				{ type: "L", x: extent + 4, y: extent + 4 },
				{ type: "L", x: extent, y: -extent + 4 },
				{ type: "Z" },
			],
			bounds: null,
		};
		const { buffer, pitch } = render(path, {
			width: 12,
			height: 2,
			scale: 1,
			spread: 1 / 4,
		});
		const value = (x: number) => {
			if (name === "SDF") return buffer[pitch + x];
			const i = pitch + x * 3;
			return median(buffer[i], buffer[i + 1], buffer[i + 2]);
		};
		// At y = 1.5 the edge crosses just to the right of x = 6.5.
		expect([value(5), value(6), value(7)]).toEqual([0, 128, 255]);
	});
}

for (const type of ["line", "quadratic", "cubic"] as const) {
	test(`the closest point on a short ${type} keeps its direction and parameter`, () => {
		const length = 1e-6;
		const end = { x: length, y: 0 };
		const x = length / 7;
		const distance =
			type === "line"
				? signedDistanceToLine(x, -length, a, end)
				: type === "quadratic"
					? signedDistanceToQuadratic(x, -length, a, a, end)
					: signedDistanceToCubic(x, -length, a, a, a, end);
		// The three straight edges use x(t) = length times t, t² and t³.
		const degree = type === "line" ? 1 : type === "quadratic" ? 2 : 3;
		expect(distance.distance / length).toBeCloseTo(-1, 8);
		expect(distance.t ** degree).toBeCloseTo(1 / 7, 8);
	});
}

for (const [name, vertices, pair] of [
	[
		"closing side",
		[
			[0, 0],
			[12, 0],
			[12, 12],
			[0, 12],
			[0, 6],
		],
		[3, 4],
	],
	[
		"move on a side",
		[
			[0, 6],
			[0, 0],
			[12, 0],
			[12, 12],
			[0, 12],
		],
		[4, 0],
	],
	[
		"short segment",
		[
			[0, 0],
			[1, 0],
			[1 + 2 ** -40, 0],
			[12, 0],
			[6, 12],
		],
		[0, 1],
	],
] as const) {
	test(`one straight MSDF side keeps one edge color (${name})`, () => {
		const points = vertices.map(([x, y]) => ({ x, y }));
		const edges: MsdfEdge[] = points.map((p0, i) => ({
			type: "line",
			p0,
			p1: points[(i + 1) % points.length],
			minX: 0,
			maxX: 12,
			minY: 0,
			maxY: 12,
			color: 0,
		}));
		assignEdgeColors([edges]);
		expect(edges[pair[0]].color).toBe(edges[pair[1]].color);
	});
}

test("splitting the closing side of a square preserves every MSDF channel", () => {
	const square: GlyphPath = {
		bounds: null,
		commands: [
			{ type: "M", x: 0, y: 0 },
			{ type: "L", x: 12, y: 0 },
			{ type: "L", x: 12, y: 12 },
			{ type: "L", x: 0, y: 12 },
			{ type: "Z" },
		],
	};
	const options = { width: 16, height: 16, scale: 1, offsetX: 2, offsetY: 2 };
	const baseline = renderMsdf(square, options).buffer;
	square.commands.splice(-1, 0, { type: "L", x: 0, y: 6 });
	const split = renderMsdf(square, options).buffer;
	expect(split.filter((v, i) => v !== baseline[i])).toHaveLength(0);
});

for (const curve of [
	{ type: "Q", x1: 0, y1: 4, x: 4, y: 0 },
	{ type: "C", x1: -4 / 3, y1: 8 / 3, x2: 4 / 3, y2: 8 / 3, x: 4, y: 0 },
] as const) {
	test(`a narrow spread resolves the boundary of a ${curve.type} arch`, () => {
		const path: GlyphPath = {
			commands: [{ type: "M", x: -4, y: 0 }, curve, { type: "Z" }],
			bounds: null,
		};
		const sdf = [];
		const msdf = [];
		for (const offset of [-1 / 512, 0, 1 / 512]) {
			const options = {
				width: 1,
				height: 1,
				scale: 1,
				spread: 1 / 8,
				offsetX: 0.75,
				// At x = -0.25 the arch reaches 1.9921875.
				offsetY: 0.5 - 1.9921875 + offset,
			};
			sdf.push(renderSdf(path, options).buffer[0]);
			const { buffer } = renderMsdf(path, options);
			msdf.push(median(buffer[0], buffer[1], buffer[2]));
		}
		expect(sdf).toEqual([126, 128, 130]);
		expect(msdf).toEqual([126, 128, 130]);
	});
}
