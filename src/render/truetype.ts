import type { Font } from "../font/font.ts";
import {
	CompositeFlag,
	type Glyph,
	getGlyphDeltas,
	glyphPointCount,
	shouldScaleComponentOffset,
} from "../font/tables/glyf.ts";
import { calculateTupleScalar, getGlyphDelta } from "../font/tables/gvar.ts";
import { mulFix, scaleFUnits } from "../hinting/scale.ts";
import { type GlyphId, Tags } from "../types.ts";

// TrueType stores points relative to the outline's coordinate system. Draw
// relative to the first horizontal phantom, after assembling the components.
export function glyphOrigin(
	font: Font,
	id: GlyphId,
	coords?: number[],
): { id: GlyphId; bearing: number; x: number } | null {
	if (!font.isTrueType || font.hasTable?.(Tags.hmtx) === false) return null;
	for (let depth = 0; depth <= 32; depth++) {
		const glyph = font.getGlyph(id);
		if (!glyph) return null;
		if (glyph.type === "composite") {
			const donor = glyph.components.findLast(
				(c) => c.flags & CompositeFlag.UseMyMetrics,
			);
			if (donor) {
				id = donor.glyphId;
				continue;
			}
		}
		const bearing = font.leftSideBearing(id);
		const xMin = glyph.type === "empty" ? 0 : (glyph.xMin ?? bearing);
		let x = xMin - bearing;
		if (coords?.some(Boolean) && font.gvar) {
			x += getGlyphDelta(font.gvar, id, glyphPointCount(glyph), coords).x;
		}
		return { id, bearing, x };
	}
	return null;
}

// FreeType rounds each signed matrix product before adding the translation.
export function transformAxis(
	a: number,
	x: number,
	b: number,
	y: number,
): number {
	return mulFix(x, a * 0x10000) + mulFix(y, b * 0x10000);
}

// Round a transformed component offset in font units before pixel scaling.
export function scaleComponentOffset(offset: number, scaleFix: number): number {
	const rounded = Math.sign(offset) * Math.round(Math.abs(offset));
	return scaleFUnits(rounded, scaleFix);
}

export enum GlyphVariation {
	Inactive,
	Active,
	ScaledOffset,
}

// A composite can vary through its children. A scaled offset always needs
// fixed-grid assembly, even if neither the parent nor the child varies.
export function glyphVariation(
	font: Font,
	glyphId: GlyphId,
	coords: number[],
	depth = 0,
): GlyphVariation {
	const gvar = font.gvar;
	if (!gvar || depth > 32) return GlyphVariation.Inactive;
	const glyph = font.getGlyph(glyphId);
	const headers = gvar.glyphVariationData[glyphId]?.tupleVariationHeaders;
	let variation = GlyphVariation.Inactive;
	if (headers) {
		for (const header of headers) {
			if (
				header.peakTuple &&
				calculateTupleScalar(
					header.peakTuple,
					coords,
					header.intermediateStartTuple,
					header.intermediateEndTuple,
				) !== 0
			) {
				variation = GlyphVariation.Active;
				break;
			}
		}
	}
	if (glyph?.type !== "composite") return variation;

	for (const component of glyph.components) {
		if (
			(component.flags & CompositeFlag.ArgsAreXYValues) !== 0 &&
			shouldScaleComponentOffset(component.flags)
		) {
			return GlyphVariation.ScaledOffset;
		}
		const child = glyphVariation(font, component.glyphId, coords, depth + 1);
		if (child === GlyphVariation.ScaledOffset) return child;
		if (child === GlyphVariation.Active) variation = child;
	}
	return variation;
}

// Simple points and their phantoms retain fractions until scaling. Composite
// arguments and blank glyph phantoms are whole design units.
export function getRasterDeltas(
	font: Font,
	glyphId: GlyphId,
	glyph: Glyph,
	axisCoords?: number[],
) {
	if (!axisCoords) return;
	const gvar = font.gvar;
	if (!gvar?.glyphVariationData[glyphId]?.tupleVariationHeaders.length) return;
	const contours =
		glyph.type === "simple" && glyph.contours.length
			? glyph.contours
			: undefined;
	return getGlyphDeltas(
		gvar,
		glyphId,
		glyphPointCount(glyph) + 4,
		axisCoords,
		contours,
		!contours,
		true,
	);
}

export type Points26 = {
	left: number;
	xCoords: number[];
	yCoords: number[];
	flags: Uint8Array;
	contourEnds: number[];
};

export function buildGlyphPoints26(
	font: Font,
	glyphId: GlyphId,
	scaleFix: number,
	axisCoords?: number[],
	depth: number = 0,
): Points26 | null {
	if (depth > 32) return null;
	const glyph = font.getGlyph(glyphId);
	if (!glyph) return null;

	const lsb = font.leftSideBearing(glyphId);
	const xMin = glyph.type === "empty" ? 0 : (glyph.xMin ?? lsb);
	const deltas = getRasterDeltas(font, glyphId, glyph, axisCoords);
	const leftDelta = deltas?.[deltas.length - 4]?.x ?? 0;
	let left = scaleFUnits(xMin - lsb + leftDelta, scaleFix);

	if (glyph.type !== "composite") {
		const xCoords: number[] = [];
		const yCoords: number[] = [];
		const flags: number[] = [];
		const contourEnds: number[] = [];
		let pointIndex = 0;
		for (const contour of glyph.type === "simple" ? glyph.contours : []) {
			for (const point of contour) {
				const delta = deltas?.[pointIndex];
				xCoords.push(scaleFUnits(point.x + (delta?.x ?? 0), scaleFix));
				yCoords.push(scaleFUnits(point.y + (delta?.y ?? 0), scaleFix));
				flags.push(point.onCurve ? 1 : 0);
				pointIndex++;
			}
			contourEnds.push(pointIndex - 1);
		}
		return {
			left,
			xCoords,
			yCoords,
			flags: new Uint8Array(flags),
			contourEnds,
		};
	}

	const xCoords: number[] = [];
	const yCoords: number[] = [];
	const flags: number[] = [];
	const contourEnds: number[] = [];
	const parentPoints: { x: number; y: number }[] = [];
	let pointIndex = 0;
	let resolvedComponent = false;

	for (let i = 0; i < glyph.components.length; i++) {
		const component = glyph.components[i]!;
		const comp = buildGlyphPoints26(
			font,
			component.glyphId,
			scaleFix,
			axisCoords,
			depth + 1,
		);
		if (!comp) continue;
		resolvedComponent = true;
		if (component.flags & CompositeFlag.UseMyMetrics) left = comp.left;
		if (comp.xCoords.length === 0) continue;

		const [a, b, c, d] = component.transform;
		const hasXY = (component.flags & CompositeFlag.ArgsAreXYValues) !== 0;

		const tx: number[] = new Array(comp.xCoords.length);
		const ty: number[] = new Array(comp.yCoords.length);
		for (let i = 0; i < comp.xCoords.length; i++) {
			const cx = comp.xCoords[i]!;
			const cy = comp.yCoords[i]!;
			tx[i] = transformAxis(a, cx, c, cy);
			ty[i] = transformAxis(b, cx, d, cy);
		}

		let dx26 = 0;
		let dy26 = 0;

		if (hasXY) {
			const rawDx = component.arg1 + (deltas?.[i]?.x ?? 0);
			const rawDy = component.arg2 + (deltas?.[i]?.y ?? 0);
			if (shouldScaleComponentOffset(component.flags)) {
				dx26 = scaleComponentOffset(a * rawDx + c * rawDy, scaleFix);
				dy26 = scaleComponentOffset(b * rawDx + d * rawDy, scaleFix);
			} else {
				dx26 = scaleFUnits(rawDx, scaleFix);
				dy26 = scaleFUnits(rawDy, scaleFix);
			}
		} else {
			const parentIndex = component.arg1;
			const compIndex = component.arg2;
			if (
				parentIndex >= 0 &&
				parentIndex < parentPoints.length &&
				compIndex >= 0 &&
				compIndex < tx.length
			) {
				const parentPoint = parentPoints[parentIndex]!;
				dx26 = parentPoint.x - tx[compIndex]!;
				dy26 = parentPoint.y - ty[compIndex]!;
			}
		}

		for (let i = 0; i < tx.length; i++) {
			const x = tx[i]! + dx26;
			const y = ty[i]! + dy26;
			xCoords.push(x);
			yCoords.push(y);
			flags.push(comp.flags[i] ?? 0);
			parentPoints.push({ x, y });
		}

		for (let i = 0; i < comp.contourEnds.length; i++) {
			contourEnds.push(pointIndex + comp.contourEnds[i]!);
		}
		pointIndex += tx.length;
	}

	if (!resolvedComponent) return null;
	return {
		left,
		xCoords,
		yCoords,
		flags: new Uint8Array(flags),
		contourEnds,
	};
}
