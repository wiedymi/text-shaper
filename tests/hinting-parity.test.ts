import {
	Dirent,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { test, expect } from "bun:test";
import { Font } from "../src/font/font.ts";
import { rasterizeGlyph } from "../src/raster/rasterize.ts";
import { PixelMode } from "../src/raster/types.ts";
import { prepareFtDump } from "./helpers/freetype.ts";

const DEFAULT_FONT_DIRS = [
	"reference/rustybuzz/benches/fonts",
	"tests/fixtures",
	"tests/fonts",
];

const SYSTEM_FONT_DIRS = [
	"/System/Library/Fonts",
	"/System/Library/Fonts/Supplemental",
	"/Library/Fonts",
	"/Library/Fonts/Supplemental",
	"/Users/uyakauleu/Library/Fonts",
];
const ARIAL_PATH = "/System/Library/Fonts/Supplemental/Arial.ttf";

const fontExts = new Set([".ttf", ".otf", ".ttc", ".woff2"]);

function shouldSkipFtDumpFont(fontPath: string): boolean {
	return fontPath.toLowerCase().endsWith(".woff2");
}

function collectFonts(dirs: string[]): string[] {
	const fonts: string[] = [];
	function walk(dir: string): void {
		let entries: Dirent<string>[];
		try {
			entries = readdirSync(dir, { withFileTypes: true, encoding: "utf8" });
		} catch {
			return;
		}
		for (const entry of entries) {
			const fullPath = join(dir, entry.name);
			if (entry.isDirectory()) {
				walk(fullPath);
				continue;
			}
			if (!entry.isFile()) continue;
			const name = entry.name.toLowerCase();
			const ext = name.slice(name.lastIndexOf("."));
			if (!fontExts.has(ext)) continue;
			fonts.push(fullPath);
		}
	}

	for (const dir of dirs) {
		if (!existsSync(dir)) continue;
		walk(dir);
	}
	return fonts.sort();
}

function getFontList(): string[] {
	const envDirs = process.env.HINTING_PARITY_FONT_DIRS;
	if (envDirs) {
		return collectFonts(
			envDirs
				.split(",")
				.map((dir) => dir.trim())
				.filter(Boolean),
		);
	}

	let dirs = [...DEFAULT_FONT_DIRS];
	if (process.env.HINTING_PARITY_INCLUDE_SYSTEM === "1") {
		dirs = dirs.concat(SYSTEM_FONT_DIRS);
	}

	const fonts = collectFonts(dirs);
	const maxFonts = Number.parseInt(
		process.env.HINTING_PARITY_MAX_FONTS ?? "",
		10,
	);
	if (Number.isFinite(maxFonts) && maxFonts > 0) {
		return fonts.slice(0, maxFonts);
	}
	return fonts;
}

const ftdump = prepareFtDump();
const testFn = ftdump ? test : test.skip;
testFn("ftdump compiles with C99 and FreeType", () => {
	expect(ftdump?.path).toBeTruthy();
});
test.skipIf(!ftdump || ftdump.prebuilt)(
	"native parity honors a supplied helper relative to the working directory",
	() => {
		const directory = mkdtempSync(join(tmpdir(), "text-shaper-prebuilt-test-"));
		try {
			symlinkSync(resolve("tests"), join(directory, "tests"), "dir");
			const supplied = join(directory, "supplied-ftdump");
			if (process.platform === "win32") {
				symlinkSync(resolve(ftdump!.path), supplied);
			} else {
				const target = join(directory, "target");
				mkdirSync(target);
				const wrapper = join(target, "wrapper");
				writeFileSync(
					wrapper,
					'#!/bin/sh\nexec "$(dirname "$0")/actual" "$@"\n',
					{ mode: 0o755 },
				);
				symlinkSync(resolve(ftdump!.path), join(directory, "actual"));
				symlinkSync(wrapper, supplied);
			}
			const result = spawnSync(
				process.execPath,
				["test", "tests/hinting-parity.test.ts", "-t", "ftdump expands"],
				{
					cwd: directory,
					encoding: "utf8",
					env: { ...process.env, FTDUMP_BIN: "supplied-ftdump" },
				},
			);
			if (result.status !== 0)
				throw new Error(result.stderr || "The prebuilt helper did not run");
			expect(result.stderr + result.stdout).toContain("(pass) ftdump expands");
			expect(existsSync(supplied)).toBe(true);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	},
);
test.skipIf(!ftdump || ftdump.prebuilt)(
	"native parity tests remove their compiler outputs at suite exit",
	() => {
		const directory = mkdtempSync(join(tmpdir(), "text-shaper-parity-test-"));
		try {
			const result = spawnSync(
				process.execPath,
				[
					"test",
					"tests/hinting-parity.test.ts",
					"tests/raster/bitmap-transform-parity.test.ts",
					"-t",
					"ftdump expands",
				],
				{ encoding: "utf8", env: { ...process.env, TMPDIR: directory } },
			);
			if (result.status !== 0)
				throw new Error(result.stderr || "The parity test subprocess failed");
			expect(
				readdirSync(directory).filter((name) =>
					name.startsWith("text-shaper-ftdump-"),
				),
			).toEqual([]);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	},
	{ timeout: 15000 },
);
const debug = process.env.HINTING_PARITY_DEBUG === "1";
const testTimeout = Number.parseInt(
	process.env.HINTING_PARITY_TIMEOUT ?? "60000",
	10,
);

function runFtDump(
	bin: string,
	fontPath: string,
	fontSize: number,
	glyphIds: number[],
	options?: {
		hinting?: boolean;
		renderMode?: "normal" | "mono";
		target?: "normal" | "light" | "mono";
		sizeMode?: "em" | "real";
		pixels?: boolean;
	},
) {
	const flags: string[] = [];
	if (options?.hinting === false) flags.push("nohint");
	if (options?.target === "light") flags.push("light");
	if (options?.target === "mono") flags.push("mono");
	if (options?.renderMode === "mono") flags.push("mono");
	if (options?.sizeMode === "real") flags.push("real");
	if (options?.pixels) flags.push("pixels");

	const args = [fontPath, String(fontSize), glyphIds.join(",")];
	if (flags.length > 0) args.push(flags.join(","));
	const res = spawnSync(bin, args, { encoding: "utf8" });
	if (res.status !== 0) {
		throw new Error(res.stderr || res.stdout || "ftdump failed");
	}
	return JSON.parse(res.stdout) as Array<{
		gid: number;
		width: number;
		rows: number;
		left: number;
		top: number;
		advanceX: number;
		pixels?: number[];
	}>;
}

testFn("ftdump expands monochrome pixels to one coverage value per pixel", async () => {
	const path = "tests/fixtures/NotoSansSyriac-Regular.ttf";
	const font = await Font.fromFile(path);
	const period = font.glyphId(0x2e);
	const [dot] = runFtDump(ftdump!.path, path, 16, [period], {
		hinting: false,
		renderMode: "mono",
		pixels: true,
	});
	expect(dot?.pixels).toEqual([255, 255, 255, 255]);
});

function getSizes(): number[] {
	const sizesEnv = process.env.HINTING_PARITY_SIZES;
	if (!sizesEnv) return [16, 24, 32];
	const sizes = sizesEnv
		.split(",")
		.map((size) => Number.parseInt(size.trim(), 10))
		.filter((size) => Number.isFinite(size) && size > 0);
	return sizes.length > 0 ? sizes : [16, 24, 32];
}

function pickGlyphs(font: Font, maxCount: number): number[] {
	const glyphs: number[] = [];
	const seen = new Set<number>();

	const chars = ["A", "e", "é", "Å", "ß", "Ж", "म", "ก", "م", "你"];
	for (const ch of chars) {
		const gid = font.glyphIdForChar(ch);
		if (gid !== 0 && !seen.has(gid)) {
			seen.add(gid);
			glyphs.push(gid);
			if (glyphs.length >= maxCount) return glyphs;
		}
	}

	for (let gid = 1; gid < font.numGlyphs; gid++) {
		const glyph = font.getGlyph(gid);
		if (!glyph || glyph.type !== "composite") continue;
		if (!seen.has(gid)) {
			seen.add(gid);
			glyphs.push(gid);
			if (glyphs.length >= maxCount) break;
		}
	}

	return glyphs;
}

function pickGlyphsByPredicate(
	font: Font,
	maxCount: number,
	predicate: (gid: number) => boolean,
): number[] {
	const glyphs: number[] = [];
	for (let gid = 1; gid < font.numGlyphs; gid++) {
		if (!predicate(gid)) continue;
		glyphs.push(gid);
		if (glyphs.length >= maxCount) break;
	}
	return glyphs;
}

function glyphHasInstructions(
	font: Font,
	glyphId: number,
	depth: number = 0,
): boolean {
	if (depth > 16) return true;
	const glyph = font.getGlyph(glyphId);
	if (!glyph || glyph.type === "empty") return false;
	if (glyph.instructions.length > 0) return true;
	if (glyph.type === "composite") {
		for (const comp of glyph.components) {
			if (glyphHasInstructions(font, comp.glyphId, depth + 1)) return true;
		}
	}
	return false;
}

testFn(
	"hinted raster metrics match FreeType across sizes",
	async () => {
	const fontPaths = getFontList();
	if (fontPaths.length === 0) {
		console.warn("hinting parity: no candidate fonts found");
		return;
	}
	if (!ftdump?.path) {
		console.warn("hinting parity: ftdump binary not available");
		return;
	}

	const sizes = getSizes();
	const strict = process.env.HINTING_PARITY_STRICT === "1";
	const includeInstructions =
		process.env.HINTING_PARITY_INCLUDE_INSTRUCTIONS === "1";

	const padding = Number.parseInt(
		process.env.HINTING_PARITY_PADDING ?? "0",
		10,
	);
	const tolerance = Number.parseInt(
		process.env.HINTING_PARITY_TOLERANCE ?? "1",
		10,
	);
	const glyphCount = Number.parseInt(
		process.env.HINTING_PARITY_GLYPHS ?? "12",
		10,
	);
	const instrCount = Number.parseInt(
		process.env.HINTING_PARITY_GLYPHS_INSTR ?? "4",
		10,
	);

	for (const fontPath of fontPaths) {
		if (shouldSkipFtDumpFont(fontPath)) continue;
		let font: Font;
		try {
			font = await Font.fromFile(fontPath);
		} catch {
			continue;
		}
		if (!font.hasHinting) continue;

		let glyphIds = pickGlyphs(font, glyphCount);
		if (!strict) {
			glyphIds = glyphIds.filter((gid) => !glyphHasInstructions(font, gid));
		}

		if ((strict || includeInstructions) && instrCount > 0) {
			const instructionGlyphs = pickGlyphsByPredicate(
				font,
				instrCount,
				(gid) => glyphHasInstructions(font, gid),
			);
			glyphIds = Array.from(new Set([...glyphIds, ...instructionGlyphs]));
		}

		if (glyphIds.length === 0) continue;

		for (const fontSize of sizes) {
			let ft: ReturnType<typeof runFtDump>;
			try {
				ft = runFtDump(ftdump.path, fontPath, fontSize, glyphIds, {
					target: "light",
				});
			} catch (err) {
				if (debug) {
					console.warn(
						`ftdump failed font=${fontPath} size=${fontSize}: ${String(err)}`,
					);
				}
				continue;
			}
			const ftMap = new Map(ft.map((entry) => [entry.gid, entry]));

			for (const gid of glyphIds) {
				const ftEntry = ftMap.get(gid);
				if (!ftEntry) continue;
				if (ftEntry.width === 0 || ftEntry.rows === 0) continue;

				const ours = rasterizeGlyph(font, gid, fontSize, {
					hinting: true,
					padding,
					pixelMode: PixelMode.Gray,
				});
				expect(ours).not.toBeNull();
				if (!ours) continue;

				const widthDelta = Math.abs(ours.bitmap.width - ftEntry.width);
				const heightDelta = Math.abs(ours.bitmap.rows - ftEntry.rows);
				const leftDelta = Math.abs(ours.bearingX - ftEntry.left);
				const topDelta = Math.abs(ours.bearingY - ftEntry.top);
				if (
					debug &&
					(widthDelta > tolerance ||
						heightDelta > tolerance ||
						leftDelta > tolerance ||
						topDelta > tolerance)
				) {
					console.warn(
						`hinted mismatch size=${fontSize} font=${fontPath} gid=${gid} ` +
							`ours=${ours.bitmap.width}x${ours.bitmap.rows} ` +
							`b=${ours.bearingX},${ours.bearingY} ` +
							`ft=${ftEntry.width}x${ftEntry.rows} ` +
							`b=${ftEntry.left},${ftEntry.top}`,
					);
				}
				expect(widthDelta).toBeLessThanOrEqual(tolerance);
				expect(heightDelta).toBeLessThanOrEqual(tolerance);
				expect(leftDelta).toBeLessThanOrEqual(tolerance);
				expect(topDelta).toBeLessThanOrEqual(tolerance);
			}
		}
	}
	},
	{ timeout: testTimeout },
);

testFn(
	"unhinted raster metrics match FreeType",
	async () => {
	const fontPaths = getFontList();
	if (fontPaths.length === 0) {
		console.warn("hinting parity: no candidate fonts found");
		return;
	}
	if (!ftdump?.path) {
		console.warn("hinting parity: ftdump binary not available");
		return;
	}

	const sizes = getSizes();
	const padding = Number.parseInt(
		process.env.HINTING_PARITY_PADDING ?? "0",
		10,
	);
	const tolerance = Number.parseInt(
		process.env.HINTING_PARITY_TOLERANCE ?? "1",
		10,
	);
	const glyphCount = Number.parseInt(
		process.env.HINTING_PARITY_GLYPHS ?? "12",
		10,
	);

	for (const fontPath of fontPaths) {
		if (shouldSkipFtDumpFont(fontPath)) continue;
		let font: Font;
		try {
			font = await Font.fromFile(fontPath);
		} catch {
			continue;
		}
		if (font.isColorFont) continue;
		if (font.isCFF && font.isVariable) continue;

		const glyphIds = pickGlyphs(font, glyphCount);
		if (glyphIds.length === 0) continue;

		for (const fontSize of sizes) {
			let ft: ReturnType<typeof runFtDump>;
			try {
				ft = runFtDump(ftdump.path, fontPath, fontSize, glyphIds, {
					hinting: false,
				});
			} catch (err) {
				if (debug) {
					console.warn(
						`ftdump failed font=${fontPath} size=${fontSize}: ${String(err)}`,
					);
				}
				continue;
			}
			const ftMap = new Map(ft.map((entry) => [entry.gid, entry]));

			for (const gid of glyphIds) {
				const ftEntry = ftMap.get(gid);
				if (!ftEntry) continue;
				if (ftEntry.width === 0 || ftEntry.rows === 0) continue;

				const ours = rasterizeGlyph(font, gid, fontSize, {
					hinting: false,
					padding,
					pixelMode: PixelMode.Gray,
				});
				if (!ours) {
					if (debug) {
						console.warn(
							`unhinted skip size=${fontSize} font=${fontPath} gid=${gid} (no outline)`,
						);
					}
					continue;
				}

				const widthDelta = Math.abs(ours.bitmap.width - ftEntry.width);
				const heightDelta = Math.abs(ours.bitmap.rows - ftEntry.rows);
				const leftDelta = Math.abs(ours.bearingX - ftEntry.left);
				const topDelta = Math.abs(ours.bearingY - ftEntry.top);
				if (
					debug &&
					(widthDelta > tolerance ||
						heightDelta > tolerance ||
						leftDelta > tolerance ||
						topDelta > tolerance)
				) {
					console.warn(
						`unhinted mismatch size=${fontSize} font=${fontPath} gid=${gid} ` +
							`ours=${ours.bitmap.width}x${ours.bitmap.rows} ` +
							`b=${ours.bearingX},${ours.bearingY} ` +
							`ft=${ftEntry.width}x${ftEntry.rows} ` +
							`b=${ftEntry.left},${ftEntry.top}`,
					);
				}
				expect(widthDelta).toBeLessThanOrEqual(tolerance);
				expect(heightDelta).toBeLessThanOrEqual(tolerance);
				expect(leftDelta).toBeLessThanOrEqual(tolerance);
				expect(topDelta).toBeLessThanOrEqual(tolerance);
			}
		}
	}
	},
	{ timeout: testTimeout },
);

testFn(
	"real-dim raster metrics match FreeType (unhinted)",
	async () => {
		const fontPaths = getFontList();
		if (fontPaths.length === 0) {
			console.warn("hinting parity: no candidate fonts found");
			return;
		}
		if (!ftdump?.path) {
			console.warn("hinting parity: ftdump binary not available");
			return;
		}

		const sizes = getSizes().slice(0, 1);
		const padding = Number.parseInt(
			process.env.HINTING_PARITY_PADDING ?? "0",
			10,
		);
		const tolerance = Number.parseInt(
			process.env.HINTING_PARITY_TOLERANCE ?? "1",
			10,
		);
		const glyphCount = Number.parseInt(
			process.env.HINTING_PARITY_GLYPHS_REAL ?? "6",
			10,
		);

		for (const fontPath of fontPaths) {
			if (shouldSkipFtDumpFont(fontPath)) continue;
			let font: Font;
			try {
				font = await Font.fromFile(fontPath);
			} catch {
				continue;
			}
			if (font.isColorFont) continue;
			if (font.isCFF && font.isVariable) continue;

			const glyphIds = pickGlyphs(font, glyphCount);
			if (glyphIds.length === 0) continue;

			for (const fontSize of sizes) {
				let ft: ReturnType<typeof runFtDump>;
				try {
					ft = runFtDump(ftdump.path, fontPath, fontSize, glyphIds, {
						hinting: false,
						target: "normal",
						sizeMode: "real",
					});
				} catch (err) {
					if (debug) {
						console.warn(
							`ftdump failed font=${fontPath} size=${fontSize}: ${String(err)}`,
						);
					}
					continue;
				}
				const ftMap = new Map(ft.map((entry) => [entry.gid, entry]));

				for (const gid of glyphIds) {
					const ftEntry = ftMap.get(gid);
					if (!ftEntry) continue;
					if (ftEntry.width === 0 || ftEntry.rows === 0) continue;

					const ours = rasterizeGlyph(font, gid, fontSize, {
						hinting: false,
						padding,
						pixelMode: PixelMode.Gray,
						sizeMode: "height",
					});
					expect(ours).not.toBeNull();
					if (!ours) continue;

					const widthDelta = Math.abs(ours.bitmap.width - ftEntry.width);
					const heightDelta = Math.abs(ours.bitmap.rows - ftEntry.rows);
					const leftDelta = Math.abs(ours.bearingX - ftEntry.left);
					const topDelta = Math.abs(ours.bearingY - ftEntry.top);
					if (
						debug &&
						(widthDelta > tolerance ||
							heightDelta > tolerance ||
							leftDelta > tolerance ||
							topDelta > tolerance)
					) {
						console.warn(
							`real-dim mismatch size=${fontSize} font=${fontPath} gid=${gid} ` +
								`ours=${ours.bitmap.width}x${ours.bitmap.rows} ` +
								`b=${ours.bearingX},${ours.bearingY} ` +
								`ft=${ftEntry.width}x${ftEntry.rows} ` +
								`b=${ftEntry.left},${ftEntry.top}`,
						);
					}
					expect(widthDelta).toBeLessThanOrEqual(tolerance);
					expect(heightDelta).toBeLessThanOrEqual(tolerance);
					expect(leftDelta).toBeLessThanOrEqual(tolerance);
					expect(topDelta).toBeLessThanOrEqual(tolerance);
				}
			}
		}
	},
	{ timeout: testTimeout },
);

testFn(
	"light hinting pixels match FreeType for Arial X",
	async () => {
		if (!ftdump?.path) {
			console.warn("hinting parity: ftdump binary not available");
			return;
		}

		const arialPath = ARIAL_PATH;
		if (!existsSync(arialPath)) {
			console.warn("hinting parity: Arial.ttf not available");
			return;
		}

		const font = await Font.fromFile(arialPath);
		if (!font.hasHinting) return;

		const gid = font.glyphId("X".codePointAt(0)!);
		if (!gid) return;

		const fontSize = 72;
		const ft = runFtDump(ftdump.path, arialPath, fontSize, [gid], {
			target: "light",
			pixels: true,
		});
		const ftEntry = ft[0];
		if (!ftEntry || !ftEntry.pixels) return;

		const ours = rasterizeGlyph(font, gid, fontSize, {
			hinting: true,
			padding: 0,
			pixelMode: PixelMode.Gray,
		});
		expect(ours).not.toBeNull();
		if (!ours) return;

		expect(ours.bitmap.width).toBe(ftEntry.width);
		expect(ours.bitmap.rows).toBe(ftEntry.rows);

		const oursBuf = ours.bitmap.buffer;
		const ftBuf = ftEntry.pixels;
		const total = ours.bitmap.width * ours.bitmap.rows;
		const tol = Number.parseInt(
			process.env.HINTING_PARITY_PIXEL_TOLERANCE ?? "8",
			10,
		);
		const maxRatio = Number.parseFloat(
			process.env.HINTING_PARITY_PIXEL_MAX_RATIO ?? "0.02",
		);

		let diffCount = 0;
		let maxDiff = 0;
		for (let i = 0; i < total; i++) {
			const d = Math.abs((oursBuf[i] ?? 0) - (ftBuf[i] ?? 0));
			if (d > tol) diffCount++;
			if (d > maxDiff) maxDiff = d;
		}

		const ratio = total > 0 ? diffCount / total : 0;
		if (debug && ratio > maxRatio) {
			console.warn(
				`Arial X pixel diff ratio=${ratio.toFixed(4)} maxDiff=${maxDiff}`,
			);
		}
		expect(ratio).toBeLessThanOrEqual(maxRatio);
	},
	{ timeout: testTimeout },
);

testFn(
	"explicit hint target light matches FreeType light for Arial X",
	async () => {
		if (!ftdump?.path) {
			console.warn("hinting parity: ftdump binary not available");
			return;
		}

		const arialPath = ARIAL_PATH;
		if (!existsSync(arialPath)) {
			console.warn("hinting parity: Arial.ttf not available");
			return;
		}

		const font = await Font.fromFile(arialPath);
		if (!font.hasHinting) return;

		const gid = font.glyphId("X".codePointAt(0)!);
		if (!gid) return;

		const fontSize = 72;
		const ft = runFtDump(ftdump.path, arialPath, fontSize, [gid], {
			target: "light",
			pixels: true,
		});
		const ftEntry = ft[0];
		if (!ftEntry || !ftEntry.pixels) return;

		const ours = rasterizeGlyph(font, gid, fontSize, {
			hinting: true,
			padding: 0,
			pixelMode: PixelMode.Gray,
			hintTarget: "light",
		});
		expect(ours).not.toBeNull();
		if (!ours) return;

		expect(ours.bitmap.width).toBe(ftEntry.width);
		expect(ours.bitmap.rows).toBe(ftEntry.rows);

		const oursBuf = ours.bitmap.buffer;
		const ftBuf = ftEntry.pixels;
		const total = ours.bitmap.width * ours.bitmap.rows;
		const tol = Number.parseInt(
			process.env.HINTING_PARITY_PIXEL_TOLERANCE ?? "8",
			10,
		);
		const maxRatio = Number.parseFloat(
			process.env.HINTING_PARITY_PIXEL_MAX_RATIO ?? "0.02",
		);

		let diffCount = 0;
		let maxDiff = 0;
		for (let i = 0; i < total; i++) {
			const d = Math.abs((oursBuf[i] ?? 0) - (ftBuf[i] ?? 0));
			if (d > tol) diffCount++;
			if (d > maxDiff) maxDiff = d;
		}

		const ratio = total > 0 ? diffCount / total : 0;
		if (debug && ratio > maxRatio) {
			console.warn(
				`Arial X explicit light pixel diff ratio=${ratio.toFixed(4)} maxDiff=${maxDiff}`,
			);
		}
		expect(ratio).toBeLessThanOrEqual(maxRatio);
	},
	{ timeout: testTimeout },
);

testFn(
	"hint target light and normal diverge for Arial X",
	async () => {
		const arialPath = ARIAL_PATH;
		if (!existsSync(arialPath)) {
			console.warn("hinting parity: Arial.ttf not available");
			return;
		}

		const font = await Font.fromFile(arialPath);
		if (!font.hasHinting) return;

		const gid = font.glyphId("X".codePointAt(0)!);
		if (!gid) return;

		const fontSize = 72;
		const light = rasterizeGlyph(font, gid, fontSize, {
			hinting: true,
			padding: 0,
			pixelMode: PixelMode.Gray,
			hintTarget: "light",
		});
		const normal = rasterizeGlyph(font, gid, fontSize, {
			hinting: true,
			padding: 0,
			pixelMode: PixelMode.Gray,
			hintTarget: "normal",
		});
		expect(light).not.toBeNull();
		expect(normal).not.toBeNull();
		if (!light || !normal) return;

		let differs =
			light.bitmap.width !== normal.bitmap.width ||
			light.bitmap.rows !== normal.bitmap.rows ||
			light.bearingX !== normal.bearingX ||
			light.bearingY !== normal.bearingY;
		if (!differs && light.bitmap.buffer.length === normal.bitmap.buffer.length) {
			for (let i = 0; i < light.bitmap.buffer.length; i++) {
				if (light.bitmap.buffer[i] !== normal.bitmap.buffer[i]) {
					differs = true;
					break;
				}
			}
		}

		expect(differs).toBe(true);
	},
	{ timeout: testTimeout },
);

testFn(
	"hint target auto preserves default Gray behavior",
	async () => {
		const arialPath = ARIAL_PATH;
		if (!existsSync(arialPath)) {
			console.warn("hinting parity: Arial.ttf not available");
			return;
		}

		const font = await Font.fromFile(arialPath);
		if (!font.hasHinting) return;

		const gid = font.glyphId("X".codePointAt(0)!);
		if (!gid) return;

		const fontSize = 72;
		const baseline = rasterizeGlyph(font, gid, fontSize, {
			hinting: true,
			padding: 0,
			pixelMode: PixelMode.Gray,
		});
		const auto = rasterizeGlyph(font, gid, fontSize, {
			hinting: true,
			padding: 0,
			pixelMode: PixelMode.Gray,
			hintTarget: "auto",
		});
		expect(baseline).not.toBeNull();
		expect(auto).not.toBeNull();
		if (!baseline || !auto) return;

		expect(auto.bitmap.width).toBe(baseline.bitmap.width);
		expect(auto.bitmap.rows).toBe(baseline.bitmap.rows);
		expect(auto.bearingX).toBe(baseline.bearingX);
		expect(auto.bearingY).toBe(baseline.bearingY);
		expect(auto.bitmap.buffer).toEqual(baseline.bitmap.buffer);
	},
	{ timeout: testTimeout },
);

testFn(
	"hinted raster metrics match FreeType for composite glyphs",
	async () => {
	const fontPaths = getFontList();
	if (fontPaths.length === 0) {
		console.warn("hinting parity: no candidate fonts found");
		return;
	}
	if (!ftdump?.path) {
		console.warn("hinting parity: ftdump binary not available");
		return;
	}

	const strict = process.env.HINTING_PARITY_STRICT === "1";
	const fontSize = Number.parseInt(
		process.env.HINTING_PARITY_FONT_SIZE ?? "64",
		10,
	);
	const padding = Number.parseInt(
		process.env.HINTING_PARITY_PADDING ?? "0",
		10,
	);
	const tolerance = Number.parseInt(
		process.env.HINTING_PARITY_TOLERANCE ?? "1",
		10,
	);
	const glyphCount = Number.parseInt(
		process.env.HINTING_PARITY_GLYPHS ?? "12",
		10,
	);

	for (const fontPath of fontPaths) {
		if (shouldSkipFtDumpFont(fontPath)) continue;
		let font: Font;
		try {
			font = await Font.fromFile(fontPath);
		} catch {
			continue;
		}
		if (!font.hasHinting) continue;

	let glyphIds = pickGlyphs(font, glyphCount);
	if (!strict) {
		glyphIds = glyphIds.filter((gid) => !glyphHasInstructions(font, gid));
	}
	if (glyphIds.length === 0) continue;

		let ft: ReturnType<typeof runFtDump>;
		try {
			ft = runFtDump(ftdump.path, fontPath, fontSize, glyphIds, {
				target: "light",
			});
		} catch (err) {
			if (debug) {
				console.warn(
					`ftdump failed font=${fontPath} size=${fontSize}: ${String(err)}`,
				);
			}
			continue;
		}
		const ftMap = new Map(ft.map((entry) => [entry.gid, entry]));

		for (const gid of glyphIds) {
			const ftEntry = ftMap.get(gid);
			if (!ftEntry) continue;
			if (ftEntry.width === 0 || ftEntry.rows === 0) continue;

			const ours = rasterizeGlyph(font, gid, fontSize, {
				hinting: true,
				padding,
				pixelMode: PixelMode.Gray,
			});
			expect(ours).not.toBeNull();
			if (!ours) continue;

			const widthDelta = Math.abs(ours.bitmap.width - ftEntry.width);
			const heightDelta = Math.abs(ours.bitmap.rows - ftEntry.rows);
			const leftDelta = Math.abs(ours.bearingX - ftEntry.left);
			const topDelta = Math.abs(ours.bearingY - ftEntry.top);
			if (
				debug &&
				(widthDelta > tolerance ||
					heightDelta > tolerance ||
					leftDelta > tolerance ||
					topDelta > tolerance)
			) {
				console.warn(
					`composite mismatch size=${fontSize} font=${fontPath} gid=${gid} ` +
						`ours=${ours.bitmap.width}x${ours.bitmap.rows} ` +
						`b=${ours.bearingX},${ours.bearingY} ` +
						`ft=${ftEntry.width}x${ftEntry.rows} ` +
						`b=${ftEntry.left},${ftEntry.top}`,
				);
			}
			expect(widthDelta).toBeLessThanOrEqual(tolerance);
			expect(heightDelta).toBeLessThanOrEqual(tolerance);
			expect(leftDelta).toBeLessThanOrEqual(tolerance);
			expect(topDelta).toBeLessThanOrEqual(tolerance);
		}
	}
	},
	{ timeout: testTimeout },
);

testFn(
	"Geneva hinted metrics match FreeType (strict)",
	async () => {
	if (!ftdump?.path) {
		console.warn("hinting parity: ftdump binary not available");
		return;
	}

	const genevaPath =
		process.env.HINTING_PARITY_GENEVA_PATH ??
		"/System/Library/Fonts/Geneva.ttf";
	if (!existsSync(genevaPath)) {
		console.warn(`hinting parity: Geneva font not found at ${genevaPath}`);
		return;
	}

	const sizesEnv = process.env.HINTING_PARITY_GENEVA_SIZES;
	const sizes = sizesEnv
		? sizesEnv
				.split(",")
				.map((size) => Number.parseInt(size.trim(), 10))
				.filter((size) => Number.isFinite(size) && size > 0)
		: [32];

	const glyphId = Number.parseInt(
		process.env.HINTING_PARITY_GENEVA_GID ?? "5",
		10,
	);
	const padding = Number.parseInt(
		process.env.HINTING_PARITY_PADDING ?? "0",
		10,
	);
	const tolerance = Number.parseInt(
		process.env.HINTING_PARITY_TOLERANCE ?? "1",
		10,
	);

	const font = await Font.fromFile(genevaPath);
	if (!font.hasHinting) {
		console.warn("hinting parity: Geneva has no hinting");
		return;
	}

	for (const fontSize of sizes) {
		let ft: ReturnType<typeof runFtDump>;
		try {
			ft = runFtDump(ftdump.path, genevaPath, fontSize, [glyphId], {
				target: "light",
			});
		} catch (err) {
			if (debug) {
				console.warn(
					`ftdump failed font=${genevaPath} size=${fontSize}: ${String(err)}`,
				);
			}
			continue;
		}
		const ftEntry = ft[0];
		if (!ftEntry || ftEntry.width === 0 || ftEntry.rows === 0) continue;

		const ours = rasterizeGlyph(font, glyphId, fontSize, {
			hinting: true,
			padding,
			pixelMode: PixelMode.Gray,
		});
		expect(ours).not.toBeNull();
		if (!ours) continue;

		const widthDelta = Math.abs(ours.bitmap.width - ftEntry.width);
		const heightDelta = Math.abs(ours.bitmap.rows - ftEntry.rows);
		const leftDelta = Math.abs(ours.bearingX - ftEntry.left);
		const topDelta = Math.abs(ours.bearingY - ftEntry.top);

		expect(widthDelta).toBeLessThanOrEqual(tolerance);
		expect(heightDelta).toBeLessThanOrEqual(tolerance);
		expect(leftDelta).toBeLessThanOrEqual(tolerance);
		expect(topDelta).toBeLessThanOrEqual(tolerance);
	}
	},
	{ timeout: testTimeout },
);
