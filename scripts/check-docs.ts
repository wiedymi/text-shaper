import { mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

// Check each example in isolation. Short fragments can use the standard inputs
// introduced in earlier examples. API signature blocks are declarations.
const directory = mkdtempSync(join(tmpdir(), "text-shaper-docs-"));
const files = [
	"README.md",
	...Array.from(new Bun.Glob("docs/**/*.md").scanSync()),
];
const locations = new Map<string, string>();
const apiFunctions = new Set<string>();
try {
	await Bun.write(
		join(directory, "tsconfig.json"),
		JSON.stringify({
			extends: resolve("tsconfig.json"),
			compilerOptions: {
				paths: { "text-shaper": [resolve("dist/index.d.ts")] },
				typeRoots: [resolve("node_modules/@types")],
			},
			include: ["*.ts"],
		}),
	);
	await Bun.write(
		join(directory, "inputs.d.ts"),
		`
		import type * as T from "text-shaper";
		declare global {
			const font: T.Font, face: T.Face, fontData: ArrayBuffer;
			const buffer: T.UnicodeBuffer, glyphBuffer: T.GlyphBuffer;
			const path: T.GlyphPath, glyphId: number, glyphIds: number[], bitmap: T.Bitmap;
			const text: string, texts: string[], fontSize: number, maxWidth: number;
			const ctx: CanvasRenderingContext2D, gl: WebGL2RenderingContext, canvas: HTMLCanvasElement;
		}
	`,
	);
	let examples = 0;
	for (const file of files) {
		if (file.includes("/.vitepress/")) continue;
		const source = await Bun.file(file).text();
		for (const match of source.matchAll(
			/^```(?:ts|typescript|javascript|js)\b[^\n]*\n([\s\S]*?)^```/gm,
		)) {
			const code = match[1];
			if (file.startsWith("docs/api/")) {
				for (const signature of code.matchAll(/^function (\w+)\(/gm)) {
					apiFunctions.add(signature[1]);
				}
			}
			const line = source.slice(0, match.index).split("\n").length + 1;
			const imports = [
				...code.matchAll(
					/^import\s+(?:type\s+)?\{[^}]*\}\s+from\s+["']([^"']+)["']/gm,
				),
			];
			if (!imports.length) continue;
			for (const item of imports) {
				if (item[1] !== "text-shaper" && !item[1].startsWith("node:")) {
					throw new Error(
						`${file}:${line} imports ${item[1]} outside the public API`,
					);
				}
			}
			const name = `example-${examples++}.ts`;
			locations.set(name, `${file}:${line}`);
			await Bun.write(join(directory, name), code);
		}
	}
	if (!examples || !apiFunctions.size) throw new Error("No documentation examples or API functions found");
	await Bun.write(
		join(directory, "api.ts"),
		`import { ${[...apiFunctions].join(", ")} } from "text-shaper";`,
	);
	const result = Bun.spawnSync([
		"node_modules/.bin/tsc",
		"-p",
		directory,
		"--pretty",
		"false",
	]);
	if (result.exitCode !== 0) {
		const errors = result.stdout
			.toString()
			.replace(
				/^.*?(example-\d+\.ts)\(/gm,
				(_, name) => `${locations.get(name)} (example line `,
			);
		console.error(errors, result.stderr.toString());
		process.exitCode = 1;
	} else {
		console.log(
			`Checked ${examples} examples and ${apiFunctions.size} API function names against the public declarations.`,
		);
	}
} finally {
	rmSync(directory, { recursive: true, force: true });
}
