<script setup>
import { onMounted, ref } from 'vue'
import { ElSwitch, ElCheckbox, ElRadioGroup, ElRadioButton, ElSlider, ElInputNumber, ElMessage } from 'element-plus'
import { IconPaw, IconUpload, IconTrash, IconCopy, IconChevronRight } from '@tabler/icons-vue'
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

// 卡片上的一行说明：传了什么、没传时用什么
function slotStatus(slot) {
  const item = slots.value[slot]
  if (!item) return slot === 'idle' ? '内置形象' : '用待机图'
  return item.frames > 1 ? `序列帧 · ${item.frames} 帧 ${item.fps} fps` : '已上传'
}

onMounted(load)
</script>

<template>
  <div class="reminder-settings pet-settings">
    <div class="settings-panel">
      <IconPaw :size="24" class="vault-state-icon" aria-hidden="true" />
      <div class="settings-panel-text">
        <strong>桌宠</strong>
        <span>站在任务栏 / Dock 上方的小家伙：会走来走去、犯困睡觉，可以拖起来再松手；有提醒或后台任务完成时冒气泡，点气泡回到对应页面，右键有快捷菜单。</span>
      </div>
      <ElSwitch v-model="petSettings.enabled" aria-label="显示桌宠" />
    </div>

    <el-form label-position="left" label-width="132px" class="reminder-form" :disabled="!petSettings.enabled">
      <el-form-item label="大小">
        <div class="pet-size">
          <ElSlider v-model="petSettings.size" :min="PET_SIZE.min" :max="PET_SIZE.max" :step="4" :show-tooltip="false" aria-label="桌宠大小" />
          <span>{{ petSettings.size }} 像素</span>
        </div>
        <p class="pet-hint">猫狗这类就是显示的高度；站着的人这类瘦高形象会按比例显示得更高，看起来一样大。</p>
      </el-form-item>
      <el-form-item label="走动">
        <div class="reminder-system">
          <ElSwitch v-model="petSettings.walk" aria-label="允许走动" />
          <ElRadioGroup v-model="petSettings.speed" size="small" class="pet-speed" :disabled="!petSettings.walk" aria-label="走路速度">
            <ElRadioButton value="slow">慢</ElRadioButton>
            <ElRadioButton value="normal">中</ElRadioButton>
            <ElRadioButton value="fast">快</ElRadioButton>
          </ElRadioGroup>
          <span>关掉就待在原地；拖到哪儿就在哪儿的地面上</span>
        </div>
      </el-form-item>
      <el-form-item label="联动">
        <div class="pet-reacts">
          <ElCheckbox v-model="petSettings.react.reminders">待办和倒数日提醒冒气泡</ElCheckbox>
          <ElCheckbox v-model="petSettings.react.music">放歌时跟着摇摆</ElCheckbox>
          <ElCheckbox v-model="petSettings.react.jobs">后台任务完成时报喜</ElCheckbox>
        </div>
      </el-form-item>

      <el-form-item label="形象">
        <div class="pet-assets">
          <p class="pet-hint">
            每个动作上传一张图：GIF / APNG / WebP 动图直接播放；PNG 序列帧请横向排成一条，填上帧数和帧率。
            没传的动作用「待机」那张，连待机都没有就用内置的小团子。背景请透明，单张不超过 10MB。
          </p>
          <RouterLink to="/ai/pet" class="pet-studio-link"><IconPaw :size="15" aria-hidden="true" />不想自己做素材？去「桌宠工坊」说一句话，或传一张自家宠物的照片，自动生成整套<IconChevronRight :size="14" aria-hidden="true" /></RouterLink>
          <div class="pet-facing">
            <span>素材里的角色朝</span>
            <ElRadioGroup v-model="petSettings.facing" size="small" aria-label="素材朝向">
              <ElRadioButton value="right">右</ElRadioButton>
              <ElRadioButton value="left">左</ElRadioButton>
            </ElRadioGroup>
            <span>往另一边走时会自动左右翻转</span>
          </div>
          <div class="pet-slots">
            <div v-for="[slot, label] in PET_SLOTS" :key="slot" class="pet-slot">
              <div class="pet-slot-head">
                <div class="pet-preview" :class="{ empty: !slots[slot] }">
                  <!-- 只显示第一帧，按单帧比例完整放进小方框 -->
                  <div v-if="slots[slot]" class="pet-preview-frame" :style="spriteFrameStyle(slots[slot])"></div>
                  <IconPaw v-else :size="20" aria-hidden="true" />
                </div>
                <div class="pet-slot-info">
                  <strong>{{ label }}</strong>
                  <small>{{ slotStatus(slot) }}</small>
                </div>
                <div class="pet-slot-actions">
                  <label class="pet-upload" :class="{ busy: busy === slot }">
                    <IconUpload :size="14" aria-hidden="true" />{{ slots[slot] ? '更换' : '上传' }}
                    <input type="file" accept="image/png,image/gif,image/webp,image/jpeg" :disabled="!!busy || !petSettings.enabled" @change="upload(slot, $event)" />
                  </label>
                  <button v-if="slots[slot]" type="button" class="pet-remove" :disabled="!!busy || !petSettings.enabled" aria-label="删除这张素材" @click="remove(slot)">
                    <IconTrash :size="14" aria-hidden="true" />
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
                  <IconCopy :size="13" aria-hidden="true" />复制
                </button>
              </details>
            </div>
          </div>
          <p class="pet-hint">素材存在本机数据目录的 pet 文件夹里，不包含在数据备份中，请另外保存原图。</p>
        </div>
      </el-form-item>
    </el-form>
  </div>
</template>

<style scoped>
.pet-size { display: flex; align-items: center; gap: 16px; width: 100%; max-width: 420px; }
.pet-size .el-slider { flex: 1; }
.pet-size span { flex: none; font-size: 12px; color: var(--color-muted); }
.pet-speed { flex: none; flex-wrap: nowrap; }
.pet-reacts { display: flex; flex-wrap: wrap; gap: 4px 16px; }
.pet-assets { display: grid; gap: 10px; width: 100%; }
.pet-studio-link { display: flex; align-items: center; gap: 6px; padding: 8px 12px; border-radius: 10px; background: var(--color-accent-soft); color: var(--color-accent); font-size: 12.5px; text-decoration: none; }
.pet-studio-link:hover { opacity: .85; }
.pet-hint { margin: 0; font-size: 12px; line-height: 1.6; color: var(--color-muted); }
.pet-facing { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 13px; }
.pet-facing span:last-child { font-size: 12px; color: var(--color-muted); }
.pet-slots { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 8px; align-items: start; }
.pet-slot { display: grid; gap: 8px; padding: 8px; border-radius: 12px; background: var(--color-sunken); min-width: 0; }
.pet-slot-head { display: flex; align-items: center; gap: 10px; min-width: 0; }
.pet-preview {
  flex: none; width: 52px; height: 52px; border-radius: 9px; background-repeat: no-repeat;
  background-color: var(--color-surface); display: flex; align-items: flex-end; justify-content: center; padding: 4px; box-sizing: border-box; color: var(--color-faint);
}
.pet-preview.empty { align-items: center; }
.pet-preview-frame { flex-shrink: 0; background-position: 0 0; }
.pet-slot-info { display: grid; gap: 2px; min-width: 0; flex: 1; }
.pet-slot-info strong { font-size: 13px; font-weight: 600; line-height: 1.3; }
.pet-slot-info small { font-size: 11px; line-height: 1.3; color: var(--color-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pet-slot-actions { display: flex; flex: none; gap: 4px; }
.pet-upload, .pet-remove {
  display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 28px; padding: 0 10px; border-radius: 8px;
  border: 0; background: var(--color-accent-soft); color: var(--color-accent-strong); font: inherit; font-size: 12px; font-weight: 600; cursor: pointer;
}
.pet-upload { position: relative; }
.pet-upload input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
.pet-upload.busy { opacity: .6; pointer-events: none; }
.pet-remove { width: 28px; padding: 0; background: var(--color-surface); color: var(--color-muted); }
.pet-remove:hover:not(:disabled) { background: var(--color-danger-soft); color: var(--color-danger); }
.pet-remove:disabled, .pet-upload:has(input:disabled) { opacity: .5; cursor: not-allowed; }
.pet-frames { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.pet-frames label { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--color-muted); min-width: 0; }
.pet-frames .el-input-number { flex: 1; min-width: 0; width: auto; }
.pet-prompt { border-radius: 8px; background: var(--color-surface); font-size: 12px; min-width: 0; }
.pet-prompt summary {
  display: flex; align-items: center; gap: 4px; padding: 6px 8px; cursor: pointer; list-style: none; color: var(--color-muted); min-width: 0;
}
.pet-prompt summary::-webkit-details-marker { display: none; }
.pet-prompt summary span { flex: none; color: var(--color-ink); font-weight: 600; }
.pet-prompt summary small { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 11px; }
.pet-prompt-arrow { flex: none; transition: transform var(--duration) var(--ease); }
.pet-prompt[open] .pet-prompt-arrow { transform: rotate(90deg); }
.pet-prompt p {
  margin: 0; padding: 0 8px; max-height: 160px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere;
  line-height: 1.55; color: var(--color-muted); user-select: text;
}
.pet-prompt-copy {
  display: inline-flex; align-items: center; gap: 4px; margin: 6px 8px 8px; padding: 3px 8px; border: 0; border-radius: 6px;
  background: var(--color-accent-soft); color: var(--color-accent-strong); font: inherit; font-size: 11px; font-weight: 600; cursor: pointer;
}
@media (prefers-reduced-motion: reduce) { .pet-prompt-arrow { transition: none; } }
</style>
