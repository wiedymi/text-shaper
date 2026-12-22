import { expect, test } from "bun:test";
import { Reader } from "../../../src/font/binary/reader.ts";
import { parseGsub } from "../../../src/font/tables/gsub.ts";
import { parseGpos } from "../../../src/font/tables/gpos.ts";
import { getFeature } from "../../../src/layout/structures/layout-common.ts";

function layout(truncated = false) {
	const words = [
		1, 0, 10, 14, 12, 0, 0, 2, 0, 20, 14, 0, 10, 20, 0, 1, 7, 0, 1, 3,
	];
	const data = new DataView(new ArrayBuffer(1 + words.length * 2));
	words.forEach((word, i) => data.setUint16(1 + i * 2, word));
	return new Reader(data, 1, words.length * 2 - Number(truncated));
}
for (const parse of [parseGsub, parseGpos]) {
	test(
		parse.name +
			" reads only requested features and bounds each feature independently",
		() => {
			const { featureList } = parse(layout(true));
			expect(getFeature(featureList, 0)?.feature.lookupListIndices).toEqual([
				7,
			]);
			for (const index of [-1, 0.5, 2, NaN])
				expect(getFeature(featureList, index)).toBeNull();
			expect(() => getFeature(featureList, 1)).toThrow();
			expect(() => featureList.features).toThrow();
			featureList.features = [];
			expect(getFeature(featureList, 0)).toBeNull();
		},
	);
	test(
		parse.name +
			" keeps feature identity across indexed reads and editable access",
		() => {
			const { featureList } = parse(layout());
			Object.freeze(featureList);
			const second = getFeature(featureList, 1)!;
			expect(second.feature.lookupListIndices).toEqual([3]);
			expect(featureList.features[1]).toBe(second);
			featureList.features.reverse();
			expect(getFeature(featureList, 0)).toBe(second);
		},
	);
}
