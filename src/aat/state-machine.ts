import { aatInsertedGlyphs } from "../buffer/glyph-buffer.ts";
import type {
	ClassTable,
	LigatureEntry,
	MorxContextualSubtable,
	MorxInsertionSubtable,
	MorxLigatureSubtable,
	MorxRearrangementSubtable,
} from "../font/tables/morx.ts";
import { setGlyphSubstitution } from "../shaper/glyph-properties.ts";
import type { GlyphId, GlyphInfo } from "../types.ts";

/** Record a real change even if a later morph restores the original ID. */
export function replaceMorxGlyph(info: GlyphInfo, replacement: GlyphId): void {
	if (replacement !== info.glyphId) setGlyphSubstitution(info, replacement);
}

/**
 * State machine driver for AAT processing
 */
export interface StateMachineContext {
	/** Current position in buffer */
	pos: number;
	/** Mark position (for some operations) */
	mark: number;
	/** Glyph stack for ligatures */
	stack: number[];
}

/**
 * Special class values
 */
const CLASS_END_OF_TEXT = 0;
const CLASS_OUT_OF_BOUNDS = 1;
const CLASS_DELETED_GLYPH = 2;
const _CLASS_END_OF_LINE = 3;

/** The deleted glyph: substituted in by earlier subtables, removed after morx */
export const MORX_DELETED_GLYPH = 0xffff;

/**
 * Get the class value for a glyph from the class table
 * @param classTable - The class lookup table
 * @param glyphId - The glyph ID to look up
 * @returns The class value, or CLASS_OUT_OF_BOUNDS if the glyph is not in the table
 */
export function getGlyphClass(
	classTable: ClassTable,
	glyphId: GlyphId,
): number {
	if (glyphId === MORX_DELETED_GLYPH) {
		return CLASS_DELETED_GLYPH;
	}
	if (glyphId < 0 || glyphId >= classTable.classArray.length) {
		return CLASS_OUT_OF_BOUNDS;
	}
	return classTable.classArray[glyphId] ?? CLASS_OUT_OF_BOUNDS;
}

function transitionLimit(length: number) {
	return (length + 1) * 4 + 16;
}

// Allow a first visit to each DontAdvance state at the current position.
// Limit repeated visits across the run. Ordinary scans need no map.
function retryGuard(length: number) {
	let remaining = transitionLimit(length) - 1;
	let lastVisit: Map<number, number> | undefined;
	return (index: number, state: number) => {
		lastVisit ??= new Map();
		if (lastVisit.get(state) === index) return remaining-- > 0;
		lastVisit.set(state, index);
		return true;
	};
}

/**
 * Process rearrangement subtable to reorder glyphs based on state machine rules
 * @param subtable - The rearrangement subtable containing state machine and rules
 * @param infos - Array of glyph infos to be reordered in place
 */
export function processRearrangement(
	subtable: MorxRearrangementSubtable,
	infos: GlyphInfo[],
	mergeClusters = false,
): void {
	runRearrangement(subtable, infos, mergeClusters);
}

export function runRearrangement(
	subtable: MorxRearrangementSubtable,
	infos: GlyphInfo[],
	mergeClusters: boolean,
	beforeMove?: () => void,
): void {
	const { stateTable } = subtable;
	let state = 0;
	let markFirst = 0;
	let markLast = -1;
	const canStay = retryGuard(infos.length);

	for (let i = 0; i <= infos.length; ) {
		const isEnd = i >= infos.length;
		const glyphClass = isEnd
			? CLASS_END_OF_TEXT
			: getGlyphClass(stateTable.classTable, infos[i]?.glyphId);

		const stateRow = stateTable.stateArray[state];
		if (!stateRow) break;

		const entry = stateRow[glyphClass];
		if (!entry) break;

		const flags = entry.flags;
		if (flags & 0x4000 && !canStay(i, state)) break;

		// Set mark first
		if (flags & 0x8000) {
			markFirst = i;
		}

		// Set mark last
		if (flags & 0x2000) {
			markLast = Math.min(i, infos.length - 1);
		}

		// Perform rearrangement
		const verb = flags & 0x000f;
		if (verb !== 0 && markFirst <= markLast && markLast < infos.length) {
			if (
				rearrangeGlyphs(
					infos,
					markFirst,
					markLast,
					verb,
					mergeClusters,
					beforeMove,
				)
			)
				beforeMove = undefined;
		}

		state = entry.newState;
		if (!(flags & 0x4000) || isEnd) i++;
	}
}

// Each verb moves one or two glyphs from either end of the marked range.
// A negative count reverses that pair. The middle may have any length.
const leftMoves = [0, 1, 0, 1, 2, -2, 0, 0, 1, 1, 2, -2, 2, -2, 2, -2];
const rightMoves = [0, 0, 1, 1, 0, 0, 2, -2, 2, -2, 1, 1, 2, 2, -2, -2];

// Merge whole clusters that cross. During insertion the current input may
// still be waiting to be appended to the output.
function mergeSpan(
	infos: GlyphInfo[],
	first: number,
	last: number,
	current?: GlyphInfo,
): void {
	if (first > last) return;
	let cluster = current?.cluster ?? infos[first]!.cluster;
	for (let i = first; i <= last; i++)
		cluster = Math.min(cluster, infos[i]!.cluster);
	// A previous insertion may have split a vowel into two glyphs. If one
	// moves across a base, its other half still shares its source cluster.
	if (infos[first]!.cluster !== cluster)
		while (first && infos[first - 1]!.cluster === infos[first]!.cluster)
			first--;
	if (infos[last]!.cluster !== cluster)
		while (infos[last + 1]?.cluster === infos[last]!.cluster) last++;
	for (let i = first; i <= last; i++) infos[i]!.cluster = cluster;
	if (current) current.cluster = cluster;
}

function rearrangeGlyphs(
	infos: GlyphInfo[],
	first: number,
	last: number,
	verb: number,
	mergeClusters: boolean,
	beforeMove?: () => void,
): boolean {
	const left = leftMoves[verb];
	const right = rightMoves[verb];
	const l = Math.abs(left);
	const r = Math.abs(right);
	if (last - first + 1 < l + r) return false;
	beforeMove?.();
	if (mergeClusters) mergeSpan(infos, first, last);

	const a = infos[first];
	const b = infos[first + 1];
	const c = infos[last - 1];
	const d = infos[last];
	if (l !== r) infos.copyWithin(first + r, first + l, last + 1 - r);
	if (r) infos[first] = right === 2 ? c : d;
	if (r === 2) infos[first + 1] = right === 2 ? d : c;
	if (l) infos[last] = left === 2 ? b : a;
	if (l === 2) infos[last - 1] = left === 2 ? a : b;
	return true;
}

/**
 * Process contextual substitution subtable to replace glyphs based on context
 * @param subtable - The contextual subtable containing state machine and substitution tables
 * @param infos - Array of glyph infos to be modified in place with contextual substitutions
 */
export function processContextual(
	subtable: MorxContextualSubtable,
	infos: GlyphInfo[],
): void {
	const { stateTable, substitutionTable } = subtable;
	let state = 0;
	let mark: GlyphInfo | undefined;
	const canStay = retryGuard(infos.length);

	for (let i = 0; i <= infos.length; ) {
		const current = infos[i];
		const glyphClass = current
			? getGlyphClass(stateTable.classTable, current.glyphId)
			: CLASS_END_OF_TEXT;
		const entry = stateTable.stateArray[state]?.[glyphClass];
		if (!entry) break;
		if (entry.flags & 0x4000 && !canStay(i, state)) break;

		// The first glyph is the implicit mark during traversal. At end of
		// text, CoreText requires an explicit mark for either substitution.
		const marked = mark ?? (current && infos[0]);
		if (marked && entry.markIndex !== 0xffff) {
			const replacement = substitutionTable[entry.markIndex]?.get(
				marked.glyphId,
			);
			if (replacement) replaceMorxGlyph(marked, replacement);
		}

		const target = current ?? (mark && infos[i - 1]);
		if (target && entry.currentIndex !== 0xffff) {
			const replacement = substitutionTable[entry.currentIndex]?.get(
				target.glyphId,
			);
			if (replacement) replaceMorxGlyph(target, replacement);
		}
		if (entry.flags & 0x8000) mark = current;
		state = entry.newState;
		if (!(entry.flags & 0x4000) || !current) i++;
	}
}

/**
 * Process ligature subtable to combine multiple glyphs into ligatures
 * @param subtable - The ligature subtable containing state machine, actions, and component tables
 * @param infos - Array of glyph infos to process
 * @returns New array of glyph infos with ligatures applied and component glyphs removed
 */
export function processLigature(
	subtable: MorxLigatureSubtable,
	infos: GlyphInfo[],
): GlyphInfo[] {
	const deleted = ligatureDeletions(subtable, infos, true);
	return infos.filter((_, index) => !deleted.has(index));
}

// Other morx subtables still need to see the deleted class. Only the
// standalone driver above compacts the result immediately.
export function ligatureDeletions(
	subtable: MorxLigatureSubtable,
	infos: GlyphInfo[],
	mergeClusters: boolean,
): Set<number> {
	const { stateTable, ligatureActions, components, ligatures } = subtable;
	let state = 0;
	const stack: number[] = [];
	const deleted = new Set<number>();

	const canStay = retryGuard(infos.length);
	for (let i = 0; i <= infos.length; ) {
		const isEnd = i >= infos.length;
		const glyphClass = isEnd
			? CLASS_END_OF_TEXT
			: deleted.has(i)
				? CLASS_DELETED_GLYPH
				: getGlyphClass(stateTable.classTable, infos[i]?.glyphId);

		const stateRow = stateTable.stateArray[state];
		if (!stateRow) break;

		const entry = stateRow[glyphClass] as LigatureEntry | undefined;
		if (!entry) break;
		if (entry.flags & 0x4000 && !canStay(i, state)) break;

		// Push the current position onto the component stack
		if (entry.flags & 0x8000 && !isEnd) {
			// A DontAdvance transition may mark the same glyph again. AAT keeps
			// only one copy of that position on the component stack.
			if (stack[stack.length - 1] !== i) {
				if (stack.length >= 64) stack.shift();
				stack.push(i);
			}
		}

		// Perform ligature action chain
		if (entry.flags & 0x2000 && entry.ligActionIndex < ligatureActions.length) {
			let actionIndex = entry.ligActionIndex;
			let ligatureIndex = 0;
			// Walk the stack with a cursor. Stored ligatures remain at their
			// component position until a later action consumes them.
			let cursor = stack.length;

			while (actionIndex < ligatureActions.length) {
				const action = ligatureActions[actionIndex];
				if (action === undefined) break;

				const last = (action & 0x80000000) !== 0;
				const store = (action & 0x40000000) !== 0;
				const componentOffset = ((action & 0x3fffffff) << 2) >> 2; // Sign extend

				if (cursor === 0) {
					// Match HarfBuzz's recovery for a malformed action chain.
					stack.length = 0;
					break;
				}
				const stackIdx = stack[--cursor];
				if (stackIdx === undefined || stackIdx >= infos.length) break;

				// The offset is added to the popped glyph's id to index the
				// component table (per the morx spec; matches HarfBuzz).
				const glyphId = infos[stackIdx]?.glyphId;
				if (glyphId === undefined) break;
				const componentIndex = glyphId + componentOffset;
				if (componentIndex < 0 || componentIndex >= components.length) break;
				const component = components[componentIndex];
				if (component === undefined) break;
				ligatureIndex += component;

				// Both the store flag and the final action emit a ligature.
				if (store || last) {
					const ligature = ligatures[ligatureIndex];
					const target = infos[stackIdx];
					if (!target || ligature === undefined) break;

					if (mergeClusters)
						mergeSpan(infos, stackIdx, stack[stack.length - 1]!);
					// Remove every component after the stored ligature. Truncating
					// the stack leaves the new ligature available to later actions.
					for (let j = stack.length - 1; j > cursor; j--) {
						const deletedIndex = stack[j];
						if (deletedIndex === undefined) continue;
						deleted.add(deletedIndex);
					}
					replaceMorxGlyph(target, ligature);
					stack.length = cursor + 1;
				}

				if (last) break;
				actionIndex++;
			}
		}

		state = entry.newState;
		if (!(entry.flags & 0x4000) || isEnd) {
			i++;
		}
	}

	return deleted;
}

/**
 * Process insertion subtable to insert additional glyphs before or after existing glyphs
 * @param subtable - The insertion subtable containing state machine and insertion glyph table
 * @param infos - Array of glyph infos to process
 * @returns New array of glyph infos with inserted glyphs added at specified positions
 */
export function processInsertion(
	subtable: MorxInsertionSubtable,
	infos: GlyphInfo[],
	mergeClusters = false,
): GlyphInfo[] {
	const { stateTable, insertionGlyphs } = subtable;
	const result: GlyphInfo[] = [];
	const pending: GlyphInfo[] = [];
	let state = 0;
	let markIndex: number | undefined;
	let afterMark: { glyph: GlyphInfo; insertions: GlyphInfo[] } | undefined;
	let i = 0;
	// Moving past an inserted glyph advances the state machine without
	// changing the original input index. Emitting glyphs alone does neither.
	let advances = 0;
	const canStay = retryGuard(infos.length);
	// Preserve the output bound independently of traversal. Each action
	// can add up to 31 glyphs at both the current and marked positions.
	let remaining = transitionLimit(infos.length) * 2 * 0x1f;

	function mergeInsertion(first: number, current: GlyphInfo, before = false) {
		const last = result.length - 1;
		const source = current.cluster;
		mergeSpan(
			result,
			first,
			last,
			before && result[last]?.cluster !== source ? undefined : current,
		);
		if (current.cluster === source) return;
		// The rest of this cluster may still be awaiting a transition,
		// first on the insertion stack, then in the original input.
		for (let j = pending.length - 2; j >= 0; j--) {
			if (pending[j]!.cluster !== source) return;
			pending[j]!.cluster = current.cluster;
		}
		for (let j = pending.length ? i : i + 1; infos[j]?.cluster === source; j++)
			infos[j]!.cluster = current.cluster;
	}

	function inserted(start: number, count: number, source: GlyphInfo) {
		if (
			!count ||
			count > remaining ||
			start === 0xffff ||
			start + count > insertionGlyphs.length
		)
			return null;
		remaining -= count;
		const glyphs: GlyphInfo[] = [];
		for (let j = 0; j < count; j++) {
			const info = {
				glyphId: insertionGlyphs[start + j],
				cluster: source.cluster,
				mask: source.mask,
				codepoint: 0,
			};
			aatInsertedGlyphs.add(info);
			glyphs.push(info);
		}
		return glyphs;
	}

	while (true) {
		const current = pending.length ? pending[pending.length - 1] : infos[i];
		const glyphClass = current
			? getGlyphClass(stateTable.classTable, current.glyphId)
			: CLASS_END_OF_TEXT;
		const entry = stateTable.stateArray[state]?.[glyphClass];
		if (!entry) break;
		const { flags } = entry;
		const stay = (flags & 0x4000) !== 0;
		if (stay) {
			if (!canStay(advances, state)) break;
		} else advances++;
		state = entry.newState;

		// A split vowel selects with its other half. A kashida selects
		// with the glyph it extends.
		const currentIndex = result.length;
		const mark =
			markIndex === undefined ? undefined : (result[markIndex] ?? current);
		const markedCount = flags & 0x1f;
		const insertionMark = markedCount ? (mark ?? infos[0]) : undefined;
		if (insertionMark) {
			const glyphs = inserted(
				entry.markedInsertIndex,
				markedCount,
				flags & 0x1000 ? insertionMark : (current ?? insertionMark),
			);
			if (glyphs) {
				// The output slot starts at zero and stays fixed until SetMark.
				markIndex ??= 0;
				const before = (flags & 0x0400) !== 0;
				if (markIndex < result.length) {
					const at = before ? markIndex : markIndex + 1;
					if (mergeClusters && current && !(flags & 0x1000)) {
						mergeInsertion(at, current);
						for (const glyph of glyphs) glyph.cluster = current.cluster;
					}
					result.splice(at, 0, ...glyphs);
				} else if (before) {
					result.push(...glyphs);
				} else {
					// A DontAdvance transition can mark a glyph before it is output.
					afterMark = {
						glyph: insertionMark,
						insertions: afterMark
							? glyphs.concat(afterMark.insertions)
							: glyphs,
					};
				}
			}
		}
		if (!current) break;
		if (flags & 0x8000) {
			// A marked insertion can fill the position saved by SetMark.
			markIndex = currentIndex;
		}

		const glyphs = inserted(
			entry.currentInsertIndex,
			(flags >> 5) & 0x1f,
			flags & 0x2000 || flags & 0x8000 ? current : (mark ?? current),
		);
		const before = (flags & 0x0800) !== 0;
		if (stay && !glyphs) continue;
		if (
			mergeClusters &&
			glyphs &&
			mark &&
			markIndex !== undefined &&
			markIndex < result.length &&
			!(flags & 0x2000)
		) {
			mergeInsertion(markIndex, current, before);
			for (const glyph of glyphs) glyph.cluster = mark.cluster;
		}

		if (!stay || !before) {
			if (pending.length) pending.pop();
			else i++;
		}
		if (stay) {
			// Keep the same slot. Before insertions fill it immediately.
			// After insertions follow the current glyph when it advances.
			pending.push(...glyphs!.reverse());
			if (!before) pending.push(current);
			continue;
		}
		if (glyphs && before) result.push(...glyphs);
		result.push(current);
		if (current === afterMark?.glyph) {
			result.push(...afterMark.insertions);
			afterMark = undefined;
		}
		if (glyphs && !before) result.push(...glyphs);
	}

	// Keep unprocessed input intact on an invalid state or a transition loop.
	while (pending.length) result.push(pending.pop()!);
	for (; i < infos.length; i++) result.push(infos[i]);
	return result;
}
