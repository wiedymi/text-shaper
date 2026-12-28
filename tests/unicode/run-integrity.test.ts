import { expect, test } from "bun:test";
import {
	decompose,
	getScriptDirection,
	getScriptRuns,
	isRTL,
	NormalizationMode,
	normalize,
	UnicodeBuffer,
} from "../../src/index.ts";

test("historical RTL script runs agree with the strong direction of their letters", () => {
	// Cypriot, Meroitic hieroglyphs and cursive, Kharoshthi, Old Turkic, Old Hungarian.
	const points = [0x10800, 0x10980, 0x109a0, 0x10a00, 0x10c00, 0x10c80];
	const runs = getScriptRuns(String.fromCodePoint(...points));
	expect(points.every(isRTL)).toBe(true);
	expect(runs.map((run) => run.start)).toEqual([0, 1, 2, 3, 4, 5]);
	expect(runs.map((run) => getScriptDirection(run.script))).toEqual(
		points.map(() => "rtl"),
	);
});

test("editing a returned decomposition cannot change later normalization", () => {
	const parts = decompose(0xe9)!;
	const original = parts[0]!;
	try {
		parts[0] = 0x61;
		const infos = new UnicodeBuffer().addStr("é").toGlyphInfos();
		expect(
			normalize(infos, NormalizationMode.Decompose).map((i) => i.codepoint),
		).toEqual([0x65, 0x301]);
		expect(decompose(0xe9)).toEqual([0x65, 0x301]);
	} finally {
		parts[0] = original;
	}
});
