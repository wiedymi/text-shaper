import type { GlyphBuffer } from "../buffer/glyph-buffer.ts";
import type { Font } from "../font/font.ts";
import {
	getVariationGlyphId,
	isVariationSelector,
} from "../font/tables/cmap.ts";
import { ClusterLevel } from "../types.ts";

/**
 * Resolve Unicode variation sequences against the font's cmap format 14
 * subtable. For each <base, variation selector> pair the base glyph is
 * remapped to the variation glyph when the font defines one, and the
 * selector is merged into the base's cluster. The selector glyph itself is
 * kept in the buffer so GSUB/morx rules can still match it; it is removed
 * afterwards by hideVariationSelectors().
 *
 * Returns true if the buffer contains any variation selector.
 */
export function applyVariationSelectors(
	font: Font,
	buffer: GlyphBuffer,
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
		const remapped = getVariationGlyphId(
			font.cmap,
			base.codepoint,
			info.codepoint,
		);
		if (remapped !== undefined) {
			base.glyphId = remapped;
		}
		info.cluster = base.cluster;
	}
	return sawSelector;
}

/**
 * Remove selectors after a base before pair positioning. Leading selectors
 * have no base to merge into. Return their count for default-ignorable handling.
 */
export function hideVariationSelectors(buffer: GlyphBuffer): number {
	const infos = buffer.infos;
	let leading = 0;
	while (
		leading < infos.length &&
		isVariationSelector(infos[leading]!.codepoint)
	)
		leading++;
	for (let i = leading; i < infos.length; i++) {
		const info = infos[i];
		if (info && isVariationSelector(info.codepoint)) {
			buffer.markDeleted(i);
		}
	}
	if (buffer.hasPendingDeletions()) {
		buffer.compact();
	}
	return leading;
}
