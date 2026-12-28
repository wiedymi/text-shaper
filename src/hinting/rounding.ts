/**
 * TrueType rounding functions
 *
 * These implement the various rounding modes used by the interpreter.
 */

import { type F26Dot6, type GraphicsState, RoundMode } from "./types.ts";

function roundMagnitude(
	distance: F26Dot6,
	offset: F26Dot6,
	period: F26Dot6,
	phase = 0,
): F26Dot6 {
	// The magnitude of the smallest signed 26.6 value exceeds int32.
	const steps = Math.floor((Math.abs(distance) + offset) / period);
	if (steps < 0) return distance < 0 && phase !== 0 ? -phase : phase;
	const value = steps * period + phase;
	return distance < 0 ? -value : value;
}

/**
 * Round to grid (nearest integer pixel)
 */
export function roundToGrid(distance: F26Dot6, compensation: F26Dot6): F26Dot6 {
	return roundMagnitude(distance, compensation + 32, 64);
}

/**
 * Round to half grid (nearest half pixel)
 */
export function roundToHalfGrid(
	distance: F26Dot6,
	compensation: F26Dot6,
): F26Dot6 {
	return roundMagnitude(distance, compensation, 64, 32);
}

/**
 * Round to double grid (nearest half pixel boundary)
 */
export function roundToDoubleGrid(
	distance: F26Dot6,
	compensation: F26Dot6,
): F26Dot6 {
	return roundMagnitude(distance, compensation + 16, 32);
}

/**
 * Round down to grid (floor to pixel)
 */
export function roundDownToGrid(
	distance: F26Dot6,
	compensation: F26Dot6,
): F26Dot6 {
	return roundMagnitude(distance, compensation, 64);
}

/**
 * Round up to grid (ceiling to pixel)
 */
export function roundUpToGrid(
	distance: F26Dot6,
	compensation: F26Dot6,
): F26Dot6 {
	return roundMagnitude(distance, compensation + 63, 64);
}

/**
 * No rounding
 */
export function roundOff(distance: F26Dot6, _compensation: F26Dot6): F26Dot6 {
	return distance;
}

/**
 * Super rounding (parametric rounding)
 */
export function roundSuper(
	distance: F26Dot6,
	compensation: F26Dot6,
	GS: GraphicsState,
): F26Dot6 {
	const { period, phase, threshold } = GS;

	const steps = Math.floor(
		(Math.abs(distance) + threshold - phase + compensation) / period,
	);
	const value = Math.max(0, steps) * period + phase;
	return distance < 0 ? -value : value;
}

/**
 * Super rounding 45 degrees (for diagonal lines)
 */
export function roundSuper45(
	distance: F26Dot6,
	compensation: F26Dot6,
	GS: GraphicsState,
): F26Dot6 {
	// A diagonal grid period is not a power of two. A bitmask would
	// round to unrelated coordinates instead of multiples of the period.
	const { period, phase, threshold } = GS;
	const steps = Math.trunc(
		(Math.abs(distance) + threshold - phase + compensation) / period,
	);
	const value = Math.max(0, steps) * period + phase;
	return distance < 0 ? -value : value;
}

/**
 * Apply current rounding mode
 */
export function round(
	distance: F26Dot6,
	compensation: F26Dot6,
	GS: GraphicsState,
): F26Dot6 {
	switch (GS.roundState) {
		case RoundMode.ToGrid:
			return roundToGrid(distance, compensation);
		case RoundMode.ToHalfGrid:
			return roundToHalfGrid(distance, compensation);
		case RoundMode.ToDoubleGrid:
			return roundToDoubleGrid(distance, compensation);
		case RoundMode.DownToGrid:
			return roundDownToGrid(distance, compensation);
		case RoundMode.UpToGrid:
			return roundUpToGrid(distance, compensation);
		case RoundMode.Off:
			return roundOff(distance, compensation);
		case RoundMode.Super:
			return roundSuper(distance, compensation, GS);
		case RoundMode.Super45:
			return roundSuper45(distance, compensation, GS);
		default:
			return roundToGrid(distance, compensation);
	}
}

/**
 * Parse SROUND/S45ROUND selector byte
 */
export function parseSuperRound(
	selector: number,
	GS: GraphicsState,
	diagonal = false,
): void {
	// Select period, phase and threshold in 2.14 before converting to 26.6.
	const grid = diagonal ? 0x2d41 : 0x4000;
	const mode = (selector >> 6) & 3;
	const period = mode === 0 ? grid >> 1 : mode === 2 ? grid * 2 : grid;
	const phase = ((selector >> 4) & 3) * period;
	const threshold = selector & 15;
	GS.period = period >> 8;
	GS.phase = phase >> 10;
	GS.threshold =
		(threshold === 0
			? period - 1
			: Math.trunc(((threshold - 4) * period) / 8)) >> 8;
}

/**
 * Compensate distance for engine characteristics
 * Used with ROUND and movement instructions
 */
export function compensate(_distance: F26Dot6, _GS: GraphicsState): F26Dot6 {
	// Engine compensation is typically 0 for modern displays
	// But some fonts depend on it for grid-fitting
	return 0;
}
