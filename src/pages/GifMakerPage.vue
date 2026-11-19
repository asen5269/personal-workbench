<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElUpload } from 'element-plus'
import { IconArrowDown, IconArrowUp, IconDownload, IconGif, IconPhotoPlus, IconX } from '@tabler/icons-vue'
import '../css/file-tools.css'

const maxFrames = 20
const maxFile = 20 * 1024 ** 2
const maxTotal = 80 * 1024 ** 2
const upload = ref(null), frames = ref([])
const ratio = ref('original'), customRatio = ref(''), fit = ref('contain')
const width = ref(), height = ref()
const maxEdge = ref(720), colors = ref(128), delay = ref(200)
const busy = ref(false), error = ref(''), uploadError = ref(''), result = ref(null)
const showPreview = ref(!matchMedia('(prefers-reduced-motion: reduce)').matches)
const totalBytes = computed(() => frames.value.reduce((sum, frame) => sum + frame.file.size, 0))
const outputRatio = computed(() => ratio.value === 'custom' ? customRatio.value.trim() : ratio.value)
const exactSize = computed(() => Boolean(width.value && height.value))
const validRatio = computed(() => exactSize.value || outputRatio.value === 'original' || /^([1-9]\d?|100):([1-9]\d?|100)$/.test(outputRatio.value))
let controller

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`
  return bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

function addFrame({ raw: file, uid }) {
  upload.value?.clearFiles()
  if (!file || busy.value) return
  if (!/\.(png|jpe?g|webp|avif)$/i.test(file.name)) uploadError.value = '请选择 PNG、JPEG、WebP 或 AVIF 图片。'
  else if (!file.size || file.size > maxFile) uploadError.value = '单张图片须大于 0 且不超过 20 MB。'
  else if (frames.value.length >= maxFrames || totalBytes.value + file.size > maxTotal) uploadError.value = '一次最多添加 20 张图片，总大小不超过 80 MB。'
  else frames.value.push({ uid, file, url: URL.createObjectURL(file) })
}

function moveFrame(index, direction) {
  const [frame] = frames.value.splice(index, 1)
  frames.value.splice(index + direction, 0, frame)
}

function removeFrame(index) {
  const [frame] = frames.value.splice(index, 1)
  URL.revokeObjectURL(frame.url)
}

function clearResult() {
  if (result.value) URL.revokeObjectURL(result.value.url)
  result.value = null
}

watch([() => frames.value.map(frame => frame.uid), outputRatio, fit, width, height, maxEdge, colors, delay], clearResult)

async function generate() {
  if (!frames.value.length || !validRatio.value || busy.value) return
  clearResult()
  error.value = ''
  busy.value = true
  controller = new AbortController()
  try {
    const data = new FormData()
    for (const [key, value] of Object.entries({ ratio: outputRatio.value, fit: fit.value, maxEdge: maxEdge.value, colors: colors.value, delay: delay.value })) {
      data.append(key, value)
    }
    if (width.value) data.append('width', width.value)
    if (height.value) data.append('height', height.value)
    for (const { file } of frames.value) data.append('files', file)
    const response = await fetch('/api/file-tools/convert?mode=gif', { method: 'POST', body: data, signal: controller.signal })
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || '无法生成 GIF，请检查所选图片。')
    const blob = await response.blob()
    if (controller.signal.aborted) return
    result.value = {
      url: URL.createObjectURL(blob), size: blob.size,
      width: response.headers.get('X-Image-Width'), height: response.headers.get('X-Image-Height'),
      name: frames.value[0].file.name.replace(/\.[^.]+$/, '') + '-动图.gif',
    }
  } catch (cause) {
    if (!controller.signal.aborted) error.value = cause.message
  } finally {
    busy.value = false
  }
}

onBeforeUnmount(() => {
  controller?.abort()
  frames.value.forEach(frame => URL.revokeObjectURL(frame.url))
  clearResult()
})
</script>

<template>
  <section class="file-tools-page gif-maker">
    <div class="file-tools-heading">
      <div><h1>GIF 制作</h1><p>将多张图片按顺序合成 GIF，调整画面比例、帧间隔和输出体积。</p></div>
      <span class="gif-mark" aria-hidden="true"><IconGif :size="29" /></span>
    </div>
    <div class="file-tools-layout">
      <section class="file-tools-input" aria-labelledby="gif-frames">
        <div class="file-tools-section-title">
          <h2 id="gif-frames">图片帧</h2>
          <span class="gif-frame-count" aria-live="polite">{{ frames.length }} / {{ maxFrames }} 张</span>
        </div>
        <ElUpload ref="upload" class="gif-upload" drag multiple :auto-upload="false" :show-file-list="false"
          :disabled="busy" :on-change="addFrame" accept=".png,.jpg,.jpeg,.webp,.avif" aria-label="添加图片帧">
          <IconPhotoPlus :size="31" aria-hidden="true" />
          <strong>{{ frames.length ? '继续添加图片' : '点击或拖入图片' }}</strong>
          <span>PNG、JPEG、WebP、AVIF · 单张最大 20 MB</span>
        </ElUpload>
        <Transition name="file-tools-result">
          <el-alert v-if="uploadError" class="gif-upload-alert" :title="uploadError" type="warning" show-icon @close="uploadError = ''" />
        </Transition>
        <TransitionGroup name="gif-frame" tag="ol" class="file-tools-files" aria-label="GIF 播放顺序">
          <li v-for="(frame, index) in frames" :key="frame.uid">
            <span class="file-tools-thumbnail"><img :src="frame.url" alt="" loading="lazy" /></span>
            <div class="file-tools-filename">
              <strong>{{ frame.file.name }}</strong>
              <span>第 {{ index + 1 }} 帧 · {{ formatSize(frame.file.size) }}</span>
            </div>
            <div class="file-tools-file-actions">
              <el-button text :aria-label="`上移第 ${index + 1} 帧`" :disabled="busy || index === 0" @click="moveFrame(index, -1)"><IconArrowUp :size="17" aria-hidden="true" /></el-button>
              <el-button text :aria-label="`下移第 ${index + 1} 帧`" :disabled="busy || index === frames.length - 1" @click="moveFrame(index, 1)"><IconArrowDown :size="17" aria-hidden="true" /></el-button>
              <el-button text :aria-label="`移除第 ${index + 1} 帧`" :disabled="busy" @click="removeFrame(index)"><IconX :size="17" aria-hidden="true" /></el-button>
            </div>
          </li>
        </TransitionGroup>
        <p class="file-tools-note">按列表顺序播放。一次最多 {{ maxFrames }} 张，总大小不超过 80 MB。</p>
      </section>

      <section class="file-tools-options" aria-labelledby="gif-settings">
        <h2 id="gif-settings">输出设置</h2>
        <el-form label-position="top" :disabled="busy" @submit.prevent="generate">
          <div class="gif-settings-grid">
            <el-form-item label="画面比例">
              <el-select v-model="ratio" aria-label="画面比例" :disabled="exactSize">
                <el-option label="首张图片比例" value="original" />
                <el-option v-for="value in ['1:1', '4:3', '3:4', '16:9', '9:16']" :key="value" :label="value" :value="value" />
                <el-option label="自定义" value="custom" />
              </el-select>
            </el-form-item>
            <el-form-item label="画面适配">
              <el-select v-model="fit" aria-label="画面适配">
                <el-option label="完整显示 · 透明补边" value="contain" />
                <el-option label="填满画面 · 居中裁剪" value="cover" />
              </el-select>
            </el-form-item>
          </div>
          <Transition name="file-tools-result">
            <el-form-item v-if="ratio === 'custom' && !exactSize" label="自定义比例" :error="customRatio && !validRatio ? '请输入 1–100 之间的宽:高，例如 3:2' : ''">
              <el-input v-model="customRatio" placeholder="例如 3:2" maxlength="7" aria-label="自定义比例" />
            </el-form-item>
          </Transition>
          <div class="gif-settings-grid">
            <el-form-item label="宽度（px）">
              <el-input-number v-model="width" :min="1" :max="1080" :precision="0" :controls="false" placeholder="自动" aria-label="宽度（px）" />
            </el-form-item>
            <el-form-item label="高度（px）">
              <el-input-number v-model="height" :min="1" :max="1080" :precision="0" :controls="false" placeholder="自动" aria-label="高度（px）" />
            </el-form-item>
          </div>
          <p class="file-tools-note gif-size-note">都留空时按比例和最长边上限输出。只填一项时等比计算另一项。两项都填时按指定像素输出。</p>
          <div class="gif-settings-grid">
            <el-form-item label="压缩级别">
              <el-select v-model="colors" aria-label="压缩级别">
                <el-option label="高画质 · 256 色" :value="256" />
                <el-option label="均衡 · 128 色" :value="128" />
                <el-option label="较小体积 · 64 色" :value="64" />
              </el-select>
            </el-form-item>
            <el-form-item label="最长边上限">
              <el-select v-model="maxEdge" aria-label="最长边上限" :disabled="Boolean(width || height)">
                <el-option v-for="value in [320, 480, 640, 720, 1080]" :key="value" :label="`${value} px`" :value="value" />
              </el-select>
            </el-form-item>
          </div>
          <el-form-item label="每帧停留">
            <el-select v-model="delay" aria-label="每帧停留">
              <el-option v-for="value in [80, 120, 200, 300, 500, 800, 1000]" :key="value" :label="`${value} 毫秒`" :value="value" />
            </el-select>
          </el-form-item>
          <p class="file-tools-note">GIF 循环播放。降低颜色数量或最长边上限通常能缩小体积。</p>
          <Transition name="file-tools-result">
            <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />
          </Transition>
          <el-button class="file-tools-submit" type="primary" native-type="submit" :loading="busy" :disabled="!frames.length || !validRatio">
            {{ busy ? '正在生成 GIF…' : result ? '重新生成' : '生成 GIF' }}
          </el-button>
        </el-form>
      </section>
    </div>

    <Transition name="file-tools-result">
      <section v-if="result" class="file-tools-output gif-output" aria-label="生成结果">
        <div class="gif-preview">
          <Transition name="file-tools-result" mode="out-in">
            <img v-if="showPreview" :src="result.url" alt="生成的 GIF 预览" />
            <IconGif v-else :size="36" aria-hidden="true" />
          </Transition>
        </div>
        <div>
          <h2 role="status">GIF 已生成</h2>
          <p>{{ result.name }}</p>
          <span>{{ result.width }} × {{ result.height }} px · {{ frames.length }} 帧 · {{ formatSize(result.size) }}</span>
          <div class="gif-result-actions">
            <el-button text @click="showPreview = !showPreview">{{ showPreview ? '停止预览' : '播放预览' }}</el-button>
          </div>
        </div>
        <a :href="result.url" :download="result.name"><IconDownload :size="18" aria-hidden="true" />下载 GIF</a>
      </section>
    </Transition>
  </section>
</template>

<style scoped>
.gif-mark { display: grid; flex: none; place-items: center; width: 52px; height: 52px; border-radius: var(--radius-card); background: var(--color-accent-soft); color: var(--color-accent-strong); }
.gif-frame-count { font-size: 12px; color: var(--color-muted); font-variant-numeric: tabular-nums; }
.gif-upload :deep(.el-upload) { display: block; width: 100%; }
.gif-upload :deep(.el-upload-dragger) {
  display: grid; justify-items: center; align-content: center; gap: 10px; min-height: 160px;
  border-radius: var(--radius-control); background: var(--color-accent-softer); color: var(--color-accent-strong);
  transition: transform var(--duration) var(--ease), opacity var(--duration) var(--ease);
}
.gif-upload strong { font-size: 14px; color: var(--color-ink); }
.gif-upload span { font-size: 12px; color: var(--color-muted); }
.gif-upload :deep(.el-upload-dragger:active), .gif-upload :deep(.el-upload-dragger.is-dragover) { transform: scale(.98); opacity: .82; }
.gif-upload :deep(.el-upload:focus-visible) { outline: 2px solid var(--color-focus); outline-offset: 3px; border-radius: var(--radius-control); }
.gif-upload-alert { margin-top: 14px; }
.gif-settings-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.gif-settings-grid .el-input-number { width: 100%; }
.gif-size-note { margin: -8px 0 16px; }
.gif-frame-move, .gif-frame-enter-active, .gif-frame-leave-active { transition: transform var(--duration) var(--ease), opacity var(--duration) var(--ease); }
.gif-frame-enter-from, .gif-frame-leave-to { opacity: 0; transform: translateY(4px); }
.gif-output > .gif-preview {
  position: relative; display: grid; flex: 0 1 300px; place-items: center;
  min-width: 120px; height: 180px; overflow: hidden;
  border-radius: var(--radius-control); background: var(--color-sunken); color: var(--color-accent);
}
.gif-preview img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; }
.gif-result-actions { margin-top: 5px; }
.gif-result-actions .el-button { padding-inline: 0; }
@media (hover: hover) and (pointer: fine) {
  .gif-upload :deep(.el-upload:not(.is-disabled) .el-upload-dragger:hover) { opacity: .85; }
}
@container (max-width: 430px) {
  .gif-settings-grid { grid-template-columns: 1fr; gap: 0; }
  .gif-output > .gif-preview { flex: 1 1 100%; }
}
@media (prefers-reduced-motion: reduce) {
  .gif-upload :deep(.el-upload-dragger), .gif-frame-move, .gif-frame-enter-active, .gif-frame-leave-active { transition: none; }
  .gif-upload :deep(.el-upload-dragger:active), .gif-upload :deep(.el-upload-dragger.is-dragover),
  .gif-frame-enter-from, .gif-frame-leave-to { transform: none; }
}
</style>
