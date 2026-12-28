import { expect, test } from "bun:test";

test("long contours never need one stack argument per path command", () => {
	// Use a smaller stack to reproduce the argument limit without constructing
	// a million commands. A TrueType contour can have up to 65,536 points.
	const result = Bun.spawnSync({
		cmd: [
			process.execPath,
			"-e",
			`import { getGlyphPath, getGlyphPathAtSize, getGlyphPathWithVariation } from "./src/render/path.ts";
			import { strokeAsymmetric } from "./src/raster/asymmetric-stroke.ts";
			import { strokePath } from "./src/raster/stroker.ts";
			const points = Array.from({length: 60000}, (_, i) => ({ x: i - 30000, y: i % 2, onCurve: true }));
			const font = {
				unitsPerEm: 1000,
				getGlyphContoursAndBounds: () => ({ contours: [points], bounds: null }),
				getGlyphContoursWithVariation: () => [points],
			};
			const path = { commands: [
				{type: "M", x: 0, y: 0},
				...points.slice(1, 20000).map(({x, y}) => ({type: "L", x: x + 30000, y})),
				{type: "L", x: 20000, y: 5}, {type: "L", x: 0, y: 5}, {type: "Z"},
			], bounds: null };
			for (const draw of [
				() => getGlyphPath(font, 1),
				() => getGlyphPathAtSize(font, 1, 1000),
				() => getGlyphPathWithVariation(font, 1, [0.5]),
				() => strokePath(path, {width: 1, lineJoin: "round"}),
				() => strokeAsymmetric(path, {xBorder: 1, yBorder: 1}).outer,
			]) {
				try {
					const {commands} = draw();
					console.log(commands.length >= 60000 && commands.at(-1).type === "Z");
				} catch (error) { console.log(error.message); }
			}`,
		],
		env: { ...process.env, BUN_JSC_maxPerThreadStackUsage: String(512 * 1024) },
	});
	expect(result.exitCode).toBe(0);
	expect(result.stdout.toString().trim().split("\n")).toEqual(
		Array(5).fill("true"),
	);
});
