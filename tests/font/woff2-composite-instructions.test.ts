import { describe, expect, test } from "bun:test";
import { Font } from "../../src/font/font.ts";
import { getGlyphPath } from "../../src/render/path.ts";

// Generated with fontTools from four synthetic glyphs: empty, triangle,
// a composite referencing the triangle with PUSHB[1] 1; POP instructions,
// and another triangle. No third-party font data is included.
const compositeFont =
	"d09GMgABAAAAAAFkAAoAAAAAAvgAAAEcAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAABmAANApIVAE2" +
	"AiQDCgsKAAQgBYEcBz8bRgIArgp4MvqQgwXRKOJSzYdtFrzi9HnE81973bn7NpSm4qDr6FgmwlK7" +
	"U1hJVw7GB/21bYlgMBmqqYopGYYcqJObH0L/DHiCbJ6xx14J4AFbOLJPjyMKQAIsKW+JlARgJ/72" +
	"HS4YMF5vGI89SlFKcWOiyjwb6YABHFJhptm3BxoKYyUY6/bQdcFsGPTe8CYAOlhCwwJWsYA1FDIM" +
	"VK2uXqG9/N8pOp8FYQ9ehEzy9gXh9bov/C+pP/htKJLyAZQGQu0NyJxM/AgAIJkDCLoSJRoAiKCb" +
	"CohNBDSLNpX0ZTF14Fez4eLrVWXT+FB0HGFySsazaOpR6Gi7SMwD1bHHwbBVR2ByIGLoxAd8lsFF" +
	"ZtFJS6X3wfNsZZamEQA=";

describe("WOFF2 composite instructions", () => {
	test("preserves the outline following a composite with instructions", async () => {
		const bytes = Uint8Array.from(Buffer.from(compositeFont, "base64"));
		const font = await Font.loadAsync(bytes.buffer);
		expect(getGlyphPath(font, 3)?.commands).toEqual([
			{ type: "M", x: 100, y: 0 },
			{ type: "L", x: 300, y: 0 },
			{ type: "L", x: 100, y: 400 },
			{ type: "L", x: 100, y: 0 },
			{ type: "Z" },
		]);
	});
});
