import type { GlyphInfo } from "../../types.ts";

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
const ARABIC_EXTENDED_A_START = 0x08a0;
const ARABIC_EXTENDED_A_END = 0x08ff;
const ARABIC_PRESENTATION_A_START = 0xfb50;
const ARABIC_PRESENTATION_A_END = 0xfdff;
const ARABIC_PRESENTATION_B_START = 0xfe70;
const ARABIC_PRESENTATION_B_END = 0xfeff;

// Pre-computed joining type lookup table for Arabic block (0x0600-0x06FF)
// Values: 0=NonJoining, 1=RightJoining, 2=DualJoining, 3=JoinCausing, 4=LeftJoining, 5=Transparent
const JOINING_TYPE_ARABIC_BLOCK = new Uint8Array([
	// 0x0600-0x060F: Number signs and punctuation (NonJoining)
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	// 0x0610-0x061F
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	// 0x0620-0x062F
	0,
	0,
	1,
	1,
	1,
	1,
	2,
	1,
	2,
	1,
	2,
	2,
	2,
	2,
	2,
	1, // 0622-0627=R, 0626/0628=D, 0629=R, 062A-062E=D, 062F=R
	// 0x0630-0x063F
	1,
	1,
	1,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2, // 0630-0632=R, 0633-063F=D
	// 0x0640-0x064F
	3,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	1,
	2,
	2,
	5,
	5,
	5,
	5,
	5, // 0640=C, 0641-0647=D, 0648=R, 0649-064A=D, 064B-064F=T
	// 0x0650-0x065F
	5,
	5,
	5,
	5,
	5,
	5,
	5,
	5,
	5,
	5,
	5,
	5,
	5,
	5,
	5,
	5, // 0650-065F=T
	// 0x0660-0x066F
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	2,
	2, // 066E-066F=D
	// 0x0670-0x067F
	5,
	1,
	1,
	1,
	1,
	1,
	1,
	1,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2, // 0670=T, 0671-0677=R, 0678-067F=D
	// 0x0680-0x068F
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	1,
	1,
	1,
	1,
	1,
	1,
	1,
	1, // 0680-0687=D, 0688-068F=R
	// 0x0690-0x069F
	1,
	1,
	1,
	1,
	1,
	1,
	1,
	1,
	1,
	1,
	2,
	2,
	2,
	2,
	2,
	2, // 0690-0699=R, 069A-069F=D
	// 0x06A0-0x06AF
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2, // 06A0-06AF=D
	// 0x06B0-0x06BF
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2,
	2, // 06B0-06BF=D
	// 0x06C0-0x06CF
	1,
	2,
	2,
	1,
	1,
	1,
	1,
	1,
	1,
	1,
	1,
	1,
	2,
	1,
	2,
	2, // 06C0=R, 06C1-06C2=D, 06C3-06CB=R, 06CC=D, 06CD=R, 06CE-06CF=D
	// 0x06D0-0x06DF
	2,
	2,
	1,
	1,
	0,
	2,
	5,
	5,
	5,
	5,
	5,
	5,
	5,
	5,
	5,
	5, // 06D0-06D1=D, 06D2-06D3=R, 06D4=N, 06D5=D, 06D6-06DF=T
	// 0x06E0-0x06EF
	5,
	5,
	5,
	5,
	5,
	5,
	5,
	5,
	5,
	5,
	5,
	5,
	5,
	5,
	0,
	0, // 06E0-06ED=T, 06EE-06EF=N
	// 0x06F0-0x06FF
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	2,
	2,
	2,
	0,
	0,
	2, // 06FA-06FC=D, 06FF=D
]);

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
		(cp >= ARABIC_EXTENDED_A_START && cp <= ARABIC_EXTENDED_A_END) ||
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
	// Fast path: Arabic block (0x0600-0x06FF) - use lookup table
	if (cp >= 0x0600 && cp <= 0x06ff) {
		return JOINING_TYPE_ARABIC_BLOCK[cp - 0x0600]!;
	}

	// Non-joining: below Arabic range
	if (cp < 0x0600) return JT_NON_JOINING;

	// Syriac block (0x0700-0x074F) - limited support for left-joining
	// SYRIAC LETTER ALAPH (0x0710) and similar are left-joining in Syriac
	if (cp >= 0x0710 && cp <= 0x0712) return JT_LEFT_JOINING;

	// Extended marks (0x08D3-0x08FF)
	if (cp >= 0x08d3 && cp <= 0x08ff) return JT_TRANSPARENT;

	if (cp === 0x200d) return JT_JOIN_CAUSING;

	// Phags-pa letters join on both sides except superfixed ra.
	if (cp >= 0xa840 && cp <= 0xa871) return JT_DUAL_JOINING;
	if (cp === 0xa872) return JT_LEFT_JOINING;

	// Default: NonJoining
	return JT_NON_JOINING;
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

/** Apply joining forms without allocating an intermediate actions array. */
export function setupArabicMasks(
	infos: GlyphInfo[],
	shapeTatweel = false,
): void {
	resolveJoining(infos, undefined, shapeTatweel);
}
