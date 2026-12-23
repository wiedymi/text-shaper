/**
 * Bidi character mirroring
 * Port of bidi-js mirroring.js
 */

import data from "./mirroring.gen.ts";
import { forEachCharacterPair } from "./parse-character-map.ts";

// The generated pairs are all in the BMP. Give each populated block
// of 64 characters a page and share the zero page for all empty blocks.
const pageShift = 6;
const pageSize = 1 << pageShift;
let mirrors: ReturnType<typeof buildMirrors> | undefined;

function buildMirrors() {
	const pages = new Uint16Array(0x10000 >>> pageShift);
	let pageCount = 1;
	const pairs: number[] = [];
	forEachCharacterPair(data, (a, b) => {
		if (!pages[a >>> pageShift]) pages[a >>> pageShift] = pageCount++;
		if (!pages[b >>> pageShift]) pages[b >>> pageShift] = pageCount++;
		pairs.push(a, b);
	});
	const values = new Uint16Array(pageCount * pageSize);
	function index(cp: number): number {
		return (pages[cp >>> pageShift]! << pageShift) | (cp & (pageSize - 1));
	}
	for (let i = 0; i < pairs.length; i += 2) {
		const a = pairs[i]!,
			b = pairs[i + 1]!;
		values[index(a)] = b;
		values[index(b)] = a;
	}
	return function lookup(cp: number): number {
		if ((cp & 0xffff) !== cp) {
			// Validate out-of-range and fractional input as String.fromCodePoint does.
			String.fromCodePoint(cp);
			return cp;
		}
		return values[index(cp)]! || cp;
	};
}

export function mirrorLookup() {
	mirrors ??= buildMirrors();
	return mirrors;
}

/** Get the mirror of a single character, or null when none exists. */
export function getMirroredCharacter(char: string): string | null {
	if (char?.length !== 1) return null;
	const cp = char.charCodeAt(0);
	const mirror = mirrorLookup()(cp);
	return mirror === cp ? null : String.fromCharCode(mirror);
}

/**
 * Given a string and its resolved embedding levels, build a map of indices to replacement chars
 * for any characters in right-to-left segments that have defined mirrored characters.
 * @param string Text string to process
 * @param embeddingLevels Resolved embedding levels from getEmbeddingLevels
 * @param start Start index (defaults to 0)
 * @param end End index (defaults to string length - 1)
 * @returns Map of character indices to their mirrored replacements
 */
export function getMirroredCharactersMap(
	string: string,
	embeddingLevels: Uint8Array,
	start?: number,
	end?: number,
): Map<number, string> {
	const strLen = string.length;
	start = Math.max(0, start == null ? 0 : +start);
	end = Math.min(strLen - 1, end == null ? strLen - 1 : +end);

	const map = new Map<number, string>();
	for (let i = start; i <= end; i++) {
		if (embeddingLevels[i] & 1) {
			// only odd (rtl) levels
			const mirror = getMirroredCharacter(string[i]);
			if (mirror !== null) {
				map.set(i, mirror);
			}
		}
	}
	return map;
}
