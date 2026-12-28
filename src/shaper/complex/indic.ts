import type { UnicodeBuffer } from "../../buffer/unicode-buffer.ts";
import type { Font } from "../../font/font.ts";
import { applyLigatureSubst, GsubLookupType } from "../../font/tables/gsub.ts";
import type { GlyphInfo } from "../../types.ts";
import type { ShapePlan } from "../shape-plan.ts";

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

// Canonically decomposable dependent vowels in the supported Indic and
// USE scripts. Independent vowels and letters with a nukta stay intact.
const splitVowels = new Set([
	0x09cb, 0x09cc, 0x0b48, 0x0b4b, 0x0b4c, 0x0bca, 0x0bcb, 0x0bcc, 0x0c48,
	0x0cc0, 0x0cc7, 0x0cc8, 0x0cca, 0x0ccb, 0x0d4a, 0x0d4b, 0x0d4c, 0x0dda,
	0x0ddc, 0x0ddd, 0x0dde, 0x1b3b, 0x1b3d, 0x1b40, 0x1b41, 0x1b43, 0x1112e,
	0x1112f, 0x1134b, 0x1134c, 0x113c5, 0x113c7, 0x113c8, 0x114bb, 0x114bc,
	0x114be, 0x115ba, 0x115bb, 0x11938,
]);

/** Split dependent vowels before ordering their components around the base. */
export function splitIndicVowels(
	font: Font,
	buffer: Pick<UnicodeBuffer, "codepoints" | "clusters">,
) {
	const { codepoints, clusters } = buffer;
	let result: Pick<UnicodeBuffer, "codepoints" | "clusters"> | undefined;
	for (let i = 0; i < codepoints.length; i++) {
		const cp = codepoints[i]!;
		if (splitVowels.has(cp)) {
			const parts = String.fromCodePoint(cp).normalize("NFD");
			let supported = true;
			for (const part of parts) {
				if (!font.glyphId(part.codePointAt(0)!)) {
					supported = false;
					break;
				}
			}
			if (supported) {
				result ??= {
					codepoints: codepoints.slice(0, i),
					clusters: clusters.slice(0, i),
				};
				for (const part of parts) {
					result.codepoints.push(part.codePointAt(0)!);
					result.clusters.push(clusters[i]!);
				}
				continue;
			}
		}
		if (result) {
			result.codepoints.push(cp);
			result.clusters.push(clusters[i]!);
		}
	}
	return result ?? buffer;
}

// Compact range covering the frequently visited Indic blocks. Category X
// is zero, so reserve zero for an uninitialized slot.
const categories = new Uint8Array(0x0d80 - 0x0900);

/**
 * Get the Indic category for a codepoint
 */
export function getIndicCategory(cp: number): IndicCategory {
	if (cp < 0x0900) return IndicCategory.X;
	const index = cp - 0x0900;
	if (index >= categories.length || !Number.isInteger(cp))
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
			(cp >= 0x0955 && cp <= 0x0957) ||
			(cp >= 0x0962 && cp <= 0x0963)
		) {
			return IndicCategory.M;
		}
		// Virama
		if (cp === 0x094d) return IndicCategory.H;
		// Nukta
		if (cp === 0x093c) return IndicCategory.N;
		// Anusvara, Visarga, Chandrabindu
		if ((cp >= 0x0900 && cp <= 0x0903) || cp === 0x0953 || cp === 0x0954)
			return IndicCategory.SM;
		// Vedic marks
		if (cp === 0x0951 || cp === 0x0952) return IndicCategory.A;
		// Independent vowels
		if (
			(cp >= 0x0904 && cp <= 0x0914) ||
			cp === 0x0960 ||
			cp === 0x0961 ||
			(cp >= 0x0972 && cp <= 0x0977)
		) {
			return IndicCategory.V;
		}
		// Consonants
		if (
			(cp >= 0x0915 && cp <= 0x0939) ||
			(cp >= 0x0958 && cp <= 0x095f) ||
			(cp >= 0x0978 && cp <= 0x097f)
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
		if (cp === 0x0ab0) return IndicCategory.Ra;
		if (offset >= 0x15 && offset <= 0x39) return IndicCategory.C; // Consonants
		if (offset === 0x3c) return IndicCategory.N; // Nukta
		if (
			(offset >= 0x3e && offset <= 0x4c) ||
			cp === 0xb56 ||
			cp === 0xb57 ||
			cp === 0xbd7 ||
			cp === 0xc55 ||
			cp === 0xc56 ||
			cp === 0xcd5 ||
			cp === 0xcd6 ||
			cp === 0xd57
		)
			return IndicCategory.M;
		if (offset === 0x4d) return IndicCategory.H; // Virama
		return IndicCategory.X;
	}

	return IndicCategory.X;
}

function isJoiner(cp: number): boolean {
	return cp === 0x200c || cp === 0x200d;
}

// A halant attached to a vowel does not introduce a consonant stack.
function followsMatra(cps: number[], index: number): boolean {
	if (cps[index - 1] === 0x93c) index--;
	return getIndicCategory(cps[index - 1] ?? 0) === IndicCategory.M;
}

// A leading Ra + halant belongs to the broken syllable unless it
// continues a consonant stack. A matra's own halant ends with the vowel.
export function brokenRephStart(cps: number[], i: number): number {
	if (cps[i] === 0x93c) return i;
	const halant = i - (isJoiner(cps[i - 1] ?? 0) ? 2 : 1);
	if (cps[halant] !== 0x94d || cps[halant - 1] !== 0x930) return i;
	if (halant === i - 2 && isJoiner(cps[i]!) && cps[i + 1] === 0x94d) return i;
	let before = halant - 2;
	if (cps[before] === 0x200d) before--;
	return cps[before] === 0x94d && !followsMatra(cps, before) ? i : halant - 1;
}

// A vowel can take a run of joiners. A halant or modifier takes just
// the last one. Inspect at most the first, second and last positions.
export function startsBrokenDevanagariRun(
	cps: number[],
	i: number,
	syllableStart: number,
): boolean {
	const previous = cps[i - 1] ?? 0;
	if (
		isJoiner(previous) &&
		isJoiner(cps[i + 1] ?? 0) &&
		isJoiner(cps[i - 2] ?? 0)
	)
		return false;
	let at = i;
	while (at > 0 && isJoiner(cps[at - 1]!)) at--;
	let end = i + 1;
	while (isJoiner(cps[end] ?? 0)) end++;
	const cp = cps[end] ?? 0;
	if (!isDevanagari(cp)) return false;
	const next = getIndicCategory(cp);
	const prev = getIndicCategory(cps[at - 1] ?? 0);
	const afterHalant = prev === IndicCategory.H && !followsMatra(cps, at - 1);
	// Only a consonant takes an optional ZWJ before the final halant.
	// Else that joiner belongs to the halant and the next sign needs a base.
	const beforeJoiner = getIndicCategory(cps[at - 3] ?? 0);
	const attached =
		beforeJoiner === IndicCategory.C || beforeJoiner === IndicCategory.Ra;
	if (
		prev === IndicCategory.N &&
		at > syllableStart + 1 &&
		cps[at - 2] === 0x200d &&
		cps[at - 3] === 0x94d &&
		next === IndicCategory.M
	)
		return i === at;
	if (
		afterHalant &&
		!(next === IndicCategory.H && cps[at - 3] === 0x94d) &&
		(syllableStart === at - 2 ||
			(cps[at - 2] === 0x200d && !attached) ||
			(cps[at - 2] === 0x200c &&
				getIndicCategory(cps[at - 3] ?? 0) !== IndicCategory.SM)) &&
		isJoiner(cps[at - 2] ?? 0) &&
		cps[at] === 0x200c &&
		(next === IndicCategory.M || next === IndicCategory.H)
	)
		return i === (next === IndicCategory.H ? end - 1 : at);
	const closed = prev === IndicCategory.SM && cps[at] === 0x200c;
	if (next === IndicCategory.M) {
		if (closed || afterHalant) return i === at + 1 && syllableStart !== at;
		return i === at && (prev === IndicCategory.SM || prev === IndicCategory.X);
	}
	if (i !== end - 1 || (next !== IndicCategory.SM && next !== IndicCategory.H))
		return false;
	if (at === i) {
		if (
			prev === IndicCategory.N &&
			cps[at - 2] === 0x200d &&
			cps[at - 3] === 0x94d &&
			next === IndicCategory.H
		)
			return true;
		if (closed) return false;

		return (
			prev === IndicCategory.X ||
			prev === IndicCategory.SM ||
			(next === IndicCategory.H &&
				(prev === IndicCategory.M ||
					((prev === IndicCategory.N || prev === IndicCategory.H) &&
						at > syllableStart + 1 &&
						followsMatra(cps, at - 1))))
		);
	}
	if (afterHalant)
		return (
			next === IndicCategory.H ||
			i > at + 1 ||
			(cps[at] === 0x200c && isJoiner(cps[at - 2] ?? 0) && !attached)
		);
	if (
		prev === IndicCategory.C ||
		prev === IndicCategory.Ra ||
		(prev === IndicCategory.N && cps[at - 2] === 0x930)
	)
		return cps[at] === 0x200c || i > at + 1;
	return true;
}

/** A final halant or syllable modifier closes the vowel sequence. */
export function startsBrokenIndicSyllable(
	codepoints: number[],
	i: number,
	syllableStart = 0,
): boolean {
	const cp = codepoints[i]!;
	let previous = codepoints[i - 1] ?? 0;
	if (isDevanagari(cp)) {
		if (isJoiner(previous) && syllableStart === i - 1 && cp !== 0x93c)
			return false;
		if (
			cp >= 0x900 &&
			cp <= 0x903 &&
			previous >= 0x900 &&
			previous <= 0x903 &&
			i >= syllableStart + 2 &&
			getIndicCategory(codepoints[i - 2]!) === IndicCategory.SM
		)
			return true;
		if (
			previous === 0x964 ||
			previous === 0x965 ||
			previous === 0x950 ||
			previous === 0x970 ||
			previous === 0x971 ||
			((previous === 0x951 || previous === 0x952) &&
				getIndicCategory(cp) === IndicCategory.SM) ||
			(previous > 0x20 &&
				previous <= 0x7e &&
				!(previous >= 0x30 && previous <= 0x39) &&
				previous !== 0x2d)
		)
			return true;
		// Avagraha can take a nukta but cannot serve as a vowel base.
		if (
			previous === 0x93c &&
			codepoints[i - 2] === 0x93d &&
			getIndicCategory(cp) === IndicCategory.M
		)
			return true;
		if (cp === 0x93c) {
			if (
				previous === cp &&
				i >= syllableStart + 2 &&
				((codepoints[i - 2] === cp && codepoints[i - 3] !== 0x930) ||
					getIndicCategory(codepoints[i - 2]!) === IndicCategory.M)
			)
				return true;
			if (
				previous === 0x200c ||
				getIndicCategory(previous) === IndicCategory.SM
			)
				return true;
			if (previous === 0x200d) {
				const base = getIndicCategory(codepoints[i - 2] ?? 0);
				if (base === IndicCategory.H && followsMatra(codepoints, i - 2))
					return true;
				if (base === IndicCategory.N && codepoints[i - 3] === 0x930)
					return false;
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
		if (
			i > syllableStart + 1 &&
			previous === 0x93c &&
			codepoints[i - 2] === 0x200d &&
			codepoints[i - 3] === 0x94d &&
			getIndicCategory(codepoints[i - 4] ?? 0) !== IndicCategory.M &&
			(cp === 0x93c || cp === 0x94d || getIndicCategory(cp) === IndicCategory.M)
		)
			return true;
		let before = codepoints[i - 2] ?? 0;
		if (isJoiner(previous) && before === 0x94d) {
			previous = before;
			before = codepoints[i - 3] ?? 0;
		}
		if (before === 0x93c && i >= syllableStart + 2)
			before = codepoints[i - (isJoiner(codepoints[i - 1] ?? 0) ? 4 : 3)] ?? 0;
		// A matra can take its own halant before another vowel.
		if (
			previous === 0x94d &&
			getIndicCategory(before) === IndicCategory.M &&
			getIndicCategory(cp) === IndicCategory.M
		)
			return false;
	}
	const prev = getIndicCategory(previous);
	if (
		prev !== IndicCategory.H &&
		prev !== IndicCategory.SM &&
		prev !== IndicCategory.A &&
		previous !== 0x93d
	)
		return false;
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

// Test the original order before moving any pre-base vowels.
function endsInHalant(infos: GlyphInfo[], end: number): boolean {
	if (infos[end - 1]?.codepoint === 0x200d) end--;
	if (infos[end - 1]?.codepoint !== 0x94d) return false;
	if (infos[end - 2]?.codepoint === 0x93c) end--;
	return getIndicCategory(infos[end - 2]?.codepoint ?? 0) !== IndicCategory.M;
}

// Check the selected lookups before deciding which consonant is the base.
function formsLigature(
	plan: ShapePlan,
	infos: GlyphInfo[],
	start: number,
	length: number,
	mask = 0,
): boolean {
	let ids: number[] | undefined;
	for (const { lookup, featureMask } of plan.gsubLookups) {
		if (
			lookup.type !== GsubLookupType.Ligature ||
			(mask ? !((featureMask ?? 0) & mask) : featureMask) ||
			!lookup.digest.mayHave(infos[start]!.glyphId)
		)
			continue;
		if (!ids) {
			ids = [];
			for (let i = start; i < start + length; i++) ids.push(infos[i]!.glyphId);
		}
		if (applyLigatureSubst(lookup, ids, 0)?.consumed === length) return true;
	}
	return false;
}

// Telugu requests its reph with a joiner. Other scripts use Ra and halant.
function rephLength(ra: number): number {
	return ra === 0x0c30 ? 3 : 2;
}

function parseSyllable(
	infos: GlyphInfo[],
	start: number,
	afterFinalHalant = endsInHalant(infos, start),
	plan?: ShapePlan,
): Syllable {
	const n = infos.length;
	let pos = start;

	// Only Ra followed by a halant can form a reph.
	const first = infos[start]?.codepoint ?? 0;
	let hasReph = false;
	const halant = infos[start + 1]?.codepoint ?? 0;
	const length = rephLength(first);
	if (
		!afterFinalHalant &&
		(getIndicCategory(first) === IndicCategory.Ra ||
			first === 0x0b30 ||
			first === 0x0cb0 ||
			first === 0x0c30) &&
		getIndicCategory(halant) === IndicCategory.H &&
		(length === 2 || infos[start + 2]?.codepoint === 0x200d)
	) {
		const next = getIndicCategory(infos[start + length]?.codepoint ?? 0);
		const hasBase =
			next === IndicCategory.C ||
			next === IndicCategory.Ra ||
			next === IndicCategory.V ||
			(first === 0x930 &&
				next === IndicCategory.Dotted_Circle &&
				!(
					infos[start + 3]?.codepoint === 0x94d &&
					infos[start + 4]?.codepoint === 0x200d
				));
		hasReph = hasBase;
		if (first !== 0x0930 && first !== 0x09b0) {
			// Only move a sequence covered by the selected font's reph lookups.
			hasReph =
				(hasBase || length === 3) &&
				halant === first + 0x1d &&
				plan !== undefined &&
				formsLigature(plan, infos, start, length, IndicFeatureMask.rphf);
		}
		if (hasReph && hasBase) pos += length;
	}

	// Find base consonant (last consonant before matras/end)
	let lastConsonant = -1;
	if (
		first === 0x25cc &&
		infos[pos + 1]?.codepoint === 0x930 &&
		infos[pos + 2]?.codepoint === 0x94d
	) {
		let k = pos + 3;
		while (isJoiner(infos[k]?.codepoint ?? 0)) k++;
		const cat = getIndicCategory(infos[k]?.codepoint ?? 0);
		if (cat === IndicCategory.M || cat === IndicCategory.H) {
			pos = k;
			lastConsonant = start;
		}
	}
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
		let joinedPlaceholder = false;
		if (cat === IndicCategory.Dotted_Circle && pos === start) {
			let at = pos + 1;
			if (isJoiner(infos[at]?.codepoint ?? 0)) at++;
			while (infos[at]?.codepoint === 0x93c) at++;
			if (getIndicCategory(infos[at]?.codepoint ?? 0) === IndicCategory.H) {
				joinedPlaceholder = infos[at + 1]?.codepoint === 0x200d;
			}
		}
		if (
			cat === IndicCategory.C ||
			cat === IndicCategory.Ra ||
			joinedPlaceholder
		) {
			// A subscript or post-base consonant cannot take the vowel or
			// request a half form from the main consonant.
			if (
				lastConsonant < 0 ||
				!plan ||
				!(
					isBengali(cp) ||
					isTelugu(cp) ||
					isKannada(cp) ||
					(hasReph && first === 0x0b30)
				) ||
				getIndicCategory(infos[pos - 1]!.codepoint) !== IndicCategory.H ||
				!formsLigature(plan, infos, pos - 1, 2)
			)
				lastConsonant = pos;
			pos++;
			if (
				(joinedPlaceholder && isJoiner(infos[pos]?.codepoint ?? 0)) ||
				// Letters with an intrinsic nukta behave like their decomposed
				// equivalents, where the nukta separates the consonant and ZWJ.
				(hasReph &&
					infos[pos]?.codepoint === 0x200d &&
					!(cp >= 0x958 && cp <= 0x95f))
			)
				pos++;
			// Read the category once unless a nukta separates the halant.
			let next = getIndicCategory(infos[pos]?.codepoint ?? 0);
			while (next === IndicCategory.N) {
				pos++;
				next = getIndicCategory(infos[pos]?.codepoint ?? 0);
			}
			if (next === IndicCategory.H) {
				pos++;
				// A surviving Tamil virama stays before the next left vowel.
				// A full conjunct, such as ksha, instead takes the vowel as a unit.
				if (
					isTamil(cp) &&
					plan &&
					getIndicCategory(infos[pos]?.codepoint ?? 0) === IndicCategory.C &&
					!formsLigature(plan, infos, pos - 2, 3)
				)
					break;
				// A Ra after an orphan halant is a separate base. Its own
				// halant still permits a following Ra ligature.
				if (
					cp === 0x930 &&
					getIndicCategory(infos[pos]?.codepoint ?? 0) === IndicCategory.C &&
					((afterFinalHalant && pos === start + 2) ||
						(hasReph &&
							pos === start + 4 &&
							plan &&
							!formsLigature(plan, infos, pos - 2, 2, IndicFeatureMask.half)))
				)
					break;

				// ZWNJ ends a conjunct. ZWJ requests a half form.
				if (infos[pos]?.codepoint === 0x200c) {
					pos++;
					break;
				}
				if (infos[pos]?.codepoint === 0x93c) pos++;
				if (infos[pos]?.codepoint === 0x200d) pos++;
				continue;
			}
			break;
		} else if (cat === IndicCategory.V) {
			if (lastConsonant >= 0) break;
			lastConsonant = pos;
			// An independent vowel can take a nukta before a joined halant.
			pos++;
			if (infos[pos]?.codepoint === 0x93c) pos++;
			if (infos[pos]?.codepoint === 0x94d) {
				if (infos[pos + 1]?.codepoint === 0x200d) {
					pos += 2;
					continue;
				}
				if (hasReph && infos[pos + 1]?.codepoint === 0x200c) pos += 2;
			}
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

	let baseConsonant = lastConsonant >= 0 ? lastConsonant : start;
	// A terminal halant plus ZWJ requests a half form. When no full
	// consonant follows it the leading Ra must remain the base.
	if (
		hasReph &&
		infos[pos - 1]?.codepoint === 0x200d &&
		infos[pos - 2]?.codepoint === 0x94d
	) {
		hasReph = false;
		baseConsonant = start;
	}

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
			const mark = getIndicCategory(infos[next]?.codepoint ?? 0);
			if (
				mark === IndicCategory.M ||
				mark === IndicCategory.SM ||
				mark === IndicCategory.N
			) {
				pos = next;
				continue;
			}
			if (hasReph && mark === IndicCategory.H && next === pos + 1) {
				pos = next + 1;
				break;
			}
			if (isJoiner(infos[start]?.codepoint ?? 0)) pos = next;
			else if (
				cp === 0x200d &&
				hasReph &&
				getIndicCategory(infos[baseConsonant]?.codepoint ?? 0) ===
					IndicCategory.V &&
				pos ===
					baseConsonant +
						1 +
						Number(infos[baseConsonant + 1]?.codepoint === 0x93c)
			)
				pos++;
			break;
		} else if (cat === IndicCategory.H) {
			if (
				cp === 0x94d &&
				getIndicCategory(
					infos[pos - (infos[pos - 1]?.codepoint === 0x93c ? 2 : 1)]
						?.codepoint ?? 0,
				) === IndicCategory.M &&
				(getIndicCategory(infos[pos + 1]?.codepoint ?? 0) === IndicCategory.M ||
					getIndicCategory(infos[pos + 1]?.codepoint ?? 0) ===
						IndicCategory.SM ||
					isJoiner(infos[pos + 1]?.codepoint ?? 0))
			) {
				pos++;
				continue;
			}
			// A final joined halant still accepts a modifier group.
			pos++;
			if (
				infos[pos]?.codepoint === 0x200d &&
				getIndicCategory(infos[pos + 1]?.codepoint ?? 0) === IndicCategory.SM
			)
				continue;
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
		// Short I and prishthamatra E precede the base.
		if (cp === 0x093f || cp === 0x094e) return MatraPosition.PreBase;
		// Above-base: ॅ ॆ े ै (0945-0948)
		if (cp >= 0x0945 && cp <= 0x0948) return MatraPosition.AboveBase;
		// Below-base: ु ू ृ ॄ (0941-0944)
		if ((cp >= 0x0941 && cp <= 0x0944) || cp === 0x0962 || cp === 0x0963)
			return MatraPosition.BelowBase;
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
		// E moves before the base. I and the AI length mark sit above it.
		if (cp === 0x0b47) return MatraPosition.PreBase;
		if (cp === 0x0b3f || cp === 0x0b56) return MatraPosition.AboveBase;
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
): boolean {
	let hasPreBase = false;
	const rephEnd = syllable.hasReph
		? syllable.start + rephLength(infos[syllable.start]!.codepoint)
		: syllable.start;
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
				if (
					j < syllable.baseConsonant ||
					(infos[j + 1]?.codepoint === 0x200d &&
						(j + 2 >= syllable.end || infos[j + 2]?.codepoint !== 0x200c))
				) {
					// Pre-base halant - half forms
					info.mask |= IndicFeatureMask.half;
				} else if (j > syllable.baseConsonant) {
					// Post-base halant - below/post forms
					info.mask |= IndicFeatureMask.blwf | IndicFeatureMask.pstf;
				}
			}

			// Consonant handling
			if (cat === IndicCategory.C || cat === IndicCategory.Ra) {
				const halant = j + 1 + Number(infos[j + 1]?.codepoint === 0x93c);
				if (
					j < syllable.baseConsonant ||
					((j === syllable.baseConsonant ||
						infos[syllable.baseConsonant]?.codepoint === 0x25cc) &&
						infos[halant]?.codepoint === 0x94d &&
						infos[halant + 1]?.codepoint === 0x200d)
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

			// A non-joiner cancels a requested half form on the nearest consonant.
			if (cat === IndicCategory.ZWNJ) {
				for (let k = j - 1; k >= syllable.start; k--) {
					const previous = infos[k]!;
					const kind = getIndicCategory(previous.codepoint);
					if (kind === IndicCategory.ZWNJ) break;
					if (kind === IndicCategory.C || kind === IndicCategory.Ra) {
						previous.mask &= ~IndicFeatureMask.half;
						break;
					}
				}
			}

			// Reph handling
			if (j < rephEnd) {
				info.mask |= IndicFeatureMask.rphf;
			}

			// Matra handling
			if (cat === IndicCategory.M) {
				const matraPos = getMatraPosition(info.codepoint);
				switch (matraPos) {
					case MatraPosition.PreBase:
						hasPreBase = true;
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
	return (
		hasPreBase ||
		syllable.hasReph ||
		infos[syllable.end - 1]?.codepoint === 0x200c
	);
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
export function shapeIndic(
	infos: GlyphInfo[],
	mergeClusters: boolean,
	plan?: ShapePlan,
): void {
	const preBase: GlyphInfo[] = [];
	let start = 0,
		index = 0;
	let afterFinalHalant = false;
	while (start < infos.length) {
		const syllable = parseSyllable(infos, start, afterFinalHalant, plan);
		afterFinalHalant =
			infos[syllable.end]?.codepoint === 0x930 &&
			endsInHalant(infos, syllable.end);
		// Set masks in logical order, before moving vowels around the base.
		const moves = setSyllableMasks(infos, syllable, index++);
		if (syllable.baseConsonant + 3 < syllable.end)
			moveVowelsBeforeStack(infos, syllable, preBase, mergeClusters);
		if (moves && syllable.end > start + 1)
			reorderSyllable(infos, syllable, preBase, mergeClusters);
		start = syllable.end;
	}
}

// Telugu and Kannada vowels attach to the main consonant before its
// subscripts. Bengali below-base vowels precede post-base ya.
// Odia above-base vowels stay with the main consonant before the reph.
function moveVowelsBeforeStack(
	infos: GlyphInfo[],
	{ start: syllableStart, baseConsonant, end, hasReph }: Syllable,
	moving: GlyphInfo[],
	mergeClusters: boolean,
): void {
	const start = baseConsonant + 1;
	const virama = infos[start]!.codepoint;
	if (
		virama !== 0x9cd &&
		virama !== 0xc4d &&
		virama !== 0xccd &&
		!(virama === 0xb4d && hasReph && infos[syllableStart]!.codepoint === 0x0b30)
	)
		return;
	let first = start;
	while (
		first + 1 < end &&
		infos[first]!.codepoint === virama &&
		getIndicCategory(infos[first + 1]!.codepoint) === IndicCategory.C
	)
		first += 2;
	if (
		first === start ||
		(virama === 0x9cd && infos[first - 1]!.codepoint !== 0x9af)
	)
		return;
	let after = first;
	while (after < end) {
		const cp = infos[after]!.codepoint;
		if (getIndicCategory(cp) !== IndicCategory.M) break;
		if (
			(virama === 0x9cd && (cp < 0x9c1 || cp > 0x9c4)) ||
			(virama === 0xb4d && cp !== 0x0b3f && cp !== 0x0b56) ||
			cp === 0xc43 ||
			cp === 0xc44 ||
			cp === 0xcc3 ||
			cp === 0xcc4 ||
			cp === 0xcd5 ||
			cp === 0xcd6
		)
			break;
		moving.push(infos[after++]!);
	}
	if (!moving.length) return;
	if (mergeClusters) {
		const cluster = infos[start]!.cluster;
		const tail = infos[first - 1]!.cluster;
		while (after < end && infos[after]!.cluster === tail) after++;
		for (let i = start + 1; i < after; i++) infos[i]!.cluster = cluster;
	}
	infos.copyWithin(start + moving.length, start, first);
	for (let i = 0; i < moving.length; i++) infos[start + i] = moving[i]!;
	moving.length = 0;
}

function reorderSyllable(
	infos: GlyphInfo[],
	syllable: Syllable,
	preBase: GlyphInfo[],
	mergeClusters: boolean,
): void {
	const { start, end, baseConsonant, hasReph } = syllable;
	const first = infos[start]?.codepoint ?? 0;
	const length = hasReph ? rephLength(first) : 0;
	const rephEnd = start + length;
	const mergeWholeReph =
		first === 0x0930 || first === 0x09b0 || first === 0x0ab0;
	let rephTail: number | undefined;
	if (mergeClusters && hasReph && mergeWholeReph) {
		const cluster = infos[start]!.cluster;
		const last = infos[end - 1]!;
		if (
			last.cluster !== cluster &&
			(last.codepoint !== 0x200c || infos[end - 2]?.codepoint === 0x94d)
		)
			rephTail = last.cluster;
		for (let j = start + 1; j < end; j++) infos[j]!.cluster = cluster;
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
		// A ZWJ attached to a halant starts the final group. A closing
		// non-joiner cannot move back across that group.
		let joined = false;
		for (let j = at - 1; j > baseConsonant; j--) {
			if (infos[j]!.codepoint === 0x200d && infos[j - 1]!.codepoint === 0x94d) {
				joined = true;
				break;
			}
		}
		if (at < end - 1 && !joined) {
			if (mergeClusters) {
				const from =
					at > start &&
					infos[at - 1]!.codepoint === 0x200c &&
					infos[at - 2]?.codepoint === 0x93f
						? at - 2
						: at;
				for (let j = from + 1; j < end; j++)
					infos[j]!.cluster = infos[from]!.cluster;
			}
			infos.copyWithin(at + 1, at, end - 1);
			infos[at] = last;
		}
	}

	// Pre-base groups move in reverse order. Collect each group backwards
	// so the final reversal preserves the order of its attached signs.
	let write = baseConsonant + 1;
	let crossed = start;
	let tailCluster: number | undefined;
	let joinedHalant = false;
	let nonJoiner = false;
	let rephBase = baseConsonant;

	for (let i = write; i < end; i++) {
		const info = infos[i];
		if (
			info &&
			getIndicCategory(info.codepoint) === IndicCategory.M &&
			getMatraPosition(info.codepoint) === MatraPosition.PreBase
		) {
			const first = i;

			if (infos[i + 1]?.codepoint === 0x93c && i + 1 < end) i++;
			if (
				infos[i + 1]?.codepoint === 0x94d &&
				i + 2 < end &&
				isJoiner(infos[i + 2]!.codepoint)
			) {
				joinedHalant = infos[i + 2]!.codepoint === 0x200d;
				infos[write++] = infos[++i]!;
			}

			while (i + 1 < end && isJoiner(infos[i + 1]!.codepoint)) {
				if (infos[++i]!.codepoint === 0x200c) nonJoiner = infos[i] !== last;
			}

			for (let j = i; j > first; j--)
				if (infos[j]!.codepoint !== 0x94d) preBase.push(infos[j]!);
			preBase.push(info);
			crossed = write;
			// In monotone character mode only the left half of a split
			// vowel crosses the base. Keep the right half at its source.
			const next = infos[i + 1];
			const split =
				next?.cluster === info.cluster &&
				info.cluster !== infos[first - 1]!.cluster &&
				String.fromCharCode(info.codepoint, next.codepoint).normalize("NFC")
					.length === 1;
			tailCluster =
				split || (nonJoiner && !joinedHalant) ? undefined : infos[i]!.cluster;
		} else {
			if (nonJoiner && getIndicCategory(info!.codepoint) === IndicCategory.M)
				nonJoiner = false;
			if (write !== i) infos[write] = info!;
			write++;
		}
	}
	if (preBase.length) {
		let at = rephEnd;
		// A joined consonant takes the half form. When the halant
		// survives immediately before the last sign, insert after it.
		if (joinedHalant) {
			if (
				getIndicCategory(infos[baseConsonant]!.codepoint) === IndicCategory.C &&
				infos[baseConsonant + 1]?.codepoint === 0x94d
			)
				infos[baseConsonant]!.mask |= IndicFeatureMask.half;
			else {
				let tail = write - 1;
				while (
					tail > start &&
					getIndicCategory(infos[tail]!.codepoint) === IndicCategory.SM &&
					getIndicCategory(infos[tail - 1]!.codepoint) === IndicCategory.SM
				)
					tail--;
				if (tail > start && infos[tail - 1]?.codepoint === 0x94d) at = tail;
			}
		}
		// Merge only the span actually crossed, including the rest of
		// the last source cluster. The surviving halant can be the anchor.
		if (mergeClusters) {
			const anchor = at > baseConsonant ? at - 1 : start;
			const cluster = infos[anchor]!.cluster;
			for (let j = anchor + 1; j < crossed; j++) infos[j]!.cluster = cluster;
			for (const glyph of preBase) glyph.cluster = cluster;
			if (joinedHalant && at <= baseConsonant) {
				for (let j = crossed; j < write; j++) infos[j]!.cluster = cluster;
			} else if (tailCluster !== undefined && tailCluster !== cluster) {
				let j = crossed;
				while (
					j < write &&
					infos[j]!.cluster === tailCluster &&
					infos[j]!.codepoint !== 0x200c
				)
					infos[j++]!.cluster = cluster;
				if (j === write)
					for (
						j = end;
						j < infos.length && infos[j]!.cluster === tailCluster;
						j++
					)
						infos[j]!.cluster = cluster;
			}
		}
		if (at <= baseConsonant) rephBase += preBase.length;
		infos.copyWithin(at + preBase.length, at, write);
		for (let k = 0; k < preBase.length; k++)
			infos[at + k] = preBase[preBase.length - 1 - k]!;
		// Only the leftmost vowel at a word boundary takes the initial form.
		const previous = infos[start - 1]?.codepoint;
		if (
			at <= baseConsonant &&
			(previous === undefined ||
				(previous >= 0 &&
					previous <= 0x10ffff &&
					/[\p{Cc}\p{N}\p{P}\p{S}\p{Z}]/u.test(String.fromCodePoint(previous))))
		)
			infos[at]!.mask |= IndicFeatureMask.init;
		preBase.length = 0;
	}

	// A non-joiner moved with a pre-base vowel closes its own cluster.
	if (rephTail !== undefined && !nonJoiner) {
		for (let j = end; j < infos.length && infos[j]!.cluster === rephTail; j++)
			infos[j]!.cluster = infos[start]!.cluster;
	}

	if (!hasReph || end <= rephEnd) return;
	let target = end - 1;
	if (first === 0x0b30) {
		// Odia reph follows the main consonant, its above-base vowels
		// and a terminal halant. Subscript consonants follow the reph.
		target = rephBase + 1;
		for (; target < end; target++) {
			const cp = infos[target]?.codepoint ?? 0;
			const next = getIndicCategory(infos[target + 1]?.codepoint ?? 0);
			if (
				cp !== 0x0b3f &&
				cp !== 0x0b56 &&
				getIndicCategory(cp) !== IndicCategory.N &&
				!(
					cp === 0x0b4d &&
					next !== IndicCategory.C &&
					next !== IndicCategory.Ra
				)
			)
				break;
		}
		target--;
	} else {
		// Other rephs follow the vowels and precede the syllable modifiers.
		while (target > baseConsonant) {
			const info = infos[target];
			if (!info) break;
			const cat = getIndicCategory(info.codepoint);
			if (
				cat !== IndicCategory.SM &&
				cat !== IndicCategory.A &&
				!(
					cat === IndicCategory.H &&
					getIndicCategory(infos[target - 1]?.codepoint ?? 0) ===
						IndicCategory.M
				)
			)
				break;
			target--;
		}
	}
	if (target < rephEnd) return;

	if (mergeClusters && !mergeWholeReph) {
		const cluster = infos[start]!.cluster;
		const tail = infos[target]!.cluster;
		let after = target + 1;
		while (after < infos.length && infos[after]!.cluster === tail) after++;
		for (let j = start + 1; j < after; j++) infos[j]!.cluster = cluster;
	}
	const ra = infos[start];
	const halant = infos[start + 1];
	if (!ra || !halant) return;
	const joiner = length === 3 ? infos[start + 2] : undefined;
	infos.copyWithin(start, rephEnd, target + 1);
	const at = target - length + 1;
	infos[at] = ra;
	infos[at + 1] = halant;
	if (joiner) infos[target] = joiner;
}
