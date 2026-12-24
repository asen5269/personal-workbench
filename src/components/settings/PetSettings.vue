<script setup>
import { onMounted, ref } from 'vue'
import { ElSwitch, ElCheckbox, ElRadioGroup, ElRadioButton, ElSlider, ElInputNumber, ElMessage } from 'element-plus'
import { IconPaw, IconUpload, IconTrash, IconCopy, IconChevronRight, IconSparkles } from '@tabler/icons-vue'
import { petSettings, bumpPetAssets } from '../../state/pet.js'
import { PET_SLOTS, PET_SIZE } from '../../utils/pet-brain.js'
import { spriteFrameStyle } from '../../utils/sprite-preview.js'

const slots = ref({})
const busy = ref('')
const draft = ref({})

async function request(url, options) {
  const response = await fetch(url, options)
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || '操作失败')
  return data
}
function adopt(manifest) {
  slots.value = manifest.slots || {}
  draft.value = Object.fromEntries(PET_SLOTS.map(([slot]) => [slot, { frames: slots.value[slot]?.frames ?? 1, fps: slots.value[slot]?.fps ?? 8 }]))
}
async function load() {
  try { adopt(await request('/api/pet')) } catch (error) { ElMessage.error(error.message) }
}

async function upload(slot, event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  if (file.size > 10 * 1024 ** 2) return ElMessage.error('图片不能超过 10MB')
  const form = new FormData()
  form.append('frames', String(draft.value[slot].frames))
  form.append('fps', String(draft.value[slot].fps))
  form.append('file', file)
  busy.value = slot
  try { adopt(await request(`/api/pet/slots/${slot}`, { method: 'PUT', body: form })); bumpPetAssets() }
  catch (error) { ElMessage.error(error.message) }
  finally { busy.value = '' }
}
async function saveFrames(slot) {
  if (!slots.value[slot]) return
  const { frames, fps } = draft.value[slot]
  if (frames === slots.value[slot].frames && fps === slots.value[slot].fps) return
  try {
    adopt(await request(`/api/pet/slots/${slot}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ frames, fps }) }))
    bumpPetAssets()
  } catch (error) { ElMessage.error(error.message) }
}
async function remove(slot) {
  busy.value = slot
  try { adopt(await request(`/api/pet/slots/${slot}`, { method: 'DELETE' })); bumpPetAssets() }
  catch (error) { ElMessage.error(error.message) }
  finally { busy.value = '' }
}

async function copyPrompt(slot, label) {
  try { await navigator.clipboard.writeText(slots.value[slot].prompt); ElMessage.success(`已复制「${label}」的提示词`) }
  catch { ElMessage.error('复制失败，请检查剪贴板权限') }
}

function slotStatus(slot) {
  const item = slots.value[slot]
  if (!item) return slot === 'idle' ? '内置形象' : '用待机图'
  return item.frames > 1 ? `序列帧 · ${item.frames} 帧 ${item.fps} fps` : '已上传'
}

onMounted(load)
</script>

<template>
  <div class="stg-stack">
    <div class="stg-banner">
      <span class="stg-banner-icon" aria-hidden="true"><IconPaw :size="20" /></span>
      <div class="stg-banner-text">
        <strong>启用桌宠</strong>
        <span>停留在任务栏 / Dock 上方的小家伙：可自由走动、犯困睡觉、拖拽互动；有提醒或任务完成时冒气泡通知。</span>
      </div>
      <ElSwitch v-model="petSettings.enabled" aria-label="显示桌宠" />
    </div>

    <!-- 外观与行为 -->
    <div class="stg-section">
      <div class="stg-section-head">
        <span class="stg-section-title">外观与行为</span>
      </div>
      <div class="stg-card" :class="{ 'is-disabled': !petSettings.enabled }">
        <div class="stg-row">
          <div class="stg-row-text">
            <strong>显示大小</strong>
            <span>猫狗类为显示高度；站立人物等瘦高形象会按面积比例放大，视觉大小更协调</span>
          </div>
          <div class="stg-slider-wrap">
            <ElSlider v-model="petSettings.size" :min="PET_SIZE.min" :max="PET_SIZE.max" :step="4" :show-tooltip="false" aria-label="桌宠大小" />
            <span class="stg-slider-val">{{ petSettings.size }} px</span>
          </div>
        </div>

        <div class="stg-row">
          <div class="stg-row-text">
            <strong>自由走动</strong>
            <span>关闭后停留在原地；拖拽到屏幕其他位置也会落脚在对应地面</span>
          </div>
          <div class="stg-row-control">
            <ElRadioGroup v-model="petSettings.speed" size="small" class="pet-speed" :disabled="!petSettings.walk" aria-label="走路速度">
              <ElRadioButton value="slow">慢</ElRadioButton>
              <ElRadioButton value="normal">中</ElRadioButton>
              <ElRadioButton value="fast">快</ElRadioButton>
            </ElRadioGroup>
            <ElSwitch v-model="petSettings.walk" aria-label="允许走动" />
          </div>
        </div>

        <div class="stg-row">
          <div class="stg-row-text">
            <strong>消息联动</strong>
            <span>收到待办提醒或后台任务完成时通过桌宠气泡播报</span>
          </div>
          <div class="stg-row-control pet-reacts">
            <ElCheckbox v-model="petSettings.react.reminders">待办 / 倒数日</ElCheckbox>
            <ElCheckbox v-model="petSettings.react.jobs">后台任务报喜</ElCheckbox>
          </div>
        </div>
      </div>
    </div>

    <!-- 动作形象素材 -->
    <div class="stg-section">
      <div class="stg-section-head">
        <span class="stg-section-title">动作形象素材</span>
        <RouterLink to="/ai/pet" class="pet-studio-pill">
          <IconSparkles :size="13" aria-hidden="true" />前往桌宠工坊 AI 生成<IconChevronRight :size="13" aria-hidden="true" />
        </RouterLink>
      </div>

      <div class="stg-card" :class="{ 'is-disabled': !petSettings.enabled }">
        <div class="stg-row">
          <div class="stg-row-text">
            <strong>素材默认朝向</strong>
            <span>设置原图中角色的朝向，向反方向行走时会自动水平翻转</span>
          </div>
          <div class="stg-row-control">
            <ElRadioGroup v-model="petSettings.facing" size="small" aria-label="素材朝向">
              <ElRadioButton value="right">朝右</ElRadioButton>
              <ElRadioButton value="left">朝左</ElRadioButton>
            </ElRadioGroup>
          </div>
        </div>

        <div class="stg-row is-stack">
          <div class="stg-row-text">
            <strong>动作槽位</strong>
            <span>支持透明背景的 GIF / APNG / WebP 动图，或横向排列的 PNG 序列帧（单张 ≤ 10MB）。未上传的动作默认沿用「待机」图</span>
          </div>

          <div class="pet-slots">
            <div v-for="[slot, label] in PET_SLOTS" :key="slot" class="pet-slot">
              <div class="pet-slot-head">
                <div class="pet-preview" :class="{ empty: !slots[slot] }">
                  <div v-if="slots[slot]" class="pet-preview-frame" :style="spriteFrameStyle(slots[slot])"></div>
                  <IconPaw v-else :size="20" aria-hidden="true" />
                </div>
                <div class="pet-slot-info">
                  <strong>{{ label }}</strong>
                  <small>{{ slotStatus(slot) }}</small>
                </div>
                <div class="pet-slot-actions">
                  <label class="pet-upload" :class="{ busy: busy === slot }">
                    <IconUpload :size="13" aria-hidden="true" />{{ slots[slot] ? '更换' : '上传' }}
                    <input type="file" accept="image/png,image/gif,image/webp,image/jpeg" :disabled="!!busy || !petSettings.enabled" @change="upload(slot, $event)" />
                  </label>
                  <button v-if="slots[slot]" type="button" class="pet-remove" :disabled="!!busy || !petSettings.enabled" aria-label="删除这张素材" @click="remove(slot)">
                    <IconTrash :size="13" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div v-if="draft[slot]" class="pet-frames">
                <label>帧数<ElInputNumber v-model="draft[slot].frames" :min="1" :max="60" size="small" controls-position="right" @change="saveFrames(slot)" /></label>
                <label>帧率<ElInputNumber v-model="draft[slot].fps" :min="1" :max="30" size="small" controls-position="right" :disabled="draft[slot].frames <= 1" @change="saveFrames(slot)" /></label>
              </div>

              <details v-if="slots[slot]?.prompt" class="pet-prompt">
                <summary>
                  <IconChevronRight :size="14" class="pet-prompt-arrow" aria-hidden="true" />
                  <span>生成提示词</span>
                  <small v-if="slots[slot].promptNote">{{ slots[slot].promptNote }}</small>
                </summary>
                <p>{{ slots[slot].prompt }}</p>
                <button type="button" class="pet-prompt-copy" @click="copyPrompt(slot, label)">
                  <IconCopy :size="13" aria-hidden="true" />复制提示词
                </button>
              </details>
            </div>
          </div>
        </div>
      </div>

      <p class="stg-note">素材保存在本机数据目录的 pet 文件夹中，不包含在数据备份内，请自行留存原图。</p>
    </div>
  </div>
</template>

<style scoped>
.pet-speed { flex: none; flex-wrap: nowrap; }
.pet-reacts { flex-wrap: wrap; gap: 4px 16px; }
.pet-studio-pill {
  display: inline-flex; align-items: center; gap: 4px; padding: 4px 10px; border-radius: 999px;
  background: var(--color-accent-soft); color: var(--color-accent-strong); font-size: 12px; font-weight: 600;
  text-decoration: none; transition: opacity 140ms var(--ease);
}
.pet-studio-pill:hover { opacity: .82; }

.pet-slots { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 10px; align-items: start; }
.pet-slot {
  display: grid; gap: 8px; padding: 10px; border-radius: 12px;
  background: var(--color-surface); box-shadow: inset 0 0 0 1px var(--color-line-soft); min-width: 0;
}
.pet-slot-head { display: flex; align-items: center; gap: 10px; min-width: 0; }
.pet-preview {
  flex: none; width: 48px; height: 48px; border-radius: 9px; background-repeat: no-repeat;
  background-color: var(--color-sunken); box-shadow: inset 0 0 0 1px var(--color-line-soft);
  display: flex; align-items: flex-end; justify-content: center; padding: 4px; box-sizing: border-box; color: var(--color-faint);
}
.pet-preview.empty { align-items: center; }
.pet-preview-frame { flex-shrink: 0; background-position: 0 0; }
.pet-slot-info { display: grid; gap: 2px; min-width: 0; flex: 1; }
.pet-slot-info strong { font-size: 13px; font-weight: 600; line-height: 1.3; color: var(--color-ink); }
.pet-slot-info small { font-size: 11px; line-height: 1.3; color: var(--color-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pet-slot-actions { display: flex; flex: none; gap: 4px; }
.pet-upload, .pet-remove {
  display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 28px; padding: 0 9px; border-radius: 8px;
  border: 0; background: var(--color-accent-soft); color: var(--color-accent-strong); font: inherit; font-size: 12px; font-weight: 600; cursor: pointer;
}
.pet-upload { position: relative; }
.pet-upload input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
.pet-upload.busy { opacity: .6; pointer-events: none; }
.pet-remove { width: 28px; padding: 0; background: var(--color-sunken); color: var(--color-muted); }
.pet-remove:hover:not(:disabled) { background: var(--color-danger-soft); color: var(--color-danger); }
.pet-remove:disabled, .pet-upload:has(input:disabled) { opacity: .5; cursor: not-allowed; }
.pet-frames { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.pet-frames label { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--color-muted); min-width: 0; }
.pet-frames .el-input-number { flex: 1; min-width: 0; width: auto; }
.pet-prompt { border-radius: 8px; background: var(--color-sunken); box-shadow: inset 0 0 0 1px var(--color-line-soft); font-size: 12px; min-width: 0; }
.pet-prompt summary {
  display: flex; align-items: center; gap: 4px; padding: 6px 8px; cursor: pointer; list-style: none; color: var(--color-muted); min-width: 0;
}
.pet-prompt summary::-webkit-details-marker { display: none; }
.pet-prompt summary span { flex: none; color: var(--color-ink); font-weight: 600; }
.pet-prompt summary small { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 11px; }
.pet-prompt-arrow { flex: none; transition: transform var(--duration) var(--ease); }
.pet-prompt[open] .pet-prompt-arrow { transform: rotate(90deg); }
.pet-prompt p {
  margin: 0; padding: 0 8px; max-height: 150px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere;
  line-height: 1.55; color: var(--color-muted); user-select: text;
}
.pet-prompt-copy {
  display: inline-flex; align-items: center; gap: 4px; margin: 6px 8px 8px; padding: 3px 8px; border: 0; border-radius: 6px;
  background: var(--color-accent-soft); color: var(--color-accent-strong); font: inherit; font-size: 11px; font-weight: 600; cursor: pointer;
}
@media (prefers-reduced-motion: reduce) { .pet-prompt-arrow { transition: none; } }
</style>
