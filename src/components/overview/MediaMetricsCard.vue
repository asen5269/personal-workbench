<script setup>
import { computed, ref, onMounted, onUnmounted } from 'vue'
import { ElMessage } from 'element-plus'
import { IconChartBar, IconRefresh } from '@tabler/icons-vue'
import PlatformIcon from '../PlatformIcon.vue'

defineOptions({ inheritAttrs: false })

const emit = defineEmits(['navigate'])

const status = ref('loading')
const syncingId = ref('')
const data = ref({ totals: { followers: 0, views: 0, likes: 0, comments: 0, favorites: 0, shares: 0 }, accounts: [], items: [] })
let requestController = null

const PLATFORM_META = {
  douyin: { name: '抖音', accent: '#fe2c55', canSync: true },
  tencent: { name: '微信视频号', accent: '#f58220', canSync: true },
  xiaohongshu: { name: '小红书', accent: '#ff2442', canSync: false },
  kuaishou: { name: '快手', accent: '#ff4906', canSync: false },
  bilibili: { name: 'B站', accent: '#fb7299', canSync: false },
  wechat: { name: '公众号', accent: '#07c160', canSync: false },
}

const fmtNum = n => {
  if (n == null || !Number.isFinite(Number(n))) return '—'
  const v = Number(n)
  if (v >= 1e8) return (v / 1e8).toFixed(1) + '亿'
  if (v >= 1e4) return (v / 1e4).toFixed(1) + '万'
  return v.toLocaleString('zh-CN')
}

// 每个已连接账号渲染为总览里的一张独立顶层 .ov-card（同平台多账号也会各自独立成卡）
const accountCards = computed(() =>
  (data.value.accounts || []).map(a => {
    const meta = PLATFORM_META[a.platform] || { name: a.platform, accent: '#6366f1', canSync: false }
    return {
      id: a.id,
      name: a.name || meta.name,
      platform: a.platform,
      platformName: meta.name,
      accent: meta.accent,
      canSync: meta.canSync,
      hasFollowers: typeof a.followers === 'number',
      followers: a.followers,
      views: a.stats?.views || 0,
      likes: a.stats?.likes || 0,
      syncedAt: a.syncedAt || null,
    }
  }),
)

async function load() {
  requestController?.abort()
  const controller = new AbortController()
  requestController = controller
  if (status.value !== 'ready') status.value = 'loading'
  try {
    const res = await fetch('/api/publisher/metrics', { signal: controller.signal })
    if (!res.ok) throw new Error('读取失败')
    data.value = await res.json()
    status.value = 'ready'
  } catch {
    if (!controller.signal.aborted) status.value = 'error'
  }
}

async function syncAccount(acc) {
  if (syncingId.value || !acc.canSync) return
  syncingId.value = acc.id
  try {
    const res = await fetch(`/api/publisher/accounts/${encodeURIComponent(acc.id)}/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(body.error || '该账号可能已有任务正在执行')
    ElMessage.success(`已启动「${acc.name}」数据同步`)
    setTimeout(load, 4000)
  } catch (e) {
    ElMessage.error(e.message || '同步失败')
  } finally {
    syncingId.value = ''
  }
}

onMounted(load)
onUnmounted(() => requestController?.abort())
</script>

<template>
  <!-- 每个账号直接作为总览里的独立顶层卡片 -->
  <template v-if="status === 'ready' && accountCards.length">
    <section
      v-for="acc in accountCards"
      :key="acc.id"
      v-bind="$attrs"
      class="ov-card ov-mp-card"
      :style="{ '--plat-accent': acc.accent }"
      :aria-label="`${acc.platformName} · ${acc.name}数据`"
    >
      <div class="ov-card-head">
        <h2 class="ov-card-title">
          <PlatformIcon :platform="acc.platform" :size="20" />
          <span class="ov-mp-name">{{ acc.name }}</span>
        </h2>
        <div class="ov-card-actions">
          <el-button
            v-if="acc.canSync"
            text
            size="small"
            class="ov-mp-sync"
            :loading="syncingId === acc.id"
            :title="`同步「${acc.name}」数据`"
            @click="syncAccount(acc)"
          >
            <IconRefresh v-if="syncingId !== acc.id" :size="14" aria-hidden="true" />
          </el-button>
          <el-button text type="primary" @click="emit('navigate', 'media-metrics')">详情 →</el-button>
        </div>
      </div>

      <div class="ov-mp-meta">
        <span class="ov-mp-platform">{{ acc.platformName }}</span>
        <span v-if="!acc.syncedAt && !acc.hasFollowers" class="ov-mp-unsynced">未同步</span>
      </div>

      <div class="ov-mp-metrics" @click="emit('navigate', 'media-metrics')">
        <div class="ov-mp-metric">
          <span>粉丝</span>
          <strong>{{ acc.hasFollowers ? fmtNum(acc.followers) : '—' }}</strong>
        </div>
        <div class="ov-mp-metric">
          <span>播放</span>
          <strong>{{ fmtNum(acc.views) }}</strong>
        </div>
        <div class="ov-mp-metric">
          <span>点赞</span>
          <strong>{{ fmtNum(acc.likes) }}</strong>
        </div>
      </div>
    </section>
  </template>

  <!-- 加载中 / 出错 / 未连接账号时的单卡占位 -->
  <section v-else v-bind="$attrs" class="ov-card" aria-labelledby="ov-media-title">
    <div class="ov-card-head">
      <h2 id="ov-media-title" class="ov-card-title">
        <IconChartBar :size="17" aria-hidden="true" />
        自媒体数据
      </h2>
      <div class="ov-card-actions">
        <el-button text type="primary" @click="emit('navigate', 'media-metrics')">详情 →</el-button>
      </div>
    </div>

    <p v-if="status === 'loading'" class="ov-empty" role="status">正在读取…</p>
    <div v-else-if="status === 'error'" class="ov-empty" role="alert">
      <span>自媒体数据暂时无法读取</span>
      <el-button text type="primary" @click="load">重试</el-button>
    </div>
    <div v-else class="ov-empty">
      <strong>还没有连接自媒体账号</strong>
      <span>添加抖音或微信视频号账号，一键同步粉丝与作品表现。</span>
      <el-button text type="primary" @click="emit('navigate', 'media-accounts')">前往账号管理</el-button>
    </div>
  </section>
</template>

<style scoped>
.ov-mp-card {
  position: relative;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  transition: box-shadow 180ms ease, transform 180ms ease;
}

.ov-mp-card::before {
  content: '';
  position: absolute;
  inset: 0 0 auto 0;
  height: 3px;
  background: linear-gradient(90deg, var(--plat-accent), color-mix(in srgb, var(--plat-accent) 35%, transparent));
  opacity: 0.85;
}

.ov-mp-card .ov-card-head {
  margin-bottom: 8px;
}

.ov-mp-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ov-mp-sync {
  padding: 4px 6px;
}

.ov-mp-sync :deep(svg) {
  margin-right: 0;
}

.ov-mp-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 12px;
  font-size: 12px;
  color: var(--ov-muted);
}

.ov-mp-platform {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ov-mp-unsynced {
  flex-shrink: 0;
  font-size: 11px;
  opacity: 0.7;
}

.ov-mp-metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-top: auto;
  cursor: pointer;
}

.ov-mp-metric {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 10px 8px;
  border-radius: 10px;
  background: var(--ov-well, rgba(128, 128, 128, 0.06));
  transition: background 150ms ease;
}

.ov-mp-metrics:hover .ov-mp-metric {
  background: color-mix(in srgb, var(--plat-accent) 8%, var(--ov-well, rgba(128, 128, 128, 0.06)));
}

.ov-mp-metric span {
  font-size: 11px;
  color: var(--ov-muted);
}

.ov-mp-metric strong {
  font-size: 17px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1.2;
}
</style>
