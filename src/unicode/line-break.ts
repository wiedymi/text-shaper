/**
 * Unicode Line Breaking Algorithm (UAX #14)
 * Determines line break opportunities in text
 */

import type { GlyphInfo } from "../types.ts";
import { lineBreakRuns } from "./property-data.ts";
import { propertyAt } from "./property-ranges.ts";

/**
 * Line break class from UAX #14
 */
export enum LineBreakClass {
	// Non-tailorable Line Breaking Classes
	BK = 0, // Mandatory Break
	CR = 1, // Carriage Return
	LF = 2, // Line Feed
	CM = 3, // Combining Mark
	NL = 4, // Next Line
	SG = 5, // Surrogate (not used)
	WJ = 6, // Word Joiner
	ZW = 7, // Zero Width Space
	GL = 8, // Non-breaking ("Glue")
	SP = 9, // Space
	ZWJ = 10, // Zero Width Joiner

	// Break Opportunities
	B2 = 11, // Break Opportunity Before and After
	BA = 12, // Break After
	BB = 13, // Break Before
	HY = 14, // Hyphen
	CB = 15, // Contingent Break Opportunity

	// Characters Prohibiting Certain Breaks
	CL = 16, // Close Punctuation
	CP = 17, // Close Parenthesis
	EX = 18, // Exclamation/Interrogation
	IN = 19, // Inseparable
	NS = 20, // Nonstarter
	OP = 21, // Open Punctuation
	QU = 22, // Quotation

	// Numeric Context
	IS = 23, // Infix Numeric Separator
	NU = 24, // Numeric
	PO = 25, // Postfix Numeric
	PR = 26, // Prefix Numeric
	SY = 27, // Symbols Allowing Break After

	// Other Characters
	AI = 28, // Ambiguous (Alphabetic or Ideographic)
	AL = 29, // Alphabetic
	CJ = 30, // Conditional Japanese Starter
	EB = 31, // Emoji Base
	EM = 32, // Emoji Modifier
	H2 = 33, // Hangul LV Syllable
	H3 = 34, // Hangul LVT Syllable
	HL = 35, // Hebrew Letter
	ID = 36, // Ideographic
	JL = 37, // Hangul L Jamo
	JV = 38, // Hangul V Jamo
	JT = 39, // Hangul T Jamo
	RI = 40, // Regional Indicator
	SA = 41, // Complex Context Dependent (South East Asian)
	XX = 42, // Unknown
	AK = 43, // Aksara
	AP = 44, // Aksara pre-base
	AS = 45, // Aksara start
	VF = 46, // Virama final
	VI = 47, // Virama
	HH = 48, // Unambiguous hyphen
}

/**
 * Break action
 */
export enum BreakAction {
	Direct = 0, // Direct break opportunity (after space)
	Indirect = 1, // Indirect break (only if spaces intervene)
	CombiningIndirect = 2, // Indirect break for combining marks
	CombiningProhibited = 3, // Prohibited break for combining marks
	Prohibited = 4, // No break allowed
	Explicit = 5, // Explicit break (BK, CR, LF, NL)
}

/**
 * Line break opportunity
 */
export enum BreakOpportunity {
	NoBreak = 0,
	Optional = 1,
	Mandatory = 2,
}

const L = LineBreakClass;
const { NoBreak, Optional, Mandatory } = BreakOpportunity;

const ClassMask = 63;
const EastAsian = 64;
const InitialQuote = 128;
const FinalQuote = 256;
const ReservedPictograph = 512;
const DottedCircle = 1024;

function properties(cp: number): number {
	if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff) return L.XX;
	return propertyAt(lineBreakRuns, cp) | (cp === 0x25cc ? DottedCircle : 0);
}

// Retain the public classifications used by existing callers. Break decisions
// distinguish modifiers, unambiguous hyphens and fullwidth digits internally.
function publicClass(cp: number, cls: LineBreakClass): LineBreakClass {
	if (cls === L.EM) return L.ID;
	if (cls === L.HH) return L.BA;
	if (cp >= 0xff10 && cp <= 0xff19 && cls === L.ID) return L.NU;
	return cls;
}

export function getLineBreakClass(cp: number): LineBreakClass {
	return publicClass(cp, properties(cp) & ClassMask);
}

function hard(cls: number): boolean {
	return cls === L.BK || cls === L.CR || cls === L.LF || cls === L.NL;
}

function letter(cls: number): boolean {
	return cls === L.AL || cls === L.HL;
}

function ideograph(cls: number): boolean {
	return (
		cls === L.ID ||
		cls === L.EB ||
		cls === L.EM ||
		cls === L.JL ||
		cls === L.JV ||
		cls === L.JT ||
		cls === L.H2 ||
		cls === L.H3
	);
}

function aksara(value: number): boolean {
	const cls = value & ClassMask;
	return cls === L.AK || cls === L.AS || !!(value & DottedCircle);
}

// UAX #14, in rule order. Indices here address bases with attached marks
// folded into them. A missing neighbor has no class or context flags.
function boundary(
	units: Uint16Array,
	i: number,
	nonSpace: number,
	regionalCount: number,
	numeric: boolean,
	afterJoiner: boolean,
): BreakOpportunity {
	const left = units[i - 1]!;
	const right = units[i]!;
	const a = left & ClassMask;
	const b = right & ClassMask;
	const prev = i > 1 ? units[i - 2]! & ClassMask : -1;
	const next = i + 1 < units.length ? units[i + 1]! & ClassMask : -1;
	const base = nonSpace < 0 ? -1 : units[nonSpace]! & ClassMask;

	// LB4–LB8a
	if (a === L.CR && b === L.LF) return NoBreak;
	if (hard(a)) return Mandatory;
	if (hard(b) || b === L.SP || b === L.ZW) return NoBreak;
	if (base === L.ZW) return Optional;
	if (afterJoiner) return NoBreak;

	// LB11–LB13
	if (a === L.WJ || b === L.WJ || a === L.GL) return NoBreak;
	if (b === L.GL && a !== L.SP && a !== L.HY && a !== L.HH && a !== L.BA)
		return NoBreak;
	if (b === L.CL || b === L.CP || b === L.EX || b === L.SY) return NoBreak;

	// LB14–LB18. Several punctuation rules look past a run of spaces.
	if (base === L.OP) return NoBreak;
	if (base === L.QU && units[nonSpace]! & InitialQuote) {
		const prior = nonSpace === 0 ? -1 : units[nonSpace - 1]! & ClassMask;
		if (
			prior === -1 ||
			hard(prior) ||
			prior === L.OP ||
			prior === L.QU ||
			prior === L.GL ||
			prior === L.SP ||
			prior === L.ZW
		)
			return NoBreak;
	}
	if (
		b === L.QU &&
		right & FinalQuote &&
		(next === -1 ||
			hard(next) ||
			next === L.SP ||
			next === L.GL ||
			next === L.WJ ||
			next === L.CL ||
			next === L.QU ||
			next === L.CP ||
			next === L.EX ||
			next === L.IS ||
			next === L.SY ||
			next === L.ZW)
	)
		return NoBreak;
	if (b === L.IS) return a === L.SP && next === L.NU ? Optional : NoBreak;
	if ((base === L.CL || base === L.CP) && b === L.NS) return NoBreak;
	if (base === L.B2 && b === L.B2) return NoBreak;
	if (a === L.SP) return Optional;

	// LB19–LB22
	if (
		b === L.QU &&
		(!(right & InitialQuote) ||
			!(left & EastAsian) ||
			!(units[i + 1]! & EastAsian))
	)
		return NoBreak;
	if (
		a === L.QU &&
		(!(left & FinalQuote) ||
			!(right & EastAsian) ||
			!(units[i - 2]! & EastAsian))
	)
		return NoBreak;
	if (a === L.CB || b === L.CB) return Optional;
	if (a === L.HY || a === L.HH) {
		if (
			letter(b) &&
			(prev === -1 ||
				hard(prev) ||
				prev === L.SP ||
				prev === L.ZW ||
				prev === L.CB ||
				prev === L.GL)
		)
			return NoBreak;
		if (prev === L.HL && b !== L.HL) return NoBreak;
	}
	if (b === L.BA || b === L.HH || b === L.HY || b === L.NS || a === L.BB)
		return NoBreak;
	if ((a === L.SY && b === L.HL) || b === L.IN) return NoBreak;

	// LB23–LB25 and LB27
	if ((letter(a) && b === L.NU) || (a === L.NU && letter(b))) return NoBreak;
	if ((a === L.PR && ideograph(b)) || (ideograph(a) && b === L.PO))
		return NoBreak;
	if (a === L.PR || a === L.PO) {
		if (letter(b) || b === L.NU) return NoBreak;
		if (
			b === L.OP &&
			(next === L.NU || (next === L.IS && (units[i + 2]! & ClassMask) === L.NU))
		)
			return NoBreak;
	}
	if ((b === L.PR || b === L.PO) && (letter(a) || numeric)) return NoBreak;
	if (
		b === L.NU &&
		(a === L.HY || a === L.IS || (numeric && a !== L.CP && a !== L.CL))
	)
		return NoBreak;

	// LB26, LB28–LB29
	if (a === L.JL && (b === L.JL || b === L.JV || b === L.H2 || b === L.H3))
		return NoBreak;
	if ((a === L.JV || a === L.H2) && (b === L.JV || b === L.JT)) return NoBreak;
	if ((a === L.JT || a === L.H3) && b === L.JT) return NoBreak;
	if (letter(a) && letter(b)) return NoBreak;
	if (a === L.AP && aksara(right)) return NoBreak;
	if (
		aksara(left) &&
		(b === L.VF || b === L.VI || (aksara(right) && next === L.VF))
	)
		return NoBreak;
	if (
		a === L.VI &&
		aksara(units[i - 2]!) &&
		(b === L.AK || right & DottedCircle)
	)
		return NoBreak;
	if (a === L.IS && letter(b)) return NoBreak;

	// LB30–LB31
	if ((letter(a) || a === L.NU) && b === L.OP && !(right & EastAsian))
		return NoBreak;
	if (a === L.CP && !(left & EastAsian) && (letter(b) || b === L.NU))
		return NoBreak;
	if (b === L.RI && regionalCount % 2) return NoBreak;
	if (b === L.EM && (a === L.EB || left & ReservedPictograph)) return NoBreak;
	return Optional;
}

/**
 * Result of line break analysis
 */
export interface LineBreakAnalysis {
	/** Break opportunities (one per character boundary) */
	breaks: BreakOpportunity[];
	/** Line break classes for each character */
	classes: LineBreakClass[];
}

/**
 * Analyze line break opportunities in text
 */
export function analyzeLineBreaks(text: string): LineBreakAnalysis {
	const codepoints: number[] = [];
	const chars = [...text];
	for (let i = 0; i < chars.length; i++) {
		const char = chars[i]!;
		codepoints.push(char.codePointAt(0) ?? 0);
	}

	return analyzeLineBreaksFromCodepoints(codepoints);
}

/**
 * Analyze line break opportunities from codepoints
 */
export function analyzeLineBreaksFromCodepoints(
	codepoints: number[],
): LineBreakAnalysis {
	const len = codepoints.length;
	const classes = new Array<LineBreakClass>(len);
	const breaks = new Array<BreakOpportunity>(len || 1).fill(NoBreak);
	breaks.push(Mandatory);
	const units = new Uint16Array(len);
	const starts = new Uint32Array(len);
	let count = 0;
	for (let i = 0; i < len; i++) {
		const cp = codepoints[i]!;
		let props = properties(cp);
		let cls = props & ClassMask;
		classes[i] = publicClass(cp, cls);

		// LB1, LB9 and LB10. Keep the original indices for the result.
		if (cls === L.CM || cls === L.ZWJ) {
			const prev = units[count - 1]! & ClassMask;
			if (count && !hard(prev) && prev !== L.ZW && prev !== L.SP) continue;
			// LB10 gives a detached mark all properties of A, including its width.
			props = 0;
			cls = L.AL;
		} else if (cls === L.AI || cls === L.SA || cls === L.SG || cls === L.XX) {
			cls = L.AL;
		} else if (cls === L.CJ) cls = L.NS;
		starts[count] = i;
		units[count++] = (props & ~ClassMask) | cls;
	}

	const bases = units.subarray(0, count);
	let nonSpace = -1;
	let regionalCount = 0;
	let numeric = false;
	for (let i = 1; i < count; i++) {
		const a = bases[i - 1]! & ClassMask;
		if (a !== L.SP) nonSpace = i - 1;
		regionalCount = a === L.RI ? regionalCount + 1 : 0;
		// LB25: NU followed by any number of separators and an optional closer.
		if (a !== L.IS && a !== L.SY && a !== L.CL && a !== L.CP)
			numeric = a === L.NU;
		const start = starts[i]!;
		breaks[start] = boundary(
			bases,
			i,
			nonSpace,
			regionalCount,
			numeric,
			classes[start - 1] === L.ZWJ,
		);
		if (a === L.CL || a === L.CP) numeric = false;
	}
	return { breaks, classes };
}

/**
 * Analyze one code point per glyph in array order. For ligatures or
 * reordered glyphs, analyze the original text before shaping instead.
 */
export function analyzeLineBreaksForGlyphs(
	infos: GlyphInfo[],
): LineBreakAnalysis {
	const codepoints = infos.map((info) => info.codepoint);
	return analyzeLineBreaksFromCodepoints(codepoints);
}

/**
 * Find next line break opportunity
 */
export function findNextBreak(
	analysis: LineBreakAnalysis,
	startIndex: number,
): number {
	for (
		let i = Math.max(0, Math.trunc(startIndex) + 1);
		i < analysis.breaks.length;
		i++
	) {
		if (analysis.breaks[i] !== BreakOpportunity.NoBreak) {
			return i;
		}
	}
	return analysis.breaks.length - 1;
}

/**
 * Check if break is allowed at position
 */
export function canBreakAt(
	analysis: LineBreakAnalysis,
	index: number,
): boolean {
	if (!Number.isInteger(index) || index < 0 || index >= analysis.breaks.length)
		return false;
	return analysis.breaks[index] !== BreakOpportunity.NoBreak;
}

/**
 * Check if break is mandatory at position
 */
export function mustBreakAt(
	analysis: LineBreakAnalysis,
	index: number,
): boolean {
	if (!Number.isInteger(index) || index < 0 || index >= analysis.breaks.length)
		return false;
	return analysis.breaks[index] === BreakOpportunity.Mandatory;
}

/**
 * Get all break opportunities
 */
export function getAllBreakOpportunities(
	analysis: LineBreakAnalysis,
): number[] {
	const opportunities: number[] = [];
	for (let i = 0; i < analysis.breaks.length; i++) {
		if (analysis.breaks[i] !== BreakOpportunity.NoBreak) {
			opportunities.push(i);
		}
	}
	return opportunities;
}
