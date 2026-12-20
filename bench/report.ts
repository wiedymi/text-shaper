export interface Glyph {
	g: number
	cl: number
	ax: number
	ay: number
	dx: number
	dy: number
}

export function compareGlyphs(actual: Glyph[], reference: Glyph[]) {
	if (!actual.length || !reference.length)
		throw new Error("Empty shaping output")
	if (actual.length !== reference.length) return "count differs"
	const differences = new Set<string>()
	for (const [i, a] of actual.entries()) {
		const b = reference[i]
		if (!a.g || !b.g) differences.add("missing glyph")
		if (a.g !== b.g) differences.add("ID")
		if (a.cl !== b.cl) differences.add("cluster")
		if (a.ax !== b.ax || a.ay !== b.ay) differences.add("advance")
		if (a.dx !== b.dx || a.dy !== b.dy) differences.add("offset")
	}
	return [...differences].join(", ") || "match"
}

export function summarize(times: number[]) {
	if (!times.length || times.some((t) => !Number.isFinite(t) || t <= 0)) {
		throw new Error("Invalid timing sample")
	}
	times.sort((a, b) => a - b)
	const percentile = (p: number) =>
		Number(times[Math.ceil(times.length * p) - 1].toPrecision(4))
	return { p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) }
}

export const sampling = { rounds: 3, warmup: 20, samples: 100 }

// Rotate the first implementation in each batch to reduce ordering effects.
export function sample(
	batch: number,
	operations: (() => void)[],
	prepare?: () => void,
) {
	const times = operations.map(() => [] as number[])
	for (let round = 0; round < sampling.rounds; round++) {
		for (let i = 0; i < sampling.warmup + sampling.samples; i++) {
			for (let j = 0; j < operations.length; j++) {
				const index = (i + j + round) % operations.length
				const operation = operations[index]
				prepare?.()
				const start = Bun.nanoseconds()
				for (let n = 0; n < batch; n++) operation()
				const elapsed = (Bun.nanoseconds() - start) / batch / 1000
				if (i >= sampling.warmup) times[index].push(elapsed)
			}
		}
	}
	return times.map(summarize)
}
