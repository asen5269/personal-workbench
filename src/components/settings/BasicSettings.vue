<script setup>
import { reactive, ref, computed } from 'vue'
import { ElMessage } from 'element-plus'
import { IconUpload, IconRotate } from '@tabler/icons-vue'
import { branding, DEFAULT_BRAND_LOGO } from '../../state/branding.js'

const form = reactive({ name: branding.name, logo: branding.logo })
const error = ref('')
const logoInput = ref(null)

const isDirty = computed(() => form.name.trim() !== branding.name || form.logo !== branding.logo)
const isDefaultLogo = computed(() => form.logo === DEFAULT_BRAND_LOGO)

function uploadLogo(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  error.value = ''
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 2 * 1024 * 1024) {
    error.value = '请选择 2MB 以内的 PNG、JPG 或 WebP 图片'
    return
  }
  const reader = new FileReader()
  reader.onload = () => { form.logo = String(reader.result) }
  reader.onerror = () => { error.value = '图片读取失败' }
  reader.readAsDataURL(file)
}

function resetForm() {
  form.name = branding.name
  form.logo = branding.logo
  error.value = ''
}

function save() {
  const name = form.name.trim()
  if (!name) {
    error.value = '请填写工作台名称'
    return
  }
  error.value = ''
  try {
    localStorage.setItem('workbench-branding', JSON.stringify({ name, logo: form.logo }))
    Object.assign(branding, { name, logo: form.logo })
    ElMessage.success('基础配置已保存')
  } catch {
    error.value = '保存失败，浏览器存储空间可能不足'
  }
}
</script>

<template>
  <form class="stg-stack" @submit.prevent="save">
    <div class="stg-section">
      <div class="stg-section-head">
        <span class="stg-section-title">品牌标识</span>
      </div>
      <div class="stg-card">
        <div class="stg-row">
          <div class="stg-logo-cell">
            <div class="stg-logo-preview">
              <img v-if="form.logo" :src="form.logo" alt="工作台 Logo 预览" />
              <span v-else>{{ form.name.trim().slice(0, 1) || '磨' }}</span>
            </div>
            <div class="stg-row-text">
              <strong>工作台 Logo</strong>
              <span>显示在侧栏左上角；支持 PNG、JPG、WebP，最大 2MB</span>
            </div>
          </div>
          <div class="stg-row-control">
            <el-button @click="logoInput.click()"><IconUpload :size="15" />上传图片</el-button>
            <el-button v-if="!isDefaultLogo" text @click="form.logo = DEFAULT_BRAND_LOGO"><IconRotate :size="14" />恢复默认</el-button>
            <input ref="logoInput" type="file" accept="image/png,image/jpeg,image/webp" hidden @change="uploadLogo" />
          </div>
        </div>

        <div class="stg-row">
          <div class="stg-row-text">
            <strong>工作台名称</strong>
            <span>展示在侧栏顶部与窗口标题中，最多 16 个字</span>
          </div>
          <div class="stg-row-control is-wide">
            <el-input v-model="form.name" maxlength="16" show-word-limit placeholder="输入工作台名称" />
          </div>
        </div>
      </div>
    </div>

    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />

    <div class="stg-form-footer">
      <span class="stg-note">{{ isDirty ? '有未保存的更改' : '更改会保存在当前设备的本地存储中' }}</span>
      <div class="stg-form-footer-actions">
        <el-button v-if="isDirty" @click="resetForm">还原</el-button>
        <el-button type="primary" native-type="submit" :disabled="!isDirty">保存配置</el-button>
      </div>
    </div>
  </form>
</template>
