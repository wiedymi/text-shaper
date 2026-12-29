import { expect, test } from "bun:test";
import { decompressSvgDocument } from "../../../src/font/tables/svg.ts";

test("gzip SVG is drained while decompression produces more than one stream buffer", async () => {
	const svg = `<svg>${"<path/>".repeat(60000)}</svg>`;
	const result = await decompressSvgDocument(Bun.gzipSync(svg));
	expect(result.length).toBe(svg.length);
	expect(result).toBe(svg);
});

test("async SVG decode also works without native decompression streams", async () => {
	const original = globalThis.DecompressionStream;
	try {
		Reflect.deleteProperty(globalThis, "DecompressionStream");
		const svg = "<svg><text>字距</text></svg>";
		expect(await decompressSvgDocument(Bun.gzipSync(svg))).toBe(svg);
	} finally {
		globalThis.DecompressionStream = original;
	}
});

test("a UTF-8 character may straddle two gzip members", async () => {
	const bytes = new TextEncoder().encode("<svg>字</svg>");
	const a = Bun.gzipSync(bytes.subarray(0, 6));
	const b = Bun.gzipSync(bytes.subarray(6));
	const original = globalThis.DecompressionStream;
	try {
		Reflect.deleteProperty(globalThis, "DecompressionStream");
		expect(await decompressSvgDocument(Uint8Array.of(...a, ...b))).toBe(
			"<svg>字</svg>",
		);
	} finally {
		globalThis.DecompressionStream = original;
	}
});

test("async SVG decode retries when the native stream rejects a second gzip member", async () => {
	const native = globalThis.DecompressionStream;
	class SingleMemberStream extends TransformStream {
		constructor() {
			super({
				transform() {
					throw new TypeError("Unexpected data after the first gzip member");
				},
			});
		}
	}
	const data = Uint8Array.of(
		...Bun.gzipSync("<svg>"),
		...Bun.gzipSync("字</svg>"),
	);
	try {
		Reflect.set(globalThis, "DecompressionStream", SingleMemberStream);
		expect(await decompressSvgDocument(data)).toBe("<svg>字</svg>");
	} finally {
		globalThis.DecompressionStream = native;
	}
});
