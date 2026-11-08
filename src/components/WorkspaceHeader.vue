<script setup>
import { ref, reactive, watch, computed } from 'vue'
import BackupSettings from './settings/BackupSettings.vue'
import EngineSettings from './settings/EngineSettings.vue'
import VaultSettings from './settings/VaultSettings.vue'
import ReminderSettings from './settings/ReminderSettings.vue'
import WallpaperSettings from './settings/WallpaperSettings.vue'
import { settingsRequest, paletteOpen, focusOpen } from '../state/ui.js'
import { ElPopover } from 'element-plus'
import FocusPanel from './FocusPanel.vue'
import { focus, remaining, clock, startFocusClock } from '../state/focus.js'
startFocusClock()
const focusVisible=computed(()=>focusOpen.value)
function setFocusVisible(v){focusOpen.value=v}
function openPalette(){paletteOpen.value=true}
import { ElMessage, ElTooltip } from 'element-plus'
import AppDialog from './AppDialog.vue'
import PlayerConfig from './PlayerConfig.vue'
const playerConfig=ref(null)
function savePlayer(){if(playerConfig.value?.save())settingsOpen.value=false}
import { branding } from '../state/branding.js'
import { themes, currentTheme as selected, setTheme } from '../state/theme.js'
import { IconLayoutSidebarLeftCollapse, IconLayoutSidebarLeftExpand, IconSearch, IconLockOpen, IconClock } from '@tabler/icons-vue'
import { vault, lock } from '../state/vault.js'
const isMac=/Mac|iPhone|iPad/.test(navigator.platform)
defineProps({menuCollapsed:Boolean})
defineEmits(['toggle-menu'])

function read(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback } catch { return fallback } }
const themeOpen = ref(false), settingsOpen = ref(false)
const config = reactive({ baseUrl:'', apiKey:'' })
const settingsTab=ref('basic'), basic=reactive({name:'',logo:''}), basicError=ref(''), logoInput=ref(null)
const settingsDirection=ref('forward')
const settingsTabs=[['basic','基础配置'],['api','API 配置'],['player','播放器'],['wallpaper','壁纸'],['backup','数据备份'],['engines','转换引擎'],['vault','密码加密'],['reminders','提醒']]
const tabOrder=settingsTabs.map(t=>t[0]), formTabs=['basic','api','player']
function selectSettings(value){if(value===settingsTab.value)return;settingsDirection.value=tabOrder.indexOf(value)>tabOrder.indexOf(settingsTab.value)?'forward':'back';settingsTab.value=value}
watch(settingsRequest,request=>{if(request){openSettings();settingsTab.value=tabOrder.includes(request.tab)?request.tab:'basic'}})
function uploadLogo(event){const file=event.target.files?.[0];event.target.value='';if(!file)return;basicError.value='';if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>2*1024*1024){basicError.value='请选择 2MB 以内的 PNG、JPG 或 WebP 图片';return}const reader=new FileReader();reader.onload=()=>{basic.logo=String(reader.result)};reader.onerror=()=>{basicError.value='图片读取失败'};reader.readAsDataURL(file)}
function saveBasic(){const name=basic.name.trim();if(!name){basicError.value='请填写工作台名称';return}try{localStorage.setItem('workbench-branding',JSON.stringify({name,logo:basic.logo}));Object.assign(branding,{name,logo:basic.logo});settingsOpen.value=false;ElMessage.success('基础配置已保存')}catch{basicError.value='保存失败，浏览器存储空间可能不足'}}
const configError = ref('')
function choose(id) { try { setTheme(id) } catch { ElMessage.error('主题已切换，但无法保存，请检查浏览器存储权限') } }
function openSettings() { Object.assign(config,{baseUrl:'',apiKey:''},read('workbench-openai',{})); Object.assign(basic,branding);settingsTab.value='basic';basicError.value='';configError.value=''; settingsOpen.value=true }
function saveConfig() {
  configError.value=''
  const baseUrl=config.baseUrl.trim().replace(/\/+$/,'')
  try { const url=new URL(baseUrl); if(!['http:','https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error() }
  catch { configError.value='请输入有效的 HTTP / HTTPS 接口地址，不含查询参数或账号密码'; return }
  if(!config.apiKey.trim()) { configError.value='请填写 API Key'; return }
  try { localStorage.setItem('workbench-openai',JSON.stringify({baseUrl,apiKey:config.apiKey.trim()})); settingsOpen.value=false; ElMessage.success('接口配置已保存') }
  catch { configError.value='保存失败，请检查浏览器存储权限' }
}
</script>

<template>
  <div class="workspace-header" aria-label="工作台工具栏">
    <div class="header-leading"><ElTooltip :content="menuCollapsed?'展开菜单':'收起菜单'" placement="bottom" :show-after="200"><button class="header-icon-button menu-toggle-icon" :aria-label="menuCollapsed?'展开菜单':'收起菜单'" :aria-expanded="!menuCollapsed" aria-controls="workspace-menu" @click="$emit('toggle-menu')"><component :is="menuCollapsed?IconLayoutSidebarLeftExpand:IconLayoutSidebarLeftCollapse" :size="19"/></button></ElTooltip><span class="header-caption"><span class="header-spark">✦</span> 给日常一点灵感</span></div>
    <button type="button" class="header-search" aria-label="全局搜索" aria-keyshortcuts="Control+K Meta+K" @click="openPalette"><IconSearch :size="16" aria-hidden="true"/><span>搜索或执行操作</span><kbd>{{isMac?'⌘':'Ctrl'}} K</kbd></button>
    <div class="workspace-header-actions">
      <ElPopover :visible="focusVisible" @update:visible="setFocusVisible" trigger="click" placement="bottom-end" :width="420" popper-class="focus-popover"><template #reference><button class="header-icon-button focus-button" :class="{'is-active':focus.phase!=='idle','is-break':focus.phase==='break'}" :aria-label="focus.phase==='idle'?'番茄钟':'番茄钟 '+clock(remaining)"><IconClock :size="18"/><span v-if="focus.phase!=='idle'">{{clock(remaining)}}</span></button></template><FocusPanel/></ElPopover>
      <ElTooltip v-if="vault.unlocked" content="密码已解锁，点击锁定" placement="bottom" :show-after="200"><button class="header-icon-button is-unlocked" aria-label="锁定密码" @click="lock()"><IconLockOpen :size="18"/></button></ElTooltip>
      <ElTooltip content="切换主题" placement="bottom" :show-after="200" :disabled="themeOpen"><button class="header-icon-button" aria-label="切换主题" @click="themeOpen=true"><svg viewBox="0 0 24 24" aria-hidden="true"><path :d="themes.find(t=>t.id===selected).icon" /></svg></button></ElTooltip>
      <ElTooltip content="设置" placement="bottom" :show-after="200" :disabled="settingsOpen"><button class="header-icon-button" aria-label="设置" @click="openSettings"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 3-1 3-3 1 1 3-2 2 2 2-1 3 3 1 1 3h6l1-3 3-1-1-3 2-2-2-2 1-3-3-1-1-3Z"/><circle cx="12" cy="12" r="3"/></svg></button></ElTooltip>
    </div>
  </div>
  <AppDialog v-model="themeOpen" title="让工作台，成为你的颜色" :description="`${themes.length} 套配色，即点即换。下次打开依然保留。`" :width="620">
    <div class="theme-options" role="group" aria-label="主题配色">
      <AppCard tag="button" v-for="t in themes" :key="t.id" class="theme-option" :data-theme="t.id" :class="{selected:selected===t.id}" :aria-pressed="selected===t.id" @click="choose(t.id)">
        <div class="theme-preview" aria-hidden="true"><div class="preview-sidebar"><svg viewBox="0 0 24 24"><path :d="t.icon"/></svg><i/><i/><i/></div><div class="preview-content"><span/><div><i/><i/><i/></div><b/></div><span class="theme-check" v-if="selected===t.id">✓</span></div>
        <div class="theme-option-label"><strong>{{t.name}}</strong><span class="theme-swatches" aria-hidden="true"><i class="swatch-accent"/><i class="swatch-soft"/><i class="swatch-page"/></span></div><small>{{t.note}}</small><span class="theme-selection">{{selected===t.id?'正在使用':'选择此主题'}}</span>
      </AppCard>
    </div>
    <template #footer><el-button type="primary" @click="themeOpen=false">完成</el-button></template>
  </AppDialog>
  <AppDialog v-model="settingsOpen" title="设置" :width="700">
    <div class="settings-layout"><nav class="settings-menu" aria-label="设置分类"><el-menu :default-active="settingsTab" @select="selectSettings"><el-menu-item v-for="t in settingsTabs" :key="t[0]" :index="t[0]">{{t[1]}}</el-menu-item></el-menu></nav>
    <Transition :name="'settings-'+settingsDirection" mode="out-in"><section :key="settingsTab" class="settings-content">
    <el-form v-if="settingsTab==='basic'" label-position="top" @submit.prevent="saveBasic">
      <el-form-item label="工作台 Logo"><div class="settings-logo-row"><div class="settings-logo-preview"><img v-if="basic.logo" :src="basic.logo" alt="Logo 预览"/><span v-else>{{basic.name.trim().slice(0,1)||'工'}}</span></div><div><el-button @click="logoInput.click()">上传图片</el-button><el-button v-if="basic.logo" text @click="basic.logo=''">恢复默认</el-button><p class="config-hint">PNG、JPG、WebP，最大 2MB</p></div><input ref="logoInput" type="file" accept="image/png,image/jpeg,image/webp" hidden @change="uploadLogo"/></div></el-form-item>
      <el-form-item label="工作台名称"><el-input v-model="basic.name" maxlength="16" show-word-limit placeholder="输入工作台名称"/></el-form-item><el-alert v-if="basicError" :title="basicError" type="error" :closable="false" show-icon/>
    </el-form>
    <PlayerConfig v-else-if="settingsTab==='player'" ref="playerConfig"/><BackupSettings v-else-if="settingsTab==='backup'"/><EngineSettings v-else-if="settingsTab==='engines'"/><VaultSettings v-else-if="settingsTab==='vault'"/><ReminderSettings v-else-if="settingsTab==='reminders'"/><WallpaperSettings v-else-if="settingsTab==='wallpaper'"/><el-form v-else label-position="top" @submit.prevent="saveConfig">
      
      <el-form-item label="接口地址（Base URL）"><el-input v-model="config.baseUrl" placeholder="https://your-provider.com/v1" autocomplete="off"/><p class="config-hint">填写服务商提供的基础地址，通常以 /v1 结尾。</p></el-form-item>
      <el-form-item label="API Key"><el-input v-model="config.apiKey" type="password" show-password placeholder="输入你的 API Key" autocomplete="new-password"/></el-form-item>
      <p class="config-storage-note">配置仅保存在当前浏览器；API Key 未加密，请在可信设备上使用。此处仅保存配置，不发起接口请求。</p>
      <el-alert v-if="configError" :title="configError" type="error" :closable="false" show-icon/>
    </el-form>
    </section></Transition></div>
    <template #footer><template v-if="formTabs.includes(settingsTab)"><el-button @click="settingsOpen=false">取消</el-button><el-button type="primary" @click="settingsTab==='basic'?saveBasic():settingsTab==='player'?savePlayer():saveConfig()">保存配置</el-button></template><el-button v-else type="primary" @click="settingsOpen=false">完成</el-button></template>
  </AppDialog>
</template>
