import type { GlyphBuffer } from "../buffer/glyph-buffer.ts";
import type { Font } from "../font/font.ts";
import {
	getVariationGlyphId,
	isVariationSelector,
} from "../font/tables/cmap.ts";
import { ClusterLevel, type GlyphInfo } from "../types.ts";
import { isHiddenControl } from "./glyph-properties.ts";
import { verticalPunctuationCodepoint } from "./vertical.ts";

/** Check a source pair before a fallback replaces either code point. */
export function hasEncodedVariation(
	font: Font,
	base: number,
	selector: number | undefined,
): boolean {
	return (
		selector !== undefined &&
		isVariationSelector(selector) &&
		getVariationGlyphId(font.cmap, base, selector) !== undefined
	);
}

/**
 * Resolve Unicode variation sequences against the font's cmap format 14
 * subtable. Consume each matched selector before substitution. Keep an
 * unmatched selector available to GSUB and morx.
 *
 * Returns true if the buffer contains any variation selector.
 */
export function applyVariationSelectors(
	font: Font,
	buffer: GlyphBuffer,
	mirror?: (cp: number) => number,
	verticalFallback?: boolean,
): boolean {
	const infos = buffer.infos;
	let sawSelector = false;
	for (let i = 0; i < infos.length; i++) {
		const info = infos[i];
		if (!info || !isVariationSelector(info.codepoint)) continue;
		sawSelector = true;
		const base = infos[i - 1];
		if (!base) continue;
		if (isVariationSelector(base.codepoint)) {
			if (buffer.clusterLevel === ClusterLevel.MonotoneGraphemes)
				info.cluster = base.cluster;
			continue;
		}
		let cp = base.codepoint;
		// Resolve the selector against the same character as nominal mapping.
		const rotated =
			verticalFallback && verticalPunctuationCodepoint(cp, mirror);
		if (rotated && font.glyphId(rotated)) cp = rotated;
		else if (mirror) {
			const mirrored = mirror(cp);
			if (mirrored !== cp && font.glyphId(mirrored)) cp = mirrored;
		}
		const remapped = getVariationGlyphId(font.cmap, cp, info.codepoint);
		if (remapped !== undefined) {
			base.glyphId = remapped;
			info.cluster = base.cluster;
			buffer.markDeleted(i);
		}
	}
	return sawSelector;
}

/** Record the original leading selectors before layout can separate them. */
export function leadingVariationSelectors(
	buffer: GlyphBuffer,
): ReadonlySet<GlyphInfo> | undefined {
	let leading: Set<GlyphInfo> | undefined;
	for (const info of buffer.infos) {
		if (!isVariationSelector(info.codepoint)) break;
		leading ??= new Set();
		leading.add(info);
	}
	return leading;
}

/** Remove unused non-leading selectors before pair positioning. */
export function hideVariationSelectors(
	font: Font,
	buffer: GlyphBuffer,
	leading: ReadonlySet<GlyphInfo> | undefined,
): void {
	const infos = buffer.infos;
	for (let i = 0; i < infos.length; i++) {
		const info = infos[i]!;
		if (
			isVariationSelector(info.codepoint) &&
			!leading?.has(info) &&
			isHiddenControl(font, info)
		)
			buffer.markDeleted(i);
	}
	if (buffer.hasPendingDeletions()) buffer.compact();
}
