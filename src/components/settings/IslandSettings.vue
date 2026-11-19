<script setup>
import { ElSwitch, ElCheckbox, ElRadioGroup, ElRadioButton } from 'element-plus'
import { IconLayoutDashboard } from '@tabler/icons-vue'
import { islandSettings, ISLAND_KINDS, ISLAND_SKINS } from '../../state/island-settings.js'
import { DOCK_ITEMS, DOCK_MAX } from '../../state/island-dock.js'

function toggleDock(id, on) {
  const next = islandSettings.dock.filter(item => item !== id)
  if (on) next.push(id)
  if (next.length >= 1 && next.length <= DOCK_MAX) islandSettings.dock = DOCK_ITEMS.map(item => item.id).filter(item => next.includes(item))
}
</script>

<template>
  <div class="reminder-settings island-settings">
    <div class="settings-panel">
      <IconLayoutDashboard :size="24" class="vault-state-icon" aria-hidden="true" />
      <div class="settings-panel-text">
        <strong>灵动岛</strong>
        <span>桌面端屏幕顶部的小胶囊，显示音乐、下载、语音转写、AI 改写、图片和视频生成、发布和提醒，点开可以直接操作。</span>
      </div>
      <ElSwitch v-model="islandSettings.enabled" aria-label="显示灵动岛" />
    </div>

    <el-form label-position="left" label-width="132px" class="reminder-form" :disabled="!islandSettings.enabled">
      <el-form-item label="形态">
        <div class="reminder-system">
          <ElRadioGroup v-model="islandSettings.shape" class="island-shape-picker" aria-label="灵动岛形态">
            <ElRadioButton value="notch">刘海</ElRadioButton>
            <ElRadioButton value="capsule">胶囊</ElRadioButton>
          </ElRadioGroup>
          <span>刘海：贴着屏幕顶边的黑条，有刘海的 Mac 上会把刘海包进去；胶囊：浮在屏幕顶部正中的圆角药丸。Windows 上总是胶囊</span>
        </div>
      </el-form-item>
      <el-form-item label="皮肤">
        <div class="island-skins" role="radiogroup" aria-label="灵动岛皮肤">
          <button v-for="[id, label, swatch] in ISLAND_SKINS" :key="id" type="button" role="radio" class="island-skin"
            :class="{ 'is-active': islandSettings.skin === id }" :aria-checked="islandSettings.skin === id" @click="islandSettings.skin = id">
            <i :style="{ background: swatch }" />{{ label }}
          </button>
        </div>
        <span class="island-dock-hint">毛玻璃用半透明底色模拟，透出背后的桌面但不模糊；悬浮云随正在播放的专辑封面换色，光晕跟着鼠标移动。有刘海的屏幕上用刘海形态时，刘海那一条保持黑色。</span>
      </el-form-item>
      <el-form-item label="歌词">
        <div class="island-lyric-switches">
          <div class="reminder-system">
            <ElSwitch v-model="islandSettings.lyrics" aria-label="展开时显示歌词" />
            <span>展开的音乐卡片下面显示当前这句歌词，有翻译会跟在后面</span>
          </div>
          <div class="reminder-system">
            <ElSwitch v-model="islandSettings.capsuleLyrics" aria-label="收起时显示一行歌词" />
            <span>收起时也显示一行歌词：胶囊形态替换歌名，刘海形态显示在刘海下面。只有网易云曲目有同步歌词</span>
          </div>
        </div>
      </el-form-item>
      <el-form-item label="固定展开">
        <div class="reminder-system">
          <ElSwitch v-model="islandSettings.pinned" aria-label="固定展开" />
          <span>打开后切换到别的窗口也不自动收起，按 Esc 或点“收起”才收起</span>
        </div>
      </el-form-item>
      <el-form-item label="自动弹出">
        <div class="reminder-system">
          <ElSwitch v-model="islandSettings.peek" aria-label="自动弹出" />
          <span>有新提醒、任务完成或失败时，岛会自己展开几秒再收回，不会抢走你正在用的窗口</span>
        </div>
      </el-form-item>
      <el-form-item label="悬停展开">
        <div class="reminder-system">
          <ElSwitch v-model="islandSettings.hover" aria-label="悬停展开" />
          <span>鼠标移到岛上就自动展开，移开后收起；不想误触就关掉，点一下也能展开</span>
        </div>
      </el-form-item>
      <el-form-item label="后台常驻">
        <div class="reminder-system">
          <ElSwitch v-model="islandSettings.keepAlive" aria-label="关闭主窗口后继续运行" />
          <span>关闭主窗口时只隐藏它，灵动岛和后台任务继续运行；从岛上的「工作台」或 Dock 图标回来，用岛上的「更多 → 退出」彻底退出（实验性）</span>
        </div>
      </el-form-item>
      <el-form-item label="快捷菜单">
        <div class="island-dock-picks">
          <ElCheckbox v-for="item in DOCK_ITEMS" :key="item.id" :model-value="islandSettings.dock.includes(item.id)"
            :disabled="islandSettings.dock.includes(item.id) ? islandSettings.dock.length <= 1 : islandSettings.dock.length >= DOCK_MAX"
            @update:model-value="toggleDock(item.id, $event)"><i class="dock-swatch" :style="{ background: item.color }" />{{ item.label }}</ElCheckbox>
        </div>
        <span class="island-dock-hint">灵动岛空闲时展开的快捷菜单，像 Dock 一样，鼠标靠近会放大。最多选 {{ DOCK_MAX }} 个，点击后主窗口跳到对应页面。</span>
      </el-form-item>
      <el-form-item label="显示的活动">
        <div class="island-kinds">
          <ElCheckbox v-for="[kind, label] in ISLAND_KINDS" :key="kind" v-model="islandSettings.kinds[kind]">{{ label }}</ElCheckbox>
        </div>
        <span class="island-dock-hint">只看有没有、有几条，不读消息内容；点岛上的“打开”切过去看。Mac：读 Dock 图标上的红色角标，不需要额外授权。Windows：微信看任务栏按钮有没有闪（只显示一个点，没有条数）；QQ 要在 QQ 设置里打开“Windows 系统通知”，第一次 Windows 会问一次是否允许读取通知。</span>
      </el-form-item>
    </el-form>
  </div>
</template>

<style scoped>
.island-lyric-switches { display: grid; gap: 6px; }
.island-skins { display: flex; flex-wrap: wrap; gap: 8px; }
.island-skin {
  display: inline-flex; align-items: center; gap: 8px; height: 32px; padding: 0 12px 0 8px; border: 1px solid var(--color-border, rgba(0, 0, 0, .12));
  border-radius: 16px; background: transparent; color: inherit; font: inherit; font-size: 13px; cursor: pointer;
  transition: border-color 160ms, background 160ms, box-shadow 160ms;
}
.island-skin i { width: 18px; height: 18px; border-radius: 50%; box-shadow: inset 0 0 0 1px rgba(0, 0, 0, .14); }
.island-skin:hover { border-color: var(--color-accent); }
.island-skin.is-active { border-color: var(--color-accent); box-shadow: 0 0 0 1px var(--color-accent); background: color-mix(in srgb, var(--color-accent) 8%, transparent); }
.island-skin:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }
/* 和右边的说明文字放在同一行时不许被挤窄，否则两个按钮会竖着叠起来 */
.island-shape-picker { flex: none; flex-wrap: nowrap; }
.island-kinds, .island-dock-picks { display: flex; flex-wrap: wrap; gap: 4px 16px; }
.dock-swatch { display: inline-block; width: 12px; height: 12px; margin-right: 6px; vertical-align: -1px; border-radius: 3.5px; box-shadow: inset 0 0 0 1px rgba(0, 0, 0, .12); }
.island-dock-hint { display: block; width: 100%; margin-top: 4px; font-size: 12px; color: var(--color-muted); }
</style>
