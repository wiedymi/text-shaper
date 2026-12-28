<script setup lang="ts">
import { onBeforeUnmount, ref, shallowRef } from 'vue'

const status = ref('')
const request = shallowRef<AbortController>()

onBeforeUnmount(() => request.value?.abort())

async function publishMarkdown(action: 'copy' | 'download') {
  if (request.value) return

  const controller = new AbortController()
  request.value = controller
  const { signal } = controller
  status.value = ''
  const pagePath = window.location.pathname
    .replace(/\/+$/, '')
    .replace(/\.html$/, '')
    .replace(/\/index$/, '')
  const path = (pagePath || '/index') + '.md'

  try {
    const response = await fetch(path, { signal })
    const type = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
    if (!response.ok || type === 'text/html') {
      status.value = 'Markdown is unavailable. Try again.'
      return
    }
    const text = await response.text()
    if (signal.aborted) return

    if (action === 'copy') {
      await navigator.clipboard.writeText(text)
      status.value = 'Markdown copied.'
    } else {
      const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }))
      try {
        const link = document.createElement('a')
        link.href = url
        link.download = path.slice(path.lastIndexOf('/') + 1)
        link.click()
      } finally {
        URL.revokeObjectURL(url)
      }
      status.value = 'Markdown downloaded.'
    }
  } catch {
    if (!signal.aborted)
      status.value = action === 'copy' ? 'Could not copy Markdown.' : 'Could not download Markdown.'
  } finally {
    request.value = undefined
  }
}
</script>

<template>
  <div class="markdown-copy-buttons">
    <button type="button" :disabled="request !== undefined" @click="publishMarkdown('copy')">
      Copy as Markdown
    </button>
    <button type="button" :disabled="request !== undefined" @click="publishMarkdown('download')">
      Download as Markdown
    </button>
    <span role="status">{{ status }}</span>
  </div>
</template>

<style scoped>
.markdown-copy-buttons {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin: 16px 0 32px;
  font-size: 14px;
}

.markdown-copy-buttons button {
  border-radius: 6px;
}

.markdown-copy-buttons button:enabled:hover {
  color: var(--vp-c-neutral);
}

.markdown-copy-buttons button:disabled {
  opacity: 0.5;
}
</style>
