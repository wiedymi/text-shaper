/**
 * Point movement instructions
 *
 * These are the core hinting operations that actually move glyph points.
 */

import { compensate, round } from "../rounding.ts";
import { mulFix, scaleFUnits } from "../scale.ts";
import {
	type ExecContext,
	type F26Dot6,
	type GlyphZone,
	type Point,
	selectPointZone,
	TouchFlag,
	type UnitVector,
} from "../types.ts";

function dotFix14(ax: F26Dot6, ay: F26Dot6, bx: number, by: number): F26Dot6 {
	// A fixed-point unit component selects an exact axis even if the
	// other component retained a small residue during normalization.
	if (bx === 0x4000) return ax;
	if (by === 0x4000) return ay;
	const c = ax * bx + ay * by;
	const rounded = c + 0x2000 + (c < 0 ? -1 : 0);
	return Math.floor(rounded / 0x4000);
}

function mulFix14(a: F26Dot6, b: number): F26Dot6 {
	const c = a * b;
	const rounded = c + 0x2000 + (c < 0 ? -1 : 0);
	return Math.floor(rounded / 0x4000);
}

function projectDelta(a: Point, b: Point, vector: UnitVector): F26Dot6 {
	return dotFix14(a.x - b.x, a.y - b.y, vector.x, vector.y);
}

function hasDesignCoordinates(ctx: ExecContext, zone: GlyphZone): boolean {
	return zone !== ctx.twilight && zone.orus.length >= zone.nPoints;
}

function originalDistance(
	ctx: ExecContext,
	zone1: GlyphZone,
	p1: number,
	zone2: GlyphZone,
	p2: number,
): F26Dot6 {
	// Twilight points have no design coordinates. For outline points, scale
	// the difference once to avoid rounding both endpoints independently.
	const vector = ctx.GS.dualVector;
	if (
		ctx.isComposite ||
		!hasDesignCoordinates(ctx, zone1) ||
		!hasDesignCoordinates(ctx, zone2)
	)
		return projectDelta(zone1.org[p1], zone2.org[p2], vector);
	const dist = projectDelta(zone1.orus[p1], zone2.orus[p2], vector);
	return scaleFUnits(dist, ctx.scaleFix);
}

function mulDiv(a: number, b: number, c: number): number {
	if (c === 0) return (a ^ b) < 0 ? -0x7fffffff : 0x7fffffff;

	let sign = 1;
	if (a < 0) {
		a = -a;
		sign = -sign;
	}
	if (b < 0) {
		b = -b;
		sign = -sign;
	}
	if (c < 0) {
		c = -c;
		sign = -sign;
	}

	const half = Math.floor(c / 2);
	const numerator = a * b + half;
	let result = Math.floor(numerator / c);
	// Keep both sides of the rounding threshold distinct for wide spans.
	if (
		numerator > Number.MAX_SAFE_INTEGER &&
		Number.isSafeInteger(a) &&
		Number.isSafeInteger(b) &&
		Number.isSafeInteger(c)
	) {
		result = Number((BigInt(a) * BigInt(b) + BigInt(half)) / BigInt(c));
	}
	return sign < 0 ? -result : result;
}

/**
 * Project a point onto the projection vector
 */
export function project(ctx: ExecContext, p: Point): F26Dot6 {
	return dotFix14(p.x, p.y, ctx.GS.projVector.x, ctx.GS.projVector.y);
}

/**
 * Project using dual vector (for original positions)
 */
export function dualProject(ctx: ExecContext, p: Point): F26Dot6 {
	return dotFix14(p.x, p.y, ctx.GS.dualVector.x, ctx.GS.dualVector.y);
}

enum Movement {
	Direct,
	Original,
	Shift,
}

function touchMask(vector: UnitVector): number {
	return (vector.x ? TouchFlag.X : 0) | (vector.y ? TouchFlag.Y : 0);
}

/** Move and touch a point along the effective movement vector. */
export function movePoint(
	ctx: ExecContext,
	zone: GlyphZone,
	pointIndex: number,
	distance: F26Dot6,
): void {
	zone.tags[pointIndex] |= moveAlongVector(
		ctx,
		zone.cur[pointIndex],
		distance,
		Movement.Direct,
	);
}

function moveAlongVector(
	ctx: ExecContext,
	pt: Point,
	distance: F26Dot6,
	mode: Movement,
): number {
	const fv = ctx.GS.freeVector;
	const pv = ctx.GS.projVector;
	const dot = (fv.x * pv.x + fv.y * pv.y + 0x2000) >> 14;
	// FreeType 2.15 suppresses nearly perpendicular movements altogether.
	if (Math.abs(dot) < 0x1555) return 0;
	let compatibility =
		mode === Movement.Original ? 0 : ctx.backwardCompatibility;
	// Direct moves on an exact axis must not move or touch the other axis.
	// SHP, SHC and SHZ instead use the full projected displacement.
	if (dot >= 0x3ffe && mode !== Movement.Shift) {
		if (fv.x === 0x4000) {
			if (!compatibility) pt.x += distance;
			return TouchFlag.X;
		}
		if (fv.y === 0x4000) {
			if (compatibility !== 0x7) pt.y += distance;
			return TouchFlag.Y;
		}
	}

	// FreeType allows both components of diagonal direct moves when
	// projecting horizontally, even after IUP in compatibility mode.
	if (mode === Movement.Direct && pv.y === 0) compatibility = 0;

	// The movement vector is 16.16. Round only after applying it.
	const divisor = dot >= 0x3ffe ? 0x4000 : dot;
	if (fv.x && !compatibility)
		pt.x += mulFix(distance, Math.trunc((fv.x * 0x10000) / divisor));
	if (fv.y && compatibility !== 0x7)
		pt.y += mulFix(distance, Math.trunc((fv.y * 0x10000) / divisor));
	return touchMask(fv);
}

/**
 * Get current position of a point projected onto projection vector
 */
export function getCurrent(
	ctx: ExecContext,
	zone: GlyphZone,
	pointIndex: number,
): F26Dot6 {
	const pt = zone.cur[pointIndex];
	if (!pt) return 0;
	return project(ctx, pt);
}

/**
 * Get original position of a point projected onto dual vector
 */
export function getOriginal(
	ctx: ExecContext,
	zone: GlyphZone,
	pointIndex: number,
): F26Dot6 {
	const pt = zone.org[pointIndex];
	if (!pt) return 0;
	return dualProject(ctx, pt);
}

/**
 * Mark point as touched in the current direction
 */
export function touchPoint(
	ctx: ExecContext,
	zone: GlyphZone,
	pointIndex: number,
): void {
	zone.tags[pointIndex] |= touchMask(ctx.GS.freeVector);
}

// =============================================================================
// MDAP - Move Direct Absolute Point
// =============================================================================

/** MDAP - Move Direct Absolute Point */
export function MDAP(ctx: ExecContext, doRound: boolean): void {
	const pointIndex = ctx.stack[--ctx.stackTop];

	const zone = ctx.zp0;
	if (pointIndex < 0 || pointIndex >= zone.nPoints) {
		ctx.error = `MDAP: invalid point ${pointIndex}`;
		return;
	}

	let distance = getCurrent(ctx, zone, pointIndex);

	if (doRound) {
		const comp = compensate(distance, ctx.GS);
		distance = round(distance, comp, ctx.GS) - distance;
	} else {
		distance = 0;
	}

	movePoint(ctx, zone, pointIndex, distance);

	ctx.GS.rp0 = pointIndex;
	ctx.GS.rp1 = pointIndex;
}

// =============================================================================
// MIAP - Move Indirect Absolute Point
// =============================================================================

/** MIAP - Move Indirect Absolute Point (uses CVT) */
export function MIAP(ctx: ExecContext, doRound: boolean): void {
	const cvtIndex = ctx.stack[--ctx.stackTop];
	const pointIndex = ctx.stack[--ctx.stackTop];

	const zone = ctx.zp0;
	if (pointIndex < 0 || pointIndex >= zone.nPoints) {
		ctx.error = `MIAP: invalid point ${pointIndex}`;
		return;
	}

	if (cvtIndex < 0 || cvtIndex >= ctx.cvtSize) {
		return;
	}

	let cvtDistance = ctx.cvt[cvtIndex];
	if (zone === ctx.twilight) {
		// MIAP initializes the original position before rounding the current one.
		const org = zone.org[pointIndex];
		org.x = mulFix14(cvtDistance, ctx.GS.freeVector.x);
		org.y = mulFix14(cvtDistance, ctx.GS.freeVector.y);
		zone.cur[pointIndex].x = org.x;
		zone.cur[pointIndex].y = org.y;
	}
	const currentPos = getCurrent(ctx, zone, pointIndex);

	if (doRound) {
		// Check if we should use CVT value or current position
		const diff = Math.abs(cvtDistance - currentPos);

		if (diff > ctx.GS.controlValueCutIn) {
			// Difference too large, use current position
			cvtDistance = currentPos;
		}

		const comp = compensate(cvtDistance, ctx.GS);
		cvtDistance = round(cvtDistance, comp, ctx.GS);
	}

	const distance = cvtDistance - currentPos;
	movePoint(ctx, zone, pointIndex, distance);

	ctx.GS.rp0 = pointIndex;
	ctx.GS.rp1 = pointIndex;
}

// =============================================================================
// MDRP - Move Direct Relative Point
// =============================================================================

/** MDRP - Move Direct Relative Point */
export function MDRP(ctx: ExecContext, flags: number): void {
	const pointIndex = ctx.stack[--ctx.stackTop];

	const setRp0 = (flags & 0x10) !== 0;
	const keepMinDist = (flags & 0x08) !== 0;
	const doRound = (flags & 0x04) !== 0;

	const zp0 = ctx.zp0;
	const zp1 = ctx.zp1;

	if (pointIndex < 0 || pointIndex >= zp1.nPoints) {
		ctx.error = `MDRP: invalid point ${pointIndex}`;
		return;
	}

	const rp0 = ctx.GS.rp0;
	if (rp0 < 0 || rp0 >= zp0.nPoints) {
		ctx.error = `MDRP: invalid rp0 ${rp0}`;
		return;
	}

	// Get original distance (using dual projection vector)
	let orgDist = originalDistance(ctx, zp1, pointIndex, zp0, rp0);

	// Single width cut-in test
	if (
		ctx.GS.singleWidthCutIn > 0 &&
		Math.abs(orgDist - ctx.GS.singleWidthValue) < ctx.GS.singleWidthCutIn
	) {
		orgDist = orgDist >= 0 ? ctx.GS.singleWidthValue : -ctx.GS.singleWidthValue;
	}

	const comp = compensate(orgDist, ctx.GS);
	// Low flag bits select engine compensation, never a different grid.
	let distance = doRound ? round(orgDist, comp, ctx.GS) : orgDist + comp;

	// Apply minimum distance
	if (keepMinDist) {
		if (orgDist >= 0) {
			if (distance < ctx.GS.minimumDistance) {
				distance = ctx.GS.minimumDistance;
			}
		} else {
			if (distance > -ctx.GS.minimumDistance) {
				distance = -ctx.GS.minimumDistance;
			}
		}
	}

	// Calculate actual movement needed
	const currentDist = projectDelta(
		zp1.cur[pointIndex],
		zp0.cur[rp0],
		ctx.GS.projVector,
	);
	const move = distance - currentDist;
	movePoint(ctx, zp1, pointIndex, move);

	ctx.GS.rp1 = ctx.GS.rp0;
	ctx.GS.rp2 = pointIndex;
	if (setRp0) {
		ctx.GS.rp0 = pointIndex;
	}
}

// =============================================================================
// MIRP - Move Indirect Relative Point
// =============================================================================

/** MIRP - Move Indirect Relative Point (uses CVT) */
export function MIRP(ctx: ExecContext, flags: number): void {
	const cvtIndex = ctx.stack[--ctx.stackTop];
	const pointIndex = ctx.stack[--ctx.stackTop];

	const setRp0 = (flags & 0x10) !== 0;
	const keepMinDist = (flags & 0x08) !== 0;
	const doRound = (flags & 0x04) !== 0;

	const zp0 = ctx.zp0;
	const zp1 = ctx.zp1;

	if (pointIndex < 0 || pointIndex >= zp1.nPoints) {
		ctx.error = `MIRP: invalid point ${pointIndex}`;
		return;
	}

	if (cvtIndex < -1 || cvtIndex >= ctx.cvtSize) {
		return;
	}

	const rp0 = ctx.GS.rp0;
	if (rp0 < 0 || rp0 >= zp0.nPoints) {
		ctx.error = `MIRP: invalid rp0 ${rp0}`;
		return;
	}

	// Get CVT distance (cvt[-1] = 0)
	let cvtDist = cvtIndex === -1 ? 0 : ctx.cvt[cvtIndex];

	// Single width test
	if (
		ctx.GS.singleWidthCutIn > 0 &&
		Math.abs(cvtDist - ctx.GS.singleWidthValue) < ctx.GS.singleWidthCutIn
	) {
		cvtDist = cvtDist >= 0 ? ctx.GS.singleWidthValue : -ctx.GS.singleWidthValue;
	}

	// Twilight points special case: update org/cur from CVT + free vector
	if (ctx.GS.gep1 === 0) {
		const orgRp0 = ctx.zp0.org[rp0];
		const dx = mulFix14(cvtDist, ctx.GS.freeVector.x);
		const dy = mulFix14(cvtDist, ctx.GS.freeVector.y);
		ctx.zp1.org[pointIndex].x = orgRp0.x + dx;
		ctx.zp1.org[pointIndex].y = orgRp0.y + dy;
		ctx.zp1.cur[pointIndex].x = ctx.zp1.org[pointIndex].x;
		ctx.zp1.cur[pointIndex].y = ctx.zp1.org[pointIndex].y;
	}

	// The twilight initialization determines the sign used by auto-flip.
	const orgDist = projectDelta(
		zp1.org[pointIndex],
		zp0.org[rp0],
		ctx.GS.dualVector,
	);
	if (ctx.GS.autoFlip) {
		if ((orgDist ^ cvtDist) < 0) {
			cvtDist = -cvtDist;
		}
	}

	let distance: F26Dot6 = cvtDist;
	const comp = compensate(cvtDist, ctx.GS);

	if (doRound) {
		// Cut-in test only if both points are in the same zone.
		if (ctx.GS.gep0 === ctx.GS.gep1) {
			const diff = Math.abs(cvtDist - orgDist);
			if (diff > ctx.GS.controlValueCutIn) {
				distance = orgDist;
			}
		}
		distance = round(distance, comp, ctx.GS);
	} else {
		distance = distance + comp;
	}

	// Apply minimum distance
	if (keepMinDist) {
		if (orgDist >= 0) {
			if (distance < ctx.GS.minimumDistance) {
				distance = ctx.GS.minimumDistance;
			}
		} else {
			if (distance > -ctx.GS.minimumDistance) {
				distance = -ctx.GS.minimumDistance;
			}
		}
	}

	// Calculate actual movement needed
	const currentDist = projectDelta(
		zp1.cur[pointIndex],
		zp0.cur[rp0],
		ctx.GS.projVector,
	);
	const move = distance - currentDist;
	movePoint(ctx, zp1, pointIndex, move);

	ctx.GS.rp1 = ctx.GS.rp0;
	ctx.GS.rp2 = pointIndex;
	if (setRp0) {
		ctx.GS.rp0 = pointIndex;
	}
}

// =============================================================================
// SHP - Shift Point
// =============================================================================

/** SHP - Shift Point using reference point */
export function SHP(ctx: ExecContext, useRp1: boolean): void {
	const refZone = useRp1 ? ctx.zp0 : ctx.zp1;
	const refPoint = useRp1 ? ctx.GS.rp1 : ctx.GS.rp2;

	if (refPoint < 0 || refPoint >= refZone.nPoints) {
		ctx.error = `SHP: invalid reference point ${refPoint}`;
		return;
	}

	// Calculate shift amount from reference point movement
	const shift = projectDelta(
		refZone.cur[refPoint],
		refZone.org[refPoint],
		ctx.GS.projVector,
	);

	// Apply to loop count points
	const zone = ctx.zp2;
	const count = ctx.GS.loop;
	ctx.GS.loop = 1;

	for (let i = 0; i < count; i++) {
		const pointIndex = ctx.stack[--ctx.stackTop];

		if (pointIndex < 0 || pointIndex >= zone.nPoints) {
			ctx.error = `SHP: invalid point ${pointIndex}`;
			return;
		}

		moveAlongVector(ctx, zone.cur[pointIndex], shift, Movement.Shift);
		touchPoint(ctx, zone, pointIndex);
	}
}

// =============================================================================
// SHC - Shift Contour
// =============================================================================

/** SHC - Shift Contour using reference point */
export function SHC(ctx: ExecContext, useRp1: boolean): void {
	const contourIndex = ctx.stack[--ctx.stackTop];

	const refZone = useRp1 ? ctx.zp0 : ctx.zp1;
	const refPoint = useRp1 ? ctx.GS.rp1 : ctx.GS.rp2;

	if (refPoint < 0 || refPoint >= refZone.nPoints) {
		ctx.error = `SHC: invalid reference point ${refPoint}`;
		return;
	}

	const zone = ctx.zp2;
	// The twilight zone has a single virtual contour containing all its points.
	const twilight = zone === ctx.twilight;
	if (contourIndex < 0 || contourIndex >= (twilight ? 1 : zone.nContours)) {
		ctx.error = `SHC: invalid contour ${contourIndex}`;
		return;
	}

	// Calculate shift amount
	const shift = projectDelta(
		refZone.cur[refPoint],
		refZone.org[refPoint],
		ctx.GS.projVector,
	);

	// Get contour bounds
	const start = contourIndex === 0 ? 0 : zone.contours[contourIndex - 1] + 1;
	const end = twilight ? zone.nPoints - 1 : zone.contours[contourIndex];

	// Shift all points in contour (except reference point if in same zone)
	for (let i = start; i <= end; i++) {
		if (zone === refZone && i === refPoint) continue;
		moveAlongVector(ctx, zone.cur[i], shift, Movement.Shift);
		touchPoint(ctx, zone, i);
	}
}

// =============================================================================
// SHZ - Shift Zone
// =============================================================================

/** SHZ - Shift Zone using reference point */
export function SHZ(ctx: ExecContext, useRp1: boolean): void {
	const zoneIndex = ctx.stack[--ctx.stackTop];

	const refZone = useRp1 ? ctx.zp0 : ctx.zp1;
	const refPoint = useRp1 ? ctx.GS.rp1 : ctx.GS.rp2;

	if (refPoint < 0 || refPoint >= refZone.nPoints) {
		ctx.error = `SHZ: invalid reference point ${refPoint}`;
		return;
	}

	const zone = selectPointZone(ctx, zoneIndex);

	// Calculate shift amount
	const shift = projectDelta(
		refZone.cur[refPoint],
		refZone.org[refPoint],
		ctx.GS.projVector,
	);

	// The glyph's phantom points follow the last outline contour.
	const limit =
		zone === ctx.twilight
			? zone.nPoints
			: Math.min(zone.nPoints, (zone.contours[zone.nContours - 1] ?? -1) + 1);
	for (let i = 0; i < limit; i++) {
		if (zone === refZone && i === refPoint) continue;
		moveAlongVector(ctx, zone.cur[i], shift, Movement.Shift);
		// Note: SHZ doesn't set touch flags
	}
}

// =============================================================================
// SHPIX - Shift Point by Pixel Amount
// =============================================================================

function movePointFree(
	ctx: ExecContext,
	zone: GlyphZone,
	pointIndex: number,
	dx: F26Dot6,
	dy: F26Dot6,
): void {
	const fv = ctx.GS.freeVector;
	if (fv.x !== 0) {
		if (!ctx.backwardCompatibility) {
			zone.cur[pointIndex].x += dx;
		}
	}
	if (fv.y !== 0) {
		if (ctx.backwardCompatibility !== 0x7) {
			zone.cur[pointIndex].y += dy;
		}
	}
}

/** SHPIX - Shift Point by Pixel Amount */
export function SHPIX(ctx: ExecContext): void {
	const distance = ctx.stack[--ctx.stackTop];

	const zone = ctx.zp2;
	const count = ctx.GS.loop;
	ctx.GS.loop = 1;
	const inTwilight =
		ctx.GS.gep0 === 0 || ctx.GS.gep1 === 0 || ctx.GS.gep2 === 0;
	const dx = mulFix14(distance, ctx.GS.freeVector.x);
	const dy = mulFix14(distance, ctx.GS.freeVector.y);

	for (let i = 0; i < count; i++) {
		const pointIndex = ctx.stack[--ctx.stackTop];

		if (pointIndex < 0 || pointIndex >= zone.nPoints) {
			ctx.error = `SHPIX: invalid point ${pointIndex}`;
			return;
		}

		if (ctx.backwardCompatibility) {
			if (
				inTwilight ||
				(ctx.backwardCompatibility !== 0x7 &&
					((ctx.isComposite && ctx.GS.freeVector.y !== 0) ||
						zone.tags[pointIndex] & TouchFlag.Y))
			) {
				movePointFree(ctx, zone, pointIndex, 0, dy);
				touchPoint(ctx, zone, pointIndex);
			}
		} else {
			movePointFree(ctx, zone, pointIndex, dx, dy);
			touchPoint(ctx, zone, pointIndex);
		}
	}
}

// =============================================================================
// IP - Interpolate Point
// =============================================================================

/** IP - Interpolate Point */
export function IP(ctx: ExecContext): void {
	const rp1 = ctx.GS.rp1;
	const rp2 = ctx.GS.rp2;

	if (rp1 < 0 || rp1 >= ctx.zp0.nPoints) {
		ctx.error = `IP: invalid rp1 ${rp1}`;
		return;
	}
	if (rp2 < 0 || rp2 >= ctx.zp1.nPoints) {
		ctx.error = `IP: invalid rp2 ${rp2}`;
		return;
	}

	// The scale cancels in the ratio. Keep design precision unless a twilight
	// zone requires all three points to use scaled original coordinates.
	const coords =
		hasDesignCoordinates(ctx, ctx.zp0) &&
		hasDesignCoordinates(ctx, ctx.zp1) &&
		hasDesignCoordinates(ctx, ctx.zp2)
			? "orus"
			: "org";
	const orgBase = ctx.zp0[coords][rp1];
	const curBase = ctx.zp0.cur[rp1];
	const orgRange = projectDelta(
		ctx.zp1[coords][rp2],
		orgBase,
		ctx.GS.dualVector,
	);
	const curRange = projectDelta(ctx.zp1.cur[rp2], curBase, ctx.GS.projVector);

	const zone = ctx.zp2;
	const count = ctx.GS.loop;
	ctx.GS.loop = 1;

	for (let i = 0; i < count; i++) {
		const pointIndex = ctx.stack[--ctx.stackTop];

		if (pointIndex < 0 || pointIndex >= zone.nPoints) {
			ctx.error = `IP: invalid point ${pointIndex}`;
			return;
		}

		const orgDist = projectDelta(
			zone[coords][pointIndex],
			orgBase,
			ctx.GS.dualVector,
		);
		const curDist = projectDelta(
			zone.cur[pointIndex],
			curBase,
			ctx.GS.projVector,
		);

		let newDist: F26Dot6;
		if (orgDist !== 0) {
			if (orgRange !== 0) {
				newDist = mulDiv(orgDist, curRange, orgRange);
			} else {
				newDist = orgDist;
			}
		} else {
			newDist = 0;
		}

		movePoint(ctx, zone, pointIndex, newDist - curDist);
	}
}

// =============================================================================
// ALIGNRP - Align Reference Point
// =============================================================================

/** ALIGNRP - Align to Reference Point */
export function ALIGNRP(ctx: ExecContext): void {
	const rp0 = ctx.GS.rp0;

	if (rp0 < 0 || rp0 >= ctx.zp0.nPoints) {
		ctx.error = `ALIGNRP: invalid rp0 ${rp0}`;
		return;
	}

	const ref = ctx.zp0.cur[rp0];

	const zone = ctx.zp1;
	const count = ctx.GS.loop;
	ctx.GS.loop = 1;

	for (let i = 0; i < count; i++) {
		const pointIndex = ctx.stack[--ctx.stackTop];

		if (pointIndex < 0 || pointIndex >= zone.nPoints) {
			ctx.error = `ALIGNRP: invalid point ${pointIndex}`;
			return;
		}

		const distance = projectDelta(ref, zone.cur[pointIndex], ctx.GS.projVector);

		movePoint(ctx, zone, pointIndex, distance);
	}
}

// =============================================================================
// MSIRP - Move Stack Indirect Relative Point
// =============================================================================

/** MSIRP - Move Stack Indirect Relative Point */
export function MSIRP(ctx: ExecContext, setRp0: boolean): void {
	const distance = ctx.stack[--ctx.stackTop];
	const pointIndex = ctx.stack[--ctx.stackTop];

	const zp0 = ctx.zp0;
	const zp1 = ctx.zp1;

	if (pointIndex < 0 || pointIndex >= zp1.nPoints) {
		ctx.error = `MSIRP: invalid point ${pointIndex}`;
		return;
	}

	const rp0 = ctx.GS.rp0;
	if (rp0 < 0 || rp0 >= zp0.nPoints) {
		ctx.error = `MSIRP: invalid rp0 ${rp0}`;
		return;
	}

	if (zp1 === ctx.twilight) {
		const org = zp1.org[pointIndex];
		org.x = zp0.org[rp0].x;
		org.y = zp0.org[rp0].y;
		moveAlongVector(ctx, org, distance, Movement.Original);
		zp1.cur[pointIndex].x = org.x;
		zp1.cur[pointIndex].y = org.y;
	}

	// Calculate current distance and move to achieve desired distance
	const currentDist = projectDelta(
		zp1.cur[pointIndex],
		zp0.cur[rp0],
		ctx.GS.projVector,
	);
	const move = distance - currentDist;

	movePoint(ctx, zp1, pointIndex, move);

	ctx.GS.rp1 = ctx.GS.rp0;
	ctx.GS.rp2 = pointIndex;
	if (setRp0) {
		ctx.GS.rp0 = pointIndex;
	}
}

// =============================================================================
// ISECT - Move Point to Intersection
// =============================================================================

/** ISECT - Move Point to Intersection of two lines */
export function ISECT(ctx: ExecContext): void {
	const b1 = ctx.stack[--ctx.stackTop];
	const b0 = ctx.stack[--ctx.stackTop];
	const a1 = ctx.stack[--ctx.stackTop];
	const a0 = ctx.stack[--ctx.stackTop];
	const point = ctx.stack[--ctx.stackTop];

	// Line A: points a0 to a1 in zp1
	// Line B: points b0 to b1 in zp0
	// Move point in zp2 to intersection (FreeType-style)

	const zone0 = ctx.zp0;
	const zone1 = ctx.zp1;
	const zone2 = ctx.zp2;

	if (a0 < 0 || a0 >= zone1.nPoints || a1 < 0 || a1 >= zone1.nPoints) {
		ctx.error = `ISECT: invalid line A points`;
		return;
	}
	if (b0 < 0 || b0 >= zone0.nPoints || b1 < 0 || b1 >= zone0.nPoints) {
		ctx.error = `ISECT: invalid line B points`;
		return;
	}
	if (point < 0 || point >= zone2.nPoints) {
		ctx.error = `ISECT: invalid point ${point}`;
		return;
	}

	const pa0 = zone1.cur[a0];
	const pa1 = zone1.cur[a1];
	const pb0 = zone0.cur[b0];
	const pb1 = zone0.cur[b1];

	const dbx = pb1.x - pb0.x;
	const dby = pb1.y - pb0.y;
	const dax = pa1.x - pa0.x;
	const day = pa1.y - pa0.y;
	const dx = pb0.x - pa0.x;
	const dy = pb0.y - pa0.y;

	// Cross/dot products (scaled by 0x40 like FreeType)
	const discriminant = mulDiv(dax, -dby, 0x40) + mulDiv(day, dbx, 0x40);
	const dotproduct = mulDiv(dax, dbx, 0x40) + mulDiv(day, dby, 0x40);

	const pt = zone2.cur[point];
	if (
		Math.abs(discriminant) * 19 > Math.abs(dotproduct) &&
		discriminant !== 0
	) {
		const val = mulDiv(dx, -dby, 0x40) + mulDiv(dy, dbx, 0x40);
		const rx = mulDiv(val, dax, discriminant);
		const ry = mulDiv(val, day, discriminant);
		pt.x = pa0.x + rx;
		pt.y = pa0.y + ry;
	} else {
		// Fallback: average of endpoints
		pt.x = Math.trunc((pa0.x + pa1.x + pb0.x + pb1.x) / 4);
		pt.y = Math.trunc((pa0.y + pa1.y + pb0.y + pb1.y) / 4);
	}

	zone2.tags[point] |= TouchFlag.Both;
}

// =============================================================================
// ALIGNPTS - Align Points
// =============================================================================

/** ALIGNPTS - Align two points */
export function ALIGNPTS(ctx: ExecContext): void {
	const p2 = ctx.stack[--ctx.stackTop];
	const p1 = ctx.stack[--ctx.stackTop];

	const zone1 = ctx.zp1;
	const zone2 = ctx.zp0;

	if (p1 < 0 || p1 >= zone1.nPoints) {
		ctx.error = `ALIGNPTS: invalid point ${p1}`;
		return;
	}
	if (p2 < 0 || p2 >= zone2.nPoints) {
		ctx.error = `ALIGNPTS: invalid point ${p2}`;
		return;
	}

	// Move the two points equally, including odd distances in 26.6 units.
	const distance = projectDelta(
		zone2.cur[p2],
		zone1.cur[p1],
		ctx.GS.projVector,
	);
	const half = Math.trunc(distance / 2);
	movePoint(ctx, zone1, p1, half);
	movePoint(ctx, zone2, p2, -half);
}

// =============================================================================
// GC - Get Coordinate
// =============================================================================

/** GC - Get Coordinate projected onto projection vector */
export function GC(ctx: ExecContext, useOriginal: boolean): void {
	const pointIndex = ctx.stack[--ctx.stackTop];
	const zone = ctx.zp2;

	if (pointIndex < 0 || pointIndex >= zone.nPoints) {
		ctx.error = `GC: invalid point ${pointIndex}`;
		ctx.stack[ctx.stackTop++] = 0;
		return;
	}

	const coord = useOriginal
		? dualProject(ctx, zone.org[pointIndex])
		: getCurrent(ctx, zone, pointIndex);

	ctx.stack[ctx.stackTop++] = coord;
}

// =============================================================================
// SCFS - Set Coordinate From Stack
// =============================================================================

/** SCFS - Set Coordinate From Stack */
export function SCFS(ctx: ExecContext): void {
	const coord = ctx.stack[--ctx.stackTop];
	const pointIndex = ctx.stack[--ctx.stackTop];

	const zone = ctx.zp2;

	if (pointIndex < 0 || pointIndex >= zone.nPoints) {
		ctx.error = `SCFS: invalid point ${pointIndex}`;
		return;
	}

	const current = getCurrent(ctx, zone, pointIndex);
	movePoint(ctx, zone, pointIndex, coord - current);
	if (zone === ctx.twilight) {
		zone.org[pointIndex].x = zone.cur[pointIndex].x;
		zone.org[pointIndex].y = zone.cur[pointIndex].y;
	}
}

// =============================================================================
// MD - Measure Distance
// =============================================================================

/** MD - Measure Distance between two points */
export function MD(ctx: ExecContext, useOriginal: boolean): void {
	const p2 = ctx.stack[--ctx.stackTop];
	const p1 = ctx.stack[--ctx.stackTop];

	const zone0 = ctx.zp0;
	const zone1 = ctx.zp1;

	if (p1 < 0 || p1 >= zone0.nPoints) {
		ctx.error = `MD: invalid point ${p1}`;
		ctx.stack[ctx.stackTop++] = 0;
		return;
	}
	if (p2 < 0 || p2 >= zone1.nPoints) {
		ctx.error = `MD: invalid point ${p2}`;
		ctx.stack[ctx.stackTop++] = 0;
		return;
	}

	ctx.stack[ctx.stackTop++] = useOriginal
		? originalDistance(ctx, zone0, p1, zone1, p2)
		: projectDelta(zone0.cur[p1], zone1.cur[p2], ctx.GS.projVector);
}

// =============================================================================
// MPPEM / MPS - Get Pixels Per EM / Point Size
// =============================================================================

/** MPPEM - Measure Pixels Per EM */
export function MPPEM(ctx: ExecContext): void {
	ctx.stack[ctx.stackTop++] = ctx.ppem;
}

/** MPS - Measure Point Size */
export function MPS(ctx: ExecContext): void {
	ctx.stack[ctx.stackTop++] = ctx.pointSize;
}

// =============================================================================
// FLIPPT - Flip Point
// =============================================================================

/** FLIPPT - Flip on-curve/off-curve flag */
export function FLIPPT(ctx: ExecContext): void {
	const zone = ctx.pts;
	const count = ctx.GS.loop;
	ctx.GS.loop = 1;
	if (ctx.backwardCompatibility === 0x7) {
		ctx.stackTop -= count;
		return;
	}

	for (let i = 0; i < count; i++) {
		const pointIndex = ctx.stack[--ctx.stackTop];

		if (pointIndex < 0 || pointIndex >= zone.nPoints) {
			ctx.error = `FLIPPT: invalid point ${pointIndex}`;
			return;
		}

		// Toggle bit 0 (on-curve flag)
		zone.tags[pointIndex] ^= 0x01;
	}
}

// =============================================================================
// FLIPRGON / FLIPRGOFF - Flip Range On/Off
// =============================================================================

/** FLIPRGON - Set on-curve flag for range */
export function FLIPRGON(ctx: ExecContext): void {
	const endPoint = ctx.stack[--ctx.stackTop];
	const startPoint = ctx.stack[--ctx.stackTop];
	if (ctx.backwardCompatibility === 0x7) return;

	const zone = ctx.pts;

	if (startPoint < 0 || endPoint >= zone.nPoints || startPoint > endPoint) {
		ctx.error = `FLIPRGON: invalid range ${startPoint}-${endPoint}`;
		return;
	}

	for (let i = startPoint; i <= endPoint; i++) {
		zone.tags[i] |= 0x01; // Set on-curve
	}
}

/** FLIPRGOFF - Clear on-curve flag for range */
export function FLIPRGOFF(ctx: ExecContext): void {
	const endPoint = ctx.stack[--ctx.stackTop];
	const startPoint = ctx.stack[--ctx.stackTop];
	if (ctx.backwardCompatibility === 0x7) return;

	const zone = ctx.pts;

	if (startPoint < 0 || endPoint >= zone.nPoints || startPoint > endPoint) {
		ctx.error = `FLIPRGOFF: invalid range ${startPoint}-${endPoint}`;
		return;
	}

	for (let i = startPoint; i <= endPoint; i++) {
		zone.tags[i] &= ~0x01; // Clear on-curve
	}
}

// =============================================================================
// ROUND / NROUND - Round Value
// =============================================================================

/** ROUND - Round value */
export function ROUND(ctx: ExecContext, _colorIndex: number): void {
	const value = ctx.stack[--ctx.stackTop];
	const comp = compensate(value, ctx.GS);
	ctx.stack[ctx.stackTop++] = round(value, comp, ctx.GS);
}

/** NROUND - No-round (just applies engine compensation) */
export function NROUND(ctx: ExecContext, _colorIndex: number): void {
	const value = ctx.stack[--ctx.stackTop];
	const comp = compensate(value, ctx.GS);
	ctx.stack[ctx.stackTop++] = value + comp;
}
