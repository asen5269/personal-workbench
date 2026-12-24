<script setup>
import { computed } from 'vue'
import {
  IconArrowLeft, IconPlus, IconListNumbers, IconSettings,
  IconMovie, IconPhoto, IconTrash, IconArrowRight, IconLayoutGrid,
} from '@tabler/icons-vue'
import DramaSeriesPlanView from './DramaSeriesPlanView.vue'
import DramaStyleView from './DramaStyleView.vue'

const props = defineProps({
  project: { type: Object, required: true },
  episodes: { type: Array, default: () => [] },
  assets: { type: Array, default: () => [] },
  activeTab: { type: String, default: 'episodes' }, // 'episodes' | 'plan' | 'style'
  episodeProgress: { type: Function, required: true },
  activeDirectorCard: { type: Object, default: null },
  directorCards: { type: Array, default: () => [] },
  previewBusyIds: { type: Array, default: () => [] },
  batchPreview: { type: Object, required: true },
  busyPlan: Boolean,
  busyPlanApply: Boolean,
  busyStyle: Boolean,
  busyLookdev: Boolean,
  busyRecommend: Boolean,
  recommendResult: { type: Object, default: null },
  visualForms: { type: Array, required: true },
  aspectRatios: { type: Array, required: true },
  promptLangs: { type: Array, required: true },
  videoModels: { type: Array, required: true },
  segmentTransitions: { type: Array, required: true },
  combatTiers: { type: Array, default: () => [] },
  charLayouts: { type: Array, required: true },
  sceneSchemes: { type: Array, required: true },
  visualBases: { type: Array, required: true },
  saveState: { type: String, default: 'saved' },
})

const emit = defineEmits([
  'back', 'update:activeTab', 'open-episode', 'add-episode', 'delete-episode',
  'generate-plan', 'apply-plan',
  'generate-style', 'save-style', 'select-card', 'generate-lookdev',
  'upload-lookdev', 'recommend', 'save-custom-card', 'delete-custom-card',
  'generate-card-preview', 'batch-generate-previews', 'stop-batch-previews',
  'upload-card-preview', 'copy', 'preview',
])

const totalShots = computed(() => props.episodes.reduce((s, e) => s + (Number(e.shot_count) || 0), 0))
const totalFrames = computed(() => props.episodes.reduce((s, e) => s + (Number(e.frame_count) || 0), 0))
const readyAssets = computed(() => props.assets.filter(a => Boolean(a.image_url)).length)
const planCount = computed(() => props.project.series_plan?.episodes?.length || 0)
const videoModelName = computed(() => {
  const val = props.project.locks?.videoModel || '2.5'
  const found = props.videoModels.find(m => m.value === val)
  return found?.name || `Seedance ${val}`
})

function epWordCount(ep) {
  return String(ep.script_md || '').replace(/\s+/g, '').length
}
</script>

<template>
  <div class="ds-hub">
    <!-- 顶部栏：返回列表 + 项目信息 + 三页签 + 保存状态 -->
    <header class="ds-topbar">
      <div class="ds-topbar-left">
        <button type="button" class="ds-back" title="返回项目列表" aria-label="返回项目列表" @click="emit('back')">
          <IconArrowLeft :size="17" />
        </button>
        <div class="ds-topbar-brand">
          <h2 class="ds-topbar-title">{{ project.title }}</h2>
          <small class="ds-topbar-sub">
            {{ videoModelName }} · {{ project.aspect_ratio }} · {{ project.locks?.visualBase || project.visual_form }}
            <template v-if="activeDirectorCard"> · {{ activeDirectorCard.name.split('（')[0] }}</template>
          </small>
        </div>
      </div>

      <nav class="ds-hub-tabs" aria-label="项目模块">
        <button
          type="button"
          class="drama-step-btn"
          :class="{ 'is-active': activeTab === 'episodes' }"
          @click="emit('update:activeTab', 'episodes')"
        >
          <IconMovie :size="15" />分集列表
          <small class="drama-step-count">{{ episodes.length }}</small>
        </button>
        <button
          type="button"
          class="drama-step-btn"
          :class="{ 'is-active': activeTab === 'plan' }"
          @click="emit('update:activeTab', 'plan')"
        >
          <IconListNumbers :size="15" />全剧规划
          <small v-if="planCount" class="drama-step-count">{{ planCount }}</small>
        </button>
        <button
          type="button"
          class="drama-step-btn"
          :class="{ 'is-active': activeTab === 'style' }"
          @click="emit('update:activeTab', 'style')"
        >
          <IconSettings :size="15" />项目设置与画风
        </button>
      </nav>

      <div class="drama-head-actions">
        <slot name="save-status" />
      </div>
    </header>

    <!-- 页签 1：分集列表与项目概览 -->
    <template v-if="activeTab === 'episodes'">
      <section class="drama-panel ds-hub-hero">
        <div class="ds-hub-cover" :class="{ 'is-empty': !project.style_bible?.lookdevImageUrl }">
          <img
            v-if="project.style_bible?.lookdevImageUrl"
            :src="project.style_bible.lookdevImageUrl"
            :alt="project.title"
            @click="emit('preview', project.style_bible.lookdevImageUrl)"
          />
          <div v-else class="ds-proj-poster">
            <IconPhoto :size="22" />
            <small>未出定调图</small>
          </div>
        </div>

        <div class="ds-hub-overview">
          <div class="ds-hub-stats">
            <div class="ds-hub-stat">
              <strong>{{ episodes.length }}</strong>
              <span>分集数</span>
            </div>
            <div class="ds-hub-stat">
              <strong>{{ readyAssets }} / {{ assets.length }}</strong>
              <span>全剧资产已出图</span>
            </div>
            <div class="ds-hub-stat">
              <strong>{{ totalFrames }} / {{ totalShots }}</strong>
              <span>首帧完成镜数</span>
            </div>
          </div>
          <p class="ds-hub-summary">
            {{ project.series_plan?.logline || project.idea_text || project.style_bible?.artDirection || '点击下方任意分集进入单集制片工作台，按「剧本 → 角色与场景 → 分镜首帧 → 投喂与交付」四步推进。' }}
          </p>
          <div class="ds-hub-quick-actions">
            <el-button type="primary" @click="emit('add-episode')">
              <IconPlus :size="15" />新增分集
            </el-button>
            <el-button @click="emit('update:activeTab', 'style')">
              <IconSettings :size="15" />调整导演锁与画风
            </el-button>
            <el-button @click="emit('update:activeTab', 'plan')">
              <IconListNumbers :size="15" />全剧分集规划
            </el-button>
          </div>
        </div>
      </section>

      <div class="ds-hub-ep-grid">
        <article
          v-for="ep in episodes"
          :key="ep.id"
          class="drama-panel ds-hub-ep-card"
          @click="emit('open-episode', ep.id)"
        >
          <div class="ds-hub-ep-head">
            <span class="ds-ep-code">EP{{ String(ep.ep_no).padStart(3, '0') }}</span>
            <span class="ds-ep-status" :class="{ 'is-done': episodeProgress(ep).done }">{{ episodeProgress(ep).label }}</span>
            <el-button
              v-if="episodes.length > 1"
              link
              type="danger"
              class="ds-hub-ep-del"
              aria-label="删除分集"
              @click.stop="emit('delete-episode', ep)"
            >
              <IconTrash :size="14" />
            </el-button>
          </div>

          <h3 class="ds-hub-ep-title">{{ ep.title || `第 ${ep.ep_no} 集` }}</h3>
          <p class="ds-hub-ep-desc">
            {{ ep.summary || (ep.source_text ? ep.source_text.slice(0, 90) : '暂无梗概，点击进入编写本集剧本') }}
          </p>

          <div class="ds-hub-ep-steps" :aria-label="episodeProgress(ep).summary">
            <span
              v-for="(stepName, idx) in ['剧本', '资产', '分镜', '投喂']"
              :key="stepName"
              class="ds-hub-step-dot"
              :class="{ 'is-on': episodeProgress(ep).steps[idx] }"
            >
              {{ stepName }}
            </span>
          </div>

          <div class="ds-hub-ep-foot">
            <span class="ds-muted-sub">
              <IconLayoutGrid :size="13" style="vertical-align:-2px;margin-right:3px" />{{ Number(ep.shot_count) || 0 }} 镜
              <template v-if="epWordCount(ep)"> · {{ epWordCount(ep) }} 字</template>
              <template v-if="ep.target_seconds"> · {{ ep.target_seconds }}s</template>
            </span>
            <el-button size="small" type="primary" plain>
              进入工作台<IconArrowRight :size="14" />
            </el-button>
          </div>
        </article>
      </div>
    </template>

    <!-- 页签 2：全剧规划 -->
    <DramaSeriesPlanView
      v-else-if="activeTab === 'plan'"
      :project="project"
      :episodes="episodes"
      :busy="busyPlan"
      :busy-apply="busyPlanApply"
      @generate="emit('generate-plan')"
      @apply="emit('apply-plan')"
      @open-episode="id => emit('open-episode', id)"
    />

    <!-- 页签 3：项目设置与画风 -->
    <DramaStyleView
      v-else-if="activeTab === 'style'"
      :project="project"
      :director-cards="directorCards"
      :preview-busy-ids="previewBusyIds"
      :batch-preview="batchPreview"
      :busy-style="busyStyle"
      :busy-lookdev="busyLookdev"
      :busy-recommend="busyRecommend"
      :recommend-result="recommendResult"
      :visual-forms="visualForms"
      :aspect-ratios="aspectRatios"
      :prompt-langs="promptLangs"
      :video-models="videoModels"
      :segment-transitions="segmentTransitions"
      :char-layouts="charLayouts"
      :scene-schemes="sceneSchemes"
      :visual-bases="visualBases"
      :combat-tiers="combatTiers"
      @generate-style="inst => emit('generate-style', inst)"
      @save-style="emit('save-style')"
      @select-card="(id, apply) => emit('select-card', id, apply)"
      @generate-lookdev="emit('generate-lookdev')"
      @upload-lookdev="file => emit('upload-lookdev', file)"
      @recommend="payload => emit('recommend', payload)"
      @save-custom-card="card => emit('save-custom-card', card)"
      @delete-custom-card="card => emit('delete-custom-card', card)"
      @generate-card-preview="payload => emit('generate-card-preview', payload)"
      @batch-generate-previews="list => emit('batch-generate-previews', list)"
      @stop-batch-previews="emit('stop-batch-previews')"
      @upload-card-preview="payload => emit('upload-card-preview', payload)"
      @copy="(text, label) => emit('copy', text, label)"
      @preview="url => emit('preview', url)"
    />
  </div>
</template>
