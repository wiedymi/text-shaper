import type { GlyphInfo } from "../types.ts";
import { tag } from "../types.ts";

// These are lookup flags. Glyph masks reserve their high bits for syllable IDs.
export enum FractionMask {
	Slash = 0x20000,
	Numerator = 0x40000,
	Denominator = 0x80000,
	Digits = Numerator | Denominator,
	All = Slash | Digits,
}

export const fractionFeatures = new Map([
	[tag("frac"), FractionMask.Slash],
	[tag("numr"), FractionMask.Numerator],
	[tag("dnom"), FractionMask.Denominator],
]);

function isDecimalDigit(cp: number | undefined): boolean {
	if (cp === undefined) return false;
	if (cp < 0x80) return cp >= 0x30 && cp <= 0x39 && Number.isInteger(cp);
	return (
		cp <= 0x10ffff &&
		Number.isInteger(cp) &&
		/\p{Nd}/u.test(String.fromCodePoint(cp))
	);
}

export function findFractions(
	infos: GlyphInfo[],
	active: number,
	rtl: boolean,
): Map<GlyphInfo, number> | undefined {
	let masks: Map<GlyphInfo, number> | undefined;
	const slash = active & FractionMask.Slash;
	const before =
		slash |
		(active & (rtl ? FractionMask.Denominator : FractionMask.Numerator));
	const after =
		slash |
		(active & (rtl ? FractionMask.Numerator : FractionMask.Denominator));
	for (let i = 1; i + 1 < infos.length; i++) {
		if (infos[i]!.codepoint !== 0x2044) continue;
		let start = i;
		while (start > 0 && isDecimalDigit(infos[start - 1]!.codepoint)) start--;
		if (start === i || !isDecimalDigit(infos[i + 1]!.codepoint)) continue;
		masks ??= new Map();
		for (let j = start; j < i; j++) {
			const glyph = infos[j]!;
			masks.set(glyph, (masks.get(glyph) ?? 0) | before);
		}
		masks.set(infos[i]!, slash);
		while (isDecimalDigit(infos[i + 1]?.codepoint))
			masks.set(infos[++i]!, after);
	}
	return masks;
}
