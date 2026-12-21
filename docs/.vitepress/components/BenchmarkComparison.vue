<script setup lang="ts">
import { computed, ref } from "vue"
import { comparisons } from "./benchmark-data.ts"

const props = defineProps<{ section: keyof typeof comparisons }>()
const rows = computed(() => comparisons[props.section])
const engines = computed(() => ({
	ours: "text-shaper",
	theirs: props.section === "segmentation" ? "Intl.Segmenter" : "harfbuzzjs",
}))
const unit = computed(() => ({
	shaping: "paragraphs",
	firstUse: "words with a fresh font",
	segmentation: "strings",
})[props.section])
const filters = computed(() => {
	const items = { all: "All", ...engines.value, tie: "Tied" }
	return Object.entries(items).map(([key, label]) => ({
		key, label,
		count: key === "all" ? rows.value.length : rows.value.filter(row => row.winner === key).length,
	})).filter(item => item.key !== "tie" || item.count)
})
const selected = ref("all")
const visible = computed(() =>
	rows.value.filter(row => selected.value === "all" || row.winner === selected.value),
)
const format = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 5 })
</script>

<template>
	<section v-if="rows.length" class="comparison" :aria-label="section === 'firstUse' ? 'First use speed comparisons' : section + ' speed comparisons'">
		<div class="controls">
			<span class="caption">Filter by faster engine</span>
			<div class="filters" role="group" aria-label="Filter by faster engine">
				<button
					v-for="item in filters" :key="item.key" type="button"
					:class="item.key" :aria-pressed="selected === item.key"
					:disabled="!item.count" @click="selected = item.key"
				>
					<span v-if="item.key in engines" class="key"></span>
					{{ item.label }} <strong>{{ item.count }}</strong>
				</button>
			</div>
		</div>
		<div class="scale">Longer bars mean more {{ unit }} per second. Each pair has its own scale.</div>
		<div aria-live="polite">
			<div v-for="row in visible" :key="row.label" class="pair">
				<div class="heading">
					<bdi class="label">{{ row.label }}</bdi>
					<span class="lead" :class="row.winner">
						<template v-if="row.winner === 'tie'">Same speed</template>
						<template v-else>{{ engines[row.winner] }} · {{ row.lead }} faster</template>
					</span>
				</div>
				<div v-for="(engine, key, i) in engines" :key="key" class="line" :class="key">
					<span>{{ engine }}</span>
					<div class="track" aria-hidden="true">
						<div class="bar" :style="{ width: (row.rates[i] / Math.max(...row.rates)) * 100 + '%' }"></div>
					</div>
					<span class="value">{{ format.format(row.rates[i]) }}/s</span>
				</div>
			</div>
		</div>
	</section>
</template>

<style scoped>
.comparison {
	--violet: linear-gradient(90deg, #8052eb, #aa8bfa);
	--slate: linear-gradient(90deg, #5e718e, #98aac2);
	font-variant-numeric: tabular-nums;
	margin: 20px 0;
	font-size: 13px;
	line-height: 1.45;
}
.ours { --bar: var(--violet); --ink: #6941c6; }
.theirs { --bar: var(--slate); --ink: #455a77; }
.dark .ours { --ink: #c4affe; }
.dark .theirs { --ink: #bbcfe7; }
.controls, .filters, button, .heading {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 7px;
}
.controls, .heading { justify-content: space-between; }
.caption, .label { font-weight: 600; color: var(--vp-c-text-1); }
.caption { font-size: 14px; }
.filters { gap: 5px; }
button {
	border: 1px solid var(--vp-c-divider);
	border-radius: 8px;
	padding: 6px 10px;
	font-size: 13px;
	font-weight: 500;
	color: var(--vp-c-text-2);
}
button strong { color: var(--vp-c-text-1); font-weight: 700; }
button:hover:enabled, button[aria-pressed=true] {
	background: var(--vp-c-bg-soft);
	border-color: var(--vp-c-text-2);
	color: var(--vp-c-text-1);
}
button:disabled { cursor: default; }
button:focus-visible { outline: 2px solid var(--vp-c-brand-1); outline-offset: 2px; }
.key { width: 10px; height: 10px; border-radius: 3px; background: var(--bar); }
.scale { color: var(--vp-c-text-2); margin: 12px 0 4px; }
.pair { padding: 16px 0; border-bottom: 1px solid var(--vp-c-divider); }
.heading { margin-bottom: 10px; }
.label { font-size: 15px; }
.lead {
	color: var(--ink);
	background: color-mix(in srgb, currentColor 9%, transparent);
	font-size: 12px;
	font-weight: 600;
	padding: 3px 9px;
	border-radius: 6px;
}
.line {
	display: grid;
	grid-template-columns: 108px minmax(0, 1fr) 86px;
	gap: 10px;
	align-items: center;
	color: var(--ink);
	font-weight: 500;
}
.line + .line { margin-top: 6px; }
.value { text-align: right; }
.track, .bar { border-radius: 4px; height: 17px; }
.track { background: var(--vp-c-bg-soft); }
.bar { background: var(--bar); }
@media (max-width: 600px) {
	.line { grid-template-columns: 94px minmax(0, 1fr) 72px; gap: 6px; font-size: 12px; }
	.filters { gap: 4px; }
	button { padding: 6px; font-size: 12px; gap: 4px; }
	.caption { width: 100%; }
	.label { font-size: 14px; }
	.lead { font-size: 11px; padding: 3px 6px; }
	.scale { font-size: 12px; }
}
</style>
