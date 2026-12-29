import type { GlyphInfo } from "../../types.ts";
import { frequentJoining, joiningRuns } from "../../unicode/property-data.ts";
import { propertyAt } from "../../unicode/property-ranges.ts";

/**
 * Arabic joining types from Unicode
 */
export enum ArabicJoiningType {
	NonJoining = "U", // Non_Joining
	RightJoining = "R", // Right_Joining (joins on the right)
	DualJoining = "D", // Dual_Joining (joins on both sides)
	JoinCausing = "C", // Join_Causing (like TATWEEL)
	LeftJoining = "L", // Left_Joining (rare)
	Transparent = "T", // Transparent (marks, etc.)
}

/**
 * Action to take for each glyph based on context
 */
export enum JoiningAction {
	None = 0,
	Isol = 1, // Isolated form
	Fina = 2, // Final form
	Medi = 3, // Medial form
	Init = 4, // Initial form
}

/**
 * Arabic joining group for specific shaping behavior
 */
export enum ArabicJoiningGroup {
	None = 0,
	Alaph = 1,
	DalathRish = 2,
	// Add more as needed for Syriac, etc.
}

/**
 * Per-glyph info for Arabic shaping
 */
export interface ArabicGlyphData {
	joiningType: ArabicJoiningType;
	joiningGroup: ArabicJoiningGroup;
	action: JoiningAction;
}

// Unicode ranges for Arabic characters
const ARABIC_START = 0x0600;
const ARABIC_END = 0x06ff;
const ARABIC_SUPPLEMENT_START = 0x0750;
const ARABIC_SUPPLEMENT_END = 0x077f;
const ARABIC_EXTENDED_B_START = 0x0870;
const ARABIC_EXTENDED_A_END = 0x08ff;
const ARABIC_EXTENDED_C_START = 0x10ec0;
const ARABIC_EXTENDED_C_END = 0x10eff;
const ARABIC_PRESENTATION_A_START = 0xfb50;
const ARABIC_PRESENTATION_A_END = 0xfdff;
const ARABIC_PRESENTATION_B_START = 0xfe70;
const ARABIC_PRESENTATION_B_END = 0xfeff;

// Map from lookup table value to ArabicJoiningType
const JOINING_TYPE_MAP: ArabicJoiningType[] = [
	ArabicJoiningType.NonJoining, // 0
	ArabicJoiningType.RightJoining, // 1
	ArabicJoiningType.DualJoining, // 2
	ArabicJoiningType.JoinCausing, // 3
	ArabicJoiningType.LeftJoining, // 4
	ArabicJoiningType.Transparent, // 5
];

/**
 * Check if a codepoint is in Arabic script range
 */
export function isArabic(cp: number): boolean {
	return (
		(cp >= ARABIC_START && cp <= ARABIC_END) ||
		(cp >= ARABIC_SUPPLEMENT_START && cp <= ARABIC_SUPPLEMENT_END) ||
		(cp >= ARABIC_EXTENDED_B_START && cp <= ARABIC_EXTENDED_A_END) ||
		(cp >= ARABIC_EXTENDED_C_START && cp <= ARABIC_EXTENDED_C_END) ||
		(cp >= ARABIC_PRESENTATION_A_START && cp <= ARABIC_PRESENTATION_A_END) ||
		(cp >= ARABIC_PRESENTATION_B_START && cp <= ARABIC_PRESENTATION_B_END)
	);
}

/**
 * Get the joining type for a codepoint
 * Based on Unicode Arabic Shaping data
 */
export function getJoiningType(cp: number): ArabicJoiningType {
	return JOINING_TYPE_MAP[getJoiningTypeNumeric(cp)]!;
}

// Numeric constants for fast joining type comparison (avoid string comparison)
const JT_NON_JOINING = 0;
const JT_RIGHT_JOINING = 1;
const JT_DUAL_JOINING = 2;
const JT_JOIN_CAUSING = 3;
const JT_LEFT_JOINING = 4;
const JT_TRANSPARENT = 5;

/**
 * Get the numeric joining type for a codepoint (faster than enum)
 */
function getJoiningTypeNumeric(cp: number): number {
	if (cp >= 0x0600 && cp <= 0x08ff) return frequentJoining[cp - 0x0600]!;
	if (cp >= 0x1800 && cp <= 0x18af)
		return frequentJoining[0x300 + cp - 0x1800]!;
	return cp >= 0xad && cp <= 0x10ffff && Number.isInteger(cp)
		? propertyAt(joiningRuns, cp)
		: JT_NON_JOINING;
}

/**
 * Analyze joining for a sequence of glyphs.
 * Returns the action to take for each glyph.
 */
export function analyzeJoining(infos: GlyphInfo[]): JoiningAction[] {
	const actions = new Array<JoiningAction>(infos.length).fill(
		JoiningAction.None,
	);
	resolveJoining(infos, actions);
	return actions;
}

// The shape plan uses the low four bits for isol, fina, medi and init.
export enum ArabicFeatureMask {
	Isol = 1,
	Fina = 2,
	Medi = 4,
	Init = 8,
	Fin2 = 16,
	Fin3 = 32,
	Med2 = 64,
}

// Each join resolves the two adjacent letters. Transparent marks leave the
// previous letter available, while a non-joining character breaks the connection.
function resolveJoining(
	infos: GlyphInfo[],
	actions?: JoiningAction[],
	shapeTatweel = false,
): void {
	let previous = -1;
	let canJoinNext = false;
	let joinedBefore = false;
	const n = infos.length;
	// A non-joining prefix cannot affect the first letter.
	let i = 0;
	if (actions) {
		while (i < n && infos[i]!.codepoint < ARABIC_START) i++;
	} else {
		while (i < n && infos[i]!.codepoint < ARABIC_START)
			infos[i++]!.mask &= 0xfffffff0;
	}
	for (; i < n; i++) {
		const info = infos[i]!;
		if (!actions) info.mask &= 0xfffffff0;
		// Tatweel has the same Unicode joining type as ZWJ, but its visible
		// glyph can have positional variants in OpenType fonts.
		const type =
			shapeTatweel && info.codepoint === 0x0640
				? JT_DUAL_JOINING
				: getJoiningTypeNumeric(info.codepoint);
		if (type === JT_NON_JOINING) {
			canJoinNext = false;
			continue;
		}
		if (type === JT_TRANSPARENT) continue;
		const joined =
			canJoinNext &&
			(type === JT_DUAL_JOINING ||
				type === JT_RIGHT_JOINING ||
				type === JT_JOIN_CAUSING);
		if (joined && previous >= 0) {
			if (actions)
				actions[previous] = joinedBefore
					? JoiningAction.Medi
					: JoiningAction.Init;
			else {
				const prev = infos[previous]!;
				prev.mask =
					(prev.mask & 0xfffffff0) |
					(joinedBefore ? ArabicFeatureMask.Medi : ArabicFeatureMask.Init);
			}
		}
		if (type !== JT_JOIN_CAUSING) {
			if (actions)
				actions[i] = joined ? JoiningAction.Fina : JoiningAction.Isol;
			else
				info.mask |= joined ? ArabicFeatureMask.Fina : ArabicFeatureMask.Isol;
		}
		// A joining control connects its neighbors but receives no letter form.
		previous = type === JT_JOIN_CAUSING ? -1 : i;
		canJoinNext =
			type === JT_DUAL_JOINING ||
			type === JT_LEFT_JOINING ||
			type === JT_JOIN_CAUSING;
		joinedBefore = joined;
	}
}

/**
 * Get the feature tag for a joining action
 */
export function getFeatureForAction(action: JoiningAction): string | null {
	switch (action) {
		case JoiningAction.Isol:
			return "isol";
		case JoiningAction.Fina:
			return "fina";
		case JoiningAction.Medi:
			return "medi";
		case JoiningAction.Init:
			return "init";
		default:
			return null;
	}
}

/**
 * Get default Arabic features in order
 */
export function getArabicFeatures(): string[] {
	return [
		"ccmp", // Character composition/decomposition
		"locl", // Localized forms
		"isol", // Isolated forms
		"init", // Initial forms
		"medi", // Medial forms
		"fina", // Final forms
		"rlig", // Required ligatures
		"rclt", // Required contextual alternates
		"calt", // Contextual alternates
		"liga", // Standard ligatures
	];
}

// Only the nearest non-transparent neighbor affects joining across a run boundary.
function joiningNeighbor(
	context: number[],
	step: 1 | -1,
): GlyphInfo | undefined {
	for (
		let i = step === 1 ? 0 : context.length - 1;
		i >= 0 && i < context.length;
		i += step
	) {
		const codepoint = context[i]!;
		if (getJoiningTypeNumeric(codepoint) !== JT_TRANSPARENT)
			return { codepoint, mask: 0, glyphId: 0, cluster: 0 };
	}
}

/** Apply joining forms without emitting context glyphs or changing source clusters. */
export function setupArabicMasks(
	infos: GlyphInfo[],
	shapeTatweel = false,
	context?: { preContext: number[]; postContext: number[] },
	syriac = false,
): void {
	if (context && (context.preContext.length || context.postContext.length)) {
		const before = joiningNeighbor(context.preContext, -1);
		const after = joiningNeighbor(context.postContext, 1);
		// Copy references only. The surrounding letters never enter the glyph buffer.
		infos = infos.slice();
		if (before) infos.unshift(before);
		if (after) infos.push(after);
	}
	resolveJoining(infos, undefined, shapeTatweel);
	if (syriac) refineSyriacMasks(infos);
}

// In Syriac, Alaph also has special forms after a right-joining letter
// and before a subsequent letter. Marks do not interrupt these pairs.
export function refineSyriacMasks(infos: GlyphInfo[]): void {
	let previous: GlyphInfo | undefined;
	let previousType = JT_NON_JOINING;
	for (const info of infos) {
		info.mask &= ~0x70;
		const type = getJoiningTypeNumeric(info.codepoint);
		if (type === JT_TRANSPARENT) continue;
		if (previous && previousType === JT_RIGHT_JOINING) {
			const cp = previous.codepoint;
			if (info.codepoint === 0x710) {
				const dalathRish =
					cp === 0x715 || cp === 0x716 || cp === 0x72a || cp === 0x72f;
				info.mask =
					(info.mask & ~0x7f) |
					(dalathRish ? ArabicFeatureMask.Fin3 : ArabicFeatureMask.Fin2);
			}
			if (cp === 0x710 && type !== JT_NON_JOINING && type !== JT_LEFT_JOINING) {
				previous.mask =
					(previous.mask & ~0x7f) |
					(previous.mask & ArabicFeatureMask.Fina
						? ArabicFeatureMask.Med2
						: ArabicFeatureMask.Isol);
			}
		}
		previousType = type;
		previous = info;
	}
}
