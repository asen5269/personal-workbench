<script setup>
import { ref, computed, watch } from 'vue'
import { IconSparkles, IconPlus, IconCopy, IconPhoto, IconTrash, IconDeviceFloppy, IconUpload, IconX, IconEdit } from '@tabler/icons-vue'

const props = defineProps({
  project: { type: Object, required: true },
  assets: { type: Array, default: () => [] },
  busyAssets: Boolean,
  busyImageKeys: { type: Array, default: () => [] },
  assetsError: { type: String, default: '' },
  initialFilter: { type: String, default: 'all' }, // 'all' | 'character' | 'scene' | 'prop' | 'wiring'
  episodeAssetIds: { type: Object, default: null }, // Set：本集出场的资产
  episodeLabel: { type: String, default: '本集' },
})

const emit = defineEmits([
  'generate-assets', 'save-asset', 'delete-asset', 'open-add',
  'generate-image', 'upload-image', 'copy', 'copy-wiring', 'preview',
])

const subTab = ref(props.initialFilter || 'all')
watch(() => props.initialFilter, v => { if (v) subTab.value = v })

const selectedId = ref('')
const uploadAssetId = ref('')
const uploadInput = ref(null)

// 范围：本集出场 / 全剧共用。默认看本集，切分集时回到本集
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

// 接线单是全剧图号总表，始终看全部
const visibleAssets = computed(() => {
  if (subTab.value === 'wiring') return props.assets
  if (subTab.value === 'all') return scopedAssets.value
  return scopedAssets.value.filter(a => a.kind === subTab.value)
})

const selectedAsset = computed(() => props.assets.find(a => a.id === selectedId.value) || null)

function kindLabel(kind) {
  return kind === 'character' ? '角色' : kind === 'scene' ? '场景' : '道具'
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
</script>

<template>
  <div class="ds-assets-wrap">
    <input ref="uploadInput" type="file" accept="image/png,image/jpeg,image/webp" hidden @change="onFileChange" />

    <!-- 工具栏：分类在左，操作收拢在右 -->
    <div class="ds-toolbar ds-toolbar-stack">
      <div class="ds-toolbar-row">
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
          <button type="button" class="ds-seg-tab" :class="{ 'is-active': subTab === 'wiring' }" @click="subTab = 'wiring'">
            素材接线单
          </button>
        </div>

        <div class="ds-toolbar-actions">
          <el-button v-if="assets.length" text :disabled="busyAssets" @click="emit('generate-assets', true)">全量重拆</el-button>
          <el-button @click="emit('open-add', subTab === 'scene' || subTab === 'prop' ? subTab : 'character')">
            <IconPlus :size="15" />新增
          </el-button>
          <el-button type="primary" :loading="busyAssets" @click="emit('generate-assets', false)">
            <IconSparkles v-if="!busyAssets" :size="15" />{{ busyAssets ? '正在提取…' : (assets.length ? 'AI 补齐本集新角色' : 'AI 提取角色与场景') }}
          </el-button>
        </div>
      </div>

      <p v-if="busyAssets" class="ds-toolbar-note">正在按本集剧本提取角色、场景和道具的提示词，大约需要 30 到 90 秒。</p>
      <p v-else-if="assetsError" class="ds-toolbar-note ds-error-text">提取失败：{{ assetsError }}</p>
      <p v-else class="ds-toolbar-note">{{ scope === 'episode' && episodeAssetIds ? `只显示${episodeLabel}出场的：剧本里提到、分镜绑定或在本集新增的。` : '角色和场景全剧共用；' }}AI 只补上本集剧本里新出现的，已有的会保留。</p>
    </div>

    <!-- 接线单总表 -->
    <section v-if="subTab === 'wiring'" class="drama-panel">
      <div class="drama-panel-head">
        <div>
          <h3>素材接线单</h3>
          <span class="ds-muted-sub">每个图号对应哪张参考图。外部出图后点「传图」挂回来</span>
        </div>
        <el-button size="small" @click="emit('copy-wiring')"><IconCopy :size="14" />复制接线单 Markdown</el-button>
      </div>
      <div v-if="!assets.length" class="drama-empty"><p>还没有角色和场景，先点「AI 提取角色与场景」。</p></div>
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

    <!-- 资产提示词画廊 + 右侧检查器 -->
    <div v-else class="ds-master-detail" :class="{ 'has-inspector': Boolean(selectedAsset) }">
      <div v-if="!visibleAssets.length" class="drama-empty" style="grid-column:1 / -1">
        <template v-if="scope === 'episode' && episodeAssetIds && assets.length">
          <p>{{ episodeLabel }}剧本里还没认出已有的{{ subTab === 'all' ? '角色和场景' : kindLabel(subTab) }}。点「AI 补齐本集新角色」，或切到全剧查看。</p>
          <el-button size="small" @click="scope = 'all'">查看全剧 {{ assets.length }} 个</el-button>
        </template>
        <p v-else>这个分类下还没有内容，点「AI 提取角色与场景」自动生成。</p>
      </div>

      <div v-else class="ds-asset-gallery">
        <article
          v-for="(asset, idx) in visibleAssets"
          :key="asset.id"
          class="ds-asset-tile"
          :class="{ 'is-selected': selectedId === asset.id }"
          @click="selectedId = asset.id"
        >
          <div class="ds-asset-thumb" :class="{ 'is-portrait': project.aspect_ratio === '9:16' && asset.kind !== 'character' }">
            <img v-if="asset.image_url" :src="asset.image_url" :alt="asset.name" @click.stop="emit('preview', asset.image_url)" />
            <span v-else class="ds-thumb-placeholder">尚未出图</span>
            <span class="ds-thumb-no">@{{ asset.extra?.assetNo || `图${idx + 1}` }}</span>
          </div>

          <div class="ds-asset-info">
            <div class="ds-asset-title-row">
              <div class="drama-tags">
                <strong>{{ asset.name }}</strong>
                <span class="drama-badge is-muted">{{ kindLabel(asset.kind) }}</span>
                <span v-if="asset.extra?.voiceLabel" class="drama-badge">{{ asset.extra.voiceLabel }}</span>
              </div>
            </div>

            <p v-if="asset.extra?.identityTriplet || asset.appearance" class="ds-asset-sub">
              {{ asset.extra?.identityTriplet || asset.appearance }}
            </p>
            <p class="ds-prompt-excerpt">
              {{ asset.image_prompt || '暂无生图提示词，点击「编辑」补充。' }}
            </p>
          </div>

          <!-- 操作统一放在卡片底部一整行 -->
          <div class="ds-asset-actions" @click.stop>
            <el-button size="small" text title="编辑 10 项锚点档案" aria-label="编辑" @click="selectedId = asset.id"><IconEdit :size="14" /><span class="ds-act-label">编辑</span></el-button>
            <el-button size="small" text title="上传参考图" aria-label="传图" @click="triggerUpload(asset)"><IconUpload :size="14" /><span class="ds-act-label">传图</span></el-button>
            <el-button size="small" text title="复制生图提示词" aria-label="复制" @click="emit('copy', asset.image_prompt, `${asset.name} 提示词`)"><IconCopy :size="14" /><span class="ds-act-label">复制</span></el-button>
            <el-button
              size="small"
              type="primary"
              plain
              :loading="busyImageKeys.includes(`asset:${asset.id}`)"
              @click="emit('generate-image', asset)"
            >
              <IconPhoto :size="14" />出图
            </el-button>
          </div>
        </article>
      </div>

      <!-- 右侧资产详细档案检查器 -->
      <aside v-if="selectedAsset" class="drama-panel ds-inspector">
        <div class="drama-panel-head">
          <div class="drama-tags">
            <span class="drama-badge">@{{ selectedAsset.extra?.assetNo || '图?' }}</span>
            <h3>{{ selectedAsset.name }}</h3>
          </div>
          <div class="drama-head-actions">
            <el-button size="small" type="primary" @click="emit('save-asset', selectedAsset)"><IconDeviceFloppy :size="14" />保存</el-button>
            <el-button size="small" type="danger" plain @click="emit('delete-asset', selectedAsset); selectedId = ''"><IconTrash :size="14" /></el-button>
            <el-button size="small" text @click="selectedId = ''"><IconX :size="15" /></el-button>
          </div>
        </div>

        <div class="drama-form-grid">
          <div class="drama-field">
            <label>图号（@图N）</label>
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
            <el-input v-model="selectedAsset.appearance" type="textarea" :rows="2" />
          </div>
          <div class="drama-field is-full">
            <label>接线单 · 只控制什么</label>
            <el-input v-model="selectedAsset.extra.wiringControl" />
          </div>
          <div class="drama-field is-full">
            <label>接线单 · 不控制什么</label>
            <el-input v-model="selectedAsset.extra.wiringNotControl" />
          </div>
          <div class="drama-field is-full">
            <div class="drama-prompt-head">
              <span>完整自包含生图提示词（{{ (selectedAsset.image_prompt || '').length }} 字）</span>
              <el-button size="small" text @click="emit('copy', selectedAsset.image_prompt, '提示词')"><IconCopy :size="14" />复制</el-button>
            </div>
            <el-input v-model="selectedAsset.image_prompt" type="textarea" :rows="10" />
          </div>
        </div>
      </aside>
    </div>
  </div>
</template>
