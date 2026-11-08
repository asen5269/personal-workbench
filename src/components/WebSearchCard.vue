<script setup>
import { ref, computed, watch } from 'vue'
import { IconSearch, IconWorldSearch } from '@tabler/icons-vue'
import { ENGINES, resolveSearch } from '../utils/search-engines.js'

// 总览里的网页搜索：点引擎名切换，Tab 键轮换，也可以用前缀（如「gh vue」）。
const KEY = 'workbench-search-engine'
let saved = 'baidu'
try { saved = JSON.parse(localStorage.getItem(KEY)) || 'baidu' } catch {}
const engine = ref(ENGINES.some(e => e.id === saved) ? saved : 'baidu'), text = ref(''), input = ref(null)
watch(engine, value => { try { localStorage.setItem(KEY, JSON.stringify(value)) } catch {} })
const preview = computed(() => resolveSearch(text.value, engine.value))
const hint = computed(() => {
  const p = preview.value
  if (!p) return ''
  if (!p.engine) return '回车打开网址'
  return p.engine.id !== engine.value ? `用${p.engine.name}搜索「${p.query}」` : ''
})
function cycle(event) {
  if (event.shiftKey) return
  event.preventDefault()
  const i = ENGINES.findIndex(e => e.id === engine.value)
  engine.value = ENGINES[(i + 1) % ENGINES.length].id
}
function submit(event) {
  if (event?.isComposing || event?.keyCode === 229) return
  const p = preview.value
  if (!p) return
  window.open(p.url, '_blank', 'noopener')
  text.value = ''
}
</script>

<template>
  <section class="ov-card websearch-card" aria-label="网页搜索">
    <form class="websearch-box" role="search" @submit.prevent="submit()">
      <IconWorldSearch :size="18" class="websearch-icon" aria-hidden="true" />
      <input ref="input" v-model="text" data-bare :placeholder="`用${ENGINES.find(e => e.id === engine).name}搜索，Tab 切换引擎`" aria-label="网页搜索" autocomplete="off" enterkeyhint="search" @keydown.tab="cycle" @keydown.enter.prevent="submit" />
      <span v-if="hint" class="websearch-hint">{{ hint }}</span>
      <button type="submit" class="websearch-go" :disabled="!text.trim()" aria-label="搜索"><IconSearch :size="16" /></button>
    </form>
    <div class="websearch-engines" role="radiogroup" aria-label="搜索引擎">
      <button v-for="e in ENGINES" :key="e.id" type="button" role="radio" :aria-checked="engine === e.id" :class="{ selected: engine === e.id }" :title="`前缀：${e.key}`" @click="engine = e.id; input?.focus()">{{ e.name }}</button>
    </div>
  </section>
</template>
