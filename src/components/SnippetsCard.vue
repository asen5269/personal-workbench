<script setup>
import { ref, reactive, computed, onMounted } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { IconClipboardText, IconPlus, IconCopy, IconPencil, IconTrash } from '@tabler/icons-vue'
import AppDialog from './AppDialog.vue'
import { copySnippet } from '../utils/clipboard.js'

// 总览里的「常用短语」：地址、发票抬头、常用回复、命令……点一下就复制。
const items = ref([]), state = ref('loading'), error = ref(''), query = ref('')
const editing = ref(null), form = reactive({ title: '', content: '' }), saving = ref(false)
async function api(url, options) {
  const response = await fetch(url, options)
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Error(data.error || '操作失败')
  return data
}
async function load() {
  try { items.value = await api('/api/snippets'); state.value = 'ready' }
  catch (e) { error.value = e.message; state.value = 'error' }
}
onMounted(load)
const visible = computed(() => {
  const q = query.value.trim().toLowerCase()
  return q ? items.value.filter(s => (s.title + ' ' + s.content).toLowerCase().includes(q)) : items.value
})
async function copy(s) { if (await copySnippet(s)) s.uses++ }
function edit(s) { editing.value = s || {}; Object.assign(form, { title: s?.title || '', content: s?.content || '' }) }
async function save() {
  if (saving.value) return
  saving.value = true
  try {
    const id = editing.value?.id
    const saved = await api('/api/snippets' + (id ? '/' + id : ''), { method: id ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) })
    if (id) Object.assign(items.value.find(s => s.id === id), saved)
    else items.value.push(saved)
    editing.value = null
  } catch (e) { ElMessage.error(e.message) }
  finally { saving.value = false }
}
async function remove() {
  const s = editing.value
  try {
    await ElMessageBox.confirm(`删除「${s.title}」？`, '删除短语', { confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning', confirmButtonClass: 'el-button--danger' })
    await api('/api/snippets/' + s.id, { method: 'DELETE' })
    items.value = items.value.filter(x => x.id !== s.id)
    editing.value = null
  } catch (e) { if (e !== 'cancel' && e !== 'close') ElMessage.error(e.message) }
}
</script>

<template>
  <section class="ov-card snippets-card" aria-labelledby="ov-snippets-title">
    <div class="ov-card-head">
      <h2 id="ov-snippets-title" class="ov-card-title"><IconClipboardText :size="17" aria-hidden="true" />常用短语</h2>
      <div class="ov-card-actions">
        <el-button text circle aria-label="添加短语" @click="edit()"><IconPlus :size="16" /></el-button>
      </div>
    </div>
    <p v-if="state === 'loading'" class="ov-empty" role="status">正在读取…</p>
    <div v-else-if="state === 'error'" class="ov-empty" role="alert"><span>{{ error }}</span><el-button text type="primary" @click="load">重试</el-button></div>
    <template v-else-if="items.length">
      <input v-if="items.length > 6" v-model="query" data-bare class="snippet-filter" placeholder="筛选短语" aria-label="筛选短语" />
      <ul class="snippet-list">
        <li v-for="s in visible" :key="s.id" class="snippet-row">
          <button type="button" class="snippet-copy" :title="s.content" @click="copy(s)">
            <span class="snippet-title">{{ s.title }}</span>
            <span class="snippet-preview">{{ s.content }}</span>
            <IconCopy :size="14" class="snippet-icon" aria-hidden="true" />
          </button>
          <button type="button" class="snippet-edit" :aria-label="'编辑 ' + s.title" @click="edit(s)"><IconPencil :size="14" /></button>
        </li>
      </ul>
      <p v-if="!visible.length" class="ov-empty">没有匹配的短语</p>
    </template>
    <div v-else class="ov-empty">
      <strong>常用的文字，点一下就复制</strong>
      <span>收货地址、发票抬头、邮箱签名、常用命令……</span>
      <el-button text type="primary" @click="edit()">添加第一条</el-button>
    </div>

    <AppDialog :model-value="!!editing" :title="editing?.id ? '编辑短语' : '新建短语'" :width="480" @update:model-value="!$event && (editing = null)">
      <el-form label-position="top" @submit.prevent="save">
        <el-form-item label="标题"><el-input v-model="form.title" maxlength="30" placeholder="例如：公司发票抬头" /></el-form-item>
        <el-form-item label="内容"><el-input v-model="form.content" type="textarea" :rows="5" maxlength="5000" show-word-limit placeholder="复制时得到的文字" /></el-form-item>
      </el-form>
      <p class="config-hint">也可以在全局搜索（Ctrl/⌘+K）里搜到短语，回车直接复制。</p>
      <template #footer>
        <el-button v-if="editing?.id" text type="danger" class="countdown-delete" @click="remove"><IconTrash :size="15" />删除</el-button>
        <el-button @click="editing = null">取消</el-button>
        <el-button type="primary" :loading="saving" :disabled="!form.title.trim() || !form.content.trim()" @click="save">保存</el-button>
      </template>
    </AppDialog>
  </section>
</template>
