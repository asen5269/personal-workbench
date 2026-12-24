<script setup>
import { ref, computed, watch } from 'vue'
import { ElDropdown, ElDropdownMenu, ElDropdownItem } from 'element-plus'
import {
  IconSparkles, IconPlus, IconCopy, IconPhoto, IconTrash, IconDeviceFloppy,
  IconUpload, IconX, IconRefresh, IconDots, IconVolume, IconPlayerStop, IconAlertTriangle,
} from '@tabler/icons-vue'

const props = defineProps({
  project: { type: Object, required: true },
  assets: { type: Array, default: () => [] },
  episodes: { type: Array, default: () => [] },
  activeEpisodeId: { type: String, default: '' },
  busyAssets: Boolean,
  busyBatchAssets: Boolean,
  busyImageKeys: { type: Array, default: () => [] },
  assetsError: { type: String, default: '' },
  initialFilter: { type: String, default: 'all' }, // 'all' | 'character' | 'scene' | 'prop' | 'wiring'
  episodeAssetIds: { type: Object, default: null },
  episodeLabel: { type: String, default: '本集' },
})

const emit = defineEmits([
  'generate-assets', 'rewrite-scene-scheme', 'save-asset', 'save-and-regenerate', 'delete-asset',
  'open-add', 'generate-image', 'batch-images', 'stop-batch-images',
  'upload-image', 'copy', 'copy-wiring', 'preview', 'switch-episode',
])

const subTab = ref(props.initialFilter || 'all')
watch(() => props.initialFilter, v => { if (v) subTab.value = v })

const selectedId = ref('')
const inspectorTab = ref('profile') // 'profile' | 'prompt'
const editingWiring = ref(false)
const uploadAssetId = ref('')
const uploadInput = ref(null)

// 默认展示本集出场的资产，可随时切到全剧
const scope = ref('episode')
watch(() => props.episodeLabel, () => { scope.value = 'episode' })

const scopedAssets = computed(() => (
  scope.value === 'episode' && props.episodeAssetIds
    ? props.assets.filter(a => props.episodeAssetIds.has(a.id))
    : props.assets
))
const episodeCount = computed(() => (props.episodeAssetIds ? props.assets.filter(a => props.episodeAssetIds.has(a.id)).length : 0))

const counts = computed(() => ({
  all: scopedAssets.value.length,
  character: scopedAssets.value.filter(a => a.kind === 'character').length,
  scene: scopedAssets.value.filter(a => a.kind === 'scene').length,
  prop: scopedAssets.value.filter(a => a.kind === 'prop').length,
}))

const visibleAssets = computed(() => {
  if (subTab.value === 'wiring') return props.assets
  if (subTab.value === 'all') return scopedAssets.value
  return scopedAssets.value.filter(a => a.kind === subTab.value)
})

const missingImageCount = computed(() => (
  scopedAssets.value.filter(a => !a.image_url && (a.image_prompt || a.appearance)).length
))

function isScenePromptMismatched(asset) {
  if (asset?.kind !== 'scene') return false
  const p = String(asset.image_prompt || '').trim()
  if (!p) return false
  const scheme = props.project.locks?.sceneScheme || '二合一方案C++'
  if (scheme === '双图方案C+') {
    return /正交等轴测|圆头.*人偶|彩棋人偶/.test(p) || !/全图共\s*5\s*格|五宫格|左\s*2\/3/.test(p)
  }
  return /全图共\s*5\s*格|五宫格|左\s*2\/3/.test(p) && !/正交等轴测|圆头.*人偶|彩棋/.test(p)
}
const mismatchedSceneCount = computed(() => props.assets.filter(isScenePromptMismatched).length)
const sceneAssetCount = computed(() => props.assets.filter(a => a.kind === 'scene').length)

const selectedAsset = computed(() => props.assets.find(a => a.id === selectedId.value) || null)

// 切换到新资产时回到“资产设定”页签并收起接线单展开态
watch(selectedId, () => {
  editingWiring.value = false
})

function kindLabel(kind) {
  return kind === 'character' ? '角色' : kind === 'scene' ? '场景' : '道具'
}

function splitWiringTokens(text, fallback) {
  const src = String(text || fallback || '').trim()
  if (!src) return []
  return src.split(/[/、，,；;]+/).map(s => s.trim()).filter(Boolean).slice(0, 6)
}

function triggerUpload(asset) {
  uploadAssetId.value = asset.id
  uploadInput.value?.click()
}

function onFileChange(e) {
  const file = e.target.files?.[0]
  e.target.value = ''
  if (!file || !uploadAssetId.value) return
  const target = props.assets.find(a => a.id === uploadAssetId.value)
  if (target) emit('upload-image', { asset: target, file })
}

function onMoreCommand(cmd) {
  if (cmd === 'rewrite-scenes') emit('rewrite-scene-scheme')
  else if (cmd === 'rebuild') emit('generate-assets', true)
  else if (cmd === 'copy-wiring') emit('copy-wiring')
}
</script>

<template>
  <div class="ds-assets-wrap">
    <input ref="uploadInput" type="file" accept="image/png,image/jpeg,image/webp" hidden @change="onFileChange" />

    <!-- 工具栏：左侧分集切换 + 范围 + 分类标签，右侧批量出图 + 新增 + AI补齐 + 更多 -->
    <div class="ds-toolbar ds-toolbar-compact">
      <div class="ds-toolbar-main">
        <el-select
          v-if="episodes.length"
          :model-value="activeEpisodeId"
          size="small"
          class="ds-ep-select"
          @change="id => emit('switch-episode', id)"
        >
          <el-option
            v-for="ep in episodes"
            :key="ep.id"
            :value="ep.id"
            :label="`EP${String(ep.ep_no).padStart(3, '0')}: ${ep.title || `第 ${ep.ep_no} 集`}`"
          />
        </el-select>

        <div v-if="episodeAssetIds" class="ds-scope-switch" role="group" aria-label="显示范围">
          <button type="button" :class="{ 'is-active': scope === 'episode' }" :aria-pressed="scope === 'episode'" @click="scope = 'episode'">
            {{ episodeLabel }} <small>{{ episodeCount }}</small>
          </button>
          <button type="button" :class="{ 'is-active': scope === 'all' }" :aria-pressed="scope === 'all'" @click="scope = 'all'">
            全剧 <small>{{ assets.length }}</small>
          </button>
        </div>

        <div class="ds-seg-tabs" role="tablist">
          <button type="button" class="ds-seg-tab" :class="{ 'is-active': subTab === 'all' }" @click="subTab = 'all'">
            全部 <small>{{ counts.all }}</small>
          </button>
          <button type="button" class="ds-seg-tab" :class="{ 'is-active': subTab === 'character' }" @click="subTab = 'character'">
            角色 <small>{{ counts.character }}</small>
          </button>
          <button type="button" class="ds-seg-tab" :class="{ 'is-active': subTab === 'scene' }" @click="subTab = 'scene'">
            场景 <small>{{ counts.scene }}</small>
          </button>
          <button type="button" class="ds-seg-tab" :class="{ 'is-active': subTab === 'prop' }" @click="subTab = 'prop'">
            道具 <small>{{ counts.prop }}</small>
          </button>
        </div>

        <button
          type="button"
          class="ds-wiring-pill"
          :class="{ 'is-active': subTab === 'wiring' }"
          @click="subTab = subTab === 'wiring' ? 'all' : 'wiring'"
        >
          素材接线单
        </button>
      </div>

      <div class="ds-toolbar-actions">
        <el-button
          v-if="busyBatchAssets"
          type="danger"
          plain
          @click="emit('stop-batch-images')"
        >
          <IconPlayerStop :size="15" />停止批量
        </el-button>
        <el-button
          v-else-if="missingImageCount > 0"
          plain
          @click="emit('batch-images', scopedAssets)"
        >
          批量出图 ({{ missingImageCount }})
        </el-button>
        <el-button @click="emit('open-add', subTab === 'scene' || subTab === 'prop' ? subTab : 'character')">
          <IconPlus :size="15" />新增
        </el-button>
        <el-button type="primary" :loading="busyAssets" @click="emit('generate-assets', false)">
          <IconSparkles v-if="!busyAssets" :size="15" />{{ busyAssets ? '正在提取…' : (assets.length ? 'AI 补齐' : 'AI 提取资产') }}
        </el-button>
        <el-dropdown trigger="click" @command="onMoreCommand">
          <el-button class="ds-icon-btn" aria-label="更多操作" title="更多操作">
            <IconDots :size="16" />
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item v-if="sceneAssetCount" command="rewrite-scenes" :disabled="busyAssets">
                按当前方案原地重写场景提示词（不删资产）
              </el-dropdown-item>
              <el-dropdown-item v-if="assets.length" command="rebuild" :disabled="busyAssets">全量重拆（清空全剧，仅按本集重建）</el-dropdown-item>
              <el-dropdown-item command="copy-wiring" :disabled="!assets.length">复制接线单 Markdown</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </div>

    <div v-if="mismatchedSceneCount > 0 && !busyAssets" class="ds-scheme-mismatch-bar">
      <IconAlertTriangle :size="15" />
      <span>
        检测到 <strong>{{ mismatchedSceneCount }}</strong> 个场景提示词仍停留在旧方案，与当前「{{ project.locks?.sceneScheme }}」不一致（直接出图仍会沿用旧样式）。
      </span>
      <el-button size="small" type="warning" plain @click="emit('rewrite-scene-scheme')">
        按当前方案原地重写场景提示词
      </el-button>
    </div>

    <p v-if="busyAssets" class="ds-toolbar-note">正在处理资产提示词，大约需要 30 到 90 秒。</p>
    <p v-else-if="assetsError" class="ds-toolbar-note ds-error-text">提取失败：{{ assetsError }}</p>

    <!-- 接线单总表 -->
    <section v-if="subTab === 'wiring'" class="drama-panel">
      <div class="drama-panel-head">
        <div>
          <h3>素材接线单</h3>
          <span class="ds-muted-sub">每个图号对应哪张参考图。外部出图后点「传图」挂回来</span>
        </div>
        <el-button size="small" @click="emit('copy-wiring')"><IconCopy :size="14" />复制接线单 Markdown</el-button>
      </div>
      <div v-if="!assets.length" class="drama-empty"><p>还没有角色和场景，先点「AI 提取资产」。</p></div>
      <div v-else style="overflow:auto">
        <table class="drama-wiring-table">
          <thead>
            <tr>
              <th>图号</th>
              <th>资产名称</th>
              <th>类型</th>
              <th>只控制什么</th>
              <th>当前挂图</th>
              <th>不控制什么</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(a, idx) in assets" :key="a.id">
              <td><strong>@{{ a.extra?.assetNo || `图${idx + 1}` }}</strong></td>
              <td>{{ a.name }}</td>
              <td>{{ kindLabel(a.kind) }}</td>
              <td>{{ a.extra?.wiringControl || a.lock_phrase || '外观与轮廓' }}</td>
              <td>
                <img v-if="a.image_url" :src="a.image_url" :alt="a.name" class="ds-wiring-thumb" @click="emit('preview', a.image_url)" />
                <span v-else class="ds-muted-sub">待生成 / 上传</span>
              </td>
              <td>{{ a.extra?.wiringNotControl || '动作神态与动态运镜' }}</td>
              <td>
                <el-button size="small" text @click="triggerUpload(a)">传图</el-button>
                <el-button size="small" text @click="emit('copy', a.image_prompt, `${a.name} 提示词`)">复制</el-button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- 左 3 列纵向大图卡 + 右侧分 Tab 检查器 -->
    <div v-else class="ds-master-detail" :class="{ 'has-inspector': Boolean(selectedAsset) }">
      <div v-if="!visibleAssets.length" class="drama-empty" style="grid-column:1 / -1">
        <template v-if="scope === 'episode' && episodeAssetIds && assets.length">
          <p>{{ episodeLabel }}剧本里还没认出已有的{{ subTab === 'all' ? '角色和场景' : kindLabel(subTab) }}。点「AI 补齐」，或切到全剧查看。</p>
          <el-button size="small" @click="scope = 'all'">查看全剧 {{ assets.length }} 个</el-button>
        </template>
        <p v-else>这个分类下还没有内容，点「AI 提取资产」自动生成。</p>
      </div>

      <div v-else class="ds-asset-gallery">
        <article
          v-for="(asset, idx) in visibleAssets"
          :key="asset.id"
          class="ds-asset-card"
          :class="{ 'is-selected': selectedId === asset.id }"
          @click="selectedId = asset.id"
        >
          <div class="ds-asset-cover" :class="{ 'is-portrait': project.aspect_ratio === '9:16' && asset.kind !== 'character', 'is-empty': !asset.image_url }">
            <img v-if="asset.image_url" :src="asset.image_url" :alt="asset.name" @click.stop="emit('preview', asset.image_url)" />
            <div v-else class="ds-cover-empty">
              <IconPhoto :size="22" />
              <span>尚未出图</span>
            </div>
            <span class="ds-thumb-no">@{{ asset.extra?.assetNo || `图${idx + 1}` }}</span>
            <span class="ds-cover-kind" :class="`is-${asset.kind}`">{{ kindLabel(asset.kind) }}</span>
          </div>

          <div class="ds-asset-card-body">
            <div class="ds-asset-card-title">
              <strong>{{ asset.name }}</strong>
              <button
                v-if="asset.voice_desc || asset.extra?.voiceLabel"
                type="button"
                class="ds-voice-btn"
                :title="`复制音色描述：${asset.voice_desc || asset.extra?.voiceLabel}`"
                @click.stop="emit('copy', asset.voice_desc || asset.extra?.voiceLabel, `${asset.name} 音色描述`)"
              >
                <IconVolume :size="14" />
              </button>
            </div>
            <p class="ds-asset-card-desc">
              {{ asset.extra?.identityTriplet || asset.appearance || asset.outfit_or_layout || '点击编辑设定与生图提示词' }}
            </p>
          </div>

          <div class="ds-asset-card-foot" @click.stop>
            <el-button
              size="small"
              :type="asset.image_url ? 'primary' : ''"
              :loading="busyImageKeys.includes(`asset:${asset.id}`)"
              @click="emit('generate-image', asset)"
            >
              <component :is="asset.image_url ? IconRefresh : IconSparkles" v-if="!busyImageKeys.includes(`asset:${asset.id}`)" :size="14" />
              {{ asset.image_url ? '重绘' : '出图' }}
            </el-button>
            <el-button size="small" text title="上传本地参考图" aria-label="上传" @click="triggerUpload(asset)">
              <IconUpload :size="15" />
            </el-button>
            <el-button size="small" text class="ds-foot-end" title="复制生图提示词" aria-label="复制提示词" @click="emit('copy', asset.image_prompt, `${asset.name} 提示词`)">
              <IconCopy :size="15" />
            </el-button>
          </div>
        </article>
      </div>

      <!-- 右侧资产检查器：顶部预览 + 双 Tab + 固定底部操作栏 -->
      <aside v-if="selectedAsset" class="drama-panel ds-inspector ds-inspector-tabbed">
        <div class="drama-panel-head">
          <div class="drama-tags">
            <span class="drama-badge">@{{ selectedAsset.extra?.assetNo || '图?' }}</span>
            <h3>{{ selectedAsset.name }}</h3>
          </div>
          <div class="drama-head-actions">
            <el-button size="small" text type="danger" aria-label="删除资产" title="删除资产" @click="emit('delete-asset', selectedAsset); selectedId = ''">
              <IconTrash :size="15" />
            </el-button>
            <el-button size="small" text aria-label="关闭" @click="selectedId = ''"><IconX :size="15" /></el-button>
          </div>
        </div>

        <div class="ds-inspector-tabs" role="tablist">
          <button type="button" role="tab" :aria-selected="inspectorTab === 'profile'" :class="{ 'is-active': inspectorTab === 'profile' }" @click="inspectorTab = 'profile'">
            资产设定
          </button>
          <button type="button" role="tab" :aria-selected="inspectorTab === 'prompt'" :class="{ 'is-active': inspectorTab === 'prompt' }" @click="inspectorTab = 'prompt'">
            Prompt 与接线单
          </button>
        </div>

        <!-- Tab 1：资产设定（用 v-show 保留输入状态） -->
        <div v-show="inspectorTab === 'profile'" class="ds-inspector-body">
          <div class="ds-inspector-preview" :class="{ 'is-portrait': project.aspect_ratio === '9:16' && selectedAsset.kind !== 'character' }">
            <img v-if="selectedAsset.image_url" :src="selectedAsset.image_url" :alt="selectedAsset.name" @click="emit('preview', selectedAsset.image_url)" />
            <div v-else class="ds-inspector-empty">
              <span>尚未生成参考图</span>
              <el-button size="small" plain :loading="busyImageKeys.includes(`asset:${selectedAsset.id}`)" @click="emit('generate-image', selectedAsset)">
                <IconPhoto :size="14" />立即出图
              </el-button>
            </div>
          </div>

          <div class="drama-form-grid">
            <div class="drama-field">
              <label>图号</label>
              <el-input v-model="selectedAsset.extra.assetNo" />
            </div>
            <div class="drama-field">
              <label>资产名称</label>
              <el-input v-model="selectedAsset.name" />
            </div>

            <template v-if="selectedAsset.kind === 'character'">
              <div class="drama-field">
                <label>年龄锚</label>
                <el-input v-model="selectedAsset.extra.ageAnchor" />
              </div>
              <div class="drama-field">
                <label>体型骨相锚</label>
                <el-input v-model="selectedAsset.extra.bodyAnchor" />
              </div>
              <div class="drama-field is-full">
                <label>身份外观三件套</label>
                <el-input v-model="selectedAsset.extra.identityTriplet" type="textarea" :rows="2" />
              </div>
              <div class="drama-field is-full">
                <label>反漂移排异清单</label>
                <el-input v-model="selectedAsset.extra.antiDrift" type="textarea" :rows="2" />
              </div>
              <div class="drama-field">
                <label>英文音色速览（≤8词）</label>
                <el-input v-model="selectedAsset.extra.voiceLabel" />
              </div>
              <div class="drama-field">
                <label>跨镜连戏锁词</label>
                <el-input v-model="selectedAsset.lock_phrase" />
              </div>
              <div class="drama-field is-full">
                <label>英文 Voice Description（仅放投喂稿）</label>
                <el-input v-model="selectedAsset.voice_desc" type="textarea" :rows="2" />
              </div>
            </template>

            <div class="drama-field is-full">
              <label>{{ selectedAsset.kind === 'character' ? '外观特征描述' : '环境与空间布局' }}</label>
              <el-input v-model="selectedAsset.appearance" type="textarea" :rows="3" />
            </div>

            <!-- 接线单控制项胶囊预览 + 点击可展开编辑 -->
            <div class="drama-field is-full ds-wiring-box">
              <div class="ds-field-bar">
                <label>接线单控制项</label>
                <el-button size="small" text @click="editingWiring = !editingWiring">
                  {{ editingWiring ? '收起编辑' : '编辑' }}
                </el-button>
              </div>
              <div v-if="!editingWiring" class="ds-wiring-chips">
                <div class="ds-wiring-group">
                  <small>锁定控制（只控制什么）</small>
                  <div class="drama-tags">
                    <span
                      v-for="tag in splitWiringTokens(selectedAsset.extra.wiringControl, selectedAsset.lock_phrase || '外观与轮廓')"
                      :key="tag"
                      class="drama-badge"
                    >
                      {{ tag }}
                    </span>
                  </div>
                </div>
                <div class="ds-wiring-group">
                  <small>忽略控制（不控制什么）</small>
                  <div class="drama-tags">
                    <span
                      v-for="tag in splitWiringTokens(selectedAsset.extra.wiringNotControl, '动作神态与动态运镜')"
                      :key="tag"
                      class="drama-badge is-muted"
                    >
                      {{ tag }}
                    </span>
                  </div>
                </div>
              </div>
              <template v-else>
                <el-input v-model="selectedAsset.extra.wiringControl" placeholder="只控制什么，多项可用 / 分隔" />
                <el-input v-model="selectedAsset.extra.wiringNotControl" placeholder="不控制什么，多项可用 / 分隔" />
              </template>
            </div>

            <div class="drama-field is-full">
              <div class="drama-prompt-head">
                <button type="button" class="ds-link-btn" @click="inspectorTab = 'prompt'">
                  完整生图提示词（{{ (selectedAsset.image_prompt || '').length }} 字）→ 编辑
                </button>
                <el-button size="small" text @click="emit('copy', selectedAsset.image_prompt, '提示词')"><IconCopy :size="14" />复制</el-button>
              </div>
            </div>
          </div>
        </div>

        <!-- Tab 2：Prompt 与接线单 -->
        <div v-show="inspectorTab === 'prompt'" class="ds-inspector-body">
          <div class="drama-form-grid">
            <div class="drama-field is-full">
              <div class="drama-prompt-head">
                <span>完整自包含生图提示词（{{ (selectedAsset.image_prompt || '').length }} 字）</span>
                <el-button size="small" text @click="emit('copy', selectedAsset.image_prompt, '提示词')"><IconCopy :size="14" />复制</el-button>
              </div>
              <el-input v-model="selectedAsset.image_prompt" type="textarea" :rows="12" />
              <small class="ds-field-hint">生图与重绘将直接使用这段提示词（修改上方设定字段不会覆盖此处，如需调整请直接编辑本栏）。</small>
            </div>
            <div class="drama-field is-full">
              <label>接线单 · 只控制什么</label>
              <el-input v-model="selectedAsset.extra.wiringControl" />
            </div>
            <div class="drama-field is-full">
              <label>接线单 · 不控制什么</label>
              <el-input v-model="selectedAsset.extra.wiringNotControl" />
            </div>
          </div>
        </div>

        <div class="ds-inspector-foot">
          <el-button @click="emit('save-asset', selectedAsset)">
            <IconDeviceFloppy :size="15" />保存
          </el-button>
          <el-button
            type="primary"
            :loading="busyImageKeys.includes(`asset:${selectedAsset.id}`)"
            @click="emit('save-and-regenerate', selectedAsset)"
          >
            <IconRefresh v-if="!busyImageKeys.includes(`asset:${selectedAsset.id}`)" :size="15" />保存并重新生成
          </el-button>
        </div>
      </aside>
    </div>
  </div>
</template>
