<script setup>
import { ref, computed, watch } from 'vue'
import {
  IconSparkles, IconDeviceFloppy, IconShieldCheck, IconEye, IconDownload, IconCopy, IconCode,
  IconLayoutList, IconLayoutBoard, IconFileText, IconWand, IconChevronDown, IconChevronUp
} from '@tabler/icons-vue'

const props = defineProps({
  project: { type: Object, required: true },
  episode: { type: Object, required: true },
  videoModels: { type: Array, default: () => [] },
  checkResult: { type: Object, default: null },
  busyFeed: Boolean,
  busyCheck: Boolean,
  busyCanvas: Boolean,
  busyFix: Boolean,
})

const emit = defineEmits([
  'generate-feed', 'save-episode', 'run-check', 'open-board', 'download-board', 'export-docs', 'send-canvas', 'copy', 'autofix-feed',
])

const feedViewMode = ref('cards') // 'cards' | 'source'
const rightTab = ref('check') // 'check' | 'previs' | 'continuity'

const parsedSegments = computed(() => {
  const md = String(props.episode?.feed_md || '').trim()
  if (!md) return []
  const chunks = md.split(/\n(?=###\s+段\d+)/)
  const segs = []
  for (const ch of chunks) {
    const firstLine = ch.split('\n')[0]?.trim() || ''
    const headMatch = firstLine.match(/^###\s+(段\d+[^(\n]*)(?:（([^）]+)）)?/)
    if (!headMatch) continue
    const bodyMatch = ch.match(/```(?:text)?\s*\n([\s\S]*?)```/)
    const promptBody = (bodyMatch ? bodyMatch[1] : ch.split('\n').slice(1).join('\n')).trim()
    const durMatch = firstLine.match(/时长\s*(\d+(?:\.\d+)?)\s*s/i)
    const duration = durMatch ? Number(durMatch[1]) : 0
    const refs = [...new Set([...promptBody.matchAll(/@?(图\d+)/g)].map(m => m[1]))]
    segs.push({
      id: headMatch[1].trim(),
      header: firstLine.replace(/^###\s+/, ''),
      meta: headMatch[2] || '',
      duration,
      refs,
      body: promptBody,
    })
  }
  return segs
})

// 机检报告：新接口返回 checks 列表；老接口只有 assetCheck / feedCheck 两段文本
const checkItems = computed(() => {
  const r = props.checkResult
  if (!r) return []
  if (Array.isArray(r.checks) && r.checks.length) return r.checks
  return [
    { key: 'asset', label: '资产描述检查', script: 'builtin:assets', ok: r.passed, output: r.assetCheck },
    { key: 'feed', label: '投喂闸门', script: 'builtin:feed', ok: r.passed, output: r.feedCheck },
  ]
})
const openChecks = ref(new Set())
watch(() => props.checkResult, () => {
  openChecks.value = new Set(checkItems.value.filter(c => !c.ok).map(c => c.key))
})
function toggleCheck(key) {
  const next = new Set(openChecks.value)
  next.has(key) ? next.delete(key) : next.add(key)
  openChecks.value = next
}
function checkState(c) {
  if (c.skipped) return { cls: 'is-skip', text: '跳过' }
  return c.ok ? { cls: 'is-pass', text: '通过' } : { cls: 'is-fail', text: '需修改' }
}

const activeVideoModel = computed(() => {
  const val = props.project.locks?.videoModel || '2.5'
  const found = props.videoModels.find(m => m.value === val)
  if (found) return { name: found.name || `Seedance ${val}`, maxSec: Number(found.maxSec) || (val === 'muse' ? 10 : val === '2.0' ? 15 : 30) }
  if (val === 'muse') return { name: 'Muse 视频', maxSec: 10 }
  if (val === '2.0') return { name: 'Seedance 2.0', maxSec: 15 }
  return { name: 'Seedance 2.5', maxSec: 30 }
})
const segLimit = computed(() => activeVideoModel.value.maxSec)
</script>

<template>
  <div class="ds-assets-wrap">
    <!-- 工具栏：模型与单段上限在左，操作收拢在右 -->
    <div class="ds-toolbar">
      <div class="ds-toolbar-main">
        <h3 class="ds-toolbar-title">投喂稿</h3>
        <span class="ds-toolbar-note">{{ activeVideoModel.name }}，单段不超过 {{ segLimit }} 秒</span>
      </div>
      <div class="ds-toolbar-actions">
        <el-button @click="emit('save-episode')"><IconDeviceFloppy :size="15" />保存全部</el-button>
        <el-button plain :loading="busyCheck" @click="emit('run-check'); rightTab = 'check'">
          <IconShieldCheck :size="15" />一键机检
        </el-button>
        <el-button type="primary" :loading="busyFeed" @click="emit('generate-feed')">
          <IconSparkles v-if="!busyFeed" :size="15" />{{ busyFeed ? '正在封装…' : 'AI 封装投喂稿' }}
        </el-button>
      </div>
    </div>

    <!-- 主分栏：左投喂段卡 / 源码，右机检与预演台账 -->
    <div class="ds-feed-grid">
      <section class="drama-panel">
        <div class="drama-panel-head">
          <div class="ds-seg-tabs">
            <button type="button" class="ds-seg-tab" :class="{ 'is-active': feedViewMode === 'cards' }" @click="feedViewMode = 'cards'">
              <IconLayoutList :size="14" />分段卡片 <small v-if="parsedSegments.length">{{ parsedSegments.length }}</small>
            </button>
            <button type="button" class="ds-seg-tab" :class="{ 'is-active': feedViewMode === 'source' }" @click="feedViewMode = 'source'">
              <IconCode :size="14" />源码
            </button>
          </div>
          <el-button size="small" @click="emit('copy', episode.feed_md, '整份七段式投喂稿')"><IconCopy :size="14" />复制整稿</el-button>
        </div>

        <template v-if="feedViewMode === 'cards'">
          <div v-if="!parsedSegments.length" class="drama-empty" style="padding:40px 20px">
            <p v-if="!episode.feed_md?.trim()">还没有投喂稿。拆完分镜后，点「AI 封装投喂稿」。</p>
            <p v-else>这份投喂稿没有按「### 段N」分段，可以在源码里查看和复制。</p>
            <el-button v-if="episode.feed_md?.trim()" size="small" @click="feedViewMode = 'source'">切到源码编辑</el-button>
          </div>

          <div v-else class="ds-segment-list">
            <article v-for="seg in parsedSegments" :key="seg.id" class="ds-segment-card">
              <div class="drama-panel-head">
                <div class="drama-tags">
                  <strong>{{ seg.header }}</strong>
                  <span
                    v-if="seg.duration"
                    class="drama-badge"
                    :style="seg.duration > segLimit ? { background: 'rgba(239,68,68,0.16)', color: '#ef4444' } : {}"
                  >
                    {{ seg.duration }}s / {{ segLimit }}s
                  </span>
                  <span v-for="r in seg.refs" :key="r" class="drama-badge is-muted">@{{ r }}</span>
                </div>
                <el-button type="primary" size="small" @click="emit('copy', seg.body, `${seg.id} 投喂提示词`)">
                  <IconCopy :size="14" />复制本段
                </el-button>
              </div>
              <pre class="ds-segment-pre">{{ seg.body }}</pre>
            </article>
          </div>
        </template>

        <el-input
          v-else
          v-model="episode.feed_md"
          type="textarea"
          :rows="22"
          placeholder="在此编辑完整七段式投喂稿 Markdown…"
        />
      </section>

      <!-- 右栏：交付本集 + 机检 / 预演 / 连续性台账 -->
      <div class="ds-feed-side">
      <section class="drama-panel ds-deliver" aria-label="交付本集">
        <div class="ds-section-head">
          <h3>交付本集</h3>
          <span class="ds-muted-sub">{{ episode.feed_md?.trim() ? '投喂稿已就绪' : '先生成投喂稿' }}</span>
        </div>
        <div class="ds-deliver-grid">
          <button type="button" class="ds-deliver-item" @click="emit('open-board')">
            <IconEye :size="17" /><span>预览离线看板</span>
          </button>
          <button type="button" class="ds-deliver-item" @click="emit('download-board')">
            <IconDownload :size="17" /><span>下载看板 HTML</span>
          </button>
          <button type="button" class="ds-deliver-item" @click="emit('export-docs')">
            <IconFileText :size="17" /><span>导出五文档</span>
          </button>
          <button type="button" class="ds-deliver-item" :disabled="busyCanvas" @click="emit('send-canvas')">
            <IconLayoutBoard :size="17" /><span>{{ busyCanvas ? '正在发送…' : '发往无限画布' }}</span>
          </button>
        </div>
      </section>

      <section class="drama-panel">
        <div class="drama-panel-head">
          <div class="ds-seg-tabs">
            <button type="button" class="ds-seg-tab" :class="{ 'is-active': rightTab === 'check' }" @click="rightTab = 'check'">
              机检
            </button>
            <button type="button" class="ds-seg-tab" :class="{ 'is-active': rightTab === 'previs' }" @click="rightTab = 'previs'">
              P4.5 预演
            </button>
            <button type="button" class="ds-seg-tab" :class="{ 'is-active': rightTab === 'continuity' }" @click="rightTab = 'continuity'">
              P5 连续性
            </button>
          </div>
        </div>

        <div v-if="rightTab === 'check'" class="ds-right-pane">
          <div v-if="!checkResult" class="drama-empty" style="padding:36px 16px">
            <p>依次检查剧本、资产描述、投喂闸门、台词对照和预演故事板。</p>
            <el-button plain :loading="busyCheck" @click="emit('run-check')">
              <IconShieldCheck :size="15" />运行机检
            </el-button>
          </div>
          <template v-else>
            <div class="ds-check-summary">
              <span class="ds-check-state" :class="checkResult.passed ? 'is-pass' : 'is-fail'">
                {{ checkResult.passed ? '全部通过' : '有待修改项' }}
              </span>
              <span v-if="!checkResult.available" class="ds-muted-sub">{{ checkResult.assetCheck }}</span>
              <el-button
                v-if="episode.feed_md?.trim()"
                size="small"
                class="ds-head-end"
                :loading="busyFix"
                title="把段首段中的禁止项挪到【强制禁止项】，摆正画风与表演栏位置"
                @click="emit('autofix-feed')"
              >
                <IconWand v-if="!busyFix" :size="14" />一键修正投喂稿
              </el-button>
            </div>
            <ul class="ds-check-list">
              <li v-for="c in checkItems" :key="c.key" class="ds-check-item">
                <button type="button" class="ds-check-row" :aria-expanded="openChecks.has(c.key)" @click="toggleCheck(c.key)">
                  <span class="ds-check-state" :class="checkState(c).cls">{{ checkState(c).text }}</span>
                  <strong>{{ c.label }}</strong>
                  <small>{{ c.skipped ? c.output : c.script }}</small>
                  <component :is="openChecks.has(c.key) ? IconChevronUp : IconChevronDown" :size="15" class="ds-head-end" />
                </button>
                <pre v-if="openChecks.has(c.key) && !c.skipped" class="drama-check-pre">{{ c.output || '无输出' }}</pre>
              </li>
            </ul>
          </template>
        </div>

        <div v-else-if="rightTab === 'previs'" class="ds-right-pane">
          <div class="drama-prompt-head">
            <span>预演故事板提示词，出视频前先核对画面</span>
            <el-button size="small" text @click="emit('copy', episode.previs_md, 'P4.5 预演故事板')"><IconCopy :size="13" />复制</el-button>
          </div>
          <el-input v-model="episode.previs_md" type="textarea" :rows="18" placeholder="每段验证点 + 逐格大白话 + 看图重点…" />
        </div>

        <div v-else class="ds-right-pane">
          <div class="drama-prompt-head">
            <span>跨镜连续性台账：场景状态、人物状态、出口帧</span>
            <el-button size="small" text @click="emit('copy', episode.continuity_md, 'P5 连续性台账')"><IconCopy :size="13" />复制</el-button>
          </div>
          <el-input v-model="episode.continuity_md" type="textarea" :rows="18" placeholder="跨段场景状态、人物状态与出口衔接帧台账…" />
        </div>
      </section>
      </div>
    </div>
  </div>
</template>
