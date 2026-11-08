<script setup>
import { ref, computed, watch, onMounted, nextTick } from 'vue'
import { ElMessage } from 'element-plus'
import { IconRss, IconRefresh, IconSettings, IconTrash, IconPlus } from '@tabler/icons-vue'
import AppDialog from './AppDialog.vue'

// 总览里的「信息流」：知乎 / 微博 / B 站热榜与自己订阅的 RSS。
const props = defineProps({ limit: { type: Number, default: 8 } })
const feeds = ref([]), active = ref(''), state = ref('loading'), error = ref('')
const items = ref([]), fetchedAt = ref(0), stale = ref(false), refreshing = ref(false)
const manageOpen = ref(false), presets = ref({ builtins: [], rss: [] }), newUrl = ref(''), adding = ref('')
const ACTIVE_KEY = 'workbench-feed-active'

async function api(url, options) {
  const response = await fetch(url, options)
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Error(data.error || '操作失败')
  return data
}
async function loadFeeds() {
  try {
    feeds.value = await api('/api/feeds')
    let saved = ''
    try { saved = localStorage.getItem(ACTIVE_KEY) || '' } catch {}
    if (!feeds.value.some(f => f.id === active.value)) active.value = feeds.value.some(f => f.id === saved) ? saved : feeds.value[0]?.id || ''
    if (!feeds.value.length) state.value = 'empty'
  } catch (e) { state.value = 'error'; error.value = e.message }
}
let request = 0
async function loadItems(refresh = false) {
  if (!active.value) return
  const current = ++request
  if (refresh) refreshing.value = true
  else state.value = 'loading'
  try {
    const data = await api(`/api/feeds/${encodeURIComponent(active.value)}/items${refresh ? '?refresh=1' : ''}`)
    if (current !== request) return
    items.value = data.items
    fetchedAt.value = data.fetchedAt
    stale.value = !!data.stale
    state.value = 'ready'
  } catch (e) {
    if (current !== request) return
    if (refresh && items.value.length) ElMessage.error(e.message)
    else { state.value = 'error'; error.value = e.message }
  } finally { if (current === request) refreshing.value = false }
}
watch(active, id => { if (id) { try { localStorage.setItem(ACTIVE_KEY, id) } catch {} loadItems() } })
onMounted(loadFeeds)

const visible = computed(() => items.value.slice(0, props.limit))
const age = computed(() => {
  if (!fetchedAt.value) return ''
  const min = Math.round((Date.now() - fetchedAt.value) / 60000)
  return min < 1 ? '刚刚更新' : `${min} 分钟前更新`
})
function focusTab(step) {
  const index = feeds.value.findIndex(f => f.id === active.value)
  const next = feeds.value[(index + step + feeds.value.length) % feeds.value.length]
  if (!next) return
  active.value = next.id
  nextTick(() => document.getElementById('feed-tab-' + next.id)?.focus())
}

async function openManage() {
  manageOpen.value = true
  newUrl.value = ''
  try { presets.value = await api('/api/feeds/presets') } catch {}
}
const addedKinds = computed(() => new Set(feeds.value.map(f => f.kind)))
const addedUrls = computed(() => new Set(feeds.value.map(f => f.url)))
async function add(body, key) {
  if (adding.value) return
  adding.value = key
  try {
    const feed = await api('/api/feeds', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    feeds.value.push(feed)
    if (state.value === 'empty') { state.value = 'loading'; active.value = feed.id }
    if (body.url === newUrl.value) newUrl.value = ''
    ElMessage.success(`已添加「${feed.name}」`)
  } catch (e) { ElMessage.error(e.message) }
  finally { adding.value = '' }
}
async function remove(feed) {
  try {
    await api('/api/feeds/' + encodeURIComponent(feed.id), { method: 'DELETE' })
    feeds.value = feeds.value.filter(f => f.id !== feed.id)
    if (active.value === feed.id) active.value = feeds.value[0]?.id || ''
    if (!feeds.value.length) { state.value = 'empty'; items.value = [] }
  } catch (e) { ElMessage.error(e.message) }
}
</script>

<template>
  <section class="ov-card feed-card" aria-labelledby="ov-feed-title">
    <div class="ov-card-head">
      <h2 id="ov-feed-title" class="ov-card-title"><IconRss :size="17" aria-hidden="true" />信息流</h2>
      <div class="ov-card-actions">
        <span v-if="age && state === 'ready'" class="feed-age">{{ stale ? '更新失败，显示旧内容' : age }}</span>
        <el-button text circle :loading="refreshing" :disabled="!active" aria-label="刷新" @click="loadItems(true)"><IconRefresh v-if="!refreshing" :size="16" /></el-button>
        <el-button text circle aria-label="管理订阅" @click="openManage"><IconSettings :size="16" /></el-button>
      </div>
    </div>
    <div v-if="feeds.length > 1" class="ov-tab-switch feed-tabs" role="tablist" aria-label="信息来源">
      <button
        v-for="feed in feeds"
        :id="'feed-tab-' + feed.id"
        :key="feed.id"
        type="button"
        role="tab"
        class="ov-tab-btn"
        :class="{ 'is-active': active === feed.id }"
        :aria-selected="active === feed.id"
        :tabindex="active === feed.id ? 0 : -1"
        @click="active = feed.id"
        @keydown.right.prevent="focusTab(1)"
        @keydown.left.prevent="focusTab(-1)"
      >{{ feed.name }}</button>
    </div>
    <div role="tabpanel">
      <p v-if="state === 'loading'" class="ov-empty" role="status">正在读取…</p>
      <div v-else-if="state === 'error'" class="ov-empty" role="alert">
        <span>{{ error }}</span>
        <el-button text type="primary" @click="feeds.length ? loadItems() : loadFeeds()">重试</el-button>
      </div>
      <div v-else-if="state === 'empty'" class="ov-empty">
        <strong>还没有订阅</strong>
        <el-button text type="primary" @click="openManage">添加热榜或 RSS</el-button>
      </div>
      <ol v-else-if="visible.length" class="feed-list">
        <li v-for="(item, i) in visible" :key="item.url + i">
          <a :href="item.url" target="_blank" rel="noopener noreferrer" class="feed-item">
            <span class="feed-rank" :class="{ 'is-top': i < 3 }">{{ i + 1 }}</span>
            <span class="feed-title">{{ item.title }}</span>
            <span v-if="item.meta" class="feed-meta">{{ item.meta }}</span>
          </a>
        </li>
      </ol>
      <p v-else class="ov-empty">暂时没有内容</p>
    </div>

    <AppDialog v-model="manageOpen" title="管理信息流" :width="520">
      <div class="feed-manage">
        <h3>已添加</h3>
        <ul v-if="feeds.length" class="feed-manage-list">
          <li v-for="feed in feeds" :key="feed.id">
            <span>{{ feed.name }}<small>{{ feed.kind === 'rss' ? feed.url : '热榜' }}</small></span>
            <el-button text type="danger" :aria-label="'移除 ' + feed.name" @click="remove(feed)"><IconTrash :size="15" /></el-button>
          </li>
        </ul>
        <p v-else class="settings-muted">还没有添加任何来源</p>
        <h3>热榜</h3>
        <div class="feed-presets">
          <el-button v-for="b in presets.builtins" :key="b.kind" :disabled="addedKinds.has(b.kind)" :loading="adding === b.kind" @click="add({ kind: b.kind }, b.kind)"><IconPlus v-if="!addedKinds.has(b.kind)" :size="14" />{{ b.name }}{{ addedKinds.has(b.kind) ? ' · 已添加' : '' }}</el-button>
        </div>
        <h3>RSS 订阅</h3>
        <div class="feed-presets">
          <el-button v-for="r in presets.rss" :key="r.url" :disabled="addedUrls.has(r.url)" :loading="adding === r.url" @click="add({ kind: 'rss', name: r.name, url: r.url }, r.url)"><IconPlus v-if="!addedUrls.has(r.url)" :size="14" />{{ r.name }}</el-button>
        </div>
        <form class="feed-add" @submit.prevent="newUrl.trim() && add({ kind: 'rss', url: newUrl.trim() }, 'custom')">
          <el-input v-model="newUrl" placeholder="粘贴 RSS / Atom 地址，例如 https://sspai.com/feed" />
          <el-button type="primary" native-type="submit" :loading="adding === 'custom'" :disabled="!newUrl.trim()">添加</el-button>
        </form>
      </div>
      <template #footer><el-button type="primary" @click="manageOpen = false">完成</el-button></template>
    </AppDialog>
  </section>
</template>
