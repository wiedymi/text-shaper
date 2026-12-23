import { expect, test } from "bun:test";
import {
	Font,
	getMirror,
	GlyphBuffer,
	shape,
	shapeInto,
	UnicodeBuffer,
} from "../../src/index.ts";
import { getMirroredCharacter } from "../../src/unicode/bidi/mirroring.ts";
import data from "../../src/unicode/bidi/mirroring.gen.ts";
import { parseCharacterMap } from "../../src/unicode/bidi/parse-character-map.ts";

test("numeric and string mirroring agree with every encoded pair in both directions", () => {
	const { map, reverseMap } = parseCharacterMap(data, true);
	reverseMap?.forEach((value, key) => {map.set(key, value);});
	for (const [key, value] of map) {
		expect(key.length).toBe(1);
		expect(value.length).toBe(1);
		expect(getMirror(key.charCodeAt(0))).toBe(value.charCodeAt(0));
		expect(getMirroredCharacter(key)).toBe(value);
	}
	// The RTL shaping loop bypasses mirror lookup throughout this range.
	for (let cp = 0x590; cp <= 0x8ff; cp++) expect(getMirror(cp)).toBe(cp);
	for (const cp of [
		0, 0x128, 0x228, 0x1028, 0xd800, 0xffff, 0x10028, 0x10ffff,
	]) {
		expect(getMirror(cp)).toBe(cp);
	}
	for (const cp of [-1, 40.5, Number.NaN, 0x110000, 0x100000028])
		expect(() => getMirror(cp)).toThrow(RangeError);
	expect(getMirroredCharacter("")).toBeNull();
	expect(getMirroredCharacter("()")).toBeNull();
});

test("RTL mirroring preserves missing partners, clusters and colliding code points", async () => {
	const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	Object.defineProperties(font, {
		gsub: { value: null },
		gpos: { value: null },
		kern: { value: null },
		glyphId: { value: (cp: number) => (cp === 0x5d ? 0 : cp & 0xffff) },
	});
	const reused = new GlyphBuffer();
	const input = new UnicodeBuffer().addCodepoints([
		0x28, 0x228, 0x1028, 0x10028, 0x5b, 0x29,
	]);
	const options = { direction: "rtl", script: "cyrl" } as const;
	const fresh = shape(font, input, options);
	shapeInto(font, input, reused, options);
	expect(reused.infos).toEqual(fresh.infos);
	expect(fresh.infos.map((g) => g.glyphId)).toEqual([
		0x28, 0x5b, 0x28, 0x1028, 0x228, 0x29,
	]);
	expect(fresh.infos.map((g) => g.cluster)).toEqual([5, 4, 3, 2, 1, 0]);
});
