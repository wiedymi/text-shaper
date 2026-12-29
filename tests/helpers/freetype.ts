import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll, beforeAll } from "bun:test";

/** Prepare the native comparison helper only if the suite runs. */
export function prepareFtDump(): { path: string; prebuilt: boolean } | null {
	const prebuilt = process.env.FTDUMP_BIN;
	if (prebuilt && existsSync(prebuilt))
		return {
			path: basename(prebuilt) === prebuilt ? `./${prebuilt}` : prebuilt,
			prebuilt: true,
		};

	const source = "tools/freetype/ftdump.c";
	const compiler = Bun.which("cc");
	if (!compiler || !existsSync(source)) return null;

	const pkg = spawnSync("pkg-config", ["--cflags", "--libs", "freetype2"], {
		encoding: "utf8",
	});
	if (pkg.status !== 0) return null;

	const helper = { path: "", prebuilt: false };
	let directory: string | undefined;
	const remove = () => {
		if (directory) rmSync(directory, { recursive: true, force: true });
	};
	beforeAll(() => {
		directory = mkdtempSync(join(tmpdir(), "text-shaper-ftdump-"));
		const output = join(directory, "ftdump");
		try {
			const flags = pkg.stdout.trim().split(/\s+/);
			const build = spawnSync(
				compiler,
				["-O2", "-std=c99", source, ...flags, "-o", output],
				{ encoding: "utf8" },
			);
			if (build.error) throw build.error;
			if (build.status !== 0)
				throw new Error(build.stderr || "Failed to compile the FreeType helper");
			helper.path = output;
		} finally {
			if (!helper.path) remove();
		}
	});
	afterAll(remove);
	return helper;
}
