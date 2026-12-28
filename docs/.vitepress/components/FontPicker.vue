<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'

const emit = defineEmits<{
  (e: 'fontLoaded', font: any, name: string): void
}>()

const demoFonts = [
  { name: 'Inter Variable', path: '/fonts/Inter-Variable.ttf' },
  { name: 'Recursive', path: '/fonts/Recursive-Variable.ttf' },
  { name: 'Noto Sans Arabic', path: '/fonts/NotoSansArabic-Variable.ttf' },
]

const selectedDemo = ref('')
const loading = ref(false)
const error = ref('')
const systemFonts = ref<{ family: string; fullName: string; postscriptName: string }[]>([])
const hasLocalFontAccess = ref(false)
const dragOver = ref(false)
const fontFilter = ref('')
let requestId = 0

const filteredSystemFonts = computed(() => {
  if (!fontFilter.value) return systemFonts.value
  const filter = fontFilter.value.toLowerCase()
  return systemFonts.value.filter(f => f.fullName.toLowerCase().includes(filter))
})

onMounted(() => {
  hasLocalFontAccess.value = 'queryLocalFonts' in window
})

async function runRequest<T>(
  load: () => Promise<T>,
  apply: (result: T) => void,
  errorMessage: string,
  onFailure?: () => void,
) {
  const id = ++requestId
  loading.value = true
  error.value = ''

  try {
    const result = await load()
    if (id === requestId) apply(result)
  } catch (e) {
    if (id === requestId) {
      error.value = `${errorMessage}: ${e}`
      onFailure?.()
    }
  } finally {
    if (id === requestId) loading.value = false
  }
}

function loadDemoFont() {
  const font = demoFonts.find(f => f.name === selectedDemo.value)
  if (!font) {
    requestId++
    loading.value = false
    error.value = ''
    return
  }

  return runRequest(
    async () => {
      const { Font } = await import('text-shaper')
      return Font.fromURL(font.path)
    },
    loadedFont => emit('fontLoaded', loadedFont, font.name),
    'Failed to load font',
    () => { selectedDemo.value = '' },
  )
}

async function handleFileDrop(e: DragEvent) {
  e.preventDefault()
  dragOver.value = false

  const file = e.dataTransfer?.files[0]
  if (!file) return

  await loadFontFile(file)
}

async function handleFileInput(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return

  input.value = ''
  await loadFontFile(file)
}

function loadFontFile(file: File) {
  selectedDemo.value = ''
  return runRequest(
    async () => {
      const { Font } = await import('text-shaper')
      return Font.loadAsync(await file.arrayBuffer())
    },
    loadedFont => {
      emit('fontLoaded', loadedFont, file.name)
    },
    'Failed to load font',
  )
}

function querySystemFonts() {
  if (!hasLocalFontAccess.value) return

  return runRequest(
    async () => {
      // @ts-ignore - Local Font Access API
      const fonts = await window.queryLocalFonts()
      return fonts.map((f: any) => ({
        family: f.family,
        fullName: f.fullName,
        postscriptName: f.postscriptName,
      }))
    },
    fonts => { systemFonts.value = fonts },
    'Failed to access system fonts',
  )
}

function loadSystemFont(postscriptName: string, fullName: string) {
  selectedDemo.value = ''
  return runRequest(
    async () => {
      // @ts-ignore - Local Font Access API
      const fonts = await window.queryLocalFonts({ postscriptNames: [postscriptName] })
      if (fonts.length === 0) throw new Error('Font not found')

      const blob = await fonts[0].blob()
      const { Font } = await import('text-shaper')
      return Font.loadAsync(await blob.arrayBuffer())
    },
    loadedFont => {
      emit('fontLoaded', loadedFont, fullName)
      systemFonts.value = []
    },
    'Failed to load system font',
  )
}

function handleDragOver(e: DragEvent) {
  e.preventDefault()
  dragOver.value = true
}

function handleDragLeave() {
  dragOver.value = false
}
</script>

<template>
  <div class="font-picker">
    <div class="picker-section">
      <label>Demo Fonts</label>
      <div class="demo-select">
        <select v-model="selectedDemo" @change="loadDemoFont">
          <option value="">Select a demo font...</option>
          <option v-for="font in demoFonts" :key="font.name" :value="font.name">
            {{ font.name }}
          </option>
        </select>
      </div>
    </div>

    <div class="picker-section">
      <label>Upload Font</label>
      <div
        class="drop-zone"
        :class="{ 'drag-over': dragOver }"
        @drop="handleFileDrop"
        @dragover="handleDragOver"
        @dragleave="handleDragLeave"
      >
        <input
          type="file"
          accept=".ttf,.otf,.ttc,.otc,.woff2"
          @change="handleFileInput"
          class="file-input"
        />
        <span>Drop font file here or click to browse</span>
      </div>
    </div>

    <div class="picker-section" v-if="hasLocalFontAccess">
      <label>System Fonts</label>
      <button @click="querySystemFonts" :disabled="loading" class="system-fonts-btn">
        Access System Fonts
      </button>
      <div v-if="systemFonts.length > 0" class="system-fonts-list">
        <input
          type="text"
          placeholder="Filter fonts..."
          class="font-filter"
          v-model="fontFilter"
        />
        <div class="font-list-scroll">
          <button
            v-for="font in filteredSystemFonts"
            :key="font.postscriptName"
            type="button"
            class="system-font-item"
            @click="loadSystemFont(font.postscriptName, font.fullName)"
          >
            {{ font.fullName }}
          </button>
        </div>
      </div>
    </div>

    <div v-if="loading" class="loading">Loading font...</div>
    <div v-if="error" class="error">{{ error }}</div>
  </div>
</template>

<style scoped>
.font-picker {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 16px;
  background: var(--vp-c-bg-soft);
  border-radius: 8px;
}

.picker-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.picker-section label {
  font-weight: 600;
  font-size: 14px;
  color: var(--vp-c-text-1);
}

.demo-select select {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid var(--vp-c-border);
  border-radius: 4px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 14px;
}

.drop-zone {
  position: relative;
  padding: 24px;
  border: 2px dashed var(--vp-c-border);
  border-radius: 8px;
  text-align: center;
  cursor: pointer;
  transition: all 0.2s;
}

.drop-zone:hover,
.drop-zone.drag-over {
  border-color: var(--vp-c-brand);
  background: var(--vp-c-bg-soft);
}

.drop-zone .file-input {
  position: absolute;
  inset: 0;
  opacity: 0;
  cursor: pointer;
}

.drop-zone span {
  color: var(--vp-c-text-2);
  font-size: 14px;
}

.system-fonts-btn {
  padding: 8px 16px;
  background: var(--vp-c-brand);
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 14px;
}

.system-fonts-btn:hover {
  background: var(--vp-c-brand-dark);
}

.system-fonts-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.system-fonts-list {
  margin-top: 8px;
}

.font-filter {
  width: 100%;
  padding: 8px;
  border: 1px solid var(--vp-c-border);
  border-radius: 4px;
  margin-bottom: 8px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
}

.font-list-scroll {
  max-height: 200px;
  overflow-y: auto;
  border: 1px solid var(--vp-c-border);
  border-radius: 4px;
}

.system-font-item {
  display: block;
  width: 100%;
  padding: 8px 12px;
  cursor: pointer;
  font-size: 14px;
  text-align: left;
}

.system-font-item:hover {
  background: var(--vp-c-bg-soft);
}

.system-font-item:focus-visible {
  outline: 2px solid var(--vp-c-brand);
  outline-offset: -2px;
}

.loading {
  color: var(--vp-c-text-2);
  font-size: 14px;
}

.error {
  color: var(--vp-c-danger);
  font-size: 14px;
}
</style>
