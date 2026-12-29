import type { GlyphInfo } from "../types.ts";
import { compositionRows } from "./normalization-data.ts";
import { combiningRuns } from "./property-data.ts";
import { propertyAt } from "./property-ranges.ts";

/**
 * Normalization mode for shaping
 */
export enum NormalizationMode {
	/** No normalization */
	None = 0,
	/** Decompose (NFD-like) */
	Decompose = 1,
	/** Compose (NFC-like) */
	Compose = 2,
	/** Auto-detect based on script */
	Auto = 3,
}

/** Unicode canonical combining class. Unassigned characters have class zero. */
export function getCombiningClass(cp: number): number {
	if (cp < 0x300 || cp > 0x10ffff || !Number.isInteger(cp)) return 0;
	return propertyAt(combiningRuns, cp);
}

/**
 * Reorder combining marks according to canonical combining class
 * @param infos Array of glyph information objects (modified in place)
 */
export function reorderMarks(infos: GlyphInfo[]): void {
	let start = 0;
	let previous = 0;
	for (let i = 0; i < infos.length; i++) {
		const info = infos[i];
		const ccc = info ? getCombiningClass(info.codepoint) : 0;
		if (!ccc) {
			start = i + 1;
		} else if (ccc < previous) {
			// Insert short, out-of-order marks without allocating. The largest
			// class stays at the end until the next starter or gap.
			if (i - start < 32) {
				let j = i;
				do {
					infos[j] = infos[j - 1]!;
					j--;
				} while (j > start && getCombiningClass(infos[j - 1]!.codepoint) > ccc);
				infos[j] = info!;
				continue;
			}
			i = orderLongRun(infos, start, i);
			start = i + 1;
			previous = 0;
			continue;
		}
		previous = ccc;
	}
}

// Combining classes fit in a byte. Place equal classes in input order and
// stop at the next starter. Returns the index of that starter or the end.
function orderLongRun(infos: GlyphInfo[], start: number, at: number): number {
	let end = at + 1;
	while (
		end < infos.length &&
		infos[end] &&
		getCombiningClass(infos[end]!.codepoint)
	)
		end++;
	const counts = new Uint32Array(256);
	const marks = infos.slice(start, end);
	for (const mark of marks) counts[getCombiningClass(mark.codepoint)]!++;
	let offset = start;
	for (let i = 1; i < counts.length; i++) {
		const count = counts[i]!;
		counts[i] = offset;
		offset += count;
	}
	for (const mark of marks) {
		const ccc = getCombiningClass(mark.codepoint);
		infos[counts[ccc]!++] = mark;
	}
	return end;
}

// Build both directions from the same reversible pairs. A starter such as
// Â can itself be a composition, so retain its full decomposition for Ấ.
const DECOMPOSITIONS = new Map<number, number[]>();
const COMPOSITIONS = new Map<number, Map<number, number>>();
// Normal shaping only needs combining classes. Build the indexes when a
// caller first requests decomposition or composition.
function indexCompositions(): void {
	for (const [mark, text] of compositionRows) {
		let starters = COMPOSITIONS.get(mark);
		if (!starters) {
			starters = new Map();
			COMPOSITIONS.set(mark, starters);
		}
		const pairs = Array.from(text, (c) => c.codePointAt(0)!);
		for (let i = 0; i < pairs.length; i += 2) {
			const base = pairs[i]!;
			const composed = pairs[i + 1]!;
			starters.set(base, composed);
			const prefix = DECOMPOSITIONS.get(base);
			DECOMPOSITIONS.set(composed, prefix ? [...prefix, mark] : [base, mark]);
		}
	}
}

/**
 * Decompose a codepoint if it has a canonical decomposition
 * @param cp Unicode codepoint to decompose
 * @returns Array of decomposed codepoints, or null if character has no decomposition
 */
export function decompose(cp: number): number[] | null {
	if (!DECOMPOSITIONS.size) indexCompositions();
	return DECOMPOSITIONS.get(cp)?.slice() ?? null;
}

/**
 * Try to compose a base character with a combining mark
 * Returns the composed character or null if no composition exists
 * @param base Base character codepoint
 * @param combining Combining mark codepoint
 * @returns Composed character codepoint, or null if no composition exists
 */
export function tryCompose(base: number, combining: number): number | null {
	if (!COMPOSITIONS.size) indexCompositions();
	return COMPOSITIONS.get(combining)?.get(base) ?? null;
}

/**
 * Compose combining marks with their bases where possible (NFC-like)
 */
function composeMarks(infos: GlyphInfo[]): void {
	let starter: GlyphInfo | undefined;
	let previous = 0;
	let write = 0;
	for (const info of infos) {
		const ccc = getCombiningClass(info.codepoint);
		if (ccc === 0) {
			// The decomposition pass can share a starter with the caller.
			starter = {
				glyphId: info.glyphId,
				cluster: info.cluster,
				mask: info.mask,
				codepoint: info.codepoint,
			};
			infos[write++] = starter;
		} else {
			// Only a mark that remains in the output blocks later composition.
			if (starter && ccc > previous) {
				const composed = tryCompose(starter.codepoint, info.codepoint);
				if (composed !== null) {
					starter.codepoint = composed;
					continue;
				}
			}
			infos[write++] = info;
		}
		previous = ccc;
	}
	infos.length = write;
}

/**
 * Apply normalization to glyph infos
 * @param infos Array of glyph information objects
 * @param mode Normalization mode (None, Decompose, Compose, or Auto)
 * @returns Normalized array of glyph information objects
 */
export function normalize(
	infos: GlyphInfo[],
	mode: NormalizationMode,
): GlyphInfo[] {
	if (
		mode !== NormalizationMode.Decompose &&
		mode !== NormalizationMode.Compose &&
		mode !== NormalizationMode.Auto
	)
		return infos;

	if (!DECOMPOSITIONS.size && infos.length) indexCompositions();
	const result: GlyphInfo[] = [];
	for (const info of infos) {
		const parts = DECOMPOSITIONS.get(info.codepoint);
		if (!parts) {
			result.push(info);
			continue;
		}
		for (const codepoint of parts) {
			result.push({
				glyphId: info.glyphId,
				cluster: info.cluster,
				mask: info.mask,
				codepoint,
			});
		}
	}
	reorderMarks(result);
	if (mode === NormalizationMode.Compose) composeMarks(result);
	return result;
}
