<script setup>
import { ElSwitch, ElCheckbox, ElRadioGroup, ElRadioButton, ElButton } from 'element-plus'
import { IconLayoutDashboard, IconRestore } from '@tabler/icons-vue'
import { islandSettings, ISLAND_KINDS, ISLAND_SKINS } from '../../state/island-settings.js'
import { DOCK_ITEMS, DOCK_MAX } from '../../state/island-dock.js'

function toggleDock(id, on) {
  const next = islandSettings.dock.filter(item => item !== id)
  if (on) next.push(id)
  if (next.length >= 1 && next.length <= DOCK_MAX) islandSettings.dock = DOCK_ITEMS.map(item => item.id).filter(item => next.includes(item))
}
</script>

<template>
  <div class="stg-stack">
    <div class="stg-banner">
      <span class="stg-banner-icon" aria-hidden="true"><IconLayoutDashboard :size="20" /></span>
      <div class="stg-banner-text">
        <strong>启用灵动岛</strong>
        <span>屏幕顶部的小胶囊，实时显示下载、语音转写、AI 生成、发布与提醒进度，点开可直接操作。</span>
      </div>
      <ElSwitch v-model="islandSettings.enabled" aria-label="显示灵动岛" />
    </div>

    <!-- 外观与位置 -->
    <div class="stg-section">
      <div class="stg-section-head">
        <span class="stg-section-title">外观与位置</span>
      </div>
      <div class="stg-card" :class="{ 'is-disabled': !islandSettings.enabled }">
        <div class="stg-row">
          <div class="stg-row-text">
            <strong>形态</strong>
            <span>刘海贴合屏幕顶边（拖离顶边自动转为圆角）；胶囊为悬浮圆角药丸，macOS / Windows 均可切换</span>
          </div>
          <div class="stg-row-control">
            <ElRadioGroup v-model="islandSettings.shape" size="small" class="island-shape-picker" aria-label="灵动岛形态">
              <ElRadioButton value="notch">刘海</ElRadioButton>
              <ElRadioButton value="capsule">胶囊</ElRadioButton>
            </ElRadioGroup>
          </div>
        </div>

        <div class="stg-row is-stack">
          <div class="stg-row-text">
            <strong>皮肤</strong>
            <span>毛玻璃用半透明底色模拟，悬浮云光晕随鼠标移动；有刘海的屏幕使用刘海形态时刘海区保持黑色</span>
          </div>
          <div class="island-skins" role="radiogroup" aria-label="灵动岛皮肤">
            <button
              v-for="[id, label, swatch] in ISLAND_SKINS"
              :key="id"
              type="button"
              role="radio"
              class="island-skin"
              :class="{ 'is-active': islandSettings.skin === id }"
              :aria-checked="islandSettings.skin === id"
              @click="islandSettings.skin = id"
            >
              <i :style="{ background: swatch }" />{{ label }}
            </button>
          </div>
        </div>

        <div class="stg-row">
          <div class="stg-row-text">
            <strong>屏幕位置</strong>
            <span>{{ islandSettings.position ? '当前已自定义位置；按住灵动岛或展开后的标题栏可随时拖动' : '当前位于默认顶部居中；按住灵动岛或展开后的标题栏可自由拖动' }}</span>
          </div>
          <div class="stg-row-control">
            <ElButton size="small" :disabled="!islandSettings.position" @click="islandSettings.position = null">
              <IconRestore :size="14" />重置居中
            </ElButton>
          </div>
        </div>
      </div>
    </div>

    <!-- 交互行为 -->
    <div class="stg-section">
      <div class="stg-section-head">
        <span class="stg-section-title">交互行为</span>
      </div>
      <div class="stg-card" :class="{ 'is-disabled': !islandSettings.enabled }">
        <div class="stg-row">
          <div class="stg-row-text">
            <strong>固定展开</strong>
            <span>展开后切换到其他窗口也不自动收起，需按 Esc 或点击「收起」</span>
          </div>
          <div class="stg-row-control">
            <ElSwitch v-model="islandSettings.pinned" aria-label="固定展开" />
          </div>
        </div>

        <div class="stg-row">
          <div class="stg-row-text">
            <strong>自动弹出</strong>
            <span>有新提醒、任务完成或失败时自动展开几秒再收回，不抢占当前窗口焦点</span>
          </div>
          <div class="stg-row-control">
            <ElSwitch v-model="islandSettings.peek" aria-label="自动弹出" />
          </div>
        </div>

        <div class="stg-row">
          <div class="stg-row-text">
            <strong>悬停展开</strong>
            <span>鼠标移到岛上即自动展开，移开后收起；关闭后改为点击展开</span>
          </div>
          <div class="stg-row-control">
            <ElSwitch v-model="islandSettings.hover" aria-label="悬停展开" />
          </div>
        </div>

        <div class="stg-row">
          <div class="stg-row-text">
            <strong>后台常驻（实验性）</strong>
            <span>关闭主窗口时隐藏到后台，灵动岛与任务继续运行；macOS 按 ⌘Q 彻底退出</span>
          </div>
          <div class="stg-row-control">
            <ElSwitch v-model="islandSettings.keepAlive" aria-label="关闭主窗口后继续运行" />
          </div>
        </div>
      </div>
    </div>

    <!-- 内容与快捷入口 -->
    <div class="stg-section">
      <div class="stg-section-head">
        <span class="stg-section-title">快捷菜单与活动</span>
      </div>
      <div class="stg-card" :class="{ 'is-disabled': !islandSettings.enabled }">
        <div class="stg-row is-stack">
          <div class="stg-row-text">
            <strong>快捷菜单（最多选 {{ DOCK_MAX }} 个）</strong>
            <span>灵动岛空闲时展开的 Dock 快捷入口，点击后主窗口跳转至对应页面</span>
          </div>
          <div class="island-dock-picks">
            <ElCheckbox
              v-for="item in DOCK_ITEMS"
              :key="item.id"
              :model-value="islandSettings.dock.includes(item.id)"
              :disabled="islandSettings.dock.includes(item.id) ? islandSettings.dock.length <= 1 : islandSettings.dock.length >= DOCK_MAX"
              @update:model-value="toggleDock(item.id, $event)"
            >
              <i class="dock-swatch" :style="{ background: item.color }" />{{ item.label }}
            </ElCheckbox>
          </div>
        </div>

        <div class="stg-row is-stack">
          <div class="stg-row-text">
            <strong>显示的活动</strong>
            <span>仅读取未读状态或数量，不读取消息内容。Mac 读取 Dock 角标；Windows 微信监测任务栏闪动，QQ 需开启系统通知</span>
          </div>
          <div class="island-kinds">
            <ElCheckbox v-for="[kind, label] in ISLAND_KINDS" :key="kind" v-model="islandSettings.kinds[kind]">{{ label }}</ElCheckbox>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.island-skins { display: flex; flex-wrap: wrap; gap: 8px; }
.island-skin {
  display: inline-flex; align-items: center; gap: 8px; height: 32px; padding: 0 12px 0 8px;
  border: 0; border-radius: 999px; background: var(--color-surface);
  box-shadow: inset 0 0 0 1px var(--color-line);
  color: var(--color-ink-2); font: inherit; font-size: 12.5px; cursor: pointer;
  transition: background-color 140ms, box-shadow 140ms, color 140ms;
}
.island-skin i { width: 16px; height: 16px; border-radius: 50%; box-shadow: inset 0 0 0 1px rgba(0, 0, 0, .14); }
.island-skin:hover { box-shadow: inset 0 0 0 1.5px var(--color-accent-line); opacity: 1; }
.island-skin.is-active {
  box-shadow: inset 0 0 0 1.5px var(--color-accent);
  background: var(--color-accent-soft); color: var(--color-accent-strong); font-weight: 600;
}
.island-skin:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }
.island-shape-picker { flex: none; flex-wrap: nowrap; }
.island-kinds, .island-dock-picks { display: flex; flex-wrap: wrap; gap: 6px 18px; }
.dock-swatch { display: inline-block; width: 11px; height: 11px; margin-right: 6px; vertical-align: -1px; border-radius: 3px; box-shadow: inset 0 0 0 1px rgba(0, 0, 0, .12); }
</style>
