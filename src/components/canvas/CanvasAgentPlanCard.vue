<script setup>
// 画布 Agent 方案卡（Plan Card）：
// - 展示本轮将新建 / 修改 / 运行的卡片列表及连线摘要
// - P0-1：铺卡确认前支持行内直接编辑每张卡的提示词、比例、清晰度、时长、张数与模型
// - P0-3：已出图卡片下方自带一键「审图找问题」「多视角衍生」「转 8s 视频」闭环动作条
// - 绑定真实 nodeId 实时读取 runner.runs 展示排队 / 生成中进度 / 已完成缩略图 / 失败态，点击聚焦定位画布节点
import { ref, computed, watch } from 'vue'
import {
  IconTypography, IconPhoto, IconMovie, IconNotebook, IconPlayerPlay,
  IconCheck, IconCopyPlus, IconLayoutBoardSplit, IconSettings, IconFocus2,
  IconPencil, IconEye, IconLayersLinked,
} from '@tabler/icons-vue'
import {
  currentResult, videoResultsOf, imageUrl,
  IMAGE_RATIOS, IMAGE_TIERS,
  videoModelSpec, VIDEO_RESOLUTION_META,
  parseVideoSize, composeVideoSize, clampVideoSeconds,
} from '../../state/canvas.js'
import { resolveNodeLabel } from '../../state/canvas-agent.js'

const props = defineProps({
  plan: { type: Object, required: true },
  nodes: { type: Array, default: () => [] },
  runs: { type: Object, default: () => ({}) },
  imageConfigured: { type: Boolean, default: true },
  videoConfigured: { type: Boolean, default: true },
  imageModels: { type: Array, default: () => [] },
  videoModels: { type: Array, default: () => [] },
  applying: { type: Boolean, default: false },
  streaming: { type: Boolean, default: false },
})

const emit = defineEmits(['apply', 'run-placed', 'focus-node', 'open-config', 'quick-follow-up'])

const expandedPrompts = ref(new Set())
const editingKeys = ref(new Set())
// 行内未落卡前的本地参数覆盖：{ [itemKey]: { prompt?, text?, ratio?, tier?, n?, size?, seconds?, modelId? } }
const overrides = ref({})

watch(
  () => props.plan,
  () => {
    overrides.value = {}
    editingKeys.value = new Set()
  },
)

function togglePromptExpand(key) {
  const next = new Set(expandedPrompts.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  expandedPrompts.value = next
}

function toggleEditItem(key) {
  const next = new Set(editingKeys.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  editingKeys.value = next
}

function patchOverride(key, patch) {
  overrides.value = {
    ...overrides.value,
    [key]: { ...(overrides.value[key] || {}), ...patch },
  }
}

const TYPE_ICONS = {
  text: IconTypography,
  image: IconPhoto,
  video: IconMovie,
  note: IconNotebook,
}
const TYPE_NAMES = {
  text: '文本卡',
  image: '图片卡',
  video: '视频卡',
  note: '笔记卡',
}

const nodeById = computed(() => new Map((props.nodes || []).map(n => [n.id, n])))
const imageModelLabelById = computed(() => new Map((props.imageModels || []).map(m => [m.id, m.label || m.effective?.model || m.model])))
const videoModelById = computed(() => new Map((props.videoModels || []).map(m => [m.id, m])))
const nodeMap = computed(() => props.plan?.nodeMap || props.plan?.state?.nodeMap || {})
const isApplied = computed(() => Boolean(props.plan?.applied || props.plan?.state?.applied))
const appliedMode = computed(() => props.plan?.appliedMode || props.plan?.state?.mode || '')

function effectiveDataFor(key, baseData) {
  return { ...(baseData || {}), ...(overrides.value[key] || {}) }
}

function videoModelNameFor(modelId) {
  const m = videoModelById.value.get(modelId) || (props.videoModels || []).find(x => x.isDefault) || (props.videoModels || [])[0]
  return m?.effective?.model || m?.model || ''
}

function videoSpecFor(modelId) {
  return videoModelSpec(videoModelNameFor(modelId))
}

function durationOptionsFor(modelId) {
  return videoSpecFor(modelId).durations.map(String)
}

function parsedVideoSizeFor(data) {
  return parseVideoSize(data?.size || '1280x720', videoModelNameFor(data?.modelId))
}

function patchVideoRatio(key, data, ratio) {
  const modelName = videoModelNameFor(data?.modelId)
  const cur = parseVideoSize(data?.size || '1280x720', modelName)
  patchOverride(key, { size: composeVideoSize(ratio, cur.resolution, modelName) })
}

function patchVideoResolution(key, data, resolution) {
  const modelName = videoModelNameFor(data?.modelId)
  const cur = parseVideoSize(data?.size || '1280x720', modelName)
  patchOverride(key, { size: composeVideoSize(cur.ratio, resolution, modelName) })
}

function patchVideoModel(key, data, modelId) {
  const nextModelName = videoModelNameFor(modelId)
  const cur = parseVideoSize(data?.size || '1280x720')
  const nextSize = composeVideoSize(cur.ratio, cur.resolution, nextModelName)
  const nextSeconds = clampVideoSeconds(data?.seconds, nextModelName, 8)
  patchOverride(key, { modelId, size: nextSize, seconds: nextSeconds })
}

const cardItems = computed(() => {
  const actions = Array.isArray(props.plan?.actions) ? props.plan.actions : []
  const items = []
  actions.forEach((act, actionIndex) => {
    if (act.op === 'add_node') {
      const key = `add:${act.tempId}`
      const realId = nodeMap.value[act.tempId] || ''
      const realNode = realId ? nodeById.value.get(realId) : null
      const d = effectiveDataFor(key, act.data)
      let meta = TYPE_NAMES[act.type] || '卡片'
      const isPresetRef = act.type === 'image' && Array.isArray(d.results) && d.results.length && !act.autoRun
      if (act.type === 'image') {
        if (isPresetRef) {
          meta = '已有参考图 · 不重新生成'
        } else {
          const modelName = d.modelId ? imageModelLabelById.value.get(d.modelId) : ''
          meta = `图片生成 · ${d.ratio || '16:9'} · ${(d.tier || '1k').toUpperCase()}${d.n > 1 ? ` ×${d.n}` : ''}${modelName ? ` · ${modelName}` : ''}`
        }
      } else if (act.type === 'video') {
        const vm = d.modelId ? videoModelById.value.get(d.modelId) : null
        const modelName = vm ? (vm.label || vm.effective?.model || vm.model) : ''
        const p = parsedVideoSizeFor(d)
        const resLabel = VIDEO_RESOLUTION_META[p.resolution]?.label || p.resolution.toUpperCase()
        meta = `视频生成 · ${p.ratio} · ${resLabel} · ${d.seconds || '8'}s${d.n > 1 ? ` ×${d.n}` : ''}${modelName ? ` · ${modelName}` : ''}`
      } else if (act.type === 'text' && d.text) {
        meta = d.text.replace(/\s+/g, ' ').slice(0, 42)
      }
      const presetRes = act.type === 'image' && Array.isArray(d.results) && d.results[0] ? d.results[0] : null
      const promptPreview = (act.type === 'image' || act.type === 'video')
        ? String(d.prompt || '').trim()
        : (act.type === 'text' ? String(d.text || '').trim() : '')
      items.push({
        key,
        actionIndex,
        op: 'add_node',
        opLabel: '新建',
        type: act.type,
        title: act.label || (realNode ? resolveNodeLabel(realNode) : TYPE_NAMES[act.type]),
        meta,
        data: d,
        editable: !isPresetRef && (act.type === 'image' || act.type === 'video' || act.type === 'text'),
        promptPreview,
        autoRun: Boolean(act.autoRun),
        realId: realNode ? realId : '',
        realNode,
        presetThumb: presetRes ? imageUrl(presetRes) : '',
      })
    } else if (act.op === 'update_node') {
      const key = `upd:${act.nodeId}:${actionIndex}`
      const realNode = nodeById.value.get(act.nodeId) || null
      const type = realNode?.type || 'image'
      const d = effectiveDataFor(key, act.data)
      const promptPreview = String(d.prompt || d.text || '').trim()
      items.push({
        key,
        actionIndex,
        op: 'update_node',
        opLabel: '修改',
        type,
        title: d.label || (realNode ? resolveNodeLabel(realNode) : act.nodeId),
        meta: `更新已有${TYPE_NAMES[type] || '卡片'}${act.autoRun ? ' · 并重新生成' : ''}`,
        data: d,
        editable: type === 'image' || type === 'video' || type === 'text',
        promptPreview,
        autoRun: Boolean(act.autoRun),
        realId: realNode ? act.nodeId : '',
        realNode,
        presetThumb: '',
      })
    } else if (act.op === 'run_node') {
      const realNode = nodeById.value.get(act.nodeId) || null
      const type = realNode?.type || 'image'
      items.push({
        key: `run:${act.nodeId}:${actionIndex}`,
        actionIndex,
        op: 'run_node',
        opLabel: '运行',
        type,
        title: realNode ? resolveNodeLabel(realNode) : act.nodeId,
        meta: `触发已有${TYPE_NAMES[type] || '生成卡'}`,
        data: {},
        editable: false,
        promptPreview: '',
        autoRun: true,
        realId: realNode ? act.nodeId : '',
        realNode,
        presetThumb: '',
      })
    }
  })
  return items
})

const addCount = computed(() => (props.plan?.actions || []).filter(a => a.op === 'add_node').length)
const connectCount = computed(() => (props.plan?.actions || []).filter(a => a.op === 'connect').length)

const needsImageModel = computed(() => cardItems.value.some(i => i.autoRun && i.type === 'image'))
const needsVideoModel = computed(() => cardItems.value.some(i => i.autoRun && i.type === 'video'))
const generatorCount = computed(() => cardItems.value.filter(i => i.autoRun && (i.type === 'image' || i.type === 'video')).length)
const placedGeneratorIds = computed(() => [...new Set(
  cardItems.value
    .filter(i => i.autoRun && i.realId && (i.type === 'image' || i.type === 'video'))
    .map(i => i.realId),
)])

const missingConfigKind = computed(() => {
  if (needsImageModel.value && !props.imageConfigured) return 'image'
  if (needsVideoModel.value && !props.videoConfigured) return 'video'
  return ''
})

function buildEditedPlan() {
  const hasEdits = Object.keys(overrides.value).length > 0
  if (!hasEdits) return props.plan
  const nextActions = (props.plan?.actions || []).map((act, idx) => {
    const key = act.op === 'add_node' ? `add:${act.tempId}` : act.op === 'update_node' ? `upd:${act.nodeId}:${idx}` : ''
    const patch = key ? overrides.value[key] : null
    if (!patch) return act
    return {
      ...act,
      data: { ...(act.data || {}), ...patch },
    }
  })
  return { ...props.plan, actions: nextActions }
}

function triggerApply(opts) {
  emit('apply', { ...opts, editedPlan: buildEditedPlan() })
}

function liveThumbOf(item) {
  if (item.realNode?.type === 'image') {
    const res = currentResult(item.realNode.data || {})
    if (res) return imageUrl(res)
  }
  return item.presetThumb || ''
}

function liveStateOf(item) {
  if (!item.realNode) return null
  const run = props.runs?.[item.realId]
  if (run?.status === 'running') {
    const label = run.progress > 0 ? `${run.progress}%` : (run.text || '生成中')
    return { kind: 'running', text: label, title: run.text || '正在生成' }
  }
  if (run?.status === 'failed') {
    return { kind: 'failed', text: '失败', title: run.error || '生成失败' }
  }
  if (item.realNode.type === 'image' && currentResult(item.realNode.data || {})) {
    return { kind: 'done', text: '已出图', title: '点击在画布中定位该图片卡' }
  }
  if (item.realNode.type === 'video' && videoResultsOf(item.realNode.data || {}).length) {
    return { kind: 'done', text: '已出片', title: '点击在画布中定位该视频卡' }
  }
  return { kind: 'idle', text: '已落卡', title: '点击在画布中定位该卡片' }
}
</script>

<template>
  <div class="cag-plan-card" role="region" :aria-label="`画布方案：${plan.title || '创作方案'}`">
    <div class="cag-plan-head">
      <div class="cag-plan-title-row">
        <h4>{{ plan.title || '画布创作方案' }}</h4>
        <span class="cag-plan-badge" :class="{ 'is-applied': isApplied, 'is-confirm': !isApplied && generatorCount > 0 }">
          <IconCheck v-if="isApplied" :size="12" />
          {{ isApplied ? '已铺上画布' : (generatorCount > 0 ? '待确认生成' : '可执行方案') }}
        </span>
      </div>
      <p v-if="plan.summary" class="cag-plan-summary">{{ plan.summary }}</p>
    </div>

    <div class="cag-plan-nodes">
      <div v-for="item in cardItems" :key="item.key" class="cag-plan-node-wrap">
        <div class="cag-plan-node-top">
          <component
            :is="item.realId ? 'button' : 'div'"
            :type="item.realId ? 'button' : undefined"
            class="cag-plan-node"
            :class="{ 'is-clickable': Boolean(item.realId) }"
            :title="liveStateOf(item)?.title || item.title"
            @click="item.realId && $emit('focus-node', item.realId)"
          >
            <img v-if="liveThumbOf(item)" class="cag-plan-node-thumb" :src="liveThumbOf(item)" alt="" loading="lazy" />
            <span v-else class="cag-plan-node-icon" :data-type="item.type">
              <component :is="TYPE_ICONS[item.type] || IconPhoto" :size="15" />
            </span>

            <span class="cag-plan-node-body">
              <span class="cag-plan-node-title">{{ item.title }}</span>
              <span class="cag-plan-node-meta">{{ item.opLabel }} · {{ item.meta }}</span>
            </span>

            <span v-if="liveStateOf(item)" class="cag-plan-node-state">
              <i class="cag-state-dot" :class="`is-${liveStateOf(item).kind}`" />
              <span>{{ liveStateOf(item).text }}</span>
              <IconFocus2 :size="13" />
            </span>
          </component>

          <button
            v-if="!isApplied && item.editable"
            type="button"
            class="cag-plan-edit-toggle"
            :class="{ 'is-active': editingKeys.has(item.key) }"
            :title="editingKeys.has(item.key) ? '收起行内编辑' : '行内微调提示词与参数'"
            @click="toggleEditItem(item.key)"
          >
            <IconPencil :size="12" />
            {{ editingKeys.has(item.key) ? '完成' : '改参' }}
          </button>
        </div>

        <!-- P0-1：铺卡前行内微调提示词与参数 -->
        <div v-if="!isApplied && editingKeys.has(item.key)" class="cag-plan-editor">
          <textarea
            v-if="item.type === 'text'"
            data-bare
            class="cag-plan-textarea"
            :value="item.data.text || ''"
            rows="3"
            placeholder="编辑文本卡内容…"
            @input="patchOverride(item.key, { text: $event.target.value })"
          />
          <template v-else-if="item.type === 'image'">
            <textarea
              data-bare
              class="cag-plan-textarea"
              :value="item.data.prompt || ''"
              rows="3"
              placeholder="微调图片提示词…"
              @input="patchOverride(item.key, { prompt: $event.target.value })"
            />
            <div class="cag-plan-edit-row">
              <el-select
                :model-value="item.data.ratio || '16:9'"
                class="canvas-select is-bare cag-plan-select"
                popper-class="canvas-popper"
                size="small"
                @change="patchOverride(item.key, { ratio: $event })"
              >
                <el-option v-for="r in IMAGE_RATIOS" :key="r" :value="r" :label="r === 'auto' ? '自动比例' : r" />
              </el-select>
              <el-select
                :model-value="item.data.tier || '1k'"
                class="canvas-select is-bare cag-plan-select is-narrow"
                popper-class="canvas-popper"
                size="small"
                @change="patchOverride(item.key, { tier: $event })"
              >
                <el-option v-for="[v, l] in IMAGE_TIERS" :key="v" :value="v" :label="l" />
              </el-select>
              <el-select
                :model-value="item.data.n || 1"
                class="canvas-select is-bare cag-plan-select is-narrow"
                popper-class="canvas-popper"
                size="small"
                @change="patchOverride(item.key, { n: Number($event) })"
              >
                <el-option v-for="cnt in [1, 2, 3, 4]" :key="cnt" :value="cnt" :label="`${cnt}张`" />
              </el-select>
              <el-select
                v-if="imageModels.length > 1"
                :model-value="item.data.modelId || ''"
                class="canvas-select is-bare cag-plan-select is-model"
                popper-class="canvas-popper"
                size="small"
                @change="patchOverride(item.key, { modelId: $event })"
              >
                <el-option value="" label="默认模型" />
                <el-option v-for="m in imageModels" :key="m.id" :value="m.id" :label="m.label || m.effective?.model || m.model" />
              </el-select>
            </div>
          </template>
          <template v-else-if="item.type === 'video'">
            <textarea
              data-bare
              class="cag-plan-textarea"
              :value="item.data.prompt || ''"
              rows="3"
              placeholder="微调视频运镜与动作提示词…"
              @input="patchOverride(item.key, { prompt: $event.target.value })"
            />
            <div class="cag-plan-edit-row">
              <el-select
                :model-value="parsedVideoSizeFor(item.data).ratio"
                class="canvas-select is-bare cag-plan-select is-narrow"
                popper-class="canvas-popper"
                size="small"
                @change="patchVideoRatio(item.key, item.data, $event)"
              >
                <el-option v-for="r in videoSpecFor(item.data.modelId).ratios" :key="r" :value="r" :label="r" />
              </el-select>
              <el-select
                :model-value="parsedVideoSizeFor(item.data).resolution"
                class="canvas-select is-bare cag-plan-select is-narrow"
                popper-class="canvas-popper"
                size="small"
                @change="patchVideoResolution(item.key, item.data, $event)"
              >
                <el-option
                  v-for="res in videoSpecFor(item.data.modelId).resolutions"
                  :key="res"
                  :value="res"
                  :label="VIDEO_RESOLUTION_META[res]?.label || res.toUpperCase()"
                />
              </el-select>
              <el-select
                :model-value="String(item.data.seconds || '8')"
                class="canvas-select is-bare cag-plan-select is-narrow"
                popper-class="canvas-popper"
                size="small"
                @change="patchOverride(item.key, { seconds: String($event) })"
              >
                <el-option v-for="sec in durationOptionsFor(item.data.modelId)" :key="sec" :value="sec" :label="`${sec}秒`" />
              </el-select>
              <el-select
                v-if="videoModels.length > 1"
                :model-value="item.data.modelId || ''"
                class="canvas-select is-bare cag-plan-select is-model"
                popper-class="canvas-popper"
                size="small"
                @change="patchVideoModel(item.key, item.data, $event)"
              >
                <el-option value="" label="默认视频模型" />
                <el-option v-for="m in videoModels" :key="m.id" :value="m.id" :label="m.label || m.effective?.model || m.model" />
              </el-select>
            </div>
          </template>
        </div>

        <!-- 只读提示词预览（未处于编辑态时显示，点开可看全文） -->
        <button
          v-else-if="item.promptPreview"
          type="button"
          class="cag-plan-prompt"
          :class="{ 'is-expanded': expandedPrompts.has(item.key) }"
          :title="expandedPrompts.has(item.key) ? '点击收起提示词' : '点击展开完整提示词'"
          @click="togglePromptExpand(item.key)"
        >
          <span class="cag-plan-prompt-tag">提示词</span>
          <span class="cag-plan-prompt-text">{{ item.promptPreview }}</span>
        </button>

        <!-- P0-3：出图完成后的一键审片与衍生闭环条 -->
        <div
          v-if="isApplied && item.realId && item.type === 'image' && liveStateOf(item)?.kind === 'done'"
          class="cag-plan-quickbar"
        >
          <button
            type="button"
            class="cag-plan-qbtn"
            :disabled="streaming"
            @click="$emit('quick-follow-up', { nodeId: item.realId, label: item.title, action: 'review' })"
          >
            <IconEye :size="12" />审图找问题
          </button>
          <button
            type="button"
            class="cag-plan-qbtn"
            :disabled="streaming"
            @click="$emit('quick-follow-up', { nodeId: item.realId, label: item.title, action: 'angles' })"
          >
            <IconLayersLinked :size="12" />多视角衍生
          </button>
          <button
            type="button"
            class="cag-plan-qbtn"
            :disabled="streaming"
            @click="$emit('quick-follow-up', { nodeId: item.realId, label: item.title, action: 'video' })"
          >
            <IconMovie :size="12" />转 8s 视频
          </button>
        </div>
      </div>
    </div>

    <div v-if="connectCount > 0" class="cag-plan-edges-note">
      自动连接 {{ connectCount }} 条上下游数据流（按拓扑层级从左向右排布，不压盖已有卡片）
    </div>

    <div v-if="missingConfigKind" class="cag-plan-config-warn">
      <span>尚未配置{{ missingConfigKind === 'video' ? '视频' : '图片' }}生成模型，可先铺卡或前往配置</span>
      <button type="button" @click="$emit('open-config', missingConfigKind)">
        <IconSettings :size="12" style="vertical-align: -2px; margin-right: 3px;" />
        配置{{ missingConfigKind === 'video' ? '视频' : '图片' }}模型
      </button>
    </div>

    <div class="cag-plan-actions">
      <template v-if="!isApplied">
        <button
          type="button"
          class="cag-btn"
          :disabled="applying"
          @click="triggerApply({ run: false })"
        >
          <IconLayoutBoardSplit :size="14" />
          仅铺上画布
        </button>
        <button
          v-if="generatorCount > 0"
          type="button"
          class="cag-btn is-primary"
          :disabled="applying"
          @click="triggerApply({ run: true })"
        >
          <IconPlayerPlay :size="14" />
          确认铺卡并生成 ({{ generatorCount }})
        </button>
      </template>
      <template v-else>
        <button
          v-if="appliedMode === 'place' && placedGeneratorIds.length > 0"
          type="button"
          class="cag-btn is-primary"
          :disabled="applying"
          @click="$emit('run-placed', placedGeneratorIds)"
        >
          <IconPlayerPlay :size="14" />
          确认开始生成 ({{ placedGeneratorIds.length }})
        </button>
        <button v-else type="button" class="cag-btn" disabled>
          <IconCheck :size="14" />
          已铺上画布（{{ addCount || cardItems.length }} 张卡）
        </button>
        <button
          type="button"
          class="cag-btn is-ghost"
          :disabled="applying"
          title="在空白处重新铺入一份副本（不自动运行）"
          @click="triggerApply({ run: false, duplicate: true })"
        >
          <IconCopyPlus :size="14" />
          再次作为副本铺入
        </button>
      </template>
    </div>
  </div>
</template>
