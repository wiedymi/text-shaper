// The low ten bits store the value. The remaining bits store the start of
// the range. Tables start at zero and include gaps between assigned ranges.
export function propertyAt(runs: Uint32Array, cp: number): number {
	let low = 0;
	let high = runs.length;
	while (low + 1 < high) {
		const mid = (low + high) >>> 1;
		if (runs[mid]! >>> 10 <= cp) low = mid;
		else high = mid;
	}
	return runs[low]! & 1023;
}
