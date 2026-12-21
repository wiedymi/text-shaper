import { execFileSync } from "node:child_process";
import { cpus, platform, release, totalmem } from "node:os";
import freetype from "freetype2";
import opentype from "opentype.js";
import { compareGlyphs, sample, sampling } from "../bench/report.ts";
import {
	ADDITIONAL_SCRIPTS,
	CLUSTER_TEXTS,
	FONTS_DIR,
	SCRIPTS,
	TEXTS_DIR,
} from "../bench/workloads.ts";
import type { Font as FontInstance } from "../src/index.ts";
import pkg from "../package.json";

const bundle = "../dist/index.js";
const {
	Font,
	UnicodeBuffer,
	feature,
	getGlyphPath,
	glyphBufferToShapedGlyphs,
	pathToSVG,
	PixelMode,
	rasterizeGlyph,
	shape,
	shapedTextToSVG,
	splitGraphemes,
}: typeof import("../src/index.ts") = await import(bundle);

const hb = await import("harfbuzzjs").then((m) => m.default);
const git = (...args: string[]) =>
	execFileSync("git", args, { encoding: "utf8" }).trim();
const version = async (name: string) =>
	(await Bun.file(`node_modules/${name}/package.json`).json())
		.version as string;
const meta = {
	date: new Date().toISOString(),
	version: pkg.version,
	commit: git("rev-parse", "--short", "HEAD"),
	modified: !!git("status", "--porcelain", "--", "src"),
	build: new Bun.CryptoHasher("sha256")
		.update(await Bun.file("dist/index.js").arrayBuffer())
		.digest("hex"),
	platform: `${platform()} ${release()} ${process.arch}`,
	cpu: cpus()[0].model,
	memory: `${Math.round(totalmem() / 2 ** 30)} GiB`,
	runtime: `Bun ${Bun.version}`,
	harfbuzzjs: await version("harfbuzzjs"),
	opentype: await version("opentype.js"),
	freetype2: await version("freetype2"),
	sampling,
};

const scripts = [...SCRIPTS, ...ADDITIONAL_SCRIPTS];
const shaping = [];
const firstUse = [];
for (const config of scripts) shaping.push(await measureShaping(config, false));
for (const config of scripts) firstUse.push(await measureShaping(config, true));

async function measureShaping(
	config: (typeof scripts)[number],
	fresh: boolean,
) {
	const { script, direction, textDir, name } = config;
	const file = fresh
		? "word_1.txt"
		: config.texts.find((path) => path.startsWith("paragraph_long"))!;
	const text = (
		await Bun.file(`${config.textsDir ?? TEXTS_DIR}/${textDir}/${file}`).text()
	).trim();
	if (!text) throw new Error(`Empty ${file} for ${name}`);
	const bytes = await Bun.file(
		`${config.fontDir ?? FONTS_DIR}/${config.font}`,
	).arrayBuffer();
	const font = fresh ? undefined : Font.load(bytes);
	const local = () =>
		shape(font ?? Font.load(bytes), new UnicodeBuffer().addStr(text), {
			script,
			direction,
		});
	function createReference() {
		const blob = hb.createBlob(bytes);
		const face = hb.createFace(blob, 0);
		const font = hb.createFont(face);
		return {
			font,
			destroy() {
				font.destroy();
				face.destroy();
				blob.destroy();
			},
		};
	}
	const cached = fresh ? undefined : createReference();
	const reference = (read = false) => {
		const handle = cached ?? createReference();
		const buffer = hb.createBuffer();
		try {
			buffer.addText(text);
			buffer.setScript(script);
			buffer.setDirection(direction);
			hb.shape(handle.font, buffer);
			if (read) return buffer.json();
		} finally {
			buffer.destroy();
			if (!cached) handle.destroy();
		}
	};
	try {
		const out = local();
		const actual = out.infos.map(({ glyphId: g, cluster: cl }, i) => {
			const {
				xAdvance: ax,
				yAdvance: ay,
				xOffset: dx,
				yOffset: dy,
			} = out.positions[i];
			return { g, cl, ax, ay, dx, dy };
		});
		const expected = reference(true)!;
		const status = compareGlyphs(actual, expected);
		// A shared .notdef is identical output, but an incomplete rendering.
		const codepoints = Array.from(text);
		const missing = actual
			.filter((glyph) => glyph.g === 0)
			.map((glyph) => codepoints[glyph.cl].codePointAt(0)!);
		const batch = fresh ? 1 : 5;
		const [ours, theirs] = sample(
			batch,
			status === "match" ? [local, reference] : [local],
		);
		console.log(name, file, actual.length, expected.length, status);
		return {
			id: textDir,
			name,
			file,
			font: config.font,
			script,
			direction,
			length: codepoints.length,
			missing,
			glyphs: actual.length,
			referenceGlyphs: expected.length,
			status,
			batch,
			ours,
			theirs,
		};
	} finally {
		cached?.destroy();
	}
}

const fontPath = `${FONTS_DIR}/NotoSans-Regular.ttf`;
const bytes = await Bun.file(fontPath).arrayBuffer();
const font = Font.load(bytes);
const ot = opentype.parse(bytes);
const ft = freetype.NewFace(fontPath);
const costs: {
	name: string;
	batch: number;
	time: ReturnType<typeof sample>[number];
}[] = [];
function record(
	name: string,
	batch: number,
	operation: () => void,
	prepare?: () => void,
) {
	const [time] = sample(batch, [operation], prepare);
	costs.push({ name, batch, time });
}
const label = "Hello World";
const paragraph =
	"The quick brown fox jumps over the lazy dog. Pack my box with five dozen liquor jugs.";
const mixed = "The five boxing wizards jump quickly. 1234567890 fi fl ff";
const labels = [
	"Home",
	"Settings",
	"Profile",
	"Search",
	"Help",
	"Save",
	"Cancel",
	"Sign out",
];
const latin = (f: FontInstance, text: string) =>
	shape(f, new UnicodeBuffer().addStr(text), { script: "latn" });
let fresh: FontInstance;
record(
	"First shape on a fresh font",
	1,
	() => latin(fresh, label),
	() => {
		fresh = Font.load(bytes);
	},
);
record("Repeated shape on the same font", 100, () => latin(font, label));
record(`Shape ${labels.length} UI labels`, 20, () => {
	for (const text of labels) latin(font, text);
});
for (const enabled of [true, false]) {
	const features = enabled
		? []
		: [feature("kern", false), feature("liga", false)];
	record(
		`${[...mixed].length} code points, ${enabled ? "default features" : "kern and liga off"}`,
		30,
		() =>
			shape(font, new UnicodeBuffer().addStr(mixed), {
				script: "latn",
				features,
			}),
	);
}
const ids = [..."ABCDEFGHIJ"].map((c) => font.glyphId(c.charCodeAt(0)));
if (ids.some((id) => !getGlyphPath(font, id)))
	throw new Error("Missing outline");
record("Look up 10 cached outlines", 300, () => {
	for (const id of ids) getGlyphPath(font, id);
});
record("Get SVG paths for 10 cached outlines", 100, () => {
	for (const id of ids) pathToSVG(getGlyphPath(font, id)!);
});
record("opentype.js, create 10 paths at 72 px", 30, () => {
	for (const id of ids) ot.glyphs.get(id).getPath(0, 0, 72);
});
for (const text of [label, paragraph]) {
	record(`Shape and build SVG, ${[...text].length} code points`, 10, () =>
		shapedTextToSVG(font, glyphBufferToShapedGlyphs(latin(font, text)), {
			fontSize: 48,
		}),
	);
}
const raster = [];
const letters = ids.slice(0, 5);
for (const size of [12, 24, 48, 96]) {
	ft.setPixelSizes(0, size);
	for (const [mode, pixelMode] of [
		["Gray", PixelMode.Gray],
		["Mono", PixelMode.Mono],
		["LCD", PixelMode.LCD],
	] as const) {
		if (size !== 24 && mode !== "Gray") continue;
		const options = { pixelMode, hinting: false } as const;
		const operation = () => {
			for (const id of letters) {
				if (!rasterizeGlyph(font, id, size, options)?.bitmap.rows)
					throw new Error("Empty bitmap");
			}
		};
		const [time] = sample(5, [operation]);
		raster.push({ size, mode, library: "text-shaper", time });
	}
	const [time] = sample(5, [
		() => {
			for (const id of letters) {
				if (!ft.loadGlyph(id, { render: true, noHinting: true }).bitmap?.height)
					throw new Error("Empty native bitmap");
			}
		},
	]);
	raster.push({ size, mode: "Gray", library: "freetype2", time });
}
const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
const segmentation = [];
for (const text of [
	CLUSTER_TEXTS.ascii,
	CLUSTER_TEXTS.combining,
	CLUSTER_TEXTS.emoji_zwj,
	CLUSTER_TEXTS.devanagari,
	CLUSTER_TEXTS.arabic,
]) {
	const local = () => splitGraphemes(text);
	const reference = () =>
		Array.from(segmenter.segment(text), (item) => item.segment);
	const groups = local();
	const expected = reference();
	const match = JSON.stringify(groups) === JSON.stringify(expected);
	const [ours, theirs] = sample(100, match ? [local, reference] : [local]);
	segmentation.push({
		text,
		count: groups.length,
		referenceCount: expected.length,
		ours,
		theirs,
	});
}
const data = { meta, shaping, firstUse, costs, raster, segmentation };
await Bun.write(
	"docs/.vitepress/data/benchmarks.json",
	JSON.stringify(data, null, 2) + "\n",
);
