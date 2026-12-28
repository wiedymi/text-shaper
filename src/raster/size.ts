import type { Font } from "../font/font.ts";
import type { FontSizeMode } from "./types.ts";

/** Return the design-unit height used for a positive height-sized request. */
export function resolveFontHeight(
	font: Font,
	fontSize: number,
	sizeMode?: FontSizeMode,
): number | undefined {
	if (sizeMode !== "height" || !Number.isFinite(fontSize) || fontSize <= 0) {
		return undefined;
	}
	const height = font.height;
	return Number.isFinite(height) && height > 0 ? height : undefined;
}

export function resolveFontSize(
	font: Font,
	fontSize: number,
	sizeMode?: FontSizeMode,
): number {
	const height = resolveFontHeight(font, fontSize, sizeMode);
	return height === undefined
		? fontSize
		: (fontSize * font.unitsPerEm) / height;
}

export function resolveFontScale(
	font: Font,
	fontSize: number,
	sizeMode?: FontSizeMode,
): number {
	const effectiveSize = resolveFontSize(font, fontSize, sizeMode);
	return effectiveSize / font.unitsPerEm;
}
