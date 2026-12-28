import assert from "node:assert/strict";
import { createServer } from "vite";

// Run from the repository root with Playwright Core and Chromium.
const { chromium } = await import(
	process.env.PLAYWRIGHT_MODULE ?? "playwright-core"
);
const server = await createServer({
	configFile: false,
	optimizeDeps: { noDiscovery: true },
	server: { host: "127.0.0.1", port: 0 },
});
let browser;
try {
	await server.listen();
	browser = await chromium.launch({ executablePath: process.argv[2] });
	const page = await browser.newPage();
	const { port } = server.httpServer.address();
	const origin = `http://127.0.0.1:${port}`;
	await page.route(origin + "/", (route) =>
		route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
	);
	await page.goto(origin);
	const failures = await page.evaluate(async () => {
		const { $rasterizeAuto, PathBuilder, PixelMode } = await import(
			"/src/index.ts"
		);
		const rectangle = [
			{ type: "M", x: 0, y: 0 },
			{ type: "L", x: 4, y: 0 },
			{ type: "L", x: 4, y: 4 },
			{ type: "L", x: 0, y: 4 },
			{ type: "Z" },
		];
		const rasterOptions = { pixelMode: PixelMode.RGBA };
		const calls = [
			["rasterizeAuto", PixelMode.RGBA, (path) =>
				PathBuilder.fromPath(path).rasterizeAuto(rasterOptions).toBitmap()],
			["toSdfAuto", PixelMode.Gray, (path) =>
				PathBuilder.fromPath(path).toSdfAuto().toBitmap()],
			["toMsdfAuto", PixelMode.LCD, (path) =>
				PathBuilder.fromPath(path).toMsdfAuto().toBitmap()],
			["$rasterizeAuto", PixelMode.RGBA, $rasterizeAuto(rasterOptions)],
		];
		const failures = [];
		for (const [name, mode, draw] of calls) {
			for (const commands of [[], [rectangle[0], { type: "Z" }], rectangle]) {
				const blank = commands !== rectangle;
				try {
					const bitmap = draw({ commands, bounds: null });
					const hasInk = bitmap.buffer.some((value) => value !== 0);
					if (
						bitmap.pixelMode !== mode ||
						(blank
							? bitmap.width !== 1 || bitmap.rows !== 1 || hasInk
							: bitmap.width <= 1 || bitmap.rows <= 1 || !hasInk)
					) {
						failures.push(`${name} with ${commands.length} commands returned an unexpected bitmap`);
					}
				} catch (error) {
					failures.push(`${name} with ${commands.length} commands: ${error.message}`);
				}
			}
		}
		return failures;
	});
	assert.deepEqual(failures, []);
	console.log("Four source module routes passed the two empty cases and the drawn control.");
} finally {
	await browser?.close();
	await server.close();
}
