/**
 * Bidi reordering
 * Port of bidi-js reordering.js
 */

import { getBidiCharType, TRAILING_TYPES } from "./char-types.ts";
import type { EmbeddingLevelsResult } from "./embedding-levels.ts";
import { getMirroredCharacter } from "./mirroring.ts";

/**
 * Given a start and end denoting a single line within a string, and a set of precalculated
 * bidi embedding levels, produce a list of segments whose ordering should be flipped, in sequence.
 * @param string Text string to process
 * @param embeddingLevelsResult Result from getEmbeddingLevels
 * @param start Start index (defaults to 0)
 * @param end End index (defaults to string length - 1)
 * @returns Array of segment ranges [start, end] to be reversed
 */
export function getReorderSegments(
	string: string,
	embeddingLevelsResult: EmbeddingLevelsResult,
	start?: number,
	end?: number,
): Array<[number, number]> {
	const strLen = string.length;
	let startPos = Math.max(0, Math.trunc(start ?? 0));
	let endPos = Math.min(strLen - 1, Math.trunc(end ?? strLen - 1));
	// Leave a character in place if only one UTF-16 unit is in the range.
	if (startPos > 0 && string.codePointAt(startPos - 1)! > 0xffff) startPos++;
	if (string.codePointAt(endPos)! > 0xffff) endPos--;

	const segments: Array<[number, number]> = [];
	for (let i = 0; i < embeddingLevelsResult.paragraphs.length; i++) {
		const paragraph = embeddingLevelsResult.paragraphs[i]!;
		const lineStart = Math.max(startPos, paragraph.start);
		const lineEnd = Math.min(endPos, paragraph.end);
		if (lineStart < lineEnd) {
			// Local slice for mutation
			const lineLevels = embeddingLevelsResult.levels.slice(
				lineStart,
				lineEnd + 1,
			);

			// 3.4 L1.4: Reset any sequence of whitespace characters and/or isolate formatting characters at the
			// end of the line to the paragraph level.
			for (let i = lineEnd; i >= lineStart; i--) {
				// A retained boundary neutral can occupy two UTF-16 units.
				const pair = i > lineStart && string.codePointAt(i - 1)! > 0xffff;
				const char = pair ? string.slice(i - 1, i + 1) : string[i];
				if (char === undefined || !(getBidiCharType(char) & TRAILING_TYPES))
					break;
				lineLevels[i - lineStart] = paragraph.level;
				if (pair) lineLevels[--i - lineStart] = paragraph.level;
			}

			// L2. From the highest level found in the text to the lowest odd level on each line, including intermediate levels
			// not actually present in the text, reverse any contiguous sequence of characters that are at that level or higher.
			let maxLevel = paragraph.level;
			let minOddLevel = Infinity;
			for (let i = 0; i < lineLevels.length; i++) {
				const level = lineLevels[i] ?? 0;
				if (level > maxLevel) maxLevel = level;
				if (level < minOddLevel) minOddLevel = level | 1;
				// L2 reverses both units of a pair together once per level
				// down to an odd level. Pre-flip pairs at odd levels only.
				const index = lineStart + i;
				if (level & 1 && string.codePointAt(index)! > 0xffff)
					segments.push([index, index + 1]);
			}
			for (let lvl = maxLevel; lvl >= minOddLevel; lvl--) {
				for (let i = 0; i < lineLevels.length; i++) {
					const level = lineLevels[i] ?? 0;
					if (level >= lvl) {
						const segStart = i;
						while (i + 1 < lineLevels.length) {
							const nextLevel = lineLevels[i + 1] ?? 0;
							if (nextLevel < lvl) break;
							i++;
						}
						if (i > segStart) {
							segments.push([segStart + lineStart, i + lineStart]);
						}
					}
				}
			}
		}
	}
	return segments;
}

/**
 * Get the reordered string with bidi segments reversed
 * @param string Text string to reorder
 * @param embedLevelsResult Result from getEmbeddingLevels
 * @param start Start index (defaults to 0)
 * @param end End index (defaults to string length - 1)
 * @returns Reordered string with BiDi applied
 */
export function getReorderedString(
	string: string,
	embedLevelsResult: EmbeddingLevelsResult,
	start?: number,
	end?: number,
): string {
	const indices = getReorderedIndices(string, embedLevelsResult, start, end);
	const chars = new Array<string>(indices.length);
	for (let i = 0; i < indices.length; i++) {
		const charIndex = indices[i] ?? 0;
		const level = embedLevelsResult.levels[charIndex] ?? 0;
		const originalChar = string[charIndex] ?? "";
		if (level & 1) {
			const mirrored = getMirroredCharacter(originalChar);
			chars[i] = mirrored ?? originalChar;
		} else {
			chars[i] = originalChar;
		}
	}
	return chars.join("");
}

/**
 * Get an array with character indices in their new bidi order
 * @param string Text string to process
 * @param embedLevelsResult Result from getEmbeddingLevels
 * @param start Start index (defaults to 0)
 * @param end End index (defaults to string length - 1)
 * @returns Array mapping new positions to original character indices
 */
export function getReorderedIndices(
	string: string,
	embedLevelsResult: EmbeddingLevelsResult,
	start?: number,
	end?: number,
): number[] {
	const segments = getReorderSegments(string, embedLevelsResult, start, end);
	// Fill an array with indices
	const indices: number[] = [];
	for (let i = 0; i < string.length; i++) {
		indices[i] = i;
	}
	// Reverse each segment in order
	for (let i = 0; i < segments.length; i++) {
		const segment = segments[i]!;
		for (let a = segment[0], b = segment[1]; a < b; a++, b--) {
			const value = indices[a]!;
			indices[a] = indices[b]!;
			indices[b] = value;
		}
	}
	return indices;
}
