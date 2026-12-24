<script setup>
import { ref, computed } from 'vue'
import {
  IconSparkles, IconPhoto, IconPlus, IconCopy, IconDeviceFloppy, IconTrash,
  IconUpload, IconX, IconLayoutGrid, IconList, IconLayoutDashboard, IconAlertTriangle
} from '@tabler/icons-vue'

const props = defineProps({
  project: { type: Object, required: true },
  episode: { type: Object, required: true },
  shots: { type: Array, default: () => [] },
  assets: { type: Array, default: () => [] },
  busyStoryboards: Boolean,
  busyBatchShots: Boolean,
  busyImageKeys: { type: Array, default: () => [] },
  busySheets: Boolean,
})

const emit = defineEmits([
  'generate-storyboards', 'save-shot', 'add-shot', 'delete-shot',
  'generate-shot-image', 'upload-shot-image', 'batch-shots', 'copy', 'preview',
  'generate-sheets', 'generate-sheet-image',
])

const instruction = ref('')
const viewMode = ref('grid') // 'grid' | 'table' | 'sheets'

// 故事板图：每段一张；分镜重拆后，引用了已不存在镜头的段标成“已过期”
const sheets = computed(() => props.episode?.sheets || [])
const shotIds = computed(() => new Set(props.shots.map(s => s.id)))
function sheetStale(sheet) {
  return !sheet.shot_ids.length || sheet.shot_ids.some(id => !shotIds.value.has(id))
}
const anyStale = computed(() => sheets.value.some(sheetStale))
const selectedId = ref('')
const inspectorTab = ref('detail') // 'detail' | 'prompt'
const uploadShotId = ref('')
const uploadInput = ref(null)

const assetById = computed(() => new Map(props.assets.map(a => [a.id, a])))
const selectedShot = computed(() => props.shots.find(s => s.id === selectedId.value) || null)
const totalSeconds = computed(() => props.shots.reduce((sum, s) => sum + (Number(s.duration_sec) || 0), 0))

function triggerUpload(shot) {
  uploadShotId.value = shot.id
  uploadInput.value?.click()
}

function onFileChange(e) {
  const file = e.target.files?.[0]
  e.target.value = ''
  if (!file || !uploadShotId.value) return
  const target = props.shots.find(s => s.id === uploadShotId.value)
  if (target) emit('upload-shot-image', { shot: target, file })
}
</script>

<template>
  <div class="ds-assets-wrap">
    <input ref="uploadInput" type="file" accept="image/png,image/jpeg,image/webp" hidden @change="onFileChange" />

    <!-- 工具栏：视图切换与统计在左，操作收拢在右 -->
    <div class="ds-toolbar">
      <div class="ds-toolbar-main">
          <div class="ds-seg-tabs">
            <button type="button" class="ds-seg-tab" :class="{ 'is-active': viewMode === 'grid' }" @click="viewMode = 'grid'">
              <IconLayoutGrid :size="14" />故事板墙
            </button>
            <button type="button" class="ds-seg-tab" :class="{ 'is-active': viewMode === 'table' }" @click="viewMode = 'table'">
              <IconList :size="14" />导演表格
            </button>
            <button type="button" class="ds-seg-tab" :class="{ 'is-active': viewMode === 'sheets' }" @click="viewMode = 'sheets'">
              <IconLayoutDashboard :size="14" />故事板图 <small v-if="sheets.length">{{ sheets.length }}</small>
            </button>
          </div>
          <span
            class="ds-toolbar-note"
            :title="project.locks?.visualBase === '3D CG动画' ? '3D 铁律：特写禁平视正面' : '机位以侧 45° 为主'"
          >
            {{ shots.length }} 镜 · {{ totalSeconds }} 秒{{ episode.target_seconds ? ` / 目标 ${episode.target_seconds} 秒` : '' }}
          </span>
      </div>

      <div class="ds-toolbar-actions">
        <el-input v-model="instruction" class="ds-instruction-input" placeholder="分镜要求（可选）" title="如：12 镜以内，重点拍微表情" />
        <el-button text @click="emit('add-shot')"><IconPlus :size="15" />加一镜</el-button>
        <el-button plain :loading="busyStoryboards" @click="emit('generate-storyboards', instruction)">
          <IconSparkles :size="15" />AI 拆分镜
        </el-button>
        <el-button
          v-if="viewMode === 'sheets'"
          type="primary"
          :loading="busySheets"
          :disabled="!shots.length"
          @click="emit('generate-sheets')"
        >
          <IconSparkles v-if="!busySheets" :size="15" />{{ busySheets ? '正在生成…' : sheets.length ? '重新生成故事板图' : 'AI 生成故事板图' }}
        </el-button>
        <el-button v-else type="primary" :loading="busyBatchShots" @click="emit('batch-shots')">
          <IconPhoto :size="15" />批量出首帧
        </el-button>
      </div>
    </div>

    <div v-if="!shots.length" class="drama-empty">
      <IconLayoutGrid :size="32" />
      <p>本集还没有分镜。剧本和角色资产准备好后，点「AI 拆分镜」。</p>
    </div>

    <!-- 故事板图：每段一张多面板图，格数 = 该段镜数 -->
    <section v-else-if="viewMode === 'sheets'" class="ds-sheet-wrap" aria-label="故事板图">
      <div v-if="!sheets.length" class="drama-empty" style="padding:40px 20px">
        <IconLayoutDashboard :size="32" />
        <p>按单段时长把镜头分段，每段出一张多面板故事板图，生视频前先用它核对动作和站位。</p>
      </div>
      <template v-else>
        <p v-if="anyStale" class="ds-sheet-stale-note">
          <IconAlertTriangle :size="15" />分镜改过了，标着「已过期」的段对不上现在的镜头，建议重新生成
        </p>
        <div class="ds-sheet-list">
          <article v-for="sheet in sheets" :key="sheet.seg_no" class="drama-panel ds-sheet-card">
            <div class="ds-sheet-head">
              <strong>段{{ sheet.seg_no }}<template v-if="sheet.title"> · {{ sheet.title }}</template></strong>
              <span class="drama-badge is-muted">{{ sheet.panels }} 格 · {{ sheet.layout }}</span>
              <span class="ds-muted-sub">{{ sheet.seconds }} 秒</span>
              <span v-if="sheetStale(sheet)" class="ds-check-state is-fail">已过期</span>
            </div>
            <button
              v-if="sheet.image_url"
              type="button"
              class="ds-sheet-thumb"
              title="查看大图"
              @click="emit('preview', sheet.image_url)"
            >
              <img :src="sheet.image_url" :alt="`段${sheet.seg_no} 故事板图`" />
            </button>
            <div v-else class="ds-sheet-thumb is-empty">还没有出图</div>
            <el-input v-model="sheet.prompt" type="textarea" :autosize="{ minRows: 4, maxRows: 12 }" aria-label="故事板图提示词" />
            <div class="ds-sheet-foot">
              <small class="ds-muted-sub">{{ sheet.shot_codes.join('、') }}</small>
              <el-button size="small" text @click="emit('copy', sheet.prompt, `段${sheet.seg_no} 故事板图提示词`)">
                <IconCopy :size="13" />复制
              </el-button>
              <el-button
                size="small"
                type="primary"
                plain
                :loading="busyImageKeys.includes(`sheet:${sheet.seg_no}`)"
                :disabled="!sheet.prompt?.trim()"
                @click="emit('generate-sheet-image', sheet)"
              >
                <IconPhoto :size="13" />{{ sheet.image_url ? '重新出图' : '出图' }}
              </el-button>
            </div>
          </article>
        </div>
      </template>
    </section>

    <div v-else class="ds-master-detail" :class="{ 'has-inspector': Boolean(selectedShot) }">
      <!-- 故事板视觉墙 -->
      <div v-if="viewMode === 'grid'" class="ds-shot-grid">
        <article
          v-for="shot in shots"
          :key="shot.id"
          class="ds-shot-tile"
          :class="{ 'is-selected': selectedId === shot.id }"
          @click="selectedId = shot.id"
        >
          <div class="ds-shot-thumb" :class="{ 'is-portrait': project.aspect_ratio === '9:16' }">
            <img v-if="shot.image_url" :src="shot.image_url" :alt="shot.title" @click.stop="emit('preview', shot.image_url)" />
            <span v-else class="ds-thumb-placeholder">待生成首帧</span>
            <span class="ds-thumb-no">{{ shot.shot_code }} · {{ shot.duration_sec }}s</span>
          </div>

          <div class="ds-shot-tile-body">
            <div class="ds-asset-title-row">
              <strong>{{ shot.title }}</strong>
            </div>
            <p class="ds-muted-sub" style="margin:0">{{ shot.shot_size || '中景' }} · {{ shot.camera_move || '固定' }}</p>
            <p class="ds-prompt-excerpt">{{ shot.action_desc || shot.start_state || '点开编辑镜头描述和提示词' }}</p>
            <p v-if="shot.audio_desc" class="ds-dialogue-line">🎙 {{ shot.audio_desc }}</p>

            <div class="ds-shot-tile-foot" @click.stop>
              <div class="drama-tags">
                <span v-for="aid in (shot.asset_ids || []).slice(0, 3)" :key="aid" class="drama-badge is-muted">
                  {{ assetById.get(aid)?.extra?.assetNo || assetById.get(aid)?.name }}
                </span>
              </div>
              <div class="drama-head-actions">
                <el-button size="small" text @click="emit('copy', shot.first_frame_prompt, `${shot.shot_code} 首帧`)"><IconCopy :size="13" />首帧</el-button>
                <el-button size="small" text @click="emit('copy', shot.video_prompt, `${shot.shot_code} 视频`)"><IconCopy :size="13" />视频</el-button>
                <el-button
                  size="small"
                  type="primary"
                  plain
                  :loading="busyImageKeys.includes(`shot:${shot.id}`)"
                  @click="emit('generate-shot-image', shot)"
                >
                  出图
                </el-button>
              </div>
            </div>
          </div>
        </article>
      </div>

      <!-- 导演表格模式 -->
      <section v-else class="drama-panel" style="overflow:auto">
        <table class="drama-wiring-table">
          <thead>
            <tr>
              <th>镜号</th>
              <th>标题 / 场次</th>
              <th>秒数</th>
              <th>景别与运镜</th>
              <th>动作与台词</th>
              <th>出场资产</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="shot in shots"
              :key="shot.id"
              :style="{ background: selectedId === shot.id ? 'var(--color-accent-soft)' : '' }"
              style="cursor:pointer"
              @click="selectedId = shot.id"
            >
              <td><strong>{{ shot.shot_code }}</strong></td>
              <td>{{ shot.title }}<br /><small class="ds-muted-sub">{{ shot.scene_ref }}</small></td>
              <td @click.stop><el-input-number v-model="shot.duration_sec" :min="1" :max="60" size="small" style="width:88px" /></td>
              <td>{{ shot.shot_size }}<br /><small class="ds-muted-sub">{{ shot.camera_move }}</small></td>
              <td style="max-width:260px">
                <div>{{ shot.action_desc || shot.start_state }}</div>
                <small v-if="shot.audio_desc" class="ds-muted-sub">{{ shot.audio_desc }}</small>
              </td>
              <td>
                <span v-for="aid in (shot.asset_ids || [])" :key="aid" class="drama-badge is-muted" style="margin:2px">
                  {{ assetById.get(aid)?.extra?.assetNo || assetById.get(aid)?.name }}
                </span>
              </td>
              <td @click.stop>
                <el-button size="small" text @click="emit('save-shot', shot)">保存</el-button>
                <el-button size="small" text @click="emit('generate-shot-image', shot)">出图</el-button>
              </td>
            </tr>
          </tbody>
        </table>
      </section>

      <!-- 右侧分镜精修检查器：单行顶栏 + 双 Tab + 固定底栏 -->
      <aside v-if="selectedShot" class="drama-panel ds-inspector ds-inspector-tabbed">
        <div class="drama-panel-head ds-inspector-head">
          <div class="drama-tags ds-inspector-title-group">
            <span class="drama-badge">{{ selectedShot.shot_code }}</span>
            <h3 :title="selectedShot.title || '镜头详情'">{{ selectedShot.title || '镜头详情' }}</h3>
          </div>
          <div class="drama-head-actions ds-inspector-head-actions">
            <el-button size="small" text type="danger" aria-label="删除镜头" title="删除镜头" @click="emit('delete-shot', selectedShot); selectedId = ''">
              <IconTrash :size="15" />
            </el-button>
            <el-button size="small" text aria-label="关闭" title="关闭" @click="selectedId = ''"><IconX :size="15" /></el-button>
          </div>
        </div>

        <div class="ds-inspector-tabs" role="tablist">
          <button type="button" role="tab" :aria-selected="inspectorTab === 'detail'" :class="{ 'is-active': inspectorTab === 'detail' }" @click="inspectorTab = 'detail'">
            镜头设定
          </button>
          <button type="button" role="tab" :aria-selected="inspectorTab === 'prompt'" :class="{ 'is-active': inspectorTab === 'prompt' }" @click="inspectorTab = 'prompt'">
            提示词
          </button>
        </div>

        <!-- Tab 1：镜头设定 -->
        <div v-show="inspectorTab === 'detail'" class="ds-inspector-body">
          <div class="ds-inspector-preview" :class="{ 'is-portrait': project.aspect_ratio === '9:16' }">
            <img v-if="selectedShot.image_url" :src="selectedShot.image_url" :alt="selectedShot.title" @click="emit('preview', selectedShot.image_url)" />
            <div v-else class="ds-inspector-empty">
              <span>尚未生成首帧图</span>
              <div class="ds-inspector-empty-actions">
                <el-button size="small" plain @click="triggerUpload(selectedShot)"><IconUpload :size="14" />上传首帧图</el-button>
                <el-button size="small" type="primary" plain :loading="busyImageKeys.includes(`shot:${selectedShot.id}`)" @click="emit('generate-shot-image', selectedShot)">
                  <IconPhoto :size="14" />立即生成
                </el-button>
              </div>
            </div>
          </div>

          <div class="drama-form-grid">
            <div class="drama-field">
              <label>镜头标题</label>
              <el-input v-model="selectedShot.title" />
            </div>
            <div class="drama-field">
              <label>场次号</label>
              <el-input v-model="selectedShot.scene_ref" />
            </div>
            <div class="drama-field">
              <label>时长（秒）</label>
              <el-input-number v-model="selectedShot.duration_sec" :min="1" :max="60" style="width:100%" />
            </div>
            <div class="drama-field">
              <label>运镜</label>
              <el-input v-model="selectedShot.camera_move" />
            </div>
            <div class="drama-field is-full">
              <label>景别 / 焦段 / 机位角度</label>
              <el-input v-model="selectedShot.shot_size" />
            </div>
            <div class="drama-field is-full">
              <label>出场绑定资产（生图自动携带参考图）</label>
              <el-select v-model="selectedShot.asset_ids" multiple collapse-tags collapse-tags-tooltip :max-collapse-tags="2" placeholder="选择出场资产">
                <el-option v-for="a in assets" :key="a.id" :value="a.id" :label="`@${a.extra?.assetNo || ''} ${a.name}`" />
              </el-select>
            </div>
            <div class="drama-field is-full">
              <label>起点定格</label>
              <el-input v-model="selectedShot.start_state" type="textarea" :autosize="{ minRows: 2, maxRows: 4 }" />
            </div>
            <div class="drama-field is-full">
              <label>镜内动作</label>
              <el-input v-model="selectedShot.action_desc" type="textarea" :autosize="{ minRows: 3, maxRows: 6 }" />
            </div>
            <div class="drama-field is-full">
              <label>终点收尾</label>
              <el-input v-model="selectedShot.end_state" type="textarea" :autosize="{ minRows: 2, maxRows: 4 }" />
            </div>
            <div class="drama-field is-full">
              <label>台词与声音</label>
              <el-input v-model="selectedShot.audio_desc" type="textarea" :autosize="{ minRows: 2, maxRows: 5 }" />
            </div>
            <div class="drama-field is-full">
              <label>后期叠字（可选，不进底图）</label>
              <el-input v-model="selectedShot.screen_text" placeholder="如：下滑解锁第2集" />
            </div>
            <div class="drama-field is-full">
              <div class="drama-prompt-head">
                <button type="button" class="ds-link-btn" @click="inspectorTab = 'prompt'">
                  首帧与视频提示词（首帧 {{ (selectedShot.first_frame_prompt || '').length }} 字 · 视频 {{ (selectedShot.video_prompt || '').length }} 字）→ 编辑
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- Tab 2：提示词 -->
        <div v-show="inspectorTab === 'prompt'" class="ds-inspector-body">
          <div class="drama-form-grid">
            <div class="drama-field is-full">
              <div class="drama-prompt-head">
                <span>首帧图片提示词（{{ (selectedShot.first_frame_prompt || '').length }} 字）</span>
                <el-button size="small" text @click="emit('copy', selectedShot.first_frame_prompt, '首帧提示词')"><IconCopy :size="13" />复制</el-button>
              </div>
              <el-input v-model="selectedShot.first_frame_prompt" type="textarea" :autosize="{ minRows: 6, maxRows: 12 }" />
            </div>
            <div class="drama-field is-full">
              <div class="drama-prompt-head">
                <span>视频动态提示词（{{ (selectedShot.video_prompt || '').length }} 字）</span>
                <el-button size="small" text @click="emit('copy', selectedShot.video_prompt, '视频提示词')"><IconCopy :size="13" />复制</el-button>
              </div>
              <el-input v-model="selectedShot.video_prompt" type="textarea" :autosize="{ minRows: 6, maxRows: 12 }" />
            </div>
          </div>
        </div>

        <div class="ds-inspector-foot">
          <el-button class="ds-foot-start" plain title="上传或替换首帧图" @click="triggerUpload(selectedShot)">
            <IconUpload :size="15" />上传
          </el-button>
          <el-button @click="emit('save-shot', selectedShot)">
            <IconDeviceFloppy :size="15" />保存
          </el-button>
          <el-button
            type="primary"
            :loading="busyImageKeys.includes(`shot:${selectedShot.id}`)"
            @click="emit('generate-shot-image', selectedShot)"
          >
            <IconPhoto v-if="!busyImageKeys.includes(`shot:${selectedShot.id}`)" :size="15" />{{ selectedShot.image_url ? '重绘首帧' : 'AI 生成首帧' }}
          </el-button>
        </div>
      </aside>
    </div>
  </div>
</template>
