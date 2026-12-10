<script setup>
// 反推提示词：选一张图片（拖进来、粘贴或点选），交给支持识图的对话模型，反推出能复刻它（或只复刻风格）的图片生成提示词。
// 用“设置 → 模型配置”里的接口地址和 Key；模型默认也用那边的，可以在页面上单独填一个识图模型。
// 图片先在浏览器里缩到最长边 1568 像素、转成 JPEG 再发，省流量也省 token；最近 30 条结果连同小缩略图存在本机浏览器里。
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { useRouter } from 'vue-router'
import { ElImageViewer, ElMessage, ElMessageBox, ElTooltip } from 'element-plus'
import { IconPhotoScan, IconPhotoPlus, IconX, IconCopy, IconSparkles, IconPlayerStop, IconInfoCircle, IconTrash, IconRefresh, IconSettings, IconMaximize } from '@tabler/icons-vue'
import AppDialog from '../components/AppDialog.vue'
import StudioSegmented from '../components/studio/StudioSegmented.vue'
import { readAiConfig, aiConfigured } from '../state/ai-config.js'
import { modelConfigRevision } from '../state/model-config.js'
import { openSettings } from '../state/ui.js'
import { formatTime } from '../state/studio-config.js'
import { pendingImageDrop, consumePendingImageDrop } from '../state/pending-image-drop.js'

const FORM_KEY = 'workbench-image-reverse', HISTORY_KEY = 'workbench-image-reverse-history', IMAGE_FORM_KEY = 'workbench-image-studio'
const MAX_HISTORY = 30, MAX_INPUT_BYTES = 30 * 1024 * 1024, MAX_EDGE = 1568, PREVIEW_EDGE = 1024, THUMB_EDGE = 160, MAX_EXTRA = 500

const formatOptions = [{ value: 'natural', label: '通用' }, { value: 'midjourney', label: 'Midjourney' }, { value: 'tags', label: '标签' }]
const focusOptions = [{ value: 'full', label: '完整复刻' }, { value: 'style', label: '只要风格' }]
const detailOptions = [{ value: 'concise', label: '简洁' }, { value: 'standard', label: '标准' }, { value: 'detailed', label: '详细' }]
const languageOptions = [{ value: 'zh', label: '中文' }, { value: 'en', label: 'English' }]
// 各处说明都收在标题旁的小图标里，鼠标放上去才显示
const formatTip = '通用：自然语言一段话，适合 gpt-image、即梦、豆包、Flux 等能看懂长句的模型。\nMidjourney：英文短语，末尾自动带上和原图接近的 --ar 比例。\n标签：英文逗号标签，Stable Diffusion 一类模型常用。'
const focusTip = '完整复刻：主体、场景和风格都写，尽量画出和原图接近的画面。\n只要风格：只提取画风、色调、光线、质感和构图手法，不写具体内容，方便套到别的主体上。'
const languageTip = '只对“通用”格式生效；Midjourney 和标签格式固定用英文。'
const modelTip = '接口地址和 Key 用“设置 → 模型配置”里的，模型默认也用那边的。那边的模型不支持识图时，在这里另填一个（如 gpt-4o、gpt-4.1、qwen-vl、glm-4v）。'
const configTip = '还没有配置对话模型。反推用“设置 → 模型配置”里的接口地址和 Key，模型要支持识图，点这里去填写。'
const historyTip = `最多保留最近 ${MAX_HISTORY} 条，只存在这台设备的浏览器里；可点击记录弹窗预览图片与提示词。`
const label = (options, value) => options.find(o => o.value === value)?.label || value

const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback } catch { return fallback } }
const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); return true } catch { return false } }
const saved = read(FORM_KEY, {})
const pick = (value, options, fallback) => options.some(o => o.value === value) ? value : fallback
const form = reactive({
  format: pick(saved.format, formatOptions, 'natural'),
  focus: pick(saved.focus, focusOptions, 'full'),
  detail: pick(saved.detail, detailOptions, 'standard'),
  language: pick(saved.language, languageOptions, 'zh'),
  extra: typeof saved.extra === 'string' ? saved.extra : '',
  model: typeof saved.model === 'string' ? saved.model : '',
})
watch(form, value => write(FORM_KEY, value), { deep: true })

const router = useRouter()
const chat = ref(readAiConfig())
const configured = computed(() => aiConfigured(chat.value))
const submitTip = computed(() => !image.value ? '先在上面放一张图片：点选、拖进来，或者 Ctrl / ⌘ + V 粘贴'
  : !configured.value ? '还没有配置对话模型，先点“识图模型”右边的“配置接口”'
  : `用 ${form.model.trim() || chat.value.model} 看图反推，一般要 10 到 40 秒`)
const modelName = computed(() => form.model.trim() || chat.value.model)

// ───── 图片 ─────
const image = ref(null) // { name, dataUrl, thumb, width, height }
const dragging = ref(false)
const fileInput = ref(null)

const loadImage = src => new Promise((resolve, reject) => {
  const img = new Image()
  img.onload = () => resolve(img)
  img.onerror = () => reject(Error('这张图片打不开，换一张试试'))
  img.src = src
})
// 画到画布上转成 JPEG；透明部分铺白底（JPEG 没有透明，直接转会变黑）
function render(img, edge, quality) {
  const scale = Math.min(1, edge / Math.max(img.naturalWidth, img.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
  const context = canvas.getContext('2d')
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(img, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', quality)
}
async function useFile(file) {
  if (!file) return
  if (!file.type.startsWith('image/')) { ElMessage.warning(`${file.name || '这个文件'}不是图片`); return }
  if (file.size > MAX_INPUT_BYTES) { ElMessage.warning('图片超过 30MB，换一张小一点的'); return }
  const url = URL.createObjectURL(file)
  try {
    const img = await loadImage(url)
    image.value = { name: file.name || '粘贴的图片', dataUrl: render(img, MAX_EDGE, 0.9), preview: render(img, PREVIEW_EDGE, 0.82), thumb: render(img, THUMB_EDGE, 0.75), width: img.naturalWidth, height: img.naturalHeight }
    result.value = ''
  } catch (e) { ElMessage.error(e.message) } finally { URL.revokeObjectURL(url) }
}
const pickFile = event => { useFile(event.target.files?.[0]); event.target.value = '' }
const drop = event => { dragging.value = false; useFile([...(event.dataTransfer?.files || [])].find(f => f.type.startsWith('image/')) || event.dataTransfer?.files?.[0]) }
// 页面上任意位置 Ctrl / ⌘ + V 粘贴图片；焦点在输入框里且粘贴的是文字时不拦
function onPaste(event) {
  const file = [...(event.clipboardData?.files || [])].find(f => f.type.startsWith('image/'))
  if (!file) return
  event.preventDefault()
  useFile(file)
}
function clearImage() { image.value = null; result.value = '' }

// ───── 反推 ─────
const running = ref(false)
const result = ref('')
const stage = ref(null)
const resultMeta = ref('')
let abort = null

async function run() {
  if (!image.value || running.value) return
  chat.value = readAiConfig()
  if (!configured.value) { ElMessage.warning('反推要用支持识图的对话模型，请先在“设置 → 模型配置”里填写接口地址、API Key 和模型名称'); openSettings('models', 'chat'); return }
  if (form.extra.length > MAX_EXTRA) { ElMessage.warning(`补充要求最多 ${MAX_EXTRA} 字`); return }
  running.value = true
  abort = new AbortController()
  const options = { format: form.format, focus: form.focus, detail: form.detail, language: form.language }
  try {
    const response = await fetch('/api/images/reverse-prompt', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: abort.signal,
      body: JSON.stringify({ config: { ...chat.value, model: modelName.value }, image: image.value.dataUrl, ...options, extra: form.extra.trim(), width: image.value.width, height: image.value.height }),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw Error(data.error || '反推失败')
    result.value = data.prompt
    resultMeta.value = metaOf(options)
    remember({ id: crypto.randomUUID(), created: Date.now(), prompt: data.prompt, thumb: image.value.thumb, preview: image.value.preview, name: image.value.name, ...(form.extra.trim() ? { extra: form.extra.trim() } : {}), ...options })
  } catch (e) { if (e.name !== 'AbortError') ElMessage.error(e.message) } finally { running.value = false; abort = null }
}
const stop = () => abort?.abort()
const metaOf = item => [label(formatOptions, item.format), label(focusOptions, item.focus), label(detailOptions, item.detail), item.format === 'natural' ? label(languageOptions, item.language) : ''].filter(Boolean).join(' · ')

async function copy(text) { try { await navigator.clipboard.writeText(text); ElMessage.success('已复制提示词') } catch { ElMessage.error('复制失败') } }
// 填进“图片生成”的提示词框再跳过去；那边打开时从本机读取上次的表单
function toImageStudio(text) {
  const formState = read(IMAGE_FORM_KEY, {})
  write(IMAGE_FORM_KEY, { ...(formState && typeof formState === 'object' ? formState : {}), prompt: text })
  router.push({ name: 'image-studio' })
}

// ───── 历史 ─────
const history = ref(Array.isArray(read(HISTORY_KEY, [])) ? read(HISTORY_KEY, []) : [])
const preview = ref(null)
const fullscreen = ref(false)
watch(preview, value => { if (!value) fullscreen.value = false })
const previewSrc = item => item?.preview || item?.thumb || ''
function persist() {
  // 浏览器存储满了先剥离最老记录的大图缓存保留缩略图，再不行才丢掉最老的几条
  let items = history.value
  if (write(HISTORY_KEY, items)) return
  items = items.map(item => ({ ...item }))
  for (let i = items.length - 1; i >= 0; i--) {
    if (!items[i].preview) continue
    delete items[i].preview
    if (write(HISTORY_KEY, items)) { history.value = items; return }
  }
  while (items.length && !write(HISTORY_KEY, items)) items = items.slice(0, -5)
  history.value = items
}
function remember(item) { history.value = [item, ...history.value].slice(0, MAX_HISTORY); persist() }
function openPreview(item) { preview.value = item }
function restore(item) {
  result.value = item.prompt
  resultMeta.value = metaOf(item)
  preview.value = null
  // 宽屏时右栏自己滚动，窄屏时是整页（主区域）滚动；两种情况都回到结果区
  stage.value?.scrollTo({ top: 0, behavior: 'smooth' })
  stage.value?.closest('main')?.scrollTo({ top: 0, behavior: 'smooth' })
}
function removeItem(item) {
  if (preview.value?.id === item.id) preview.value = null
  history.value = history.value.filter(i => i.id !== item.id)
  persist()
}
async function clearHistory() {
  try { await ElMessageBox.confirm('清空这台设备上的反推记录？', '清空记录', { confirmButtonText: '清空', cancelButtonText: '取消' }) } catch { return }
  preview.value = null; history.value = []; persist()
}

async function applyDroppedImage() {
  if (pendingImageDrop.value?.target !== 'reverse') return
  try {
    const files = await consumePendingImageDrop('reverse')
    if (files.length) {
      await useFile(files[0])
      ElMessage.success('已自动填入图片，点击即可反推提示词')
    }
  } catch (e) { ElMessage.error(e.message) }
}

const refreshConfig = () => { chat.value = readAiConfig() }
watch(modelConfigRevision, refreshConfig)
watch(pendingImageDrop, applyDroppedImage)
onMounted(() => { window.addEventListener('paste', onPaste); window.addEventListener('focus', refreshConfig); applyDroppedImage() })
onBeforeUnmount(() => { window.removeEventListener('paste', onPaste); window.removeEventListener('focus', refreshConfig); abort?.abort() })
</script>

<template>
  <section class="studio-page reverse-page" aria-label="反推提示词">
    <div class="studio-layout">
      <aside class="studio-panel" aria-label="反推设置">
        <section class="studio-group">
          <div class="studio-group-head"><h2>图片</h2><small v-if="image">{{ image.width }} × {{ image.height }}</small></div>
          <div class="studio-box reverse-drop" :class="{ 'is-dragging': dragging, 'has-image': image }"
            @dragover.prevent="dragging = true" @dragleave="dragging = false" @drop.prevent="drop">
            <template v-if="image">
              <img :src="image.dataUrl" :alt="image.name" />
              <button type="button" class="studio-ref-remove reverse-remove" :aria-label="`移除图片 ${image.name}`" @click="clearImage"><IconX :size="14" aria-hidden="true" /></button>
              <button type="button" class="reverse-replace" @click="fileInput.click()">换一张</button>
            </template>
            <button v-else type="button" class="reverse-pick" @click="fileInput.click()">
              <span class="studio-empty-icon"><IconPhotoPlus :size="28" aria-hidden="true" /></span>
              <strong>选择图片</strong>
              <span>也可以拖进来，或者直接 Ctrl / ⌘ + V 粘贴</span>
            </button>
            <input ref="fileInput" type="file" accept="image/*" hidden @change="pickFile" />
          </div>
        </section>

        <section class="studio-group">
          <div class="studio-group-head"><h2>输出格式
            <el-tooltip :content="formatTip" placement="top" popper-class="studio-tip" :show-after="80">
              <button type="button" class="studio-info" aria-label="输出格式说明"><IconInfoCircle :size="16" aria-hidden="true" /></button>
            </el-tooltip>
          </h2></div>
          <StudioSegmented v-model="form.format" :options="formatOptions" label="输出格式" />
        </section>
        <section class="studio-group">
          <div class="studio-group-head"><h2>反推重点
            <el-tooltip :content="focusTip" placement="top" popper-class="studio-tip" :show-after="80">
              <button type="button" class="studio-info" aria-label="反推重点说明"><IconInfoCircle :size="16" aria-hidden="true" /></button>
            </el-tooltip>
          </h2></div>
          <StudioSegmented v-model="form.focus" :options="focusOptions" label="反推重点" />
        </section>
        <section class="studio-group">
          <div class="studio-group-head"><h2>详细程度</h2></div>
          <StudioSegmented v-model="form.detail" :options="detailOptions" label="详细程度" />
        </section>
        <section class="studio-group">
          <div class="studio-group-head"><h2>语言
            <el-tooltip :content="languageTip" placement="top" popper-class="studio-tip" :show-after="80">
              <button type="button" class="studio-info" aria-label="语言说明"><IconInfoCircle :size="16" aria-hidden="true" /></button>
            </el-tooltip>
          </h2></div>
          <StudioSegmented v-model="form.language" :options="languageOptions" label="语言" :disabled="form.format !== 'natural'" />
        </section>

        <section class="studio-group">
          <div class="studio-group-head"><h2>补充要求</h2><small :class="{ 'is-over': form.extra.length > MAX_EXTRA }">可选 · {{ form.extra.length }} / {{ MAX_EXTRA }}</small></div>
          <div class="studio-box">
            <el-input v-model="form.extra" type="textarea" class="studio-textarea is-bare reverse-extra" :autosize="{ minRows: 2, maxRows: 6 }" aria-label="补充要求"
              placeholder="例如：人物换成一只橘猫；重点描述光线；不要写背景" />
          </div>
        </section>

        <section class="studio-group">
          <div class="studio-group-head">
            <h2>识图模型
            <el-tooltip :content="modelTip" placement="top" popper-class="studio-tip" :show-after="80">
              <button type="button" class="studio-info" aria-label="识图模型说明"><IconInfoCircle :size="16" aria-hidden="true" /></button>
            </el-tooltip>
          </h2>
            <!-- 还没配置对话接口时显示提醒色的胶囊，点一下去“设置 → 模型配置” -->
            <el-tooltip v-if="!configured" :content="configTip" placement="top" popper-class="studio-tip" :show-after="150">
              <button type="button" class="studio-pill is-small is-warn" aria-label="还没有配置对话模型，点这里去设置" @click="openSettings('models', 'chat')">
                <IconSettings :size="14" aria-hidden="true" /><span>配置接口</span>
              </button>
            </el-tooltip>
          </div>
          <div class="studio-list">
            <div class="studio-row"><span class="studio-row-label">模型</span>
              <el-input v-model="form.model" class="studio-row-input is-bare" :placeholder="chat.model ? `默认 ${chat.model}` : '默认用语言模型'" aria-label="识图模型" maxlength="100" /></div>
          </div>
        </section>

        <!-- 按钮禁用时收不到鼠标事件，提示挂在外面包一层的 span 上 -->
        <el-tooltip v-if="!running" :content="submitTip" placement="top" popper-class="studio-tip" :show-after="300">
          <span class="studio-submit-wrap">
            <el-button type="primary" class="studio-submit" :disabled="!image" @click="run">
              <IconPhotoScan :size="18" aria-hidden="true" />反推提示词
            </el-button>
          </span>
        </el-tooltip>
        <el-button v-else class="studio-submit" @click="stop">
          <span class="studio-spinner is-small" aria-hidden="true"></span><span class="reverse-running">正在看图…点这里取消</span>
        </el-button>
      </aside>

      <section ref="stage" class="studio-stage" aria-label="反推结果">
        <template v-if="result">
          <div class="studio-group-head"><h2>反推结果</h2><small>{{ resultMeta }}</small></div>
          <div class="studio-box">
            <el-input v-model="result" type="textarea" class="studio-textarea is-bare reverse-result" :autosize="{ minRows: 6, maxRows: 20 }" aria-label="反推结果" />
          </div>
          <div class="studio-actions reverse-actions">
            <el-button class="studio-tint is-solid" @click="toImageStudio(result)"><IconSparkles :size="16" aria-hidden="true" />去生成图片</el-button>
            <el-button class="studio-tint" @click="copy(result)"><IconCopy :size="16" aria-hidden="true" />复制</el-button>
            <el-button v-if="image" class="studio-tint" :disabled="running" @click="run"><IconRefresh :size="16" aria-hidden="true" />重新反推</el-button>
          </div>
        </template>
        <div v-else-if="running" class="studio-empty" aria-busy="true">
          <span class="studio-spinner" aria-hidden="true"></span>
          <strong>正在看图</strong>
          <span>识图模型一般要 10 到 40 秒。</span>
        </div>
        <div v-else-if="!history.length" class="studio-empty">
          <span class="studio-empty-icon"><IconPhotoScan :size="30" aria-hidden="true" /></span>
          <strong>看图反推提示词</strong>
          <span>在左边放一张图片，选好格式，就能得到一段能画出类似画面的提示词，可以直接拿去“图片生成”。</span>
        </div>

        <template v-if="history.length">
          <div class="studio-group-head reverse-history-head"><h2>最近反推
            <el-tooltip :content="historyTip" placement="top" popper-class="studio-tip" :show-after="80">
              <button type="button" class="studio-info" aria-label="最近反推说明"><IconInfoCircle :size="16" aria-hidden="true" /></button>
            </el-tooltip>
          </h2>
            <button type="button" class="studio-link" @click="clearHistory"><IconTrash :size="14" aria-hidden="true" />清空</button>
          </div>
          <div class="reverse-history">
            <article v-for="item in history" :key="item.id" class="reverse-item">
              <button type="button" class="reverse-item-main" :aria-label="`预览这次反推：${item.prompt.slice(0, 30)}`" @click="openPreview(item)">
                <img :src="item.thumb" :alt="item.name" loading="lazy" />
                <span class="reverse-item-text">
                  <span class="reverse-item-prompt">{{ item.prompt }}</span>
                  <small>{{ formatTime(item.created) }} · {{ metaOf(item) }}</small>
                </span>
              </button>
              <div class="reverse-item-tools">
                <button type="button" class="studio-icon" aria-label="复制提示词" title="复制" @click="copy(item.prompt)"><IconCopy :size="16" aria-hidden="true" /></button>
                <button type="button" class="studio-icon" aria-label="删除这条记录" title="删除" @click="removeItem(item)"><IconTrash :size="16" aria-hidden="true" /></button>
              </div>
            </article>
          </div>
        </template>
      </section>
    </div>

    <AppDialog :model-value="!!preview" :title="preview ? (preview.name || '反推详情') : ''" :description="preview ? `${formatTime(preview.created)} · ${metaOf(preview)}` : ''" :width="760" :close-on-press-escape="!fullscreen" class="studio-sheet" @update:model-value="preview = null">
      <template v-if="preview">
        <div v-if="previewSrc(preview)" class="studio-preview">
          <img :src="previewSrc(preview)" :alt="preview.name || '反推图片'" title="点击全屏查看" @click="fullscreen = true" />
          <span v-if="!preview.preview" class="studio-preview-note">旧记录仅保留 160px 缩略图</span>
          <el-tooltip content="全屏查看" placement="left" popper-class="studio-tip">
            <button type="button" class="studio-preview-full" aria-label="全屏查看图片" @click="fullscreen = true">
              <IconMaximize :size="16" aria-hidden="true" />
            </button>
          </el-tooltip>
        </div>
        <dl class="studio-detail">
          <dt>反推提示词</dt><dd>{{ preview.prompt }}</dd>
          <template v-if="preview.extra"><dt>补充要求</dt><dd>{{ preview.extra }}</dd></template>
        </dl>
      </template>
      <template #footer>
        <div v-if="preview" class="studio-actions">
          <el-button class="studio-tint is-solid" @click="toImageStudio(preview.prompt)"><IconSparkles :size="16" aria-hidden="true" />去生成图片</el-button>
          <el-button class="studio-tint" @click="restore(preview)"><IconRefresh :size="16" aria-hidden="true" />填入结果区</el-button>
          <el-button class="studio-tint" @click="copy(preview.prompt)"><IconCopy :size="16" aria-hidden="true" />复制提示词</el-button>
          <el-tooltip content="删除" placement="top" popper-class="studio-tip">
            <el-button class="studio-tint is-danger is-icon studio-actions-end" aria-label="删除这条记录" @click="removeItem(preview)"><IconTrash :size="16" aria-hidden="true" /></el-button>
          </el-tooltip>
        </div>
      </template>
    </AppDialog>

    <ElImageViewer
      v-if="fullscreen && preview && previewSrc(preview)"
      :url-list="[previewSrc(preview)]"
      :scale="preview.preview ? 1 : 3"
      :z-index="4000"
      hide-on-click-modal
      teleported
      @close="fullscreen = false"
    />
  </section>
</template>
