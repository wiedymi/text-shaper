import {
	aatInsertedGlyphs,
	GlyphBuffer,
	markAttachmentParents,
	reorderedSources,
	substitutedControls,
} from "../buffer/glyph-buffer.ts";
import type { Font } from "../font/font.ts";
import {
	getExtenderGlyphs,
	getExtensionMods,
	getJstfPriorities,
	getShrinkageMods,
} from "../font/tables/jstf.ts";
import {
	ArabicJoiningType,
	getJoiningType,
	isArabic,
} from "../shaper/complex/arabic.ts";
import { isIgnorable } from "../shaper/glyph-properties.ts";
import {
	ClusterLevel,
	Direction,
	type GlyphId,
	type GlyphInfo,
	type Tag,
	tag,
} from "../types.ts";
import {
	analyzeLineBreaksFromCodepoints,
	getLineBreakClass,
	LineBreakClass,
} from "../unicode/line-break.ts";

/**
 * Justification mode
 */
export enum JustifyMode {
	/** Shrink text to fit */
	Shrink = "shrink",
	/** Extend text to fit */
	Extend = "extend",
	/** Auto-select based on delta */
	Auto = "auto",
}

/**
 * Justification options
 */
export interface JustifyOptions {
	/** Target line width */
	targetWidth: number;
	/** Script tag */
	script?: Tag;
	/** Language tag */
	language?: Tag;
	/** Justification mode */
	mode?: JustifyMode;
	/** Maximum priority level to use (0-based) */
	maxPriority?: number;
	/** Enable Kashida spacing between joining Arabic clusters with a JSTF extender. */
	enableKashida?: boolean;
	/** Minimum word spacing factor (default: 0.8) */
	minWordSpacingFactor?: number;
	/** Maximum word spacing factor (default: 1.5) */
	maxWordSpacingFactor?: number;
	/** Enable inter-character spacing adjustment */
	enableLetterSpacing?: boolean;
	/** Maximum letter spacing in font units */
	maxLetterSpacing?: number;
}

/**
 * Justification result
 */
export interface JustifyResult {
	/** Whether justification succeeded */
	success: boolean;
	/** Final line width after justification */
	finalWidth: number;
	/** Delta from target (positive = too wide, negative = too narrow) */
	delta: number;
	/** Priority level used */
	priorityLevel: number;
	/** Adjustments applied */
	adjustments: JustifyAdjustment[];
}

/**
 * Individual justification adjustment
 */
export interface JustifyAdjustment {
	type: "spacing" | "kashida" | "lookup";
	/** Glyph indices affected */
	glyphIndices: number[];
	/** Adjustment value */
	value: number;
}

/**
 * Calculate current line width from glyph buffer
 * @param buffer - The glyph buffer to measure
 * @returns Total line width in font units (sum of all xAdvance values)
 */
export function calculateLineWidth(buffer: GlyphBuffer): number {
	let width = 0;
	for (let i = 0; i < buffer.positions.length; i++) {
		const pos = buffer.positions[i]!;
		width += pos.xAdvance;
	}
	return width;
}

/**
 * Justify a shaped glyph buffer to fit a target width
 * @param font - The font containing JSTF and glyph metrics
 * @param buffer - The shaped glyph buffer to justify (modified in place)
 * @param options - Justification options including target width and mode
 * @returns Result containing success status, final width, and applied adjustments
 */
export function justify(
	font: Font,
	buffer: GlyphBuffer,
	options: JustifyOptions,
): JustifyResult {
	const {
		targetWidth,
		script = tag("DFLT"),
		language,
		mode = JustifyMode.Auto,
		maxPriority = 10,
		enableKashida = true,
		minWordSpacingFactor = 0.8,
		maxWordSpacingFactor = 1.5,
		enableLetterSpacing = true,
		maxLetterSpacing = 100,
	} = options;

	const currentWidth = calculateLineWidth(buffer);
	const delta = targetWidth - currentWidth;

	const actualMode = delta > 0 ? JustifyMode.Extend : JustifyMode.Shrink;
	const atTarget = Math.abs(delta) < 1;
	if (atTarget || (mode !== JustifyMode.Auto && mode !== actualMode)) {
		return {
			success: atTarget,
			finalWidth: currentWidth,
			delta: currentWidth - targetWidth,
			priorityLevel: 0,
			adjustments: [],
		};
	}

	const adjustments: JustifyAdjustment[] = [];
	let remainingDelta = delta;
	let priorityLevel = 0;

	// Try JSTF-based justification first
	const jstf = font.jstf;
	if (jstf) {
		const priorities = getJstfPriorities(jstf, script, language);

		for (let i = 0; i < priorities.length && i <= maxPriority; i++) {
			const priority = priorities[i];
			const mods =
				actualMode === JustifyMode.Shrink
					? getShrinkageMods(priority)
					: getExtensionMods(priority);

			// Apply JSTF lookup modifications
			// Note: This would require reshaping with modified lookups
			// For now, we just record the modifications needed
			if (
				mods.enableGsub.length > 0 ||
				mods.disableGsub.length > 0 ||
				mods.enableGpos.length > 0 ||
				mods.disableGpos.length > 0
			) {
				adjustments.push({
					type: "lookup",
					glyphIndices: [],
					value: i,
				});
				priorityLevel = i;
			}
		}

		// Kashida spacing for Arabic
		if (enableKashida && actualMode === JustifyMode.Extend) {
			const extenderGlyphs = getExtenderGlyphs(jstf, script);
			if (extenderGlyphs.length > 0) {
				const kashidaResult = insertKashida(
					buffer,
					extenderGlyphs[0],
					remainingDelta,
					font,
				);
				remainingDelta -= kashidaResult.totalExtension;
				for (const item of kashidaResult.adjustments) adjustments.push(item);
			}
		}
	}

	// Apply word spacing adjustment
	const spaceResult = adjustWordSpacing(
		buffer,
		font.glyphId(0x0020),
		remainingDelta,
		actualMode === JustifyMode.Shrink
			? minWordSpacingFactor
			: maxWordSpacingFactor,
	);
	remainingDelta -= spaceResult.totalAdjustment;
	for (const item of spaceResult.adjustments) adjustments.push(item);

	// Apply letter spacing if still needed
	if (enableLetterSpacing && Math.abs(remainingDelta) >= 1) {
		const letterResult = adjustLetterSpacing(
			buffer,
			remainingDelta,
			maxLetterSpacing,
		);
		adjustments.push(...letterResult.adjustments);
	}

	const finalWidth = calculateLineWidth(buffer);

	return {
		success: Math.abs(finalWidth - targetWidth) < 1,
		finalWidth,
		delta: finalWidth - targetWidth,
		priorityLevel,
		adjustments,
	};
}

/**
 * Add advance at Kashida spacing points for Arabic justification
 * @param buffer - The glyph buffer to extend (modified in place)
 * @param kashidaGlyph - The glyph ID of the Kashida character
 * @param targetExtension - Target width to extend by in font units
 * @param font - The font containing glyph metrics
 * @returns Object containing total extension achieved and list of adjustments
 */
function insertKashida(
	buffer: GlyphBuffer,
	kashidaGlyph: GlyphId,
	targetExtension: number,
	font: Font,
): { totalExtension: number; adjustments: JustifyAdjustment[] } {
	const adjustments: JustifyAdjustment[] = [];
	let totalExtension = 0;

	// Walk letters in logical order. Extend the visual gap between two
	// connected clusters, leaving transparent marks beside their base.
	const insertionPoints: number[] = [];
	const sourceGroups = markAttachmentParents.has(buffer)
		? orderedClusterGroups(buffer)
		: undefined;
	const attachedGroups = attachedClusterGroups(buffer, sourceGroups);
	const groups = attachedGroups !== sourceGroups ? attachedGroups : undefined;
	const rtl = buffer.direction === Direction.RTL;
	let canJoin = false;
	let previousCluster = -1;
	for (
		let i = rtl ? buffer.length - 1 : 0;
		i >= 0 && i < buffer.length;
		i += rtl ? -1 : 1
	) {
		const { codepoint, cluster } = buffer.infos[i]!;
		const type = getJoiningType(codepoint);
		if (type === ArabicJoiningType.Transparent) continue;
		// A zero-width joiner preserves the connection between the letters.
		// It does not create a spacing point on either side by itself.
		if (codepoint === 0x200d && isZeroWidthControl(buffer, i)) continue;
		const arabic = isArabic(codepoint);
		const dual =
			arabic &&
			(type === ArabicJoiningType.DualJoining ||
				type === ArabicJoiningType.JoinCausing);
		if (
			canJoin &&
			cluster !== previousCluster &&
			(dual || (arabic && type === ArabicJoiningType.RightJoining))
		) {
			let point = rtl ? i : i - 1;
			if (!groups || groups[point] !== groups[point + 1]) {
				while (point > 0 && isZeroWidthControl(buffer, point)) point--;
				insertionPoints.push(point);
			}
		}
		canJoin = dual || (arabic && type === ArabicJoiningType.LeftJoining);
		previousCluster = cluster;
	}

	if (insertionPoints.length === 0) {
		return { totalExtension: 0, adjustments: [] };
	}

	// Get Kashida width
	const kashidaWidth = font.advanceWidth(kashidaGlyph);
	if (kashidaWidth <= 0) {
		return { totalExtension: 0, adjustments: [] };
	}

	// Distribute Kashida evenly
	const kashidaPerPoint = Math.ceil(
		targetExtension / kashidaWidth / insertionPoints.length,
	);
	const adjustmentPerPoint = Math.min(
		kashidaPerPoint * kashidaWidth,
		targetExtension / insertionPoints.length,
	);

	for (let i = 0; i < insertionPoints.length; i++) {
		if (totalExtension >= targetExtension) break;

		const point = insertionPoints[i]!;
		// Add Kashida extension via xAdvance
		buffer.positions[point].xAdvance += adjustmentPerPoint;
		totalExtension += adjustmentPerPoint;

		adjustments.push({
			type: "kashida",
			glyphIndices: [point],
			value: adjustmentPerPoint,
		});
	}

	return { totalExtension, adjustments };
}

/**
 * Adjust word spacing (space character width)
 * @param buffer - The glyph buffer to adjust (modified in place)
 * @param spaceGlyph - The glyph ID of the space character
 * @param targetAdjustment - Target total adjustment in font units (positive to expand, negative to shrink)
 * @param limitFactor - Maximum spacing factor relative to original space width (e.g., 1.5 allows 150% of original)
 * @returns Object containing total adjustment achieved and list of adjustments
 */
function adjustWordSpacing(
	buffer: GlyphBuffer,
	spaceGlyph: GlyphId,
	targetAdjustment: number,
	limitFactor: number,
): { totalAdjustment: number; adjustments: JustifyAdjustment[] } {
	const adjustments: JustifyAdjustment[] = [];
	let totalAdjustment = 0;

	// Find all space glyphs
	const spaceIndices: number[] = [];
	let totalSpaceWidth = 0;

	for (let i = 0; i < buffer.infos.length; i++) {
		const info = buffer.infos[i];
		if (
			info &&
			// A substitution can give U+0020 a different glyph and advance.
			(info.codepoint === 0x0020 ||
				(spaceGlyph !== 0 && info.glyphId === spaceGlyph)) &&
			buffer.positions[i].xAdvance > 0
		) {
			spaceIndices.push(i);
			totalSpaceWidth += buffer.positions[i]?.xAdvance;
		}
	}

	if (spaceIndices.length === 0) {
		return { totalAdjustment: 0, adjustments: [] };
	}

	// Use the same scale for every space. A fixed change in font units can
	// exceed the configured limit or turn a narrow space negative.
	const requestedFactor = 1 + targetAdjustment / totalSpaceWidth;
	const factor =
		targetAdjustment > 0
			? Math.min(requestedFactor, Math.max(1, limitFactor))
			: Math.max(requestedFactor, Math.min(1, limitFactor));
	if (factor === 1) return { totalAdjustment: 0, adjustments: [] };

	const { infos, positions } = buffer;
	const groups = orderedClusterGroups(buffer);
	const byAdjustment = new Map<number, number[]>();
	const parents = markAttachmentParents.get(buffer);
	const originShifts = parents && new Float64Array(infos.length);
	const firstSpace = spaceIndices[0]!;
	let group = groups?.[firstSpace] ?? infos[firstSpace]!.cluster;
	let groupShift = 0;
	let nextSpace = 0;
	for (let i = firstSpace; i < infos.length; i++) {
		const key = groups?.[i] ?? infos[i]!.cluster;
		if (key !== group) {
			if (!originShifts && nextSpace === spaceIndices.length) break;
			group = key;
			groupShift = totalAdjustment;
		}
		// Keep the glyphs within each group at their original positions.
		const position = positions[i]!;
		const shift = totalAdjustment - groupShift;
		if (shift) position.xOffset -= shift;
		if (originShifts) originShifts[i] = groupShift;
		if (i !== spaceIndices[nextSpace]) continue;
		nextSpace++;
		const width = position.xAdvance * factor;
		const change = width - position.xAdvance;
		if (change === 0) continue;
		position.xAdvance = width;
		totalAdjustment += change;
		const indices = byAdjustment.get(change);
		if (indices) indices.push(i);
		else byAdjustment.set(change, [i]);
	}
	if (parents && originShifts) keepMarkOrigins(buffer, parents, originShifts);
	for (const [value, glyphIndices] of byAdjustment) {
		adjustments.push({ type: "spacing", glyphIndices, value });
	}

	return { totalAdjustment, adjustments };
}

// Move each attached mark by the same amount as its anchor. Resolve a stack
// once even if line copying or visual order put a child before its parent.
function keepMarkOrigins(
	buffer: GlyphBuffer,
	parents: Map<GlyphInfo, GlyphInfo>,
	originShifts: Float64Array,
): void {
	const { infos, positions } = buffer;
	const indices = new Map(infos.map((info, i) => [info, i]));
	const resolved = new Uint8Array(infos.length);
	const path: number[] = [];
	for (const mark of parents.keys()) {
		let index = indices.get(mark);
		if (index === undefined) continue;
		while (!resolved[index]) {
			resolved[index] = 1;
			const parent = parents.get(infos[index]!);
			const anchor = parent && indices.get(parent);
			if (anchor === undefined) break;
			path.push(index);
			index = anchor;
		}
		const shift = originShifts[index]!;
		for (const i of path) {
			const correction = shift - originShifts[i]!;
			if (correction) positions[i]!.xOffset += correction;
			originShifts[i] = shift;
		}
		path.length = 0;
	}
}

// Hidden formatting controls are retained for mapping back to the text.
// They occupy no space and must not add gaps or lines of their own.
function isZeroWidthControl(buffer: GlyphBuffer, i: number): boolean {
	if (buffer.positions[i].xAdvance !== 0) return false;
	const info = buffer.infos[i];
	return isIgnorable(info.codepoint) && !substitutedControls.has(info);
}

// Character clusters may be reordered. A safe visual boundary needs every
// source cluster on one side to precede every cluster on the other side.
function orderedClusterGroups(buffer: GlyphBuffer): Float64Array | undefined {
	if (buffer.clusterLevel !== ClusterLevel.Characters) return;
	const order = buffer.direction === Direction.RTL ? -1 : 1;
	const { infos } = buffer;
	const reordered = infos.some(
		(info, i) => i > 0 && order * info.cluster < order * infos[i - 1]!.cluster,
	);
	if (!reordered) return;

	const groups = new Float64Array(infos.length);
	let highest = -Infinity;
	for (let i = 1; i < infos.length; i++) {
		highest = Math.max(highest, order * infos[i - 1]!.cluster);
		groups[i] = highest;
	}
	let lowest = Infinity;
	let group = 0;
	for (let i = infos.length - 1; i > 0; i--) {
		lowest = Math.min(lowest, order * infos[i]!.cluster);
		const separate = groups[i]! < lowest;
		groups[i] = group;
		if (separate) group++;
	}
	groups[0] = group;
	return groups;
}

// No gap or line break can cross the visual span of a mark attachment.
function attachedClusterGroups(
	buffer: GlyphBuffer,
	groups: Float64Array | undefined,
): Float64Array | undefined {
	const parents = markAttachmentParents.get(buffer);
	if (!parents) return groups;

	const { infos } = buffer;
	let indices: Map<GlyphInfo, number> | undefined;
	let joined: Float64Array | undefined;
	for (const [mark, parent] of parents) {
		if (mark.cluster === parent.cluster) continue;
		if (!indices) {
			indices = new Map();
			for (let i = 0; i < infos.length; i++) indices.set(infos[i]!, i);
		}
		const child = indices.get(mark);
		const anchor = indices.get(parent);
		if (child === undefined || anchor === undefined) continue;
		if (
			(groups?.[child] ?? mark.cluster) === (groups?.[anchor] ?? parent.cluster)
		)
			continue;

		const first = Math.min(child, anchor);
		joined ??= new Float64Array(infos.length);
		joined[first] = Math.max(joined[first]!, child, anchor);
	}
	if (!joined) return groups;

	let end = 0;
	let group = 0;
	for (let i = 0; i < infos.length; i++) {
		if (
			i > end &&
			(groups?.[i] ?? infos[i]!.cluster) !==
				(groups?.[i - 1] ?? infos[i - 1]!.cluster)
		)
			group++;
		end = Math.max(end, joined[i]!);
		joined[i] = group;
	}
	return joined;
}

/**
 * Adjust letter spacing (inter-character spacing)
 * @param buffer - The glyph buffer to adjust (modified in place)
 * @param targetAdjustment - Target total adjustment in font units (positive to expand, negative to shrink)
 * @param maxAdjustment - Maximum adjustment per gap in font units
 * @returns Object containing total adjustment achieved and list of adjustments
 */
function adjustLetterSpacing(
	buffer: GlyphBuffer,
	targetAdjustment: number,
	maxAdjustment: number,
): { totalAdjustment: number; adjustments: JustifyAdjustment[] } {
	const adjustments: JustifyAdjustment[] = [];

	// Add advance only where it cannot separate glyphs from their anchors.
	const affectedIndices: number[] = [];
	const groups = attachedClusterGroups(buffer, orderedClusterGroups(buffer));
	let previous = -1;
	for (let i = 0; i < buffer.length; i++) {
		if (isZeroWidthControl(buffer, i)) continue;
		if (
			previous >= 0 &&
			(groups?.[previous] ?? buffer.infos[previous].cluster) !==
				(groups?.[i] ?? buffer.infos[i].cluster)
		) {
			affectedIndices.push(previous);
		}
		previous = i;
	}
	if (affectedIndices.length === 0) {
		return { totalAdjustment: 0, adjustments: [] };
	}

	const adjustmentPerGap = targetAdjustment / affectedIndices.length;

	// Clamp to max
	const clampedAdjustment =
		targetAdjustment > 0
			? Math.min(adjustmentPerGap, maxAdjustment)
			: Math.max(adjustmentPerGap, -maxAdjustment);

	for (const i of affectedIndices) {
		buffer.positions[i].xAdvance += clampedAdjustment;
	}
	const totalAdjustment = clampedAdjustment * affectedIndices.length;

	if (totalAdjustment !== 0) {
		adjustments.push({
			type: "spacing",
			glyphIndices: affectedIndices,
			value: clampedAdjustment,
		});
	}

	return { totalAdjustment, adjustments };
}

/**
 * Simple line breaking for multi-line text
 */
export interface LineBreakResult {
	/** Lines in reading order. Glyphs within each line retain visual order. */
	lines: GlyphBuffer[];
	/** Split indices in the input buffer, descending for RTL runs. */
	breakPoints: number[];
}

// Unicode breaking spaces and tab. Keep their own line break classes, so
// spaces with specific widths do not introduce the indirect breaks of U+0020.
function isBreakingSpace(cp: number): boolean {
	return (
		cp === 0x20 ||
		cp === 0x09 ||
		cp === 0x1680 ||
		(cp >= 0x2000 && cp <= 0x200a && cp !== 0x2007) ||
		cp === 0x205f ||
		cp === 0x3000
	);
}

// Map retained source break opportunities to glyph boundaries in reading order.
function preferredSourceBreaks(
	buffer: GlyphBuffer,
	spaceGlyph: GlyphId,
	groups: Float64Array | undefined,
) {
	const { infos, positions } = buffer;
	const rtl = buffer.direction === Direction.RTL;
	const step = rtl ? -1 : 1;
	const offset = rtl ? -1 : 0;
	const end = rtl ? 0 : infos.length;
	const first = rtl ? infos.length : 0;
	const sourceOrder = reorderedSources.get(buffer);

	// Basic Latin words only need breaks after the last space in each run.
	// Punctuation, inserted glyphs and other scripts need source context.
	if (!groups && !sourceOrder) {
		let plain: Uint32Array | null = null;
		let i = first;
		for (; i !== end; i += step) {
			const { codepoint, glyphId } = infos[i + offset]!;
			if (codepoint === 0x20) {
				const next = i + step;
				if (next !== end && infos[next + offset]!.codepoint !== 0x20) {
					plain ??= new Uint32Array(infos.length + 1);
					plain[next] = 1;
				}
			} else {
				const lower = codepoint | 32;
				const alphanumeric =
					(codepoint >= 0x30 && codepoint <= 0x39) ||
					(lower >= 0x61 && lower <= 0x7a);
				if (
					codepoint !== codepoint >>> 0 ||
					codepoint >= 0x80 ||
					!alphanumeric ||
					(spaceGlyph !== 0 && glyphId === spaceGlyph)
				)
					break;
			}
		}
		if (i === end) return plain;
	}
	if (
		!infos.some(
			({ codepoint, glyphId }) =>
				isBreakingSpace(codepoint) ||
				codepoint === 0x200b ||
				codepoint === 0xad ||
				(spaceGlyph !== 0 && glyphId === spaceGlyph),
		)
	)
		return null;

	const codepoints: number[] = [];
	const boundaries = new Uint32Array(infos.length + 1);
	const projected: number[] | undefined =
		groups || sourceOrder ? [] : undefined;
	let preferredBaseTakesMarks = false;
	for (let i = first; i !== end; ) {
		const start = i;
		const group = groups?.[i + offset] ?? infos[i + offset]!.cluster;
		if (projected) projected.length = 0;
		do {
			projected?.push(i + offset);
			i += step;
		} while (
			i !== end &&
			(groups?.[i + offset] ?? infos[i + offset]!.cluster) === group
		);

		// A safe visual group may contain records whose source order differs.
		// Keep its glyph boundary and restore source order only for the rules.
		if (projected && projected.length > 1) {
			projected.sort((a, b) =>
				sourceOrder
					? (sourceOrder.get(infos[a]!) ?? Infinity) -
						(sourceOrder.get(infos[b]!) ?? Infinity)
					: infos[a]!.cluster - infos[b]!.cluster,
			);
		}
		let candidate = false;
		let previousCluster: number | undefined;
		for (let j = start, k = 0; j !== i; j += step, k++) {
			const index = projected?.[k] ?? j + offset;
			const info = infos[index]!;
			let cp = info.codepoint;
			if (cp === 0 && aatInsertedGlyphs.has(info)) continue;
			if (groups && info.cluster !== previousCluster) {
				candidate = false;
				previousCluster = info.cluster;
			}
			const nominal =
				spaceGlyph !== 0 &&
				info.glyphId === spaceGlyph &&
				!isZeroWidthControl(buffer, index);
			const discretionary = cp === 0x200b || cp === 0xad;
			let space = isBreakingSpace(cp);
			const cls: LineBreakClass | undefined =
				nominal || preferredBaseTakesMarks ? getLineBreakClass(cp) : undefined;
			const continuesBase: boolean =
				preferredBaseTakesMarks &&
				(cls === LineBreakClass.CM || cls === LineBreakClass.ZWJ);
			if (nominal && !space && !discretionary && !continuesBase) {
				if (
					cls !== LineBreakClass.GL &&
					cls !== LineBreakClass.WJ &&
					cls !== LineBreakClass.ZWJ
				) {
					cp = 0x20;
					space = true;
				}
			}
			const preferred =
				space ||
				(discretionary && (nominal || positions[index]!.xAdvance === 0));
			// LB9 moves the base's break past its combining marks, even when
			// shaping keeps them in separate clusters. SP and ZW are excluded.
			preferredBaseTakesMarks =
				continuesBase || (preferred && cp !== 0x20 && cp !== 0x200b);
			candidate ||= preferred || continuesBase;
			codepoints.push(cp);
		}
		if (candidate) boundaries[i] = codepoints.length;
	}

	const { breaks } = analyzeLineBreaksFromCodepoints(codepoints);
	for (let i = 0; i < boundaries.length; i++)
		boundaries[i] = breaks[boundaries[i]!]!;
	return boundaries;
}

/**
 * Break shaped text into lines at a given width using simple greedy algorithm
 * @param buffer - The shaped glyph buffer to break into lines
 * @param maxWidth - Maximum line width in font units
 * @param spaceGlyph - Nominal space glyph ID. Supply it to enable word boundary detection.
 * @returns Object containing array of line buffers and break point indices
 */
export function breakIntoLines(
	buffer: GlyphBuffer,
	maxWidth: number,
	spaceGlyph?: GlyphId,
): LineBreakResult {
	const lines: GlyphBuffer[] = [];
	const breakPoints: number[] = [];

	if (buffer.infos.length === 0) {
		return { lines: [], breakPoints: [] };
	}

	// Walk the boundaries in reading order. RTL glyphs are already reversed.
	const rtl = buffer.direction === Direction.RTL;
	const step = rtl ? -1 : 1;
	const offset = rtl ? -1 : 0;
	const end = rtl ? 0 : buffer.length;
	const sourceGroups = orderedClusterGroups(buffer);
	const groups = attachedClusterGroups(buffer, sourceGroups);
	let lineStart = rtl ? buffer.length : 0;
	let firstContentEnd: number | undefined;
	let currentWidth = 0;
	let preferred: Uint32Array | null | undefined;

	for (let i = lineStart; i !== end; ) {
		const start = i;
		const info = buffer.infos[i + offset];
		const cluster = groups?.[i + offset] ?? info.cluster;
		let width = 0;
		do {
			width += buffer.positions[i + offset].xAdvance;
			i += step;
		} while (
			i !== end &&
			(groups?.[i + offset] ?? buffer.infos[i + offset].cluster) === cluster
		);

		// Accept an oversized cluster on its own. Hidden controls stay
		// with the surrounding content even when the line is already full.
		let hidden = width === 0;
		for (let j = start; hidden && j !== i; j += step)
			hidden = isZeroWidthControl(buffer, j + offset);
		if (
			currentWidth + width > maxWidth &&
			firstContentEnd !== undefined &&
			!hidden
		) {
			let breakAt = start;
			if (spaceGlyph !== undefined && preferred === undefined)
				preferred = preferredSourceBreaks(buffer, spaceGlyph, sourceGroups);
			const breaks = preferred;
			if (breaks) {
				// A source break must also separate complete attachment groups.
				const canSplit = (j: number) =>
					breaks[j] &&
					(groups?.[j - 1] ?? buffer.infos[j - 1]!.cluster) !==
						(groups?.[j] ?? buffer.infos[j]!.cluster);
				for (let j = start; ; j -= step) {
					if (canSplit(j)) {
						breakAt = j;
						break;
					}
					if (j === firstContentEnd) break;
				}

				// If no earlier break fits, keep overflowing word separators
				// on this line. Preserve indentation and final whitespace.
				if (info.codepoint === 0x20) {
					const isSeparator = (j: number) => {
						const index = j + offset;
						return (
							buffer.infos[index]!.codepoint === 0x20 ||
							isZeroWidthControl(buffer, index)
						);
					};
					let wordEnd = start;
					while (wordEnd !== lineStart && isSeparator(wordEnd - step))
						wordEnd -= step;
					if (wordEnd !== lineStart && (breakAt - wordEnd) * step >= 0) {
						// A zero-width space or direction mark can occur inside
						// a run of spaces. Keep the last legal break in the run.
						let next = start;
						while (next !== end && isSeparator(next)) next += step;
						if (next !== end) {
							while (next !== start && !canSplit(next)) next -= step;
							if (next !== start) breakAt = next;
						}
					}
				}
			}
			const line = createLineBuffer(buffer, lineStart, breakAt);
			// Only suppress the advance of the extra spaces on the line copy.
			const extra = (breakAt - start) * step;
			for (let j = 0; j < extra; j++)
				line.positions[rtl ? j : line.length - 1 - j]!.xAdvance = 0;
			lines.push(line);
			breakPoints.push(breakAt);
			i = lineStart = breakAt;
			firstContentEnd = undefined;
			currentWidth = 0;
			continue;
		}

		currentWidth += width;
		if (!hidden) firstContentEnd ??= i;
	}

	// Add final line
	lines.push(createLineBuffer(buffer, lineStart, end));

	return { lines, breakPoints };
}

/**
 * Create a new GlyphBuffer from a slice of an existing buffer
 * @param source - The source glyph buffer to copy from
 * @param start - First boundary in reading order
 * @param end - Last boundary in reading order
 * @returns New glyph buffer containing the specified range
 */
function createLineBuffer(
	source: GlyphBuffer,
	start: number,
	end: number,
): GlyphBuffer {
	const lineBuffer = new GlyphBuffer();
	lineBuffer.direction = source.direction;
	lineBuffer.clusterLevel = source.clusterLevel;
	lineBuffer.script = source.script;
	lineBuffer.language = source.language;

	const sourceOrder = reorderedSources.get(source);
	if (sourceOrder) reorderedSources.set(lineBuffer, sourceOrder);
	const sourceParents = markAttachmentParents.get(source);
	const copied = sourceParents && new Map<GlyphInfo, GlyphInfo>();
	const limit = Math.max(start, end);
	for (let i = Math.min(start, end); i < limit; i++) {
		const info = source.infos[i]!;
		const copy = { ...info };
		copied?.set(info, copy);
		if (substitutedControls.has(info)) substitutedControls.add(copy);
		if (info.codepoint === 0 && aatInsertedGlyphs.has(info))
			aatInsertedGlyphs.add(copy);
		if (sourceOrder) {
			const order = sourceOrder.get(info);
			if (order !== undefined) sourceOrder.set(copy, order);
		}
		lineBuffer.infos.push(copy);
		lineBuffer.positions.push({ ...source.positions[i] });
	}

	if (sourceParents && copied) {
		let parents: Map<GlyphInfo, GlyphInfo> | undefined;
		for (const [info, copy] of copied) {
			const parent = sourceParents.get(info);
			const anchor = parent && copied.get(parent);
			if (anchor) {
				parents ??= new Map();
				parents.set(copy, anchor);
			}
		}
		if (parents) markAttachmentParents.set(lineBuffer, parents);
	}

	return lineBuffer;
}

/**
 * Justify all lines in a paragraph to the same width
 * @param font - The font containing JSTF and glyph metrics
 * @param lines - Array of glyph buffers representing lines (modified in place)
 * @param options - Justification options including target width and mode
 * @returns Array of justification results, one per line
 */
export function justifyParagraph(
	font: Font,
	lines: GlyphBuffer[],
	options: JustifyOptions,
): JustifyResult[] {
	const results: JustifyResult[] = [];

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const isLastLine = i === lines.length - 1;

		// Don't justify the last line (or justify less aggressively)
		if (isLastLine) {
			const finalWidth = calculateLineWidth(line);
			results.push({
				success: true,
				finalWidth,
				delta: finalWidth - options.targetWidth,
				priorityLevel: 0,
				adjustments: [],
			});
		} else {
			results.push(justify(font, line, options));
		}
	}

	return results;
}
