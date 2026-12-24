<script setup>
// 画布内图像后编辑工具箱（P2：涂抹重绘 / 智能抠图 / 智能扩图 / 2× 高清放大）：
// - 所有操作均非破坏性，结果自动追加为该图片卡的新版本（原图保留在历史缩略图里随时切回）
// - 本地 2× 锐化放大与纯色抠图直接走本机 sharp（0 费用毫秒级），AI 涂抹重绘 / 复杂抠图 / 扩图复用项目已有 /api/images/generate 接口
import { ref, computed, watch, nextTick } from 'vue'
import { ElMessage } from 'element-plus'
import {
  IconBrush, IconScissors, IconArrowsMaximize, IconZoomCheck,
  IconArrowBackUp, IconTrash, IconSparkles, IconLoader2,
} from '@tabler/icons-vue'
import AppDialog from '../AppDialog.vue'
import {
  api, post, imageUrl, resultToDataUrl,
  upscaleCanvasAsset, chromaCutoutCanvasAsset,
} from '../../state/canvas.js'
import { readStudioConfig, studioConfigured } from '../../state/studio-config.js'
import { openSettings } from '../../state/ui.js'
import { imageSize } from '../../utils/image-size.js'

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  nodeId: { type: String, default: '' },
  result: { type: Object, default: null },
  ratio: { type: String, default: '1:1' },
})

const emit = defineEmits(['update:modelValue', 'applied'])

const open = computed({
  get: () => props.modelValue,
  set: v => emit('update:modelValue', v),
})

const tab = ref('inpaint') // 'inpaint' | 'cutout' | 'outpaint' | 'upscale'
const busy = ref(false)
const busyText = ref('')

// 涂抹画笔状态
const imgEl = ref(null)
const maskCanvas = ref(null)
const brushSize = ref(34)
const strokes = ref([]) // 每笔 = [{ x, y, r }]（归一化到画布像素）
let drawing = false
const inpaintPrompt = ref('')

// 抠图与扩图参数
const chromaTolerance = ref(30)
const outpaintRatio = ref('16:9')
const outpaintScale = ref(0.74)
const outpaintPrompt = ref('')
const upscaleScale = ref(2)

const sourceUrl = computed(() => (props.result ? imageUrl(props.result) : ''))

watch(
  () => [props.modelValue, props.result?.ref],
  ([isOpen]) => {
    if (isOpen) {
      strokes.value = []
      inpaintPrompt.value = ''
      outpaintPrompt.value = ''
      nextTick(syncCanvasSize)
    }
  },
)

watch(tab, t => {
  if (t === 'inpaint') nextTick(syncCanvasSize)
})

function syncCanvasSize() {
  const img = imgEl.value
  const cv = maskCanvas.value
  if (!img || !cv) return
  const rect = img.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  cv.width = Math.round(rect.width)
  cv.height = Math.round(rect.height)
  redrawMask()
}

function redrawMask() {
  const cv = maskCanvas.value
  if (!cv) return
  const ctx = cv.getContext('2d')
  ctx.clearRect(0, 0, cv.width, cv.height)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.strokeStyle = 'rgba(255, 59, 48, 0.52)'
  ctx.fillStyle = 'rgba(255, 59, 48, 0.52)'
  for (const st of strokes.value) {
    if (!st.points.length) continue
    ctx.lineWidth = st.size
    if (st.points.length === 1) {
      ctx.beginPath()
      ctx.arc(st.points[0].x * cv.width, st.points[0].y * cv.height, st.size / 2, 0, Math.PI * 2)
      ctx.fill()
      continue
    }
    ctx.beginPath()
    st.points.forEach((p, idx) => {
      const px = p.x * cv.width
      const py = p.y * cv.height
      if (idx === 0) ctx.moveTo(px, py)
      else ctx.lineTo(px, py)
    })
    ctx.stroke()
  }
}

function canvasNormPoint(event) {
  const cv = maskCanvas.value
  if (!cv) return null
  const rect = cv.getBoundingClientRect()
  if (!rect.width || !rect.height) return null
  return {
    x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
    y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
  }
}

function onBrushDown(event) {
  if (event.button !== 0 || busy.value) return
  if (!maskCanvas.value?.width) syncCanvasSize()
  const pt = canvasNormPoint(event)
  if (!pt) return
  drawing = true
  strokes.value = [...strokes.value, { size: brushSize.value, points: [pt] }]
  redrawMask()
  event.currentTarget?.setPointerCapture?.(event.pointerId)
}

function onBrushMove(event) {
  if (!drawing) return
  const pt = canvasNormPoint(event)
  if (!pt || !strokes.value.length) return
  strokes.value[strokes.value.length - 1].points.push(pt)
  redrawMask()
}

function onBrushUp() {
  drawing = false
}

function undoStroke() {
  if (!strokes.value.length) return
  strokes.value = strokes.value.slice(0, -1)
  redrawMask()
}

function clearStrokes() {
  strokes.value = []
  redrawMask()
}

function loadHtmlImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(Error('加载源图片失败'))
    img.src = src
  })
}

/** 合成带半透明红色涂抹区域标注的引导图（供原生多模态改图模型精准识别局部重绘范围） */
async function buildPaintedGuideDataUrl() {
  const img = await loadHtmlImage(sourceUrl.value)
  const cv = document.createElement('canvas')
  const maxEdge = 1536
  const ratio = Math.min(1, maxEdge / Math.max(img.naturalWidth || 1024, img.naturalHeight || 1024))
  cv.width = Math.max(64, Math.round((img.naturalWidth || 1024) * ratio))
  cv.height = Math.max(64, Math.round((img.naturalHeight || 1024) * ratio))
  const ctx = cv.getContext('2d')
  ctx.drawImage(img, 0, 0, cv.width, cv.height)
  const displayW = maskCanvas.value?.width || cv.width
  const scaleBrush = cv.width / Math.max(1, displayW)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.strokeStyle = 'rgba(255, 45, 45, 0.58)'
  ctx.fillStyle = 'rgba(255, 45, 45, 0.58)'
  for (const st of strokes.value) {
    if (!st.points.length) continue
    const w = Math.max(8, st.size * scaleBrush)
    ctx.lineWidth = w
    if (st.points.length === 1) {
      ctx.beginPath()
      ctx.arc(st.points[0].x * cv.width, st.points[0].y * cv.height, w / 2, 0, Math.PI * 2)
      ctx.fill()
      continue
    }
    ctx.beginPath()
    st.points.forEach((p, idx) => {
      const px = p.x * cv.width
      const py = p.y * cv.height
      if (idx === 0) ctx.moveTo(px, py)
      else ctx.lineTo(px, py)
    })
    ctx.stroke()
  }
  return cv.toDataURL('image/png')
}

/** 生成用于扩图的外扩画布引导图（把原图居中放置并留出外围扩展区） */
async function buildOutpaintFrameDataUrl() {
  const img = await loadHtmlImage(sourceUrl.value)
  const [rw, rh] = String(outpaintRatio.value || '16:9').split(':').map(Number)
  const targetRatio = rw && rh ? rw / rh : 16 / 9
  const baseLong = 1280
  const outW = targetRatio >= 1 ? baseLong : Math.round(baseLong * targetRatio)
  const outH = targetRatio >= 1 ? Math.round(baseLong / targetRatio) : baseLong
  const cv = document.createElement('canvas')
  cv.width = outW
  cv.height = outH
  const ctx = cv.getContext('2d')
  ctx.fillStyle = '#f2f2f2'
  ctx.fillRect(0, 0, outW, outH)
  const iw = img.naturalWidth || 1024
  const ih = img.naturalHeight || 1024
  const fitScale = Math.min((outW * outpaintScale.value) / iw, (outH * outpaintScale.value) / ih)
  const dw = Math.round(iw * fitScale)
  const dh = Math.round(ih * fitScale)
  ctx.drawImage(img, Math.round((outW - dw) / 2), Math.round((outH - dh) / 2), dw, dh)
  return cv.toDataURL('image/png')
}

/** 复用现有 /api/images/generate 后台任务接口并轮询直至出图 */
async function runAiImageEditJob({ prompt, references, size, background, outputFormat, tagName }) {
  const config = readStudioConfig('image')
  if (!studioConfigured(config)) {
    ElMessage.warning('请先在“设置 → 模型配置”中启用一个图片生成模型')
    openSettings('models', 'image')
    return null
  }
  const { id } = await api('/api/images/generate', post({
    config,
    prompt,
    n: 1,
    size,
    ...(background ? { background } : {}),
    ...(outputFormat ? { outputFormat } : {}),
    references,
  }))
  for (let i = 0; i < 120; i++) {
    await new Promise(r => setTimeout(r, 1500))
    const job = await api(`/api/images/jobs/${encodeURIComponent(id)}`)
    if (job.status === 'done') {
      const first = job.items?.[0]
      if (!first?.id) throw Error('生成完成但未返回图片')
      return { source: 'ai', ref: first.id, name: tagName }
    }
    if (job.status === 'failed') {
      throw Error(job.error || 'AI 图像编辑失败')
    }
  }
  throw Error('等待图片编辑超时，请稍后在「图片生成」历史中查看')
}

async function onRunInpaint() {
  if (!props.result || busy.value) return
  if (!strokes.value.length) {
    ElMessage.warning('请先用画笔在图片上涂抹需要修改或消除的区域')
    return
  }
  const instruction = inpaintPrompt.value.trim() || '自然无痕消除红色涂抹区域内的元素，用周围环境纹理平滑补全'
  busy.value = true
  busyText.value = '正在执行局部涂抹重绘…'
  try {
    const origDataUrl = await resultToDataUrl(props.result)
    const guideDataUrl = await buildPaintedGuideDataUrl()
    const finalPrompt = `图1是原始高清图片，图2中半透明红色画笔涂抹标出了需要局部编辑的区域。请严格只修改图1中对应图2红色涂抹范围的内容：${instruction}。要求：完全清除红色涂抹痕迹，保留图1其余未涂抹区域的构图、人物、光影、材质与色调完全一致、自然无缝融合。`
    const item = await runAiImageEditJob({
      prompt: finalPrompt,
      references: [origDataUrl, guideDataUrl],
      size: imageSize(props.ratio || 'auto', '2k'),
      tagName: '局部重绘',
    })
    if (item) {
      emit('applied', { nodeId: props.nodeId, item })
      ElMessage.success('局部重绘已完成并追加为新版本')
      open.value = false
    }
  } catch (error) {
    ElMessage.error(error.message || '局部重绘失败')
  } finally {
    busy.value = false
    busyText.value = ''
  }
}

async function onRunLocalChromaCutout() {
  if (!props.result || busy.value) return
  busy.value = true
  busyText.value = '正在本地极速抠透明背景…'
  try {
    const origDataUrl = await resultToDataUrl(props.result)
    const res = await chromaCutoutCanvasAsset(origDataUrl, chromaTolerance.value)
    emit('applied', { nodeId: props.nodeId, item: { source: 'asset', ref: res.name, name: '透明抠图' } })
    ElMessage.success('已完成本地纯色抠图（透明 PNG）并追加为新版本')
    open.value = false
  } catch (error) {
    ElMessage.error('本地抠图失败：' + error.message)
  } finally {
    busy.value = false
    busyText.value = ''
  }
}

async function onRunAiCutout() {
  if (!props.result || busy.value) return
  busy.value = true
  busyText.value = '正在调用 AI 模型智能抠图…'
  try {
    const origDataUrl = await resultToDataUrl(props.result)
    const item = await runAiImageEditJob({
      prompt: '请精确抠出图1中的前景主体（人物/建筑/核心物体），彻底移除全部背景，保留清晰自然的轮廓与发丝边缘，输出纯透明背景 PNG，不改变主体外观和光线。',
      references: [origDataUrl],
      size: imageSize(props.ratio || 'auto', '2k'),
      background: 'transparent',
      outputFormat: 'png',
      tagName: 'AI智能抠图',
    })
    if (item) {
      emit('applied', { nodeId: props.nodeId, item })
      ElMessage.success('AI 智能抠图已完成并追加为新版本')
      open.value = false
    }
  } catch (error) {
    ElMessage.error(error.message || 'AI 抠图失败')
  } finally {
    busy.value = false
    busyText.value = ''
  }
}

async function onRunOutpaint() {
  if (!props.result || busy.value) return
  busy.value = true
  busyText.value = '正在执行 AI 智能扩图…'
  try {
    const paddedDataUrl = await buildOutpaintFrameDataUrl()
    const extra = outpaintPrompt.value.trim()
    const prompt = `图1四周的浅灰留白是需要向外延展的画面区域。请严格保持中间原始画面的构图、主体与细节不变，自然无缝向外扩充四周环境与景深，消除拼接边界。${extra ? `补充延展方向：${extra}` : ''}`
    const item = await runAiImageEditJob({
      prompt,
      references: [paddedDataUrl],
      size: imageSize(outpaintRatio.value, '2k'),
      tagName: `智能扩图 ${outpaintRatio.value}`,
    })
    if (item) {
      emit('applied', { nodeId: props.nodeId, item, nextRatio: outpaintRatio.value })
      ElMessage.success('智能扩图已完成并追加为新版本')
      open.value = false
    }
  } catch (error) {
    ElMessage.error(error.message || '智能扩图失败')
  } finally {
    busy.value = false
    busyText.value = ''
  }
}

async function onRunLocalUpscale() {
  if (!props.result || busy.value) return
  busy.value = true
  busyText.value = `正在本机 ${upscaleScale.value}× 锐化放大…`
  try {
    const origDataUrl = await resultToDataUrl(props.result)
    const res = await upscaleCanvasAsset(origDataUrl, upscaleScale.value)
    emit('applied', {
      nodeId: props.nodeId,
      item: { source: 'asset', ref: res.name, name: `高清 ${res.width}×${res.height}` },
    })
    ElMessage.success(`已完成 ${res.width}×${res.height} 高清放大并追加为新版本`)
    open.value = false
  } catch (error) {
    ElMessage.error('高清放大失败：' + error.message)
  } finally {
    busy.value = false
    busyText.value = ''
  }
}

async function onRunAiUpscale() {
  if (!props.result || busy.value) return
  busy.value = true
  busyText.value = '正在调用 AI 4K 画质重绘增强…'
  try {
    const origDataUrl = await resultToDataUrl(props.result)
    const item = await runAiImageEditJob({
      prompt: '请忠实还原图1的全部构图、主体、人物五官、建筑结构与色调，在此基础上大幅提升画面清晰度、材质纹理细节与光影通透感，去除模糊噪点，不要改变构图或新增多余元素。',
      references: [origDataUrl],
      size: imageSize(props.ratio || 'auto', '4k'),
      tagName: 'AI 4K 增强',
    })
    if (item) {
      emit('applied', { nodeId: props.nodeId, item })
      ElMessage.success('AI 4K 超清增强已完成并追加为新版本')
      open.value = false
    }
  } catch (error) {
    ElMessage.error(error.message || 'AI 增强失败')
  } finally {
    busy.value = false
    busyText.value = ''
  }
}

const outpaintBoxRatio = computed(() => {
  const [w, h] = String(outpaintRatio.value).split(':').map(Number)
  return w && h ? `${w} / ${h}` : '16 / 9'
})
</script>

<template>
  <AppDialog v-model="open" title="画布图像精修工具箱" :width="840">
    <div v-if="result" class="cag-edit-studio">
      <div class="cag-edit-tabs" role="tablist">
        <button type="button" :class="{ 'is-active': tab === 'inpaint' }" @click="tab = 'inpaint'">
          <IconBrush :size="15" />涂抹局部重绘
        </button>
        <button type="button" :class="{ 'is-active': tab === 'cutout' }" @click="tab = 'cutout'">
          <IconScissors :size="15" />智能抠图
        </button>
        <button type="button" :class="{ 'is-active': tab === 'outpaint' }" @click="tab = 'outpaint'">
          <IconArrowsMaximize :size="15" />智能扩图
        </button>
        <button type="button" :class="{ 'is-active': tab === 'upscale' }" @click="tab = 'upscale'">
          <IconZoomCheck :size="15" />高清放大
        </button>
      </div>

      <!-- Tab 1: 涂抹局部重绘 -->
      <div v-if="tab === 'inpaint'" class="cag-edit-body">
        <div class="cag-edit-stage">
          <div class="cag-paint-wrap">
            <img ref="imgEl" :src="sourceUrl" alt="待编辑图片" draggable="false" @load="syncCanvasSize" />
            <canvas
              ref="maskCanvas"
              class="cag-paint-canvas"
              @pointerdown="onBrushDown"
              @pointermove="onBrushMove"
              @pointerup="onBrushUp"
              @pointercancel="onBrushUp"
            />
          </div>
        </div>
        <div class="cag-edit-controls">
          <div class="cag-edit-ctrl-row">
            <label class="cag-edit-label">画笔粗细 {{ brushSize }}px</label>
            <input v-model.number="brushSize" type="range" min="12" max="72" class="cag-edit-range" />
            <button type="button" class="cag-mini-btn" :disabled="!strokes.length || busy" @click="undoStroke"><IconArrowBackUp :size="13" />撤销</button>
            <button type="button" class="cag-mini-btn" :disabled="!strokes.length || busy" @click="clearStrokes"><IconTrash :size="13" />清空</button>
          </div>
          <div class="cag-edit-presets">
            <button type="button" class="cag-suggest-chip" @click="inpaintPrompt = '无痕消除涂抹区域的物体，用背景自然补全'">无痕消除物体</button>
            <button type="button" class="cag-suggest-chip" @click="inpaintPrompt = '修复涂抹区域的畸变与穿帮细节，保持自然清晰'">修复局部畸变</button>
            <button type="button" class="cag-suggest-chip" @click="inpaintPrompt = '提亮涂抹区域的光影与色彩通透度'">局部提亮光影</button>
          </div>
          <div class="cag-memory-box">
            <textarea
              v-model="inpaintPrompt"
              data-bare
              class="cag-memory-textarea"
              style="min-height: 58px;"
              placeholder="描述要把红色涂抹区域改成什么（留空则默认无痕消除该区域物体）…"
            />
          </div>
          <div class="cag-edit-foot">
            <span class="cag-context-meta-note">已涂抹 {{ strokes.length }} 笔 · 原图自动保留在历史版本中</span>
            <button type="button" class="cag-btn is-primary" style="flex: 0 0 auto;" :disabled="busy" @click="onRunInpaint">
              <IconLoader2 v-if="busy" :size="14" class="cag-spin" />
              <IconSparkles v-else :size="14" />
              {{ busy ? busyText : '开始局部重绘' }}
            </button>
          </div>
        </div>
      </div>

      <!-- Tab 2: 智能抠图 -->
      <div v-else-if="tab === 'cutout'" class="cag-edit-body">
        <div class="cag-edit-stage is-checker">
          <img class="cag-edit-preview-img" :src="sourceUrl" alt="待抠图图片" />
        </div>
        <div class="cag-edit-controls">
          <div class="cag-edit-card-opt">
            <div>
              <strong>方式一：本机极速纯色抠图（0 费用，即时出透明 PNG）</strong>
              <p>适合白底/绿幕/纯色背景的产品图、图标与角色立绘。</p>
            </div>
            <div class="cag-edit-ctrl-row">
              <label class="cag-edit-label">色差容差 {{ chromaTolerance }}</label>
              <input v-model.number="chromaTolerance" type="range" min="10" max="75" class="cag-edit-range" />
              <button type="button" class="cag-btn" :disabled="busy" @click="onRunLocalChromaCutout">
                <IconLoader2 v-if="busy" :size="14" class="cag-spin" />
                <IconScissors v-else :size="14" />
                本地秒抠透明
              </button>
            </div>
          </div>

          <div class="cag-edit-card-opt">
            <div>
              <strong>方式二：AI 智能主体抠图（复杂背景 / 发丝细节）</strong>
              <p>调用当前图片模型的透明背景编辑模式，保留复杂实景前景主体。</p>
            </div>
            <button type="button" class="cag-btn is-primary" style="flex: 0 0 auto;" :disabled="busy" @click="onRunAiCutout">
              <IconLoader2 v-if="busy" :size="14" class="cag-spin" />
              <IconSparkles v-else :size="14" />
              {{ busy ? busyText : 'AI 智能抠图' }}
            </button>
          </div>
        </div>
      </div>

      <!-- Tab 3: 智能扩图 -->
      <div v-else-if="tab === 'outpaint'" class="cag-edit-body">
        <div class="cag-edit-stage">
          <div class="cag-outpaint-frame" :style="{ aspectRatio: outpaintBoxRatio }">
            <img
              :src="sourceUrl"
              alt="扩图预览"
              :style="{ maxWidth: `${Math.round(outpaintScale * 100)}%`, maxHeight: `${Math.round(outpaintScale * 100)}%` }"
            />
          </div>
        </div>
        <div class="cag-edit-controls">
          <div class="cag-edit-ctrl-row">
            <label class="cag-edit-label">目标画幅</label>
            <div class="cag-edit-presets">
              <button
                v-for="r in ['16:9', '9:16', '3:4', '4:3', '1:1', '21:9']"
                :key="r"
                type="button"
                class="cag-mini-btn"
                :class="{ 'is-accent': outpaintRatio === r }"
                @click="outpaintRatio = r"
              >
                {{ r }}
              </button>
            </div>
            <label class="cag-edit-label" style="margin-left: auto;">原图占比 {{ Math.round(outpaintScale * 100) }}%</label>
            <input v-model.number="outpaintScale" type="range" min="0.55" max="0.88" step="0.02" class="cag-edit-range" style="max-width: 120px;" />
          </div>
          <div class="cag-memory-box">
            <textarea
              v-model="outpaintPrompt"
              data-bare
              class="cag-memory-textarea"
              style="min-height: 50px;"
              placeholder="可选：描述外扩区域想补充什么景物（留空则按原图氛围自动自然延展）…"
            />
          </div>
          <div class="cag-edit-foot">
            <span class="cag-context-meta-note">将按 {{ outpaintRatio }} 扩展四周画面并追加为新版本</span>
            <button type="button" class="cag-btn is-primary" style="flex: 0 0 auto;" :disabled="busy" @click="onRunOutpaint">
              <IconLoader2 v-if="busy" :size="14" class="cag-spin" />
              <IconArrowsMaximize v-else :size="14" />
              {{ busy ? busyText : '开始智能扩图' }}
            </button>
          </div>
        </div>
      </div>

      <!-- Tab 4: 高清放大 -->
      <div v-else class="cag-edit-body">
        <div class="cag-edit-stage">
          <img class="cag-edit-preview-img" :src="sourceUrl" alt="待放大图片" />
        </div>
        <div class="cag-edit-controls">
          <div class="cag-edit-card-opt">
            <div>
              <strong>本机无损锐化放大（0 费用，< 1 秒完成）</strong>
              <p>使用本机 sharp Lanczos3 采样与微锐化放大至最高 4096px，100% 忠实原图不走样。</p>
            </div>
            <div class="cag-edit-ctrl-row">
              <button type="button" class="cag-mini-btn" :class="{ 'is-accent': upscaleScale === 2 }" @click="upscaleScale = 2">2× 放大</button>
              <button type="button" class="cag-mini-btn" :class="{ 'is-accent': upscaleScale === 3 }" @click="upscaleScale = 3">3× 放大</button>
              <button type="button" class="cag-btn" style="margin-left: auto;" :disabled="busy" @click="onRunLocalUpscale">
                <IconLoader2 v-if="busy" :size="14" class="cag-spin" />
                <IconZoomCheck v-else :size="14" />
                立即本地放大
              </button>
            </div>
          </div>

          <div class="cag-edit-card-opt">
            <div>
              <strong>AI 4K 超清画质增强（补全材质与微细节）</strong>
              <p>适合低清草图或轻微模糊的画面，调用图片模型按 4K 规格重绘提升细节质感。</p>
            </div>
            <button type="button" class="cag-btn is-primary" style="flex: 0 0 auto;" :disabled="busy" @click="onRunAiUpscale">
              <IconLoader2 v-if="busy" :size="14" class="cag-spin" />
              <IconSparkles v-else :size="14" />
              {{ busy ? busyText : 'AI 4K 增强' }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </AppDialog>
</template>
