/**
 * Synthetic Font Effects
 *
 * Provides transformations for creating synthetic bold, italic, and other effects
 * on glyph outlines. These are useful for fonts that don't have native bold/italic
 * variants.
 */

import { clonePath, resolvePathBounds } from "../render/outline-transform.ts";
import type { GlyphPath, PathCommand } from "../render/path.ts";
import { offsetContours } from "./asymmetric-stroke.ts";

/**
 * Apply oblique (slant/italic) transformation to a path
 *
 * @param path - The glyph path to transform
 * @param slant - Tangent of the slant angle (0.2 = ~12 degrees, typical italic)
 * @returns New path with slant applied
 *
 * Transform: x' = x + y * slant, y' = y
 */
export function obliquePath(path: GlyphPath, slant: number): GlyphPath {
	const commands: PathCommand[] = [];

	for (let i = 0; i < path.commands.length; i++) {
		const cmd = path.commands[i]!;
		switch (cmd.type) {
			case "M":
			case "L":
				commands.push({
					type: cmd.type,
					x: cmd.x + cmd.y * slant,
					y: cmd.y,
				});
				break;
			case "Q":
				commands.push({
					type: "Q",
					x1: cmd.x1 + cmd.y1 * slant,
					y1: cmd.y1,
					x: cmd.x + cmd.y * slant,
					y: cmd.y,
				});
				break;
			case "C":
				commands.push({
					type: "C",
					x1: cmd.x1 + cmd.y1 * slant,
					y1: cmd.y1,
					x2: cmd.x2 + cmd.y2 * slant,
					y2: cmd.y2,
					x: cmd.x + cmd.y * slant,
					y: cmd.y,
				});
				break;
			case "Z":
				commands.push({ type: "Z" });
				break;
		}
	}

	const bounds = resolvePathBounds({ commands, bounds: null });
	return { commands, bounds, flags: path.flags };
}

/**
 * Apply general 2D affine transformation to a path
 *
 * @param path - The glyph path to transform
 * @param matrix - 2D transformation matrix [a, b, c, d, e, f]
 * @returns New path with transformation applied
 *
 * Transform: x' = a*x + c*y + e, y' = b*x + d*y + f
 */
export function transformPath(
	path: GlyphPath,
	matrix: [number, number, number, number, number, number],
): GlyphPath {
	const [a, b, c, d, e, f] = matrix;

	const transformPoint = (x: number, y: number) => ({
		x: a * x + c * y + e,
		y: b * x + d * y + f,
	});

	const commands: PathCommand[] = [];

	for (let i = 0; i < path.commands.length; i++) {
		const cmd = path.commands[i]!;
		switch (cmd.type) {
			case "M":
			case "L": {
				const p = transformPoint(cmd.x, cmd.y);
				commands.push({
					type: cmd.type,
					x: p.x,
					y: p.y,
				});
				break;
			}
			case "Q": {
				const p1 = transformPoint(cmd.x1, cmd.y1);
				const p = transformPoint(cmd.x, cmd.y);
				commands.push({
					type: "Q",
					x1: p1.x,
					y1: p1.y,
					x: p.x,
					y: p.y,
				});
				break;
			}
			case "C": {
				const p1 = transformPoint(cmd.x1, cmd.y1);
				const p2 = transformPoint(cmd.x2, cmd.y2);
				const p = transformPoint(cmd.x, cmd.y);
				commands.push({
					type: "C",
					x1: p1.x,
					y1: p1.y,
					x2: p2.x,
					y2: p2.y,
					x: p.x,
					y: p.y,
				});
				break;
			}
			case "Z":
				commands.push({ type: "Z" });
				break;
		}
	}

	const bounds = resolvePathBounds({ commands, bounds: null });
	return { commands, bounds, flags: path.flags };
}

/**
 * Apply horizontal scaling (condensing/expanding) to a path
 *
 * @param path - The glyph path to transform
 * @param factor - Horizontal scale factor (< 1 = narrower, > 1 = wider)
 * @returns New path with horizontal scaling applied
 *
 * Transform: x' = x * factor, y' = y
 */
export function condensePath(path: GlyphPath, factor: number): GlyphPath {
	const commands: PathCommand[] = [];

	for (let i = 0; i < path.commands.length; i++) {
		const cmd = path.commands[i]!;
		switch (cmd.type) {
			case "M":
			case "L":
				commands.push({
					type: cmd.type,
					x: cmd.x * factor,
					y: cmd.y,
				});
				break;
			case "Q":
				commands.push({
					type: "Q",
					x1: cmd.x1 * factor,
					y1: cmd.y1,
					x: cmd.x * factor,
					y: cmd.y,
				});
				break;
			case "C":
				commands.push({
					type: "C",
					x1: cmd.x1 * factor,
					y1: cmd.y1,
					x2: cmd.x2 * factor,
					y2: cmd.y2,
					x: cmd.x * factor,
					y: cmd.y,
				});
				break;
			case "Z":
				commands.push({ type: "Z" });
				break;
		}
	}

	// Update bounds
	let bounds = path.bounds;
	if (bounds) {
		bounds = {
			xMin: (factor < 0 ? bounds.xMax : bounds.xMin) * factor,
			yMin: bounds.yMin,
			xMax: (factor < 0 ? bounds.xMin : bounds.xMax) * factor,
			yMax: bounds.yMax,
		};
	}

	return { commands, bounds, flags: path.flags };
}

/**
 * Embolden (make bolder) a path by offsetting the outline
 *
 * This implementation uses a simplified approach that offsets each contour
 * outward by moving points along the normal direction. For production use,
 * a proper stroking algorithm would be more accurate.
 *
 * @param path - The glyph path to embolden
 * @param strength - Offset strength in font units (positive = bolder, negative = thinner)
 * @returns New path with emboldening applied
 */
export function emboldenPath(path: GlyphPath, strength: number): GlyphPath {
	if (strength === 0) return clonePath(path);

	const border = Math.abs(strength);
	const { outer, inner } = offsetContours(
		path,
		{ xBorder: border, yBorder: border, eps: 0.25, lineJoin: "round" },
		"fill",
	);
	return strength > 0 ? outer : inner;
}
