import { expect, test } from "bun:test";
import { Font, PathBuilder } from "../src/index.ts";

const phrase = "The quick brown fox jumps over the lazy dog. ";

for (const text of [phrase, phrase.repeat(2)]) {
	test(`combined path at 24 px, ${text.length} characters`, async () => {
		const font = await Font.loadAsync(
			await Bun.file("tests/fixtures/Inter-Regular.woff2").arrayBuffer(),
		);
		const paths: PathBuilder[] = [];
		let x = 0;
		for (const char of text) {
			const glyph = font.glyphId(char.codePointAt(0)!);
			const path = PathBuilder.fromGlyph(font, glyph);
			if (path) paths.push(path.translate(x, 0));
			x += font.advanceWidth(glyph);
		}
		const options = { scale: 24 / font.unitsPerEm };
		const draw = (path: PathBuilder) => path.rasterizeAuto(options).toGray();
		const reference = draw(PathBuilder.combine(...paths));
		expect(reference.some((alpha) => alpha > 0)).toBe(true);

		// Warm the runtime, but never reuse a path for a first draw. Time
		// rasterization separately from path creation and pixel comparison.
		const first: number[] = [];
		const repeat: number[] = [];
		for (let i = -10; i < 51; i++) {
			const path = PathBuilder.combine(...paths);
			const start = performance.now();
			const fresh = draw(path);
			const mid = performance.now();
			const cached = draw(path);
			const end = performance.now();
			if (i < 0) continue;
			first.push(mid - start);
			repeat.push(end - mid);
			expect(fresh).toEqual(reference);
			expect(cached).toEqual(reference);
		}
		for (const [label, times] of [
			["first", first],
			["repeat", repeat],
		] as const) {
			times.sort((a, b) => a - b);
			const median = times[Math.floor(times.length / 2)]!;
			console.log(
				`Inter 24 px, ${text.length} chars, ${label} draw median ${median.toFixed(3)} ms`,
			);
		}
	});
}
