export interface BenchResult {
	name: string
	opsPerSec: number
	avgMs: number
	minMs: number
	maxMs: number
	samples: number
}

export function measure(
	name: string,
	fn: () => void,
	options: { warmup?: number; iterations?: number; batchSize?: number; beforeBatch?: () => void } = {},
): BenchResult {
	const { warmup = 100, iterations = 3, batchSize = 1000 } = options

	// Warmup - more iterations to ensure JIT optimization
	for (let i = 0; i < warmup; i++) {
		fn()
	}

	// Measure using batch timing to reduce per-call overhead
	// Each iteration measures a batch of operations
	const times: number[] = []
	for (let i = 0; i < iterations; i++) {
		options.beforeBatch?.()
		const start = performance.now()
		for (let j = 0; j < batchSize; j++) {
			fn()
		}
		times.push((performance.now() - start) / batchSize)
	}

	times.sort((a, b) => a - b)
	const minMs = times[0]
	const maxMs = times[times.length - 1]
	const avgMs = times.reduce((a, b) => a + b, 0) / times.length
	const opsPerSec = 1000 / avgMs

	return { name, opsPerSec, avgMs, minMs, maxMs, samples: iterations * batchSize }
}

export async function measureAsync(
	name: string,
	fn: () => Promise<void>,
	options: { warmup?: number; iterations?: number } = {},
): Promise<BenchResult> {
	const { warmup = 50, iterations = 500 } = options

	// Warmup
	for (let i = 0; i < warmup; i++) {
		await fn()
	}

	// Measure
	const times: number[] = []
	for (let i = 0; i < iterations; i++) {
		const start = performance.now()
		await fn()
		times.push(performance.now() - start)
	}

	times.sort((a, b) => a - b)
	const minMs = times[0]
	const maxMs = times[times.length - 1]
	const avgMs = times.reduce((a, b) => a + b, 0) / times.length
	const opsPerSec = 1000 / avgMs

	return { name, opsPerSec, avgMs, minMs, maxMs, samples: iterations }
}

function formatNumber(n: number, decimals = 2): string {
	if (n >= 1000000) return `${(n / 1000000).toFixed(decimals)}M`
	if (n >= 1000) return `${(n / 1000).toFixed(decimals)}k`
	return n.toFixed(decimals)
}

// These exploratory cases do not check output equivalence. Report raw costs only.
export function printComparison(title: string, results: BenchResult[], _baseline?: string): void {
	console.log(`\n${title}`)
	for (const result of results) {
		console.log(`  ${result.name.padEnd(30)} ${formatNumber(result.opsPerSec)} ops/s   ${(result.avgMs * 1000).toFixed(3)} µs/op`)
	}
}

export async function loadTextFile(path: string): Promise<string> {
	return await Bun.file(path).text()
}

export async function loadFontBuffer(path: string): Promise<ArrayBuffer> {
	return await Bun.file(path).arrayBuffer()
}
