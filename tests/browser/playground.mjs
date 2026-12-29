import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
// Run against the output of bun run docs:build with Playwright Core and Chromium.
const { chromium } = await import(
	process.env.PLAYWRIGHT_MODULE ?? "playwright-core"
);
const [root, executablePath, selectedCase] = process.argv.slice(2);
assert(
	root,
	"Pass the docs build output directory and optionally a Chromium executable",
);
const types = {
	".html": "text/html",
	".js": "text/javascript",
	".css": "text/css",
	".ttf": "font/ttf",
	".woff2": "font/woff2",
};
const server = createServer(async (req, res) => {
	const url = new URL(req.url, "http://localhost");
	const path = join(
		root,
		url.pathname,
		url.pathname.endsWith("/") ? "index.html" : "",
	);
	try {
		const value = await readFile(path);
		res.writeHead(200, {
			"Content-Type": types[extname(path)] ?? "application/octet-stream",
		});
		res.end(value);
	} catch {
		res.writeHead(404);
		res.end();
	}
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
async function checkFontPicker(page) {
	const loaded = page.locator(".font-loaded strong");
	const selection = page.locator(".font-picker select");

	let releaseFirst;
	const gate = new Promise((resolve) => {
		releaseFirst = resolve;
	});
	const recursive = "**/fonts/Recursive-Variable.ttf";
	await page.route(recursive, async (route) => {
		await gate;
		await route.continue();
	});
	try {
		const firstRequest = page.waitForRequest(recursive);
		await selection.selectOption("Recursive");
		await firstRequest;
		await selection.selectOption("Noto Sans Arabic");
		await loaded.getByText("Noto Sans Arabic").waitFor();
		const firstResponse = page.waitForResponse(recursive);
		releaseFirst();
		await (await firstResponse).finished();
		await page.evaluate(async () => {
			for (let i = 0; i < 30; i++) {
				await new Promise((resolve) => requestAnimationFrame(resolve));
			}
		});
		assert.equal(await selection.inputValue(), "Noto Sans Arabic");
		assert.equal(
			await loaded.textContent(),
			"Noto Sans Arabic",
			"an older font response overwrote the latest selection",
		);
	} finally {
		releaseFirst();
	}
}

async function checkReturnToDemo(page) {
	const picker = page.locator(".font-picker");
	const loaded = page.locator(".font-loaded strong");
	const selection = picker.locator("select");
	const buffer = await readFile(join(root, "fonts", "Inter-Variable.woff2"));
	await picker.locator("input[type=file]").setInputFiles({
		name: "uploaded.woff2",
		mimeType: "font/woff2",
		buffer,
	});
	await loaded.getByText("uploaded.woff2", { exact: true }).waitFor();
	await selection.press("i");
	await loaded.getByText("Inter Variable", { exact: true }).waitFor();
}

async function checkRepeatUpload(page) {
	const picker = page.locator(".font-picker");
	const loaded = page.locator(".font-loaded strong");
	const file = join(root, "fonts", "Inter-Variable.woff2");
	const input = picker.locator("input[type=file]");
	await input.setInputFiles(file);
	await loaded.getByText("Inter-Variable.woff2", { exact: true }).waitFor();
	await picker.locator("select").selectOption("Noto Sans Arabic");
	await loaded.getByText("Noto Sans Arabic", { exact: true }).waitFor();
	await input.setInputFiles(file);
	await loaded.getByText("Inter-Variable.woff2", { exact: true }).waitFor();
}

async function checkUploadFormats(page) {
	const input = page.locator(".font-picker input[type=file]");
	const types = await input.getAttribute("accept");
	assert(types);
	assert.deepEqual(types.split(",").sort(), [".otc", ".otf", ".ttc", ".ttf", ".woff2"]);
}

async function checkRetryDemo(page, errorBody = "Temporarily unavailable") {
	const picker = page.locator(".font-picker");
	const loaded = page.locator(".font-loaded strong");
	const selection = picker.locator("select");
	let requests = 0;
	await page.route("**/fonts/NotoSansArabic-Variable.ttf", async (route) => {
		requests++;
		if (requests === 1) {
			await route.fulfill({ status: 503, body: errorBody });
		} else {
			await route.continue();
		}
	});
	const failure = page.waitForResponse(
		(response) =>
			response.url().endsWith("/fonts/NotoSansArabic-Variable.ttf") &&
			response.status() === 503,
	);
	await selection.selectOption("Noto Sans Arabic");
	await failure;
	await picker.locator(".loading").waitFor({ state: "hidden" });
	assert.equal(await loaded.textContent(), "Inter Variable");
	await picker.locator(".error").waitFor();
	await selection.press("n");
	await loaded.getByText("Noto Sans Arabic", { exact: true }).waitFor();
	assert.equal(requests, 2);
	assert.equal(await picker.locator(".error").count(), 0);
}

async function checkRetryDemoWithFontBody(page) {
	const validFont = await readFile(join(root, "fonts", "NotoSansArabic-Variable.ttf"));
	await checkRetryDemo(page, validFont);
}

async function checkClearPendingDemo(page) {
	const picker = page.locator(".font-picker");
	const selection = picker.locator("select");
	const loaded = page.locator(".font-loaded strong");
	const pending = picker.locator(".loading");
	const demo = "**/fonts/NotoSansArabic-Variable.ttf";
	let release;
	const gate = new Promise((resolve) => {
		release = resolve;
	});
	await page.route(demo, async (route) => {
		await gate;
		await route.continue();
	});
	try {
		const request = page.waitForRequest(demo);
		await selection.selectOption("Noto Sans Arabic");
		await request;
		await pending.waitFor();
		await selection.selectOption("");
		assert.equal(await selection.inputValue(), "");
		const canceled = !(await pending.isVisible());
		const response = page.waitForResponse(demo);
		release();
		await (await response).finished();
		await pending.waitFor({ state: "hidden" });
		await page.evaluate(
			() =>
				new Promise((resolve) =>
					requestAnimationFrame(() => requestAnimationFrame(resolve)),
				),
		);
		assert.equal(await loaded.textContent(), "Inter Variable");
		assert.equal(canceled, true, "clearing the demo choice left a stale load pending");
		await selection.press("n");
		await loaded.getByText("Noto Sans Arabic", { exact: true }).waitFor();
	} finally {
		release();
	}
}

async function checkRetrySupersededDemo(page, startExternalLoad) {
	const picker = page.locator(".font-picker");
	const loaded = page.locator(".font-loaded strong");
	const selection = picker.locator("select");
	const demo = "**/fonts/NotoSansArabic-Variable.ttf";
	let requests = 0;
	let releaseFirst;
	const gate = new Promise((resolve) => { releaseFirst = resolve; });
	await page.route(demo, async (route) => {
		if (++requests === 1) await gate;
		await route.continue();
	});
	try {
		const firstRequest = page.waitForRequest(demo);
		await selection.selectOption("Noto Sans Arabic");
		await firstRequest;
		await startExternalLoad(picker);
		await picker.locator(".error").waitFor();
		const firstResponse = page.waitForResponse(demo);
		releaseFirst();
		await (await firstResponse).finished();
		assert.equal(await loaded.textContent(), "Inter Variable");
		assert.equal(await selection.inputValue(), "", "the canceled demo stayed selected");
		await selection.press("n");
		await loaded.getByText("Noto Sans Arabic", { exact: true }).waitFor();
		assert.equal(requests, 2);
		assert.equal(await picker.locator(".error").count(), 0);
	} finally {
		releaseFirst();
	}
}

async function checkRetrySupersededUpload(page) {
	await checkRetrySupersededDemo(page, (picker) =>
		picker.locator("input[type=file]").setInputFiles({
			name: "incomplete.ttf",
			mimeType: "font/ttf",
			buffer: Buffer.from("incomplete font"),
		}),
	);
}

async function checkRetrySupersededSystemFont(page) {
	await page.addInitScript(() => {
		window.queryLocalFonts = async () => [{
			family: "Incomplete",
			fullName: "Incomplete Font",
			postscriptName: "IncompleteFont",
			blob: async () => new Blob(["incomplete font"]),
		}];
	});
	await page.reload();
	const picker = page.locator(".font-picker");
	await picker.locator("select").selectOption("Inter Variable");
	await page.locator(".font-loaded strong").getByText("Inter Variable", { exact: true }).waitFor();
	await picker.getByRole("button", { name: "Access System Fonts" }).click();
	const incomplete = picker.getByText("Incomplete Font", { exact: true });
	await incomplete.waitFor();
	await checkRetrySupersededDemo(page, () => incomplete.click());
}

async function checkSystemFontKeyboard(page) {
	await page.addInitScript(() => {
		window.queryLocalFonts = async ({ postscriptNames } = {}) => {
			const font = {
				family: "Keyboard Test",
				fullName: "Keyboard Test Regular",
				postscriptName: "KeyboardTest-Regular",
				blob: async () => (await fetch("/fonts/Recursive-Variable.ttf")).blob(),
			};
			return !postscriptNames || postscriptNames.includes(font.postscriptName)
				? [font]
				: [];
		};
	});
	await page.reload();
	const picker = page.locator(".font-picker");
	const loaded = page.locator(".font-loaded strong");
	await picker.locator("select").selectOption("Inter Variable");
	await loaded.getByText("Inter Variable", { exact: true }).waitFor();
	await picker.getByRole("button", { name: "Access System Fonts" }).press("Enter");
	await picker.getByText("Keyboard Test Regular", { exact: true }).waitFor();
	await picker.getByPlaceholder("Filter fonts...").focus();
	await page.keyboard.press("Tab");
	assert.equal(
		await page.evaluate(() => document.activeElement?.textContent?.trim()),
		"Keyboard Test Regular",
		"system font option is skipped by the Tab key",
	);
	await page.keyboard.press("Space");
	await loaded.getByText("Keyboard Test Regular", { exact: true }).waitFor();
}

async function checkMarkdownResponse(page) {
	const file = "guide/getting-started.md";
	const expected = await readFile(join(root, file), "utf8");
	await page.addInitScript(() => {
		window.markdownTestWrites = [];
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: {
				async writeText(text) {
					window.markdownTestWrites.push(text);
				},
			},
		});
	});
	await page.goto("http://127.0.0.1:" + server.address().port + "/guide/getting-started.html");
	const controls = page.locator(".markdown-copy-buttons");
	const copy = controls.getByRole("button", { name: "Copy as Markdown" });
	const save = controls.getByRole("button", { name: "Download as Markdown" });
	await copy.click();
	await page.waitForFunction(() => window.markdownTestWrites.length === 1);
	assert.equal(await page.evaluate(() => window.markdownTestWrites[0]), expected);

	const [firstDownload] = await Promise.all([page.waitForEvent("download"), save.click()]);
	assert.equal(firstDownload.suggestedFilename(), "getting-started.md");
	assert.equal(await readFile(await firstDownload.path(), "utf8"), expected);

	let failedDownloads = 0;
	page.on("download", () => failedDownloads++);
	const request = "**/" + file;
	for (const reply of [
		{ status: 503, contentType: "text/plain", body: "Service temporarily unavailable" },
		{ status: 200, contentType: "text/html; charset=utf-8", body: "<title>Fallback page</title>" },
	]) {
		await page.route(request, (route) => route.fulfill(reply));
		for (const button of [copy, save]) {
			const response = page.waitForResponse((item) =>
				item.status() === reply.status && item.url().endsWith(file));
			await button.click();
			await (await response).finished();
			await page.evaluate(() => new Promise((resolve) => {
				requestAnimationFrame(() => requestAnimationFrame(resolve));
			}));
		}
		assert.deepEqual(
			{ writes: await page.evaluate(() => window.markdownTestWrites.length), failedDownloads },
			{ writes: 1, failedDownloads: 0 },
			"unsuccessful Markdown responses should stay out of the clipboard and downloads",
		);
		await controls.getByRole("status").getByText("Markdown is unavailable. Try again.").waitFor();
		await page.unroute(request);
	}

	await copy.click();
	await page.waitForFunction(() => window.markdownTestWrites.length === 2);
	assert.equal(await page.evaluate(() => window.markdownTestWrites[1]), expected);
	const [retryDownload] = await Promise.all([page.waitForEvent("download"), save.click()]);
	assert.equal(retryDownload.suggestedFilename(), "getting-started.md");
	assert.equal(await readFile(await retryDownload.path(), "utf8"), expected);
}

async function checkMarkdownIndexAlias(page) {
	await page.addInitScript(() => {
		window.copiedMarkdown = [];
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: async (text) => window.copiedMarkdown.push(text),
			},
		});
	});
	await page.goto(
		"http://127.0.0.1:" + server.address().port + "/playground/index.html#load-a-font",
	);
	const toolbar = page.locator(".markdown-copy-buttons");
	const status = toolbar.getByRole("status");
	const expected = await readFile(join(root, "playground.md"), "utf8");
	await toolbar.getByRole("button", { name: "Copy as Markdown" }).click();
	await status.getByText(/Markdown copied|Markdown is unavailable|Could not copy/).waitFor();
	assert.equal(await status.textContent(), "Markdown copied.");
	assert.deepEqual(await page.evaluate(() => window.copiedMarkdown), [expected]);

	const downloading = page.waitForEvent("download");
	await toolbar.getByRole("button", { name: "Download as Markdown" }).click();
	const download = await downloading;
	assert.equal(download.suggestedFilename(), "playground.md");
	assert.equal(await readFile(await download.path(), "utf8"), expected);
}

async function checkMarkdownNavigation(page, oldAction) {
	const first = "guide/getting-started.md";
	const second = "guide/unicode.md";
	const [prior, expected] = await Promise.all(
		[first, second].map((file) => readFile(join(root, file), "utf8")),
	);
	await page.addInitScript(() => {
		window.markdownTestWrites = [];
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: {
				async writeText(text) {
					window.markdownTestWrites.push(text);
				},
			},
		});
	});
	await page.goto("http://127.0.0.1:" + server.address().port + "/guide/getting-started.html");
	await page.evaluate(() => { window.markdownTestNavigating = true; });
	let downloads = 0;
	page.on("download", () => downloads++);
	let release;
	const gate = new Promise((resolve) => { release = resolve; });
	const target = "**/" + first;
	await page.route(target, async (route) => {
		await gate;
		if (!route.request().failure()) {
			await route.fulfill({ body: prior, contentType: "text/markdown" });
		}
	});
	try {
		const pending = page.waitForRequest(target);
		await page.getByRole("button", { name: oldAction + " as Markdown" }).click();
		const request = await pending;
		await page.locator(".VPSidebar a[href='/guide/unicode.html']").first().click();
		await page.waitForURL("**/guide/unicode.html");
		assert.ok(await page.evaluate(() => window.markdownTestNavigating));
		await page.getByRole("button", { name: "Copy as Markdown" }).click();
		await page.waitForFunction(() => window.markdownTestWrites.length >= 1);
		release();
		const response = await request.response();
		if (response) await response.finished();
		await page.evaluate(() => new Promise((resolve) => {
			requestAnimationFrame(() => requestAnimationFrame(resolve));
		}));
		const writes = await page.evaluate(() => window.markdownTestWrites);
		assert.equal(writes.length, 1, "a copy from the previous page reached the clipboard");
		assert.equal(writes[0], expected);
		assert.equal(downloads, 0, "a download from the previous page started");
		assert.ok(request.failure(), "the request from the previous page was not cancelled");
	} finally {
		release();
	}
}

async function checkMsdfChannels(page) {
	const msdf = page.locator(".msdf-preview");
	await msdf.locator('input[type=range][min="1"][max="10"]').fill("1");
	await msdf.getByRole("button", { name: "Channels", exact: true }).click();

	async function checkPixels() {
		await page.waitForFunction(() => {
			const canvases = [...document.querySelectorAll(".msdf-preview canvas")];
			if (canvases.length !== 4) return false;
			const [main, ...channels] = canvases;
			return channels.every(
				(channel) =>
					channel.width === main.width &&
					channel.height === main.height &&
					channel.getContext("2d").getImageData(0, 0, 1, 1).data[3] === 255,
			);
		});

		const differences = await msdf.evaluate((element) => {
			const [main, ...channels] = element.querySelectorAll("canvas");
			const { width, height } = main;
			const rgb = main.getContext("2d").getImageData(0, 0, width, height).data;
			let mismatches = 0;
			for (const [index, channel] of channels.entries()) {
				const gray = channel.getContext("2d").getImageData(0, 0, width, height).data;
				for (let i = 0; i < gray.length; i += 4) {
					const value = rgb[i + index];
					if (
						gray[i] !== value ||
						gray[i + 1] !== value ||
						gray[i + 2] !== value ||
						gray[i + 3] !== 255
					) {
						mismatches++;
					}
				}
			}
			return mismatches;
		});
		assert.equal(differences, 0);
	}

	await checkPixels();
	const character = msdf.locator("input[type=text]");
	await character.fill("\u0378");
	await msdf.locator(".error").waitFor();
	await character.fill("A");
	await checkPixels();
}

async function syntheticPreviews(page) {
	const panel = page.locator(".synthetic-effects");
	const original = panel.locator(".preview-box").filter({ hasText: "Original" });
	const transformed = panel.locator(".preview-box").filter({ hasText: "Transformed" });
	await original.locator("svg path").first().waitFor();
	await panel.locator("input[type=text]").fill("II");
	await page.waitForFunction(
		() => document.querySelectorAll(".synthetic-effects .preview-box:first-child svg path").length === 2,
	);
	return { panel, original, transformed };
}

async function checkSyntheticLayout(page) {
	const { panel, original, transformed } = await syntheticPreviews(page);
	const before = await original.locator("svg g").innerHTML();
	await panel.getByRole("checkbox", { name: "Condense/Expand" }).check();
	await panel.locator('input[type=range][min="0.5"]').fill("0.5");
	await page.waitForFunction(
		(initial) => document.querySelector(".synthetic-effects .preview-box:last-child svg g")?.innerHTML !== initial,
		before,
	);
	assert.equal(await original.locator("svg g").innerHTML(), before);
	assert.notEqual(await transformed.locator("svg g").innerHTML(), before);
}

async function checkSyntheticFrame(page) {
	const { panel, transformed } = await syntheticPreviews(page);
	const svg = transformed.locator("svg");
	const before = await svg.locator("path").first().getAttribute("d");
	await panel.getByRole("checkbox", { name: "Oblique", exact: false }).check();
	await panel.locator('input[type=range][min="-0.5"]').fill("0.5");
	await page.waitForFunction(
		(initial) => document.querySelector(".synthetic-effects .preview-box:last-child svg path")?.getAttribute("d") !== initial,
		before,
	);
	const { ink, frame } = await svg.evaluate((element) => {
		const bounds = (box) => [box.x, box.y, box.x + box.width, box.y + box.height];
		return {
			ink: bounds(element.querySelector("g").getBBox()),
			frame: bounds(element.viewBox.baseVal),
		};
	});
	assert(
		ink[0] >= frame[0] && ink[1] >= frame[1] &&
			ink[2] <= frame[2] && ink[3] <= frame[3],
		`Transformed bounds ${ink} extend beyond the SVG frame ${frame}`,
	);
}

async function checkClearSyntheticText(page) {
	const { panel, original, transformed } = await syntheticPreviews(page);
	const input = panel.locator("input[type=text]");
	await input.fill("\u0378");
	await panel.getByText("No glyphs found for the given text", { exact: true }).waitFor();
	await input.clear();
	assert.equal(await panel.locator(".error").count(), 0);
	assert.equal(await original.locator("svg").count(), 0);
	assert.equal(await transformed.locator("svg").count(), 0);
	await input.fill("A");
	await original.locator("svg path").waitFor();
	await transformed.locator("svg path").waitFor();
}

async function checkInspectorFrame(page) {
	const panel = page.locator(".glyph-inspector");
	const svg = panel.locator(".svg-preview svg");
	for (const [character, glyphId] of [["A", "2"], [" ", "1777"]]) {
		await panel.locator("input[type=text]").fill(character);
		await panel.locator(".metric").first().locator(".value")
			.getByText(glyphId, { exact: true }).waitFor();
		const result = await svg.evaluate((element) => {
			const box = element.viewBox.baseVal;
			return {
				frame: [box.x, box.y, box.x + box.width, box.y + box.height],
				lines: [...element.querySelectorAll("line")].map((line) => [
					line.x1.baseVal.value, line.y1.baseVal.value,
					line.x2.baseVal.value, line.y2.baseVal.value,
				]),
			};
		});
		const [left, bottom, right, top] = result.frame;
		assert.equal(result.lines.length, 4);
		for (const [x1, y1, x2, y2] of result.lines) {
			assert(
				x1 >= left && x2 <= right && y1 >= bottom && y2 <= top,
				`Metric guide ${[x1, y1, x2, y2]} is outside glyph ${glyphId}'s SVG frame`,
			);
		}
	}
}

async function checkInspectorGlyphId(page) {
	const panel = page.locator(".glyph-inspector");
	await panel.getByRole("button", { name: "Glyph ID", exact: true }).click();
	const input = panel.locator("input[type=number]");
	const result = panel.locator(".metric").first().locator(".value");
	const glyphCount = (await page.locator(".font-loaded .font-info").innerText())
		.match(/(\d+) glyphs/);
	assert.ok(glyphCount);
	const lastId = String(Number(glyphCount[1]) - 1);
	const cases = ["2", "1e2", "100", "2.5", "", "0", "-1", lastId, glyphCount[1]];
	const actual = [];
	for (const value of cases) {
		await input.fill(value);
		await page.evaluate(() =>
			new Promise((resolve) => {
				requestAnimationFrame(() => requestAnimationFrame(resolve));
			}),
		);
		actual.push((await result.allTextContents())[0] ?? null);
	}
	assert.deepEqual(actual, ["2", "100", "100", null, null, "0", null, lastId, null]);
}

async function checkRasterSupersamplingBearings(page) {
	const panel = page.locator(".raster-preview");
	const x = panel.locator(".info-item").filter({ hasText: "Bearing X" }).locator(".value");
	const y = panel.locator(".info-item").filter({ hasText: "Bearing Y" }).locator(".value");
	const canvas = panel.locator("canvas");
	await panel.locator("input[type=text]").fill("j");
	await panel.getByText("TrueType Hinting", { exact: true }).click();
	await panel.getByRole("button", { name: "Smooth", exact: true }).click();
	await panel.getByText(/Rasterized at 128px/).waitFor();
	assert.deepEqual(await Promise.all([x.textContent(), y.textContent()]), ["-1", "25"]);
	const initial = await canvas.evaluate((element) => [element.width, element.height]);
	await panel.getByText("2x Supersampling", { exact: true }).click();
	await panel.getByText(/Rasterized at 256px/).waitFor();
	assert.deepEqual(await Promise.all([x.textContent(), y.textContent()]), ["-1", "25"]);
	assert.deepEqual(await canvas.evaluate((element) => [element.width, element.height]), [initial[0], initial[1] - 1]);
}

async function checkRasterPixelDensity(page) {
	const panel = page.locator(".raster-preview");
	const canvas = panel.locator("canvas");
	await panel.getByRole("button", { name: "Smooth", exact: true }).click();
	await panel.getByText(/Rasterized at 128px/).waitFor();

	const session = await page.context().newCDPSession(page);
	try {
		const viewport = page.viewportSize();
		assert(viewport);
		for (const [index, density] of [2, 1.5, 1].entries()) {
			await session.send("Emulation.setDeviceMetricsOverride", {
				...viewport,
				// A viewport resize refreshes Chromium's emulated resolution query.
				width: viewport.width - index - 1,
				deviceScaleFactor: density,
				mobile: false,
			});
			await page.waitForFunction(
				(density) => window.devicePixelRatio === density,
				density,
			);
			await page.evaluate(() => new Promise((resolve) => {
				requestAnimationFrame(() => requestAnimationFrame(resolve));
			}));
			const ratios = await canvas.evaluate((element) => [
				element.width / Number.parseFloat(element.style.width),
				element.height / Number.parseFloat(element.style.height),
			]);
			for (const ratio of ratios) {
				assert.ok(
					Math.abs(ratio - density) < 0.0001,
					`raster backing density is ${ratio}, expected ${density}`,
				);
			}
			await panel.getByText(new RegExp(`Rasterized at ${128 * density}px`)).waitFor();
		}
	} finally {
		await session.detach();
	}
}

async function checkVariableAxisPrecision(page) {
	await page.locator(".font-picker select").selectOption("Recursive");
	await page.locator(".font-loaded strong").getByText("Recursive", { exact: true }).waitFor();
	const panel = page.locator(".variable-font-playground");
	const axis = panel.locator(".axis-control").filter({
		has: page.locator(".axis-tag").getByText("CASL", { exact: true }),
	});
	const slider = axis.locator("input[type=range]");
	const displayed = axis.locator(".axis-value");
	assert.equal(await slider.inputValue(), "0");
	assert.equal(await displayed.textContent(), "0");
	await slider.press("ArrowRight");
	await page.waitForFunction(() =>
		document.querySelector(".variable-font-playground .code-block")?.textContent?.includes('"CASL": 0.01'),
	);
	assert.equal(await slider.inputValue(), "0.01");
	assert.equal(await displayed.textContent(), "0.01");
	await axis.getByRole("button", { name: "↺" }).click();
	assert.equal(await slider.inputValue(), "0");
	assert.equal(await displayed.textContent(), "0");
}

async function checkVariableAxisDefault(page) {
	const panel = page.locator(".variable-font-playground");
	const axis = panel.locator(".axis-control").filter({
		has: page.locator(".axis-tag").getByText("wght", { exact: true }),
	});
	const slider = axis.locator("input[type=range]");
	const displayed = axis.locator(".axis-value");
	assert.equal(await displayed.textContent(), "400");
	assert.equal(await slider.inputValue(), "400");
	await slider.press("ArrowRight");
	assert.equal(await slider.inputValue(), "408");
	assert.equal(await displayed.textContent(), "408");
	await panel.getByRole("button", { name: "Reset All" }).click();
	assert.equal(await slider.inputValue(), "400");
	assert.equal(await displayed.textContent(), "400");
}

async function checkUnmappedGlyphPreviews(page) {
	const visibleOnError = [];
	for (const selector of [
		".raster-preview", ".sdf-preview", ".msdf-preview", ".effects-preview",
		".transform-preview", ".stroke-preview",
	]) {
		const panel = page.locator(selector);
		const input = panel.locator("input[type=text]").first();
		const canvas = panel.locator(".canvas-container canvas");
		await page.waitForFunction((component) => {
			const image = document.querySelector(component + " .canvas-container canvas");
			if (!image || !image.width || !image.height) return false;
			const pixels = image.getContext("2d").getImageData(0, 0, image.width, image.height).data;
			return pixels.some((value, index) => value !== pixels[index % 4]);
		}, selector);
		const oldFrame = await canvas.evaluate((element) => element.toDataURL());
		await input.fill("͸");
		await panel.getByText("Character not found in font", { exact: true }).waitFor();
		if (await canvas.isVisible()) {
			const stale = await canvas.evaluate((element, previous) => element.toDataURL() === previous, oldFrame);
			visibleOnError.push({ selector, stale });
		}
		await input.fill("B");
		await canvas.waitFor({ state: "visible" });
		await page.waitForFunction(([component, previous]) =>
			document.querySelector(component + " .canvas-container canvas")?.toDataURL() !== previous,
		[selector, oldFrame]);
		assert.equal(await panel.locator(".error").count(), 0);
	}
	assert.deepEqual(visibleOnError, []);
}

async function checkClearGlyphPreviews(page) {
	const wrongStates = [];
	for (const [selector, mode] of [
		[".raster-preview"], [".sdf-preview"], [".msdf-preview", "Channels"],
		[".effects-preview"], [".transform-preview", "Vector"],
		[".transform-preview", "Raster"], [".stroke-preview"],
	]) {
		const panel = page.locator(selector);
		const input = panel.locator("input[type=text]").first();
		const canvas = panel.locator(".canvas-container canvas");
		if (mode) await panel.getByRole("button", { name: mode, exact: true }).click();
		await input.fill("A");
		await canvas.waitFor();
		for (const value of ["A", "\u0378"]) {
			await input.fill(value);
			if (value !== "A") {
				await panel.getByText("Character not found in font", { exact: true }).waitFor();
			}
			await input.clear();
			await page.evaluate(() => new Promise((resolve) =>
				requestAnimationFrame(() => requestAnimationFrame(resolve)),
			));
			const visible = await canvas.isVisible();
			const error = await panel.locator(".error").count();
			if (visible || error) wrongStates.push({ selector, mode, value, visible, error });
		}
		await input.fill("B");
		await canvas.waitFor();
		await page.waitForFunction((component) => {
			const image = document.querySelector(component + " .canvas-container canvas");
			const pixels = image.getContext("2d").getImageData(0, 0, image.width, image.height).data;
			return pixels.some((value, index) => value !== pixels[index % 4]);
		}, selector);
		assert.equal(await panel.locator(".error").count(), 0);
	}
	const inspector = page.locator(".glyph-inspector");
	const metric = inspector.locator(".metric").first().locator(".value");
	await metric.getByText("2", { exact: true }).waitFor();
	await inspector.locator("input[type=text]").clear();
	await page.evaluate(() => new Promise((resolve) =>
		requestAnimationFrame(() => requestAnimationFrame(resolve)),
	));
	const inspectedGlyph = (await metric.allTextContents())[0];
	if (inspectedGlyph !== undefined) wrongStates.push({ inspectedGlyph });
	await inspector.getByRole("button", { name: "Glyph ID", exact: true }).click();
	await inspector.locator("input[type=number]").fill("0");
	await metric.getByText("0", { exact: true }).waitFor();
	await inspector.getByRole("button", { name: "Character", exact: true }).click();
	await inspector.locator("input[type=text]").fill("A");
	await metric.getByText("2", { exact: true }).waitFor();
	assert.deepEqual(wrongStates, []);
}

async function checkTransformTranslation(page, mode) {
	const panel = page.locator(".transform-preview");
	const canvas = panel.locator(".canvas-container canvas");
	await panel.getByRole("button", { name: mode, exact: true }).click();
	await panel.getByText(mode === "Raster" ? "Raster (Bitmap)" : "Vector (Canvas Path)").waitFor();
	async function measure() {
		await page.evaluate(() => new Promise((resolve) =>
			requestAnimationFrame(() => requestAnimationFrame(resolve)),
		));
		return canvas.evaluate((element) => {
			const { width, height } = element;
			const { data } = element.getContext("2d").getImageData(0, 0, width, height);
			let ink = 0;
			let left = width;
			let top = height;
			for (let y = 0; y < height; y++) {
				for (let x = 0; x < width; x++) {
					const index = 4 * (y * width + x);
					if (data[index + 3] === 0 || data[index] >= 250) continue;
					ink++;
					left = Math.min(left, x);
					top = Math.min(top, y);
				}
			}
			return { width, height, left, top, ink };
		});
	}
	const base = await measure();
	assert(base.ink > 0);
	for (const axis of ["X", "Y"]) {
		const slider = panel.locator(".input-row")
			.filter({ hasText: "Translate " + axis + ":" }).locator("input");
		for (const [key, amount] of [["End", 50], ["Home", -50]]) {
			await slider.press(key);
			const [x, y] = axis === "X" ? [amount, 0] : [0, amount];
			await panel.getByText("Translate (" + x + ", " + y + ")").waitFor();
			assert.deepEqual(await measure(), {
				width: base.width + 2 * Math.abs(x),
				height: base.height + 2 * Math.abs(y),
				left: base.left + 2 * Math.max(0, x),
				top: base.top + 2 * Math.max(0, y),
				ink: base.ink,
			}, mode + " translation by (" + x + ", " + y + ")");
		}
		await panel.getByRole("button", { name: "Reset All" }).click();
		await panel.getByText("Translate (0, 0)").waitFor();
		assert.deepEqual(await measure(), base);
	}
}

async function checkPerspectiveShear(page) {
	const panel = page.locator(".transform-preview");
	const canvas = panel.locator(".canvas-container canvas");
	async function setRange(label, value) {
		const control = panel.locator(".input-row").filter({ hasText: label }).locator("input");
		await control.evaluate((element, next) => {
			element.value = next;
			element.dispatchEvent(new Event("input", { bubbles: true }));
		}, value);
	}
	async function dimensions() {
		await page.evaluate(() => new Promise((resolve) =>
			requestAnimationFrame(() => requestAnimationFrame(resolve)),
		));
		return canvas.evaluate((element) => [element.width, element.height]);
	}
	await setRange("Rotation:", "45");
	await setRange("Scale X:", "2");
	await setRange("Scale Y:", "0.55");
	await setRange("Shear (Italic):", "0.5");
	const actual = {};
	for (const mode of ["Vector", "Raster"]) {
		await panel.getByRole("button", { name: mode, exact: true }).click();
		await setRange("Perspective X:", "0");
		await setRange("Perspective Y:", "0");
		const affine = await dimensions();
		await setRange("Perspective X:", "1");
		await setRange("Perspective Y:", "1");
		const projected = await dimensions();
		actual[mode] = { affine, projected };
	}
	// Inter A has transformed bounds of 66 by 44 before projection and 57 by
	// 38 with this perspective. Each mode adds its padding and applies 2x zoom.
	assert.deepEqual(actual, {
		Vector: { affine: [212, 168], projected: [194, 156] },
		Raster: { affine: [172, 128], projected: [154, 116] },
	});
}

async function checkArabicVariablePreview(page) {
	const errors = [];
	page.on("console", (message) => {
		if (message.type() === "error" && message.text().includes("Error updating face")) {
			errors.push(message.text().split("\n")[0]);
		}
	});
	const panel = page.locator(".variable-font-playground");
	await panel.locator(".svg-preview svg").waitFor();
	await page.locator(".font-picker select").selectOption("Noto Sans Arabic");
	await page.locator(".font-loaded strong").getByText("Noto Sans Arabic", { exact: true }).waitFor();
	await panel.locator("input[type=text]").fill("الفرق");

	async function expectFrame(viewBox) {
		await page.evaluate(() => new Promise((resolve) =>
			requestAnimationFrame(() => requestAnimationFrame(resolve)),
		));
		assert.deepEqual(errors, []);
		await page.waitForFunction((expected) =>
			document.querySelector(".variable-font-playground .svg-preview svg")?.getAttribute("viewBox") === expected,
		viewBox);
	}

	await expectFrame("35 -343 970 460");
	const weight = panel.locator(".axis-control").filter({
		has: page.locator(".axis-tag").getByText("wght", { exact: true }),
	}).locator("input[type=range]");
	await weight.evaluate((element) => {
		element.value = "500";
		element.dispatchEvent(new Event("input", { bubbles: true }));
	});
	await expectFrame("33 -345 1010 460");
}

async function setEffectRadius(panel, axis, value) {
	const control = panel.locator(".input-row")
		.filter({ hasText: "Blur Radius " + axis + ":" }).locator("input");
	await control.evaluate((element, next) => {
		element.value = String(next);
		element.dispatchEvent(new Event("input", { bubbles: true }));
	}, value);
}

async function checkStandaloneSyntheticEffects(page) {
	await page.goto(new URL("/synthetic-effects.html", page.url()).href);
	const picker = page.locator(".font-picker");
	const panel = page.locator(".synthetic-effects");
	const selection = picker.locator("select");
	const empty = panel.locator(".no-font");
	const original = panel.locator(".preview-box").first().locator("svg path").first();
	const transformed = panel.locator(".preview-box").last().locator("svg path").first();

	await empty.waitFor();
	const response = page.waitForResponse("**/fonts/Inter-Variable.ttf");
	await selection.selectOption("Inter Variable");
	assert.equal((await response).ok(), true);
	await picker.locator(".loading").waitFor({ state: "hidden" });
	assert.equal(await empty.isVisible(), false, "the standalone demo did not receive the loaded font");

	await original.waitFor();
	const initial = await original.getAttribute("d");
	assert.ok(initial);
	assert.equal(await transformed.getAttribute("d"), initial);
	await panel.getByRole("checkbox", { name: "Oblique (Slant)" }).check();
	await page.waitForFunction((before) => {
		const result = document.querySelector(".synthetic-effects .preview-box:last-child svg path");
		return result?.getAttribute("d") && result.getAttribute("d") !== before;
	}, initial);
	assert.equal(await original.getAttribute("d"), initial);
	assert.equal(await panel.locator(".error").count(), 0);
}

async function checkEffectBearings(page) {
	const panel = page.locator(".effects-preview");
	const info = panel.locator(".info-grid");
	async function measure(size) {
		await info.getByText(size, { exact: true }).waitFor();
		const values = await info.locator(".value").allTextContents();
		return values.slice(1).map(Number);
	}
	assert.deepEqual(await measure("43 x 47 px"), [-5, 41]);
	const actual = [];
	for (const mode of ["Cascade", "Adaptive"]) {
		await panel.getByRole("button", { name: mode, exact: true }).click();
		const asymmetric = panel.getByRole("checkbox", { name: "Asymmetric (separate X/Y radii)" });
		await asymmetric.setChecked(false);
		actual.push(await measure("76 x 80 px"));
		await asymmetric.setChecked(true);
		await setEffectRadius(panel, "Y", 8);
		actual.push(await measure("76 x 112 px"));
	}
	assert.deepEqual(actual, [[-21, 57], [-21, 73], [-21, 57], [-21, 73]]);
}

async function checkEffectSummary(page) {
	const panel = page.locator(".effects-preview");
	const info = panel.locator(".effect-info");
	const actual = [];
	const algorithms = [];
	for (const mode of ["Cascade", "Adaptive"]) {
		await panel.getByRole("button", { name: "Blur", exact: true }).click();
		await panel.getByRole("button", { name: mode, exact: true }).click();
		await panel.getByRole("checkbox", { name: "Asymmetric (separate X/Y radii)" }).check();
		await setEffectRadius(panel, "Y", 8);
		actual.push((await info.textContent()).trim().replace(/\s+/g, " "));
		await panel.getByRole("button", { name: "Both", exact: true }).click();
		algorithms.push((await panel.locator(".blur-info").textContent()).trim());
		actual.push((await info.textContent()).trim().replace(/\s+/g, " "));
	}
	assert.deepEqual({ actual, algorithms }, {
		actual: [
			"Blur: Cascade blur with radius 4 × 8.",
			"Combined: Linear gradient with Cascade blur (radius 4 × 8).",
			"Blur: Adaptive blur with radius 4 × 8.",
			"Combined: Linear gradient with Adaptive blur (radius 4 × 8).",
		],
		algorithms: ["Gradient bitmaps use Gaussian blur.", "Gradient bitmaps use Gaussian blur."],
	});
}

async function checkStrokeColors(page) {
	const panel = page.locator(".stroke-preview");
	const stroke = panel.locator(".input-row").filter({ hasText: "Stroke Color" }).locator("input[type=text]");
	const fill = panel.locator(".input-row").filter({ hasText: "Fill Color" }).locator("input[type=text]");
	const strokeSwitch = panel.getByRole("checkbox", { name: "Show Stroke" });
	const fillSwitch = panel.getByRole("checkbox", { name: "Show Fill" });
	const canvas = panel.locator(".canvas-container canvas");
	async function render(strokeColor, fillColor) {
		await stroke.fill(strokeColor);
		await fill.fill(fillColor);
		await page.evaluate(() => new Promise((resolve) =>
			requestAnimationFrame(() => requestAnimationFrame(resolve)),
		));
		return canvas.evaluate((element) => {
			const { width, height } = element;
			return [...element.getContext("2d").getImageData(0, 0, width, height).data];
		});
	}
	const differences = [];
	for (const [showStroke, showFill] of [[true, false], [false, true], [true, true]]) {
		await strokeSwitch.setChecked(showStroke);
		await fillSwitch.setChecked(showFill);
		const long = await render("#0000ff", "#00ff00");
		const short = await render("#00f", "#0f0");
		assert(long.some((component) => component !== 255));
		assert.equal(short.length, long.length);
		differences.push(short.filter((value, index) => value !== long[index]).length);
	}
	assert.deepEqual(differences, [0, 0, 0]);
}

async function checkGradientColors(page) {
	const effects = page.locator(".effects-preview");
	const start = effects.getByPlaceholder("#3b82f6");
	const end = effects.getByPlaceholder("#8b5cf6");
	const canvas = effects.locator(".canvas-container canvas");

	async function render(first, last) {
		await start.fill(first);
		await end.fill(last);
		await page.evaluate(async () => {
			for (let i = 0; i < 4; i++) {
				await new Promise((resolve) => requestAnimationFrame(resolve));
			}
		});
		assert.equal(await effects.locator(".error").count(), 0);
		return canvas.evaluate((element) => {
			const { width, height } = element;
			return Array.from(element.getContext("2d").getImageData(0, 0, width, height).data);
		});
	}

	for (const mode of ["Gradient", "Both"]) {
		await effects.getByRole("button", { name: mode, exact: true }).click();
		const long = await render("#ff0000", "#0000ff");
		const short = await render("#f00", "#00f");
		assert(long.length > 0);
		assert.equal(short.length, long.length);
		const differences = short.filter((value, index) => value !== long[index]).length;
		assert.equal(differences, 0, `${mode} rendered different pixels for equivalent hex colors`);
	}
}

const cases = new Map([
	["font-picker", checkFontPicker],
	["return-to-demo", checkReturnToDemo],
	["repeat-upload", checkRepeatUpload],
	["upload-formats", checkUploadFormats],
	["retry-demo", checkRetryDemo],
	["retry-demo-with-font-body", checkRetryDemoWithFontBody],
	["clear-pending-demo", checkClearPendingDemo],
	["retry-superseded-upload", checkRetrySupersededUpload],
	["retry-superseded-system-font", checkRetrySupersededSystemFont],
	["system-font-keyboard", checkSystemFontKeyboard],
	["markdown-response", checkMarkdownResponse],
	["markdown-index-alias", checkMarkdownIndexAlias],
	["markdown-navigation-copy", (page) => checkMarkdownNavigation(page, "Copy")],
	["markdown-navigation-download", (page) => checkMarkdownNavigation(page, "Download")],
	["msdf-channels", checkMsdfChannels],
	["synthetic-layout", checkSyntheticLayout],
	["synthetic-frame", checkSyntheticFrame],
	["clear-synthetic-text", checkClearSyntheticText],
	["glyph-inspector", checkInspectorFrame],
	["glyph-inspector-glyph-id", checkInspectorGlyphId],
	["raster-supersampling-bearings", checkRasterSupersamplingBearings],
	["raster-pixel-density", checkRasterPixelDensity],
	["gradient-colors", checkGradientColors],
	["variable-axis-precision", checkVariableAxisPrecision],
	["variable-axis-default", checkVariableAxisDefault],
	["unmapped-glyph-previews", checkUnmappedGlyphPreviews],
	["clear-glyph-previews", checkClearGlyphPreviews],
	["raster-translation", (page) => checkTransformTranslation(page, "Raster")],
	["vector-translation", (page) => checkTransformTranslation(page, "Vector")],
	["perspective-shear", checkPerspectiveShear],
	["arabic-variable-preview", checkArabicVariablePreview],
	["standalone-synthetic-effects", checkStandaloneSyntheticEffects],
	["effect-bearings", checkEffectBearings],
	["effect-summary", checkEffectSummary],
	["stroke-colors", checkStrokeColors],
]);
let browser;
try {
	const checks = selectedCase ? [[selectedCase, cases.get(selectedCase)]] : cases;
	browser = await chromium.launch({ executablePath });
	for (const [name, check] of checks) {
		assert(check, "Unknown playground test: " + name);
		const page = await browser.newPage();
		page.setDefaultTimeout(15000);
		const errors = [];
		page.on("pageerror", (error) => errors.push(error.message));
		try {
			await page.goto("http://127.0.0.1:" + server.address().port + "/playground/");
			await page.locator(".font-picker select").selectOption("Inter Variable");
			await page.waitForFunction(
				() => document.querySelector(".font-loaded strong")?.textContent === "Inter Variable",
			);
			await check(page);
			assert.deepEqual(errors, []);
			console.log("Passed " + name);
		} finally {
			await page.close();
		}
	}
} finally {
	if (browser) await browser.close();
	server.closeAllConnections();
	server.close();
}
