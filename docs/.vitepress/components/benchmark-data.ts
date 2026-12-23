import data from "../data/benchmarks.json";

export function compareSpeed(ours: number, theirs: number) {
	if (
		![ours, theirs].every(
			(time) =>
				time > 0 && Number.isFinite(1e6 / time) && Number.isFinite(time),
		)
	) {
		throw new Error("A comparison needs two positive, finite timings");
	}
	// Times are microseconds per operation. Relative speed is the ratio
	// of rates, so the denominator is the faster engine's time.
	const rates = [1e6 / ours, 1e6 / theirs];
	const percent = (100 * Math.abs(ours - theirs)) / Math.min(ours, theirs);
	const lead =
		percent > 0 && percent < 0.1 ? "<0.1%" : `${Number(percent.toFixed(1))}%`;
	const winner = ours === theirs ? "tie" : ours < theirs ? "ours" : "theirs";
	return { rates, winner, lead } as const;
}

function shapingRows(rows: typeof data.shaping | typeof data.firstUse) {
	return rows.flatMap((row) =>
		row.status === "match" && row.theirs && !row.missing.length
			? [{ label: row.name, ...compareSpeed(row.ours.p50, row.theirs.p50) }]
			: [],
	);
}

export const comparisons = {
	shaping: shapingRows(data.shaping),
	firstUse: shapingRows(data.firstUse),
	segmentation: data.segmentation.flatMap((row) =>
		row.theirs && row.count === row.referenceCount
			? [{ label: row.text, ...compareSpeed(row.ours.p50, row.theirs.p50) }]
			: [],
	),
};
