<script setup>
// 桌宠工坊：像聊天一样说一句“想要一只什么样的桌宠”（可以附一张自家宠物的照片），
// 后端自动生成待机、走路、睡觉、开心、跟音乐摇摆、被拎起来 6 个动作（待机、走路、睡觉带动画帧），满意就一键换上。
// 生成在后台跑（几分钟），这里每 2 秒刷新一次进度；离开页面再回来会接上。
import { ref, computed, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { ElMessage, ElMessageBox, ElTooltip } from 'element-plus'
import { IconSettings, IconPhotoPlus, IconX, IconTrash, IconPlayerStop, IconRefresh, IconArrowUp, IconCheck, IconPaw, IconPencil, IconInfoCircle, IconAlertTriangle } from '@tabler/icons-vue'
import StudioConfig from '../components/studio/StudioConfig.vue'
import { imageModelCaps } from '../utils/image-models.js'
import { bumpPetAssets } from '../state/pet.js'
import { spriteFrameStyle } from '../utils/sprite-preview.js'
import { isImeEnter } from '../utils/ime.js'
import { openSettings } from '../state/ui.js'
import { readStudioConfig, studioConfigured, fileToDataUrl, MAX_REFERENCE_BYTES, REFERENCE_TYPES, formatTime } from '../state/studio-config.js'

const MAX_DESCRIPTION = 2000
const isDesktop = Boolean(window.__WORKBENCH_DESKTOP__)
const MOTIONS = [['idle', '待机'], ['walk', '走路'], ['sleep', '睡觉'], ['happy', '开心'], ['dance', '跟音乐摇摆'], ['drag', '被拎起来']]
const EXAMPLES = ['一只写实风格的英短蓝猫', '圆滚滚的柴犬，二次元手绘风', '戴围巾的小企鹅，3D 黏土风', '照着我上传的照片，做成写实桌宠']

const config = ref(readStudioConfig('image'))
const configured = computed(() => studioConfigured(config.value))
const caps = computed(() => imageModelCaps(config.value.model))
const configOpen = ref(false)
const jobs = ref([])
const loading = ref(true)
const text = ref('')
const photo = ref(null) // { name, dataUrl }
const parent = ref(null) // 在这一只基础上修改
const sending = ref(false)
const busy = ref('') // 正在操作的 jobId:动作
const fileInput = ref(null)
const thread = ref(null)
const dragging = ref(false)
let timer = 0

const running = computed(() => jobs.value.some(job => job.status === 'running'))
// 各处说明都收在小图标或按钮的悬停提示里
const introNote = '说一句想要什么样的桌宠，或者传一张自家宠物的照片，6 个动作自动做好，满意就换上。'
const configProblem = computed(() => !configured.value || !caps.value.transparent)
const configTip = computed(() => !configured.value ? '先配置图片接口（和“图片生成”共用）：OpenAI 协议的地址、API Key，模型要支持透明背景，比如 gpt-image-2.6。'
  : !caps.value.transparent ? `${caps.value.label}不支持透明背景，做不了桌宠，请换用 gpt-image-2.5 / 2.6 系列或 gpt-image-1。`
  : `图片接口 · ${caps.value.label}`)
const sendTip = computed(() => !configured.value ? '先配置图片接口，点右上角的“配置接口”'
  : running.value ? '上一只还在生成，稍等' : 'Enter 发送，Shift + Enter 换行')
const canSend = computed(() => configured.value && !running.value && !sending.value && text.value.length <= MAX_DESCRIPTION && (text.value.trim() || (photo.value && !parent.value)))

async function api(url, options) {
  const response = await fetch(url, options)
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Error(data.error || '操作失败')
  return data
}
const post = (url, body) => api(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

function upsert(job) {
  const index = jobs.value.findIndex(item => item.id === job.id)
  if (index < 0) jobs.value.push(job)
  else jobs.value.splice(index, 1, job)
}

async function load({ scroll = false } = {}) {
  try {
    jobs.value = (await api('/api/pet-studio/jobs')).items
  } catch (error) { ElMessage.error(error.message) }
  loading.value = false
  if (scroll) scrollToEnd()
  schedule()
}

// 有任务在跑才轮询
function schedule() {
  clearTimeout(timer)
  if (running.value) timer = setTimeout(async () => {
    const ids = jobs.value.filter(job => job.status === 'running').map(job => job.id)
    for (const id of ids) {
      try { upsert(await api(`/api/pet-studio/jobs/${id}`)) } catch {}
    }
    schedule()
  }, 2000)
}

function scrollToEnd() {
  nextTick(() => { const el = thread.value; if (el) el.scrollTop = el.scrollHeight })
}

async function pickPhoto(file) {
  if (!file) return
  if (!REFERENCE_TYPES.includes(file.type)) { ElMessage.warning('照片只支持 PNG、JPG、WebP'); return }
  if (file.size > MAX_REFERENCE_BYTES) { ElMessage.warning('照片不能超过 20MB'); return }
  try { photo.value = { name: file.name, dataUrl: await fileToDataUrl(file) }; parent.value = null } catch (error) { ElMessage.error(error.message) }
}
const onFile = event => { pickPhoto(event.target.files?.[0]); event.target.value = '' }
function onDrop(event) {
  dragging.value = false
  pickPhoto([...(event.dataTransfer?.files || [])].find(file => file.type.startsWith('image/')))
}
function onPaste(event) {
  const file = [...(event.clipboardData?.files || [])].find(item => item.type.startsWith('image/'))
  if (file) { event.preventDefault(); pickPhoto(file) }
}

async function send() {
  if (!configured.value) { configOpen.value = true; return }
  if (!canSend.value) return
  sending.value = true
  try {
    const job = await post('/api/pet-studio/jobs', { config: config.value, description: text.value.trim(), photo: photo.value?.dataUrl, parentId: parent.value?.id })
    upsert(job)
    text.value = ''; photo.value = null; parent.value = null
    scrollToEnd()
    schedule()
  } catch (error) { ElMessage.error(error.message) }
  sending.value = false
}

function onKeydown(event) {
  // 中文输入法按回车是上屏，不是发送
  if (isImeEnter(event)) return
  if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send() }
}

async function redo(job, slot) {
  if (!configured.value) { configOpen.value = true; return }
  busy.value = `${job.id}:${slot}`
  try { upsert(await post(`/api/pet-studio/jobs/${job.id}/redo`, { config: config.value, slot })); schedule() } catch (error) { ElMessage.error(error.message) }
  busy.value = ''
}

async function apply(job) {
  busy.value = `${job.id}:apply`
  try {
    const { job: updated } = await post(`/api/pet-studio/jobs/${job.id}/apply`, {})
    for (const item of jobs.value) if (item.id !== job.id) item.applied = null
    upsert(updated)
    bumpPetAssets()
    ElMessage.success('已经换上了，桌宠马上会变成这一只')
  } catch (error) { ElMessage.error(error.message) }
  busy.value = ''
}

async function remove(job) {
  if (job.status === 'running') {
    try { await api(`/api/pet-studio/jobs/${job.id}`, { method: 'DELETE' }); ElMessage.info('正在停止，已经生成好的动作会保留') } catch (error) { ElMessage.error(error.message) }
    return
  }
  try { await ElMessageBox.confirm('删除这条记录和它生成的图片？已经换上的桌宠不受影响。', '删除记录', { confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning' }) } catch { return }
  try { await api(`/api/pet-studio/jobs/${job.id}`, { method: 'DELETE' }); jobs.value = jobs.value.filter(item => item.id !== job.id) } catch (error) { ElMessage.error(error.message) }
}

function modify(job) {
  parent.value = { id: job.id, base: job.base, label: job.description || '照片里的那一只' }
  photo.value = null
  nextTick(() => document.getElementById('pet-studio-input')?.focus())
}

const stepIcon = step => ({ done: '✓', failed: '!', running: '', pending: '' })[step.status]
const progress = job => {
  const steps = job.steps.filter(step => step.key !== 'compose')
  return `${steps.filter(step => step.status === 'done').length} / ${steps.length}`
}
const statusText = job => ({ running: '正在生成', done: '做好了', partial: '大部分做好了', failed: '没有生成成功', cancelled: '已停止' })[job.status] || ''
// 序列帧预览：按单帧比例完整放进方格、底边对齐，用 steps 动画逐帧切换
const spriteStyle = item => ({ ...spriteFrameStyle(item), '--frames': item.frames, animationDuration: `${item.frames / item.fps}s` })

onMounted(() => load({ scroll: true }))
onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <section class="studio-page pet-studio" aria-label="桌宠工坊" @dragover.prevent="dragging = true" @dragleave.self="dragging = false" @drop.prevent="onDrop">
    <header class="pet-studio-head">
      <h1>桌宠工坊
        <el-tooltip :content="introNote" placement="bottom-start" popper-class="studio-tip" :show-after="80">
          <button type="button" class="studio-info" aria-label="桌宠工坊说明"><IconInfoCircle :size="17" aria-hidden="true" /></button>
        </el-tooltip>
      </h1>
      <div class="pet-studio-tools">
        <button v-if="isDesktop" type="button" class="studio-link" @click="openSettings('pet')">桌宠设置</button>
        <!-- 没配置接口、或模型做不了透明背景时，胶囊变成提醒色，悬停看原因 -->
        <el-tooltip :content="configTip" placement="bottom-end" popper-class="studio-tip" :show-after="150">
          <button type="button" class="studio-pill" :class="{ 'is-warn': configProblem }" :aria-label="configTip" @click="configOpen = true">
            <IconAlertTriangle v-if="configProblem" :size="15" aria-hidden="true" /><IconSettings v-else :size="15" aria-hidden="true" /><span>{{ configured ? config.model : '配置接口' }}</span>
          </button>
        </el-tooltip>
      </div>
    </header>

    <div ref="thread" class="pet-thread" aria-live="polite">
      <div v-if="loading" class="pet-empty"><span class="studio-spinner" aria-hidden="true"></span></div>
      <div v-else-if="!jobs.length" class="pet-empty">
        <IconPaw :size="40" aria-hidden="true" />
        <p>想要一只什么样的桌宠？
          <el-tooltip content="一只大约要 3～6 分钟，会调用 8～10 次图片接口。" placement="top" popper-class="studio-tip" :show-after="80">
            <button type="button" class="studio-info" aria-label="生成耗时说明"><IconInfoCircle :size="16" aria-hidden="true" /></button>
          </el-tooltip>
        </p>
        <div class="pet-examples">
          <button v-for="example in EXAMPLES" :key="example" type="button" @click="text = example">{{ example }}</button>
        </div>
      </div>

      <template v-for="job in jobs" :key="job.id">
        <div class="pet-msg is-user">
          <div class="pet-bubble">
            <img v-if="job.photo" :src="job.photo" alt="上传的照片" class="pet-bubble-photo">
            <p v-if="job.parentId" class="pet-bubble-note">在上一只的基础上修改</p>
            <p v-if="job.description">{{ job.description }}</p>
            <p v-else class="pet-bubble-note">照着这张照片做</p>
          </div>
          <time>{{ formatTime(job.created) }}</time>
        </div>

        <div class="pet-msg is-bot">
          <div class="pet-card">
            <div class="pet-card-head">
              <img v-if="job.base" :src="job.base" alt="" class="pet-card-avatar">
              <span v-else class="pet-card-avatar is-empty"><IconPaw :size="20" aria-hidden="true" /></span>
              <div class="pet-card-title">
                <strong>{{ statusText(job) }}<span v-if="job.applied" class="pet-tag">当前桌宠</span></strong>
                <small>{{ job.status === 'running' ? `进度 ${progress(job)}` : job.error || job.model }}</small>
              </div>
              <el-tooltip :content="job.status === 'running' ? '停止生成' : '删除这条记录'" placement="top" popper-class="studio-tip" :show-after="150">
                <button type="button" class="studio-icon" :aria-label="job.status === 'running' ? '停止生成' : '删除这条记录'" @click="remove(job)">
                  <IconPlayerStop v-if="job.status === 'running'" :size="16" aria-hidden="true" /><IconTrash v-else :size="16" aria-hidden="true" />
                </button>
              </el-tooltip>
            </div>

            <ol v-if="job.status === 'running' || job.steps.some(step => step.warn || step.status === 'failed')" class="pet-steps">
              <el-tooltip v-for="step in job.steps" :key="step.key" :content="step.error || step.warn || ''" :disabled="!step.error && !step.warn" placement="top-start" popper-class="studio-tip" :show-after="150">
                <li :class="`is-${step.status}`">
                  <span class="pet-step-dot"><span v-if="step.status === 'running'" class="studio-spinner is-small" aria-hidden="true"></span>{{ stepIcon(step) }}</span>
                  {{ step.label }}<em v-if="step.warn || step.error">{{ step.error || step.warn }}</em>
                </li>
              </el-tooltip>
            </ol>

            <div v-if="Object.keys(job.outputs).length || job.status === 'running'" class="pet-motions">
              <figure v-for="[slot, label] in MOTIONS" :key="slot" class="pet-motion">
                <div class="pet-motion-stage">
                  <div v-if="job.outputs[slot]" class="pet-sprite-fit"><div class="pet-sprite" :class="{ 'is-animated': job.outputs[slot].frames > 1 }" :style="spriteStyle(job.outputs[slot])" role="img" :aria-label="label"></div></div>
                  <!-- 还在生成时没出图的动作在排队或生成中（每个动作做好就会出现）；结束后还没有才是真的没生成出来 -->
                  <span v-else-if="job.status === 'running'" class="studio-spinner is-small" aria-hidden="true"></span>
                  <span v-else class="pet-motion-missing">没生成出来</span>
                  <!-- 禁用时按钮本身是隐藏的，所以提示只在可点时出现 -->
                  <el-tooltip v-if="job.base && job.status !== 'running'" content="重做这个动作" placement="top" popper-class="studio-tip" :show-after="150">
                    <button type="button" class="pet-motion-redo" :disabled="!!busy || running" :aria-label="`重做${label}`" @click="redo(job, slot)">
                      <IconRefresh :size="14" aria-hidden="true" />
                    </button>
                  </el-tooltip>
                </div>
                <figcaption>{{ label }}<small v-if="job.outputs[slot]?.frames > 1"> · {{ job.outputs[slot].frames }} 帧</small></figcaption>
              </figure>
            </div>

            <div v-if="job.status !== 'running' && job.base" class="pet-card-actions">
              <el-button type="primary" :disabled="!job.outputs.idle || !!busy" :loading="busy === `${job.id}:apply`" @click="apply(job)">
                <IconCheck :size="16" aria-hidden="true" />{{ job.applied ? '重新换上' : '设为我的桌宠' }}
              </el-button>
              <el-button :disabled="running" @click="modify(job)"><IconPencil :size="16" aria-hidden="true" />在这只基础上改</el-button>
            </div>
          </div>
        </div>
      </template>
    </div>

    <div class="pet-composer" :class="{ 'is-dragging': dragging }">
      <div v-if="photo || parent" class="pet-attach">
        <template v-if="photo">
          <img :src="photo.dataUrl" alt=""><span>照片：{{ photo.name }}</span>
          <button type="button" class="pet-attach-remove" aria-label="移除照片" @click="photo = null"><IconX :size="13" aria-hidden="true" /></button>
        </template>
        <template v-else>
          <img :src="parent.base" alt=""><span>在这只基础上修改：{{ parent.label }}</span>
          <button type="button" class="pet-attach-remove" aria-label="不在这只基础上修改" @click="parent = null"><IconX :size="13" aria-hidden="true" /></button>
        </template>
      </div>
      <div class="pet-composer-row">
        <el-tooltip :content="parent ? '在上一只基础上修改时不能再传照片' : '上传宠物照片（也可以拖进来或粘贴）'" placement="top" popper-class="studio-tip" :show-after="150">
          <span class="studio-tool-wrap">
            <button type="button" class="studio-icon" :disabled="!!parent" aria-label="上传宠物照片" @click="fileInput.click()"><IconPhotoPlus :size="18" aria-hidden="true" /></button>
          </span>
        </el-tooltip>
        <input ref="fileInput" type="file" accept="image/png,image/jpeg,image/webp" hidden @change="onFile">
        <textarea id="pet-studio-input" v-model="text" data-bare rows="1" :maxlength="MAX_DESCRIPTION"
          :placeholder="parent ? '想怎么改？比如：换成橘色、戴一顶小帽子' : photo ? '补充要求（可以不写），比如：二次元风格' : '想要什么样的桌宠？比如：一只写实风格的英短蓝猫'"
          aria-label="描述想要的桌宠" @keydown="onKeydown" @paste="onPaste"></textarea>
        <el-tooltip :content="sendTip" placement="top-end" popper-class="studio-tip" :show-after="150">
          <span class="studio-tool-wrap">
            <button type="button" class="studio-icon is-accent pet-send" :disabled="!canSend && configured" :aria-label="running ? '正在生成，稍等' : '开始生成'" @click="send">
              <span v-if="sending" class="studio-spinner is-small" aria-hidden="true"></span><IconArrowUp v-else :size="18" aria-hidden="true" />
            </button>
          </span>
        </el-tooltip>
      </div>
    </div>

    <StudioConfig v-model="configOpen" kind="image" @saved="config = $event" />
  </section>
</template>

<style scoped>
.pet-studio { display: flex; flex-direction: column; height: 100%; min-height: 0; max-width: 920px; margin: 0 auto; }
.pet-studio-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 12px; }
.pet-studio-head h1 { display: inline-flex; align-items: center; gap: 6px; margin: 0; font-size: 20px; font-weight: 600; }
.pet-studio-tools { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
.pet-studio-tools .studio-pill { max-width: 220px; flex-shrink: 0; }

.pet-thread { flex: 1; min-height: 240px; overflow-y: auto; padding: 4px 2px 16px; overscroll-behavior: contain; }
.pet-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; min-height: 100%; color: var(--color-muted); text-align: center; }
.pet-empty p { display: inline-flex; align-items: center; gap: 4px; margin: 0; font-size: 17px; font-weight: 500; color: var(--color-ink); }
.pet-examples { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; max-width: 560px; }
.pet-examples button { padding: 7px 14px; border: 0; border-radius: 999px; background: var(--color-surface); color: var(--color-ink); font-size: 13px; cursor: pointer; transition: background-color var(--duration) var(--ease); }
.pet-examples button:hover { background: var(--color-accent-soft); color: var(--color-accent); }

.pet-msg { display: flex; flex-direction: column; margin: 14px 0; }
.pet-msg.is-user { align-items: flex-end; }
.pet-msg time { margin-top: 4px; font-size: 11.5px; color: var(--color-muted); }
.pet-bubble { max-width: min(70%, 520px); padding: 10px 14px; border-radius: 18px 18px 4px 18px; background: var(--color-accent-soft); color: var(--color-ink); font-size: 14.5px; line-height: 1.55; }
.pet-bubble p { margin: 0; white-space: pre-wrap; word-break: break-word; }
.pet-bubble-note { font-size: 12.5px; color: var(--color-muted); }
.pet-bubble-photo { display: block; max-width: 220px; max-height: 220px; margin-bottom: 8px; border-radius: 12px; object-fit: cover; }

.pet-card { container-type: inline-size; box-sizing: border-box; width: 100%; padding: 14px; border-radius: 18px 18px 18px 4px; background: var(--color-surface); }
.pet-card-head { display: flex; align-items: center; gap: 12px; }
.pet-card-avatar { width: 44px; height: 44px; flex-shrink: 0; border-radius: 12px; background: var(--color-sunken); object-fit: contain; }
.pet-card-avatar.is-empty { display: grid; place-items: center; color: var(--color-muted); }
.pet-card-title { display: flex; flex: 1; flex-direction: column; min-width: 0; }
.pet-card-title strong { display: flex; align-items: center; gap: 8px; font-size: 15px; font-weight: 600; }
.pet-card-title small { overflow: hidden; font-size: 12.5px; color: var(--color-muted); text-overflow: ellipsis; white-space: nowrap; }
.pet-tag { padding: 1px 8px; border-radius: 999px; background: var(--color-accent-soft); color: var(--color-accent); font-size: 11.5px; font-weight: 500; }

.pet-steps { display: flex; flex-wrap: wrap; gap: 6px 14px; margin: 12px 0 0; padding: 0; list-style: none; font-size: 12.5px; color: var(--color-muted); }
.pet-steps li { display: inline-flex; align-items: center; gap: 5px; max-width: 100%; }
.pet-steps li.is-done { color: var(--color-ink); }
.pet-steps li.is-failed { color: var(--color-danger); }
.pet-steps em { overflow: hidden; margin-left: 2px; font-style: normal; opacity: .85; text-overflow: ellipsis; white-space: nowrap; max-width: 280px; }
.pet-step-dot { display: inline-grid; place-items: center; width: 16px; height: 16px; border-radius: 50%; background: var(--color-sunken); font-size: 10px; font-weight: 700; }
.is-done > .pet-step-dot { background: var(--color-accent-soft); color: var(--color-accent); }
.is-failed > .pet-step-dot { background: color-mix(in srgb, var(--color-danger) 15%, transparent); }
.is-running > .pet-step-dot { background: transparent; }

.pet-motions { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 10px; margin-top: 14px; }
@container (max-width: 600px) { .pet-motions { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
.pet-motion { margin: 0; }
.pet-motion-stage { position: relative; display: grid; place-items: center; aspect-ratio: 1; border-radius: 14px; background: var(--color-sunken); overflow: hidden; }
.pet-motion figcaption { margin-top: 6px; font-size: 12.5px; text-align: center; color: var(--color-ink); }
.pet-motion figcaption small { color: var(--color-muted); }
.pet-motion-missing { font-size: 12px; color: var(--color-muted); }
.pet-sprite-fit { position: absolute; inset: 8%; display: flex; align-items: flex-end; justify-content: center; }
.pet-sprite { flex-shrink: 0; background-position: 0 0; }
.pet-sprite.is-animated { animation: pet-sprite 1s steps(var(--frames), jump-none) infinite; }
@keyframes pet-sprite { from { background-position-x: 0%; } to { background-position-x: 100%; } }
@media (prefers-reduced-motion: reduce) { .pet-sprite.is-animated { animation: none; } }
.pet-motion-redo { position: absolute; top: 6px; right: 6px; display: grid; place-items: center; width: 26px; height: 26px; padding: 0; border: 0; border-radius: 50%; background: var(--color-surface); color: var(--color-muted); cursor: pointer; opacity: 0; transition: opacity var(--duration) var(--ease); }
.pet-motion-stage:hover .pet-motion-redo, .pet-motion-redo:focus-visible { opacity: 1; }
.pet-motion-redo:disabled { cursor: default; opacity: 0 !important; }
@media (hover: none) { .pet-motion-redo { opacity: .9; } }

.pet-card-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
.pet-card-actions .el-button { margin: 0; }
.pet-card-actions svg { margin-right: 4px; }

.pet-composer { flex-shrink: 0; padding: 8px; border-radius: 22px; background: var(--color-surface); transition: box-shadow var(--duration) var(--ease); }
.pet-composer:focus-within { box-shadow: 0 0 0 3px var(--color-focus-halo); }
.pet-composer.is-dragging { box-shadow: 0 0 0 2px var(--color-accent); }
.pet-attach { display: flex; align-items: center; gap: 8px; margin: 0 0 8px; padding: 6px 8px; border-radius: 14px; background: var(--color-sunken); font-size: 12.5px; color: var(--color-muted); }
.pet-attach img { width: 36px; height: 36px; border-radius: 8px; object-fit: cover; }
.pet-attach span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pet-attach-remove { display: grid; place-items: center; width: 22px; height: 22px; padding: 0; border: 0; border-radius: 50%; background: var(--ios-fill); color: var(--color-muted); cursor: pointer; }
.pet-composer-row { display: flex; align-items: flex-end; gap: 8px; }
.pet-composer textarea { flex: 1; min-height: 34px; max-height: 160px; padding: 7px 4px; border: 0 !important; outline: none; box-shadow: none !important; background: transparent !important; color: var(--color-ink); font: inherit; font-size: 15px; line-height: 1.35; resize: none; field-sizing: content; }
.pet-composer textarea::placeholder { color: var(--color-muted); opacity: .8; }
</style>
