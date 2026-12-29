import type { GlyphBuffer } from "../buffer/glyph-buffer.ts";
import type { UnicodeBuffer } from "../buffer/unicode-buffer.ts";
import {
	applyAdvanceDelta,
	type Face,
	glyphWithPhantoms,
} from "../font/face.ts";
import { contourBounds, type Font } from "../font/font.ts";
import { getClipBox, getColorVariationDelta } from "../font/tables/colr.ts";
import { getRawGlyphDelta } from "../font/tables/gvar.ts";
import { getHAscenderDelta, getHDescenderDelta } from "../font/tables/mvar.ts";
import { useTypoMetrics } from "../font/tables/os2.ts";
import { getVerticalMetrics } from "../font/tables/vmtx.ts";
import { getVertOriginY } from "../font/tables/vorg.ts";
import {
	getAdvanceHeightDelta,
	getTsbDelta,
	getVorgDelta,
} from "../font/tables/vvar.ts";
import { ClusterLevel, Tags, tag } from "../types.ts";
import { mirrorLookup } from "../unicode/bidi/mirroring.ts";
import { findGraphemeBoundaries } from "../unicode/segmentation.ts";
import { isHiddenControl } from "./glyph-properties.ts";
import type { ShapeFeature } from "./shape-plan.ts";

// Keep script shaping, but exchange the default horizontal features for
// vertical forms. Explicit feature settings still take precedence.
const defaults = [
	"calt",
	"clig",
	"curs",
	"dist",
	"kern",
	"liga",
	"rclt",
	"vert",
].map((name) => ({ tag: tag(name), enabled: name === "vert" }));

// Khmer uses clig to build syllables in either writing direction.
const khmer = defaults.filter((feature) => feature.tag !== tag("clig"));

// An explicit vert override does not decide the direction of the plan.
const verticalLists = new WeakSet<ShapeFeature[]>([defaults, khmer]);

export function isVerticalFeatureList(features: ShapeFeature[]): boolean {
	return verticalLists.has(features);
}

export function verticalFeatures(
	script: string,
	features?: ShapeFeature[],
): ShapeFeature[] {
	const selected = script === "khmr" ? khmer : defaults;
	if (!features?.length) return selected;
	const combined = selected.concat(features);
	verticalLists.add(combined);
	return combined;
}

// Vertical Forms and CJK Compatibility Forms have contiguous code points.
export function verticalPunctuationCodepoint(
	cp: number,
	mirror?: (cp: number) => number,
): number {
	if (cp < 0x2013 || cp > 0xff5d) return 0;
	const c = String.fromCharCode(mirror ? mirror(cp) : cp);
	const first = "，、。：；！？〖〗…".indexOf(c);
	if (first >= 0) return 0xfe10 + first;
	const second = "‥—–＿﹏（）｛｝〔〕【】《》〈〉「」『』".indexOf(c);
	if (second >= 0) return 0xfe30 + second;
	if (c === "［") return 0xfe47;
	if (c === "］") return 0xfe48;
	return 0;
}

// Use the presentation forms only when the font lacks a vert feature.
export function verticalPunctuation(
	font: Font,
	buffer: GlyphBuffer,
	backwards: boolean,
) {
	const mirror = backwards ? mirrorLookup() : undefined;
	for (const info of buffer.infos) {
		const mapped = verticalPunctuationCodepoint(info.codepoint, mirror);
		if (mapped) info.glyphId = font.glyphId(mapped) || info.glyphId;
	}
}

// Vertical fonts lay out top to bottom. Reverse whole graphemes first for
// bottom-to-top text so that a base still precedes its marks in GPOS.
export function reverseVertical(
	buffer: GlyphBuffer,
	{ codepoints, clusters }: Pick<UnicodeBuffer, "codepoints" | "clusters">,
) {
	const { boundaries } = findGraphemeBoundaries(codepoints);
	let start = 0;
	for (const end of boundaries) {
		if (
			end < buffer.length &&
			// Decomposition may create a grapheme boundary inside one
			// source character, even if its first part merged with a base.
			(clusters[end - 1] === clusters[end] ||
				buffer.infos[end - 1]!.cluster === buffer.infos[end]!.cluster)
		)
			continue;
		if (end - start > 1) {
			// A grapheme may still contain separate source clusters, such
			// as a conjunct or a trailing non-joiner.
			if (buffer.clusterLevel !== ClusterLevel.Characters)
				buffer.mergeClusters(start, end - 1);
			buffer.reverseRange(start, end);
		}
		start = end;
	}
	buffer.reverse();
}

// Advances and bearings are in font units. Keep heights positive while
// applying OpenType YAdvance records, then convert to the y-up pen direction.
export function positionVertical(
	face: Face,
	buffer: GlyphBuffer,
	preserve: boolean,
) {
	const { font, normalizedCoords: coords } = face;
	const varied = coords.some(Boolean);
	const metrics = font.vmtx;
	const vorg = metrics && !font.isTrueType ? font.vorg : null;
	const vvar = metrics && varied ? font.vvar : null;
	const gvar = metrics && varied && font.isTrueType ? font.gvar : null;
	const variedCff2 = varied && !font.isTrueType && font.hasTable(Tags.CFF2);
	let lineHeight = 0;
	if (!metrics) {
		const os2 = font.os2;
		lineHeight =
			os2 && useTypoMetrics(os2)
				? os2.sTypoAscender - os2.sTypoDescender
				: font.ascender - font.descender;
		const mvar = varied && font.mvar;
		if (mvar)
			lineHeight +=
				getHAscenderDelta(mvar, coords) - getHDescenderDelta(mvar, coords);
	}

	for (let i = 0; i < buffer.length; i++) {
		const info = buffer.infos[i]!;
		const id = info.glyphId;
		const pos = buffer.positions[i]!;
		const width = pos.xAdvance;
		pos.xAdvance = 0;
		if (!preserve && isHiddenControl(font, info)) continue;
		pos.xOffset = -Math.trunc(width / 2);
		if (metrics) {
			const { advanceHeight, topSideBearing } = getVerticalMetrics(metrics, id);
			let delta = vvar ? getAdvanceHeightDelta(vvar, id, coords) : 0;
			let origin: number;
			if (vorg) {
				origin =
					getVertOriginY(vorg, id) +
					(vvar ? getVorgDelta(vvar, id, coords) : 0);
			} else {
				const bounds = variedCff2
					? contourBounds(font.getGlyphContoursWithVariation(id, coords))
					: font.getGlyphBounds(id);
				origin = (bounds?.yMax ?? 0) + topSideBearing;
				if (gvar) {
					const phantom = glyphWithPhantoms(font, id);
					if (phantom) {
						const index = phantom.point + 2;
						const top = getRawGlyphDelta(gvar, phantom.id, index, coords).y;
						origin += Math.round(top);
						if (!vvar)
							delta = Math.round(
								top - getRawGlyphDelta(gvar, phantom.id, index + 1, coords).y,
							);
					}
				} else if (vvar) origin += getTsbDelta(vvar, id, coords);
			}
			pos.yOffset = -origin;
			pos.yAdvance = applyAdvanceDelta(advanceHeight, delta);
		} else {
			// Without vertical metrics, center the ink in the horizontal line box.
			pos.yAdvance = lineHeight;
			const colr = font.colr;
			const clip = colr && getClipBox(colr, id);
			const bounds =
				clip ??
				(varied
					? contourBounds(font.getGlyphContoursWithVariation(id, coords))
					: font.getGlyphBounds(id));
			// CFF2 has fractional coordinates. Use both edges in font units.
			let sum = Math.round(bounds?.yMin ?? 0) + Math.round(bounds?.yMax ?? 0);
			if (varied && colr && clip?.varIndexBase !== undefined) {
				sum +=
					getColorVariationDelta(colr, clip.varIndexBase + 1, coords) +
					getColorVariationDelta(colr, clip.varIndexBase + 3, coords);
			}
			pos.yOffset = -Math.floor((pos.yAdvance + sum) / 2);
		}
	}
}
