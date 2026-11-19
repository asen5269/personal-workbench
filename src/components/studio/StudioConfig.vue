<script setup>
// 图片、视频生成的接口设置弹窗：OpenAI 协议的接口地址、API Key 和模型名称，只保存在当前浏览器。
import { reactive, watch } from 'vue'
import { ElMessage } from 'element-plus'
import AppDialog from '../AppDialog.vue'
import { readStudioConfig, saveStudioConfig, inheritedConfig, STUDIO_DEFAULT_MODEL } from '../../state/studio-config.js'

const props = defineProps({ modelValue: Boolean, kind: { type: String, required: true } })
const emit = defineEmits(['update:modelValue', 'saved'])
const label = { image: '图片生成', video: '视频生成' }
const hints = {
  image: '调用 {接口地址}/images/generations（带参考图时用 /images/edits）。常用模型：gpt-image-2、gpt-image-2.6-flare。',
  video: '调用 {接口地址}/videos（Sora 协议：创建、查询进度、下载内容）。常用模型：sora-2、sora-2-pro。',
}
const form = reactive({ baseUrl: '', apiKey: '', model: '' })
const error = reactive({ text: '' })

watch(() => props.modelValue, open => { if (open) { Object.assign(form, readStudioConfig(props.kind)); error.text = '' } })

function inherit() {
  const source = inheritedConfig(props.kind)
  if (!source.baseUrl || !source.apiKey) { ElMessage.warning('“设置 → API 配置”里还没有填写接口地址和 API Key'); return }
  form.baseUrl = source.baseUrl
  form.apiKey = source.apiKey
  if (!form.model) form.model = source.model
}

function save() {
  const baseUrl = form.baseUrl.trim().replace(/\/+$/, '')
  try { const url = new URL(baseUrl); if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error() } catch { error.text = '请填写有效的接口地址，例如 https://api.openai.com/v1'; return }
  const config = { baseUrl, apiKey: form.apiKey.trim(), model: form.model.trim() }
  if (!config.apiKey) { error.text = '请填写 API Key'; return }
  if (!config.model) { error.text = '请填写模型名称'; return }
  try { saveStudioConfig(props.kind, config) } catch { error.text = '保存失败：浏览器不允许写入本地存储'; return }
  emit('saved', config)
  emit('update:modelValue', false)
  ElMessage.success('接口配置已保存')
}
</script>

<template>
  <AppDialog :model-value="modelValue" :title="`${label[kind]}接口设置`" description="OpenAI 协议的接口，只保存在这台设备的浏览器里" :width="520" class="studio-sheet" @update:model-value="emit('update:modelValue', $event)">
    <el-form label-position="top" @submit.prevent="save">
      <el-form-item label="接口地址"><el-input v-model="form.baseUrl" placeholder="https://api.openai.com/v1" autocomplete="off" /></el-form-item>
      <el-form-item label="API Key"><el-input v-model="form.apiKey" type="password" show-password placeholder="输入你的 API Key" autocomplete="new-password" /></el-form-item>
      <el-form-item label="模型名称"><el-input v-model="form.model" :placeholder="STUDIO_DEFAULT_MODEL[kind]" autocomplete="off" /></el-form-item>
    </el-form>
    <el-alert v-if="error.text" :title="error.text" type="error" show-icon :closable="false" class="studio-config-error" />
    <p class="studio-config-note">{{ hints[kind] }}</p>
    <p class="studio-config-note">API Key 未加密，请在可信设备上使用。使用时 Key 会随请求发给本机后端，由它转发给上面的接口地址，不会保存到服务器。</p>
    <template #footer>
      <el-button text @click="inherit">沿用“API 配置”里的地址和 Key</el-button>
      <el-button @click="emit('update:modelValue', false)">取消</el-button>
      <el-button type="primary" @click="save">保存</el-button>
    </template>
  </AppDialog>
</template>

<style>
.studio-config-note { margin: 8px 0 0; font-size: 12px; line-height: 1.7; color: var(--color-muted); }
.studio-config-error { margin-top: 4px; }
</style>
