import type { Reader } from "../../font/binary/reader.ts";
import type { Tag, uint16 } from "../../types.ts";
import type { Feature } from "./layout-common.ts";

/**
 * FeatureVariations table
 * Allows different feature substitutions based on variation axis coordinates
 * Used in GSUB/GPOS for variable fonts
 */
export interface FeatureVariations {
	majorVersion: number;
	minorVersion: number;
	featureVariationRecords: FeatureVariationRecord[];
}

/**
 * Feature variation record
 * Contains a condition set and feature substitutions to apply when conditions are met
 */
export interface FeatureVariationRecord {
	conditionSet: ConditionSet;
	featureTableSubstitution: FeatureTableSubstitution;
}

/**
 * Condition set - all conditions must be met
 */
export interface ConditionSet {
	conditions: Condition[];
}

/**
 * Single axis condition
 */
export interface Condition {
	format: number;
	axisIndex: uint16;
	filterRangeMinValue: number; // F2DOT14
	filterRangeMaxValue: number; // F2DOT14
}

/**
 * Feature table substitution
 * Maps feature indices to replacement feature tables
 */
export interface FeatureTableSubstitution {
	majorVersion: number;
	minorVersion: number;
	substitutions: FeatureSubstitutionRecord[];
}

/**
 * Single feature substitution record
 */
export interface FeatureSubstitutionRecord {
	featureIndex: uint16;
	alternateFeature: AlternateFeature;
}

/**
 * Alternate feature table
 */
export type AlternateFeature = Feature;

export function parseFeature(reader: Reader): Feature {
	const header = reader.uint32();
	const featureParamsOffset = header >>> 16,
		lookupIndexCount = header & 0xffff;
	const lookupListIndices = reader.uint16List(lookupIndexCount);

	return {
		featureParamsOffset,
		lookupListIndices,
	};
}

/** Read shared tables once, including when many records point to one list. */
export function parseFeatureVariations(reader: Reader): FeatureVariations {
	const majorVersion = reader.uint16();
	const minorVersion = reader.uint16();
	const featureVariationRecords: FeatureVariationRecord[] = [];
	const result = { majorVersion, minorVersion, featureVariationRecords };
	if (majorVersion !== 1) return result;
	const count = reader.uint32();
	reader.ensureRemaining(count * 8);
	const conditions = new Map<number, ConditionSet | null>([
		[0, { conditions: [] }],
	]);
	const replacements = new Map<number, FeatureTableSubstitution | null>([
		[0, { majorVersion: 1, minorVersion: 0, substitutions: [] }],
	]);
	const alternates = new Map<number, Feature>();
	for (let i = 0; i < count; i++) {
		const setOffset = reader.offset32();
		const substOffset = reader.offset32();
		let conditionSet = conditions.get(setOffset);
		if (conditionSet === undefined) {
			conditionSet = parseConditionSet(reader.sliceFrom(setOffset));
			conditions.set(setOffset, conditionSet);
		}
		if (!conditionSet) continue;
		let featureTableSubstitution = replacements.get(substOffset);
		if (featureTableSubstitution === undefined) {
			featureTableSubstitution = parseFeatureTableSubstitution(
				reader.sliceFrom(substOffset),
				substOffset,
				alternates,
			);
			replacements.set(substOffset, featureTableSubstitution);
		}
		if (featureTableSubstitution)
			featureVariationRecords.push({ conditionSet, featureTableSubstitution });
	}
	return result;
}

function parseConditionSet(reader: Reader): ConditionSet | null {
	const count = reader.uint16();
	reader.ensureRemaining(count * 4);
	const conditions: Condition[] = [];
	for (let i = 0; i < count; i++) {
		const offset = reader.offset32();
		if (!offset) return null;
		const condition = reader.sliceFrom(offset);
		const format = condition.uint16();
		// Dropping an unknown condition could make the entire set unconditional.
		if (format !== 1) return null;
		conditions.push({
			format,
			axisIndex: condition.uint16(),
			filterRangeMinValue: condition.f2dot14(),
			filterRangeMaxValue: condition.f2dot14(),
		});
	}
	return { conditions };
}

function parseFeatureTableSubstitution(
	reader: Reader,
	start: number,
	alternates: Map<number, Feature>,
): FeatureTableSubstitution | null {
	const majorVersion = reader.uint16();
	const minorVersion = reader.uint16();
	if (majorVersion !== 1) return null;
	const count = reader.uint16();
	reader.ensureRemaining(count * 6);
	const substitutions: FeatureSubstitutionRecord[] = [];
	for (let i = 0; i < count; i++) {
		const featureIndex = reader.uint16();
		const offset = reader.offset32();
		if (!offset) return null;
		const key = start + offset;
		let alternateFeature = alternates.get(key);
		if (!alternateFeature) {
			alternateFeature = parseFeature(reader.sliceFrom(offset));
			alternates.set(key, alternateFeature);
		}
		substitutions.push({ featureIndex, alternateFeature });
	}
	return { majorVersion, minorVersion, substitutions };
}

/**
 * Evaluate condition set against axis coordinates
 * Returns true if all conditions are met
 */
export function evaluateConditionSet(
	conditionSet: ConditionSet,
	axisCoords: number[],
	axisCount = Infinity,
): boolean {
	for (let i = 0; i < conditionSet.conditions.length; i++) {
		const condition = conditionSet.conditions[i]!;
		if (condition.axisIndex >= axisCount) return false;
		const axisValue = axisCoords[condition.axisIndex] ?? 0;
		if (
			axisValue < condition.filterRangeMinValue ||
			axisValue > condition.filterRangeMaxValue
		) {
			return false;
		}
	}
	return true;
}

/**
 * Find matching feature variation record for given axis coordinates
 * Returns the first matching record, or null if none match
 */
export function findMatchingFeatureVariation(
	featureVariations: FeatureVariations,
	axisCoords: number[],
	axisCount?: number,
): FeatureVariationRecord | null {
	for (let i = 0; i < featureVariations.featureVariationRecords.length; i++) {
		const record = featureVariations.featureVariationRecords[i]!;
		if (evaluateConditionSet(record.conditionSet, axisCoords, axisCount)) {
			return record;
		}
	}
	return null;
}

/**
 * Get substituted lookup list indices for a feature
 * Returns the original lookups if no substitution applies
 */
export function getSubstitutedLookups(
	featureVariations: FeatureVariations | null,
	featureIndex: number,
	originalLookups: uint16[],
	axisCoords: number[] | null,
): uint16[] {
	if (!featureVariations || !axisCoords) {
		return originalLookups;
	}

	const matchingRecord = findMatchingFeatureVariation(
		featureVariations,
		axisCoords,
	);
	if (!matchingRecord) {
		return originalLookups;
	}

	// Check if this feature has a substitution
	const substitution =
		matchingRecord.featureTableSubstitution.substitutions.find(
			(s) => s.featureIndex === featureIndex,
		);

	if (substitution) {
		return substitution.alternateFeature.lookupListIndices;
	}

	return originalLookups;
}

/**
 * Apply feature variations to a feature list
 * Returns a modified feature list with substituted lookup indices
 */
export function applyFeatureVariations(
	featureVariations: FeatureVariations | null,
	featureLookups: Map<Tag, uint16[]>,
	featureIndices: Map<Tag, number>,
	axisCoords: number[] | null,
): Map<Tag, uint16[]> {
	if (!featureVariations || !axisCoords) {
		return featureLookups;
	}

	const matchingRecord = findMatchingFeatureVariation(
		featureVariations,
		axisCoords,
	);
	if (!matchingRecord) {
		return featureLookups;
	}

	// Create a new map with substituted lookups
	const result = new Map(featureLookups);

	const substitutions = matchingRecord.featureTableSubstitution.substitutions;
	for (let i = 0; i < substitutions.length; i++) {
		const substitution = substitutions[i]!;
		// Find the feature tag for this index
		const entries = [...featureIndices.entries()];
		for (let j = 0; j < entries.length; j++) {
			const [tag, index] = entries[j]!;
			if (index === substitution.featureIndex) {
				result.set(tag, substitution.alternateFeature.lookupListIndices);
				break;
			}
		}
	}

	return result;
}
