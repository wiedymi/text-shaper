<script setup lang="ts">
import { computed } from "vue"
import data from "../data/benchmarks.json"

const props = defineProps<{ section: "costs" | "raster" }>()
const rows = computed(() => props.section === "raster"
	? data.raster.map(row => ({
		name: `${row.size} px · ${row.library} · ${row.mode}`,
		time: row.time,
	}))
	: data.costs,
)
// Orders of magnitude separate a cached lookup and a cold start.
const scale = computed(() => {
	const start = Math.floor(Math.log10(Math.min(...rows.value.map(row => row.time.p50))))
	const end = Math.ceil(Math.log10(Math.max(...rows.value.map(row => row.time.p99))))
	const steps = Math.max(1, end - start)
	return {
		ticks: Array.from({ length: steps + 1 }, (_, i) => 10 ** (start + i)),
		position: (value: number) => `${100 * (Math.log10(value) - start) / steps}%`,
	}
})
</script>

<template>
	<div class="timings">
		<div class="key">
			<span>Time per operation (µs) · Lower is faster</span>
			<span><i class="median"></i> Median <i class="tail"></i> p99</span>
		</div>
		<div v-for="row in rows" :key="row.name" class="sample">
			<span class="name">{{ row.name }}</span>
			<div class="plot" aria-hidden="true">
				<span v-for="tick in scale.ticks" :key="tick" class="grid" :style="{ left: scale.position(tick) }"></span>
				<span class="range" :style="{ left: scale.position(row.time.p50), right: `calc(100% - ${scale.position(row.time.p99)})` }">
					<i class="median"></i>
					<i class="tail"></i>
				</span>
			</div>
			<span class="number">{{ row.time.p50 }} µs</span>
		</div>
		<div class="axis">
			<div class="ticks">
				<span v-for="tick in scale.ticks" :key="tick">{{ tick >= 1000 ? tick / 1000 + "k" : tick }}</span>
			</div>
		</div>
		<div class="note">Each tick is 10× the time of the previous tick. Labels show the median.</div>
	</div>
</template>

<style scoped>
.timings {
	--accent: #8052eb;
	font-variant-numeric: tabular-nums;
	font-size: 13px;
	line-height: 1.4;
	margin: 20px 0;
}
.dark .timings { --accent: #b49afc; }
.key, .key span, .ticks { display: flex; align-items: center; gap: 6px; }
.key, .ticks { justify-content: space-between; }
.key { font-weight: 600; flex-wrap: wrap; margin-bottom: 12px; }
.key i { margin-left: 6px; }
.sample, .axis {
	display: grid;
	grid-template-columns: 40% 1fr 78px;
	gap: 18px;
	align-items: center;
}
.sample { min-height: 38px; border-top: 1px solid var(--vp-c-divider); }
.name { padding: 6px 0; }
.number { text-align: right; font-weight: 500; }
.plot { position: relative; height: 100%; }
.grid { position: absolute; top: 0; bottom: 0; border-left: 1px solid var(--vp-c-divider); }
.range { position: absolute; top: calc(50% - 2px); height: 4px; background: var(--accent); }
i { display: inline-block; border-radius: 50%; width: 10px; height: 10px; border: 2px solid var(--accent); }
.median { background: var(--accent); }
.tail { background: var(--vp-c-bg); }
.range i { position: absolute; top: -3px; }
.range .median { left: -5px; z-index: 1; }
.range .tail { right: -5px; }
.ticks { grid-column: 2; font-size: 11px; color: var(--vp-c-text-2); }
.ticks span { width: 0; display: flex; justify-content: center; }
.note { margin-top: 12px; color: var(--vp-c-text-2); font-size: 12px; }
@media (max-width: 700px) {
	.sample, .axis { grid-template-columns: 1fr 78px; gap: 0 16px; }
	.name { grid-column: 1 / -1; }
	.plot, .ticks { grid-column: 1; margin-left: 10px; }
	.plot { height: 20px; }
	.sample { padding-bottom: 6px; }
}
</style>
