import type { GlyphInfo } from "../../types.ts";

/**
 * Indic syllable categories based on Unicode and OpenType spec
 */
export enum IndicCategory {
	X = 0, // Other/Unknown
	C = 1, // Consonant
	V = 2, // Independent vowel
	N = 3, // Nukta
	H = 4, // Halant/Virama
	ZWNJ = 5, // Zero Width Non-Joiner
	ZWJ = 6, // Zero Width Joiner
	M = 7, // Matra (dependent vowel)
	SM = 8, // Syllable modifier (anusvara, visarga)
	A = 9, // Accent mark
	VD = 10, // Vedic mark
	Placeholder = 11, // Placeholder (dotted circle)
	Dotted_Circle = 12, // Explicit dotted circle
	RS = 13, // Repha form
	Coeng = 14, // Coeng (Khmer virama)
	Ra = 15, // Ra consonant (for repha)
	CM = 16, // Consonant modifier
	Symbol = 17, // Symbol
	CS = 18, // Consonant with stacker
}

/**
 * Indic syllabic position
 */
export enum IndicPosition {
	Start = 0,
	RaToBecomeReph = 1,
	PreM = 2,
	PreC = 3,
	BaseC = 4,
	AfterMain = 5,
	AboveC = 6,
	BeforeSub = 7,
	BelowC = 8,
	AfterSub = 9,
	BeforePost = 10,
	PostC = 11,
	AfterPost = 12,
	FinalC = 13,
	SMVD = 14,
	End = 15,
}

/**
 * Per-glyph Indic shaping data
 */
export interface IndicGlyphData {
	category: IndicCategory;
	position: IndicPosition;
	syllableIndex: number;
}

/**
 * Determine if codepoint is in Devanagari range
 */
function isDevanagari(cp: number): boolean {
	return cp >= 0x0900 && cp <= 0x097f;
}

/**
 * Determine if codepoint is in Bengali range
 */
function isBengali(cp: number): boolean {
	return cp >= 0x0980 && cp <= 0x09ff;
}

/**
 * Determine if codepoint is in Gurmukhi range
 */
function isGurmukhi(cp: number): boolean {
	return cp >= 0x0a00 && cp <= 0x0a7f;
}

/**
 * Determine if codepoint is in Gujarati range
 */
function isGujarati(cp: number): boolean {
	return cp >= 0x0a80 && cp <= 0x0aff;
}

/**
 * Determine if codepoint is in Oriya range
 */
function isOriya(cp: number): boolean {
	return cp >= 0x0b00 && cp <= 0x0b7f;
}

/**
 * Determine if codepoint is in Tamil range
 */
function isTamil(cp: number): boolean {
	return cp >= 0x0b80 && cp <= 0x0bff;
}

/**
 * Determine if codepoint is in Telugu range
 */
function isTelugu(cp: number): boolean {
	return cp >= 0x0c00 && cp <= 0x0c7f;
}

/**
 * Determine if codepoint is in Kannada range
 */
function isKannada(cp: number): boolean {
	return cp >= 0x0c80 && cp <= 0x0cff;
}

/**
 * Determine if codepoint is in Malayalam range
 */
function isMalayalam(cp: number): boolean {
	return cp >= 0x0d00 && cp <= 0x0d7f;
}

/**
 * Check if a codepoint is an Indic script
 */
export function isIndic(cp: number): boolean {
	return (
		isDevanagari(cp) ||
		isBengali(cp) ||
		isGurmukhi(cp) ||
		isGujarati(cp) ||
		isOriya(cp) ||
		isTamil(cp) ||
		isTelugu(cp) ||
		isKannada(cp) ||
		isMalayalam(cp)
	);
}

// Compact range covering the frequently visited Indic blocks. Category X
// is zero, so reserve zero for an uninitialized slot.
const categories = new Uint8Array(0x400);

/**
 * Get the Indic category for a codepoint
 */
export function getIndicCategory(cp: number): IndicCategory {
	const index = cp - 0x900;
	if (index < 0 || index >= categories.length || !Number.isInteger(cp))
		return classifyIndic(cp);
	const stored = categories[index];
	if (stored) return stored - 1;
	const category = classifyIndic(cp);
	categories[index] = category + 1;
	return category;
}

function classifyIndic(cp: number): IndicCategory {
	// Zero-width characters
	if (cp === 0x200c) return IndicCategory.ZWNJ;
	if (cp === 0x200d) return IndicCategory.ZWJ;
	if (cp === 0x25cc) return IndicCategory.Dotted_Circle;

	// Devanagari (0900-097F)
	if (isDevanagari(cp)) {
		// Vowel signs (matras)
		if (
			(cp >= 0x093a && cp <= 0x093b) ||
			(cp >= 0x093e && cp <= 0x094c) ||
			(cp >= 0x094e && cp <= 0x094f) ||
			(cp >= 0x0955 && cp <= 0x0957)
		) {
			return IndicCategory.M;
		}
		// Virama
		if (cp === 0x094d) return IndicCategory.H;
		// Nukta
		if (cp === 0x093c) return IndicCategory.N;
		// Anusvara, Visarga, Chandrabindu
		if (cp >= 0x0901 && cp <= 0x0903) return IndicCategory.SM;
		// Vedic marks
		if (cp >= 0x0951 && cp <= 0x0954) return IndicCategory.A;
		// Independent vowels
		if (
			(cp >= 0x0904 && cp <= 0x0914) ||
			cp === 0x0960 ||
			cp === 0x0961 ||
			cp === 0x0972 ||
			(cp >= 0x0976 && cp <= 0x0977)
		) {
			return IndicCategory.V;
		}
		// Consonants
		if (
			(cp >= 0x0915 && cp <= 0x0939) ||
			(cp >= 0x0958 && cp <= 0x095f) ||
			cp === 0x0978 ||
			cp === 0x0979 ||
			cp === 0x097a ||
			(cp >= 0x097b && cp <= 0x097c) ||
			(cp >= 0x097e && cp <= 0x097f)
		) {
			// Ra for repha
			if (cp === 0x0930) return IndicCategory.Ra;
			return IndicCategory.C;
		}
		// Digits and symbols
		if (cp >= 0x0966 && cp <= 0x096f) return IndicCategory.Symbol;
		return IndicCategory.X;
	}

	// Bengali (0980-09FF)
	if (isBengali(cp)) {
		if (
			(cp >= 0x09be && cp <= 0x09c4) ||
			(cp >= 0x09c7 && cp <= 0x09c8) ||
			(cp >= 0x09cb && cp <= 0x09cc) ||
			cp === 0x09d7
		) {
			return IndicCategory.M;
		}
		if (cp === 0x09cd) return IndicCategory.H;
		if (cp === 0x09bc) return IndicCategory.N;
		if (cp >= 0x0981 && cp <= 0x0983) return IndicCategory.SM;
		if (
			(cp >= 0x0985 && cp <= 0x098c) ||
			(cp >= 0x098f && cp <= 0x0990) ||
			(cp >= 0x0993 && cp <= 0x0994) ||
			cp === 0x09e0 ||
			cp === 0x09e1
		) {
			return IndicCategory.V;
		}
		if (
			(cp >= 0x0995 && cp <= 0x09a8) ||
			(cp >= 0x09aa && cp <= 0x09b0) ||
			cp === 0x09b2 ||
			(cp >= 0x09b6 && cp <= 0x09b9) ||
			(cp >= 0x09dc && cp <= 0x09dd) ||
			(cp >= 0x09df && cp <= 0x09e1)
		) {
			if (cp === 0x09b0) return IndicCategory.Ra;
			return IndicCategory.C;
		}
		return IndicCategory.X;
	}

	// Other Indic scripts - simplified handling
	// Tamil, Telugu, Kannada, Malayalam, Gurmukhi, Gujarati, Oriya
	if (
		isGurmukhi(cp) ||
		isGujarati(cp) ||
		isOriya(cp) ||
		isTamil(cp) ||
		isTelugu(cp) ||
		isKannada(cp) ||
		isMalayalam(cp)
	) {
		const offset = cp & 0x7f; // Position within the block
		// Common patterns for Indic scripts
		if (offset >= 0x01 && offset <= 0x03) return IndicCategory.SM; // Anusvara etc
		if (offset >= 0x05 && offset <= 0x14) return IndicCategory.V; // Vowels
		if (offset >= 0x15 && offset <= 0x39) return IndicCategory.C; // Consonants
		if (offset === 0x3c) return IndicCategory.N; // Nukta
		if (offset >= 0x3e && offset <= 0x4c) return IndicCategory.M; // Matras
		if (offset === 0x4d) return IndicCategory.H; // Virama
		return IndicCategory.X;
	}

	return IndicCategory.X;
}

function isJoiner(cp: number): boolean {
	return cp === 0x200c || cp === 0x200d;
}

// A joiner belongs to the following mark unless it follows a halant.
// Inspect each run only at its first joiner.
export function startsBrokenDevanagariRun(
	codepoints: number[],
	i: number,
): boolean {
	const previous = codepoints[i - 1] ?? 0;
	if (isJoiner(previous)) return false;
	const category = getIndicCategory(previous);
	if (category === IndicCategory.SM && codepoints[i] === 0x200c) return false;
	if (category !== IndicCategory.SM && category !== IndicCategory.X)
		return false;
	if (
		category === IndicCategory.X &&
		previous > 0x20 &&
		previous !== 0x964 &&
		previous !== 0x965
	)
		return false;
	let j = i + 1;
	while (isJoiner(codepoints[j] ?? 0)) j++;
	const next = getIndicCategory(codepoints[j] ?? 0);
	return (
		isDevanagari(codepoints[j] ?? 0) &&
		(next === IndicCategory.M ||
			next === IndicCategory.SM ||
			next === IndicCategory.H)
	);
}

/** A final halant or syllable modifier closes the vowel sequence. */
export function startsBrokenIndicSyllable(
	codepoints: number[],
	i: number,
): boolean {
	const cp = codepoints[i]!;
	let previous = codepoints[i - 1] ?? 0;
	if (isDevanagari(cp)) {
		if (previous === 0x964 || previous === 0x965) return true;
		if (cp === 0x93c) {
			if (
				previous === 0x200c ||
				getIndicCategory(previous) === IndicCategory.SM
			)
				return true;
			if (previous === 0x200d) {
				const base = getIndicCategory(codepoints[i - 2] ?? 0);
				return (
					base !== IndicCategory.C &&
					base !== IndicCategory.Ra &&
					base !== IndicCategory.H
				);
			}
		}
		if (
			previous === 0x200c &&
			getIndicCategory(codepoints[i - 2] ?? 0) === IndicCategory.SM
		)
			return true;
		let before = codepoints[i - 2] ?? 0;
		if (isJoiner(previous) && before === 0x94d) {
			previous = before;
			before = codepoints[i - 3] ?? 0;
		}
		// A matra can take its own halant before another vowel.
		if (
			previous === 0x94d &&
			getIndicCategory(before) === IndicCategory.M &&
			getIndicCategory(cp) === IndicCategory.M
		)
			return false;
	}
	const prev = getIndicCategory(previous);
	if (prev !== IndicCategory.H && prev !== IndicCategory.SM) return false;
	const next = getIndicCategory(cp);
	return next === IndicCategory.M || next === IndicCategory.H;
}

/**
 * Syllable structure for Indic scripts
 */
interface Syllable {
	start: number;
	end: number;
	hasReph: boolean;
	baseConsonant: number;
}

/**
 * Find syllable boundaries in the glyph buffer
 */
export function findSyllables(infos: GlyphInfo[]): Syllable[] {
	const syllables: Syllable[] = [];
	const n = infos.length;
	if (n === 0) return syllables;

	let start = 0;

	while (start < n) {
		const syllable = parseSyllable(infos, start);
		syllables.push(syllable);
		start = syllable.end;
	}

	return syllables;
}

/**
 * Parse a single syllable starting at the given position
 */
function parseSyllable(infos: GlyphInfo[], start: number): Syllable {
	const n = infos.length;
	let pos = start;

	// Check for initial consonant cluster with halant
	let baseConsonant = -1;
	let hasReph = false;

	// Look for Ra + H at the start (potential Reph)
	if (pos + 1 < n) {
		const info1 = infos[pos];
		const info2 = infos[pos + 1];
		if (info1 && info2) {
			const cat1 = getIndicCategory(info1.codepoint ?? 0);
			const cat2 = getIndicCategory(info2.codepoint ?? 0);
			const next = getIndicCategory(infos[pos + 2]?.codepoint ?? 0);
			if (
				cat1 === IndicCategory.Ra &&
				cat2 === IndicCategory.H &&
				(next === IndicCategory.C ||
					next === IndicCategory.Ra ||
					(info1.codepoint === 0x930 &&
						infos[pos - 1]?.codepoint !== 0x94d &&
						next === IndicCategory.Dotted_Circle))
			) {
				hasReph = true;
				pos += 2;
			}
		}
	}

	// Find base consonant (last consonant before matras/end)
	let lastConsonant = -1;
	while (pos < n) {
		const info = infos[pos];
		if (!info) {
			pos++;
			continue;
		}
		const cp = info.codepoint ?? 0;
		const cat = getIndicCategory(cp);

		// A dotted circle can start an explicit joined cluster. Without
		// the joiner, the consonant following its halant starts a new syllable.
		const joinedPlaceholder =
			cat === IndicCategory.Dotted_Circle &&
			getIndicCategory(infos[pos + 1]?.codepoint ?? 0) === IndicCategory.H &&
			infos[pos + 2]?.codepoint === 0x200d;
		if (
			cat === IndicCategory.C ||
			cat === IndicCategory.Ra ||
			joinedPlaceholder
		) {
			lastConsonant = pos;
			pos++;
			// Check for nukta
			if (pos < n) {
				const nextInfo = infos[pos];
				if (
					nextInfo &&
					getIndicCategory(nextInfo.codepoint ?? 0) === IndicCategory.N
				) {
					pos++;
				}
			}
			// Check for halant (may continue consonant cluster)
			if (pos < n) {
				const hInfo = infos[pos];
				if (
					hInfo &&
					getIndicCategory(hInfo.codepoint ?? 0) === IndicCategory.H
				) {
					pos++;
					// ZWNJ ends a conjunct. ZWJ requests a half form.
					if (infos[pos]?.codepoint === 0x200c) {
						pos++;
						break;
					}
					if (infos[pos]?.codepoint === 0x200d) pos++;
					continue; // Look for more consonants
				}
			}
			break;
		} else if (cat === IndicCategory.V) {
			// Independent vowel as syllable base
			pos++;
			break;
		} else if (cat === IndicCategory.N) {
			// Standalone nukta - skip
			pos++;
		} else {
			// Non-syllable character, end here
			if (lastConsonant === -1) {
				pos++;
			}
			break;
		}
	}

	baseConsonant = lastConsonant >= 0 ? lastConsonant : start;

	// Consume matras, anusvara, visarga
	while (pos < n) {
		const info = infos[pos];
		if (!info) {
			pos++;
			continue;
		}
		const cp = info.codepoint ?? 0;
		const cat = getIndicCategory(cp);

		if (
			cat === IndicCategory.M ||
			cat === IndicCategory.SM ||
			cat === IndicCategory.A ||
			cat === IndicCategory.N
		) {
			pos++;
		} else if (isJoiner(cp)) {
			// A trailing non-joiner closes the modifier group.
			if (
				cp === 0x200c &&
				getIndicCategory(infos[pos - 1]?.codepoint ?? 0) === IndicCategory.SM
			) {
				pos++;
				break;
			}
			// A joiner before a matra stays in the same syllable. Leave
			// unrelated joiners outside the range moved with the matra.
			let next = pos + 1;
			while (isJoiner(infos[next]?.codepoint ?? 0)) next++;
			const mark = infos[next]?.codepoint ?? 0;
			if (mark !== 0x93f) {
				if (isJoiner(infos[start]?.codepoint ?? 0)) pos = next;
				break;
			}
			pos = next;
		} else if (cat === IndicCategory.H) {
			if (
				cp === 0x94d &&
				getIndicCategory(infos[pos - 1]?.codepoint ?? 0) === IndicCategory.M &&
				(getIndicCategory(infos[pos + 1]?.codepoint ?? 0) === IndicCategory.M ||
					isJoiner(infos[pos + 1]?.codepoint ?? 0))
			) {
				pos++;
				continue;
			}
			// Halant at end (final form)
			pos++;
			break;
		} else {
			break;
		}
	}

	// Ensure we advance at least one position
	if (pos === start) {
		pos = start + 1;
	}

	return {
		start,
		end: pos,
		hasReph,
		baseConsonant,
	};
}

/**
 * Indic feature masks for OpenType features
 */
export const IndicFeatureMask = {
	nukt: 0x0001, // Nukta forms
	akhn: 0x0002, // Akhand forms
	rphf: 0x0004, // Reph forms
	rkrf: 0x0008, // Rakaar forms
	pref: 0x0010, // Pre-base forms
	blwf: 0x0020, // Below-base forms
	abvf: 0x0040, // Above-base forms
	half: 0x0080, // Half forms
	pstf: 0x0100, // Post-base forms
	vatu: 0x0200, // Vattu variants
	cjct: 0x0400, // Conjunct forms
	init: 0x0800, // Initial forms
	pres: 0x1000, // Pre-base substitutions
	abvs: 0x2000, // Above-base substitutions
	blws: 0x4000, // Below-base substitutions
	psts: 0x8000, // Post-base substitutions
} as const;

/**
 * Matra position in syllable
 */
export enum MatraPosition {
	PreBase = 0,
	AboveBase = 1,
	BelowBase = 2,
	PostBase = 3,
}

/**
 * Get matra position based on codepoint
 */
export function getMatraPosition(cp: number): MatraPosition {
	// Devanagari
	if (cp >= 0x0900 && cp <= 0x097f) {
		// Pre-base: ि (093F)
		if (cp === 0x093f) return MatraPosition.PreBase;
		// Above-base: ॅ ॆ े ै (0945-0948)
		if (cp >= 0x0945 && cp <= 0x0948) return MatraPosition.AboveBase;
		// Below-base: ु ू ृ ॄ (0941-0944)
		if (cp >= 0x0941 && cp <= 0x0944) return MatraPosition.BelowBase;
		// Post-base: everything else
		return MatraPosition.PostBase;
	}

	// Bengali
	if (cp >= 0x0980 && cp <= 0x09ff) {
		// Pre-base: ি (09BF)
		if (cp === 0x09bf) return MatraPosition.PreBase;
		// Pre-base split vowels: ে ৈ (09C7-09C8) - left part
		if (cp === 0x09c7 || cp === 0x09c8) return MatraPosition.PreBase;
		// Below-base: ু ূ ৃ ৄ (09C1-09C4)
		if (cp >= 0x09c1 && cp <= 0x09c4) return MatraPosition.BelowBase;
		return MatraPosition.PostBase;
	}

	// Tamil
	if (cp >= 0x0b80 && cp <= 0x0bff) {
		// Pre-base: ெ ே ை (0BC6-0BC8)
		if (cp >= 0x0bc6 && cp <= 0x0bc8) return MatraPosition.PreBase;
		// Above-base: none
		// Below-base: ு ூ (0BC1-0BC2)
		if (cp === 0x0bc1 || cp === 0x0bc2) return MatraPosition.BelowBase;
		return MatraPosition.PostBase;
	}

	// Telugu
	if (cp >= 0x0c00 && cp <= 0x0c7f) {
		// Above-base: ి ీ ె ే ై (0C3E-0C40, 0C46-0C48)
		if ((cp >= 0x0c3e && cp <= 0x0c40) || (cp >= 0x0c46 && cp <= 0x0c48)) {
			return MatraPosition.AboveBase;
		}
		// Below-base: ు ూ ృ ౄ (0C41-0C44)
		if (cp >= 0x0c41 && cp <= 0x0c44) return MatraPosition.BelowBase;
		return MatraPosition.PostBase;
	}

	// Kannada
	if (cp >= 0x0c80 && cp <= 0x0cff) {
		// Above-base: similar to Telugu
		if ((cp >= 0x0cbe && cp <= 0x0cc0) || (cp >= 0x0cc6 && cp <= 0x0cc8)) {
			return MatraPosition.AboveBase;
		}
		if (cp >= 0x0cc1 && cp <= 0x0cc4) return MatraPosition.BelowBase;
		return MatraPosition.PostBase;
	}

	// Malayalam
	if (cp >= 0x0d00 && cp <= 0x0d7f) {
		// Pre-base: െ േ ൈ (0D46-0D48)
		if (cp >= 0x0d46 && cp <= 0x0d48) return MatraPosition.PreBase;
		// Below-base: ു ൂ ൃ (0D41-0D43)
		if (cp >= 0x0d41 && cp <= 0x0d43) return MatraPosition.BelowBase;
		return MatraPosition.PostBase;
	}

	// Gurmukhi
	if (cp >= 0x0a00 && cp <= 0x0a7f) {
		// Pre-base: ਿ (0A3F)
		if (cp === 0x0a3f) return MatraPosition.PreBase;
		// Below-base: ੁ ੂ (0A41-0A42)
		if (cp === 0x0a41 || cp === 0x0a42) return MatraPosition.BelowBase;
		return MatraPosition.PostBase;
	}

	// Gujarati
	if (cp >= 0x0a80 && cp <= 0x0aff) {
		// Pre-base: િ (0ABF)
		if (cp === 0x0abf) return MatraPosition.PreBase;
		// Below-base: ુ ૂ ૃ ૄ (0AC1-0AC4)
		if (cp >= 0x0ac1 && cp <= 0x0ac4) return MatraPosition.BelowBase;
		return MatraPosition.PostBase;
	}

	// Oriya
	if (cp >= 0x0b00 && cp <= 0x0b7f) {
		// Pre-base: ି (0B3F)
		if (cp === 0x0b3f) return MatraPosition.PreBase;
		// Below-base: ୁ ୂ ୃ (0B41-0B43)
		if (cp >= 0x0b41 && cp <= 0x0b43) return MatraPosition.BelowBase;
		return MatraPosition.PostBase;
	}

	return MatraPosition.PostBase;
}

/**
 * Set up masks and syllable indices for Indic shaping
 */
export function setupIndicMasks(
	infos: GlyphInfo[],
	syllables = findSyllables(infos),
): void {
	for (let i = 0; i < syllables.length; i++) {
		const syllable = syllables[i]!;
		setSyllableMasks(infos, syllable, i);
	}
}

function setSyllableMasks(
	infos: GlyphInfo[],
	syllable: Syllable,
	index: number,
): void {
	// Mark syllable boundaries in mask
	for (let j = syllable.start; j < syllable.end; j++) {
		const info = infos[j];
		if (info) {
			// Store syllable index in upper bits
			info.mask = (index & 0xffff) << 16;

			const cat = getIndicCategory(info.codepoint);

			// Nukta - always apply nukt feature
			if (cat === IndicCategory.N) {
				info.mask |= IndicFeatureMask.nukt;
			}

			// Halant handling
			if (cat === IndicCategory.H) {
				// Check position relative to base
				if (j < syllable.baseConsonant) {
					// Pre-base halant - half forms
					info.mask |= IndicFeatureMask.half;
				} else if (j > syllable.baseConsonant) {
					// Post-base halant - below/post forms
					info.mask |= IndicFeatureMask.blwf | IndicFeatureMask.pstf;
				}
			}

			// Consonant handling
			if (cat === IndicCategory.C || cat === IndicCategory.Ra) {
				if (
					j < syllable.baseConsonant ||
					(infos[j + 1]?.codepoint === 0x94d &&
						infos[j + 2]?.codepoint === 0x200d)
				) {
					// Pre-base consonant
					info.mask |= IndicFeatureMask.half | IndicFeatureMask.cjct;
				} else if (j > syllable.baseConsonant) {
					// Post-base consonant
					info.mask |=
						IndicFeatureMask.blwf |
						IndicFeatureMask.pstf |
						IndicFeatureMask.vatu;
				}
			}

			// Reph handling
			if (syllable.hasReph && j < syllable.start + 2) {
				info.mask |= IndicFeatureMask.rphf;
			}

			// Matra handling
			if (cat === IndicCategory.M) {
				const matraPos = getMatraPosition(info.codepoint);
				switch (matraPos) {
					case MatraPosition.PreBase:
						info.mask |= IndicFeatureMask.pref | IndicFeatureMask.pres;
						break;
					case MatraPosition.AboveBase:
						info.mask |= IndicFeatureMask.abvf | IndicFeatureMask.abvs;
						break;
					case MatraPosition.BelowBase:
						info.mask |= IndicFeatureMask.blwf | IndicFeatureMask.blws;
						break;
					case MatraPosition.PostBase:
						info.mask |= IndicFeatureMask.pstf | IndicFeatureMask.psts;
						break;
				}
			}

			// Syllable modifiers (anusvara, visarga)
			if (cat === IndicCategory.SM) {
				info.mask |= IndicFeatureMask.abvs | IndicFeatureMask.psts;
			}
		}
	}
}

/**
 * Reorder glyphs within a syllable for correct visual display
 * This handles:
 * - Moving pre-base matras before the base consonant
 * - Moving reph to its final position
 */
export function reorderIndic(
	infos: GlyphInfo[],
	mergeClusters = false,
	syllables = findSyllables(infos),
): void {
	const preBase: GlyphInfo[] = [];
	for (let i = 0; i < syllables.length; i++) {
		const syllable = syllables[i]!;
		reorderSyllable(infos, syllable, preBase, mergeClusters);
	}
}

/** Finish each syllable before parsing the next. Reordering never moves
 * a glyph across the syllable boundary, so no array of spans is needed. */
export function shapeIndic(infos: GlyphInfo[], mergeClusters: boolean): void {
	const preBase: GlyphInfo[] = [];
	let start = 0,
		index = 0;
	while (start < infos.length) {
		const syllable = parseSyllable(infos, start);
		setSyllableMasks(infos, syllable, index++);
		if (syllable.end > start + 1)
			reorderSyllable(infos, syllable, preBase, mergeClusters);
		start = syllable.end;
	}
}

function reorderSyllable(
	infos: GlyphInfo[],
	syllable: Syllable,
	preBase: GlyphInfo[],
	mergeClusters: boolean,
): void {
	const { start, end, baseConsonant, hasReph } = syllable;
	if (
		mergeClusters &&
		(hasReph || infos[baseConsonant + 1]?.codepoint === 0x93f)
	) {
		const cluster = infos[start]!.cluster;
		for (let j = start + 1; j < end; j++) infos[j]!.cluster = cluster;
	}
	// Partition only this syllable. Splicing each matra shifts the rest of
	// the paragraph and invalidates the indices of the remaining matras.
	let write = baseConsonant + 1;
	for (let i = write; i < end; i++) {
		const info = infos[i];
		if (
			info &&
			getIndicCategory(info.codepoint) === IndicCategory.M &&
			getMatraPosition(info.codepoint) === MatraPosition.PreBase
		) {
			preBase.push(info);
		} else {
			if (write !== i) infos[write] = info!;
			write++;
		}
	}
	if (preBase.length) {
		if (mergeClusters && preBase[0]!.cluster !== infos[start]!.cluster) {
			const cluster = infos[start]!.cluster;
			for (let j = start; j < write; j++) infos[j]!.cluster = cluster;
			for (const glyph of preBase) glyph.cluster = cluster;
		}
		const at = hasReph ? start + 2 : start;
		infos.copyWithin(at + preBase.length, at, write);
		for (let k = 0; k < preBase.length; k++) infos[at + k] = preBase[k]!;
		preBase.length = 0;
	}

	// A final non-joiner precedes the modifier group in visual order.
	const last = infos[end - 1];
	if (last?.codepoint === 0x200c) {
		let at = end - 1;
		while (
			at > start &&
			getIndicCategory(infos[at - 1]?.codepoint ?? 0) === IndicCategory.SM
		)
			at--;
		if (at < end - 1) {
			if (mergeClusters) {
				for (let j = at + 1; j < end; j++)
					infos[j]!.cluster = infos[at]!.cluster;
			}
			infos.copyWithin(at + 1, at, end - 1);
			infos[at] = last;
		}
	}

	// Handle reph movement (Ra + Halant at start moves to end of syllable)
	// Note: In many scripts, reph moves to after the matra
	// This is a simplified implementation - full implementation would check
	// script-specific rules
	if (hasReph && end > start + 2) {
		// Reph is at positions start and start+1 (Ra + Halant)
		// Move to end of syllable, before final consonant markers
		const rephRa = infos[start];
		const rephH = infos[start + 1];

		if (rephRa && rephH) {
			// Find insertion point: after matras, before syllable modifiers
			let rephTarget = end - 1;

			// Adjust for any syllable modifiers at the end
			while (rephTarget > baseConsonant) {
				const targetInfo = infos[rephTarget];
				if (!targetInfo) break;

				const cat = getIndicCategory(targetInfo.codepoint);
				if (cat === IndicCategory.SM || cat === IndicCategory.A) {
					rephTarget--;
				} else {
					break;
				}
			}

			// Only move if target is different from current position
			if (rephTarget > start + 1) {
				infos.copyWithin(start, start + 2, rephTarget + 1);
				infos[rephTarget - 1] = rephRa;
				infos[rephTarget] = rephH;
			}
		}
	}
}
