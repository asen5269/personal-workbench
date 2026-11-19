<script setup>
import { isImeEnter } from '../utils/ime.js'
import { computed, onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox, ElSkeleton, ElPagination, ElUpload } from 'element-plus'
import { IconChevronDown, IconCopy, IconPlus, IconQrcode, IconSearch, IconUsers } from '@tabler/icons-vue'

const defaultSources = ['朋友介绍', '线下', '微信', '抖音', '小红书', '其他']
const empty = () => ({ name: '', phones: [''], wechats: [{ account: '', qr: '' }],
  source: '', sourceDetail: '', notes: '', tagIds: [] })
const customers = ref([]), tags = ref([])
const query = ref(''), source = ref(''), tag = ref('')
const creating = ref(false)
const mode = ref('list'), selected = ref(null), form = ref(empty())
const loading = ref(true), busy = ref(false), error = ref('')
const showNewTag = ref(false), showExtras = ref(false), triedSave = ref(false)
const duplicates = ref([]), qrPreview = ref(''), newTag = ref('')
watch(() => [form.value.phones, form.value.wechats.map(item => item.account)], () => { duplicates.value = [] }, { deep: true })
const hasContact = computed(() => Boolean(form.value.name.trim() ||
  form.value.phones.some(phone => phone.trim()) ||
  form.value.wechats.some(wechat => wechat.account.trim())))
const names = computed(() => new Map(tags.value.map(item => [item.id, item.name])))
const sources = computed(() => [...new Set([...defaultSources, ...customers.value.map(item => item.source).filter(Boolean)])])
const label = item => item.name || item.phones[0] || item.wechats.find(wechat => wechat.account)?.account || '未命名客户'
const visible = computed(() => {
  const term = query.value.trim().toLowerCase()
  return customers.value.filter(item =>
    (!source.value || item.source === source.value) && (!tag.value || item.tagIds.includes(tag.value)) &&
    (!term || [item.name, item.notes, ...item.phones, ...item.wechats.map(wechat => wechat.account)]
      .some(value => value.toLowerCase().includes(term)) ||
      (/^\d+$/.test(term) && item.phones.some(phone => phone.replace(/\D/g, '').includes(term)))))
})
const page = ref(1)
const pageSize = 20
const pageRows = computed(() => visible.value.slice((page.value - 1) * pageSize, page.value * pageSize))
watch([query, source, tag], () => { page.value = 1 })
watch(() => visible.value.length, count => { page.value = Math.min(page.value, Math.max(1, Math.ceil(count / pageSize))) })

async function api(path, method = 'GET', body) {
  const response = await fetch('/api/' + path, {
    method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Object.assign(new Error(data.error || '请求失败，请检查工作台服务'), { duplicates: data.duplicates })
  return data
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api('customers')
    customers.value = data.customers
    tags.value = data.tags
  } catch (err) {
    error.value = err.message
  } finally {
    loading.value = false
  }
}
onMounted(load)

async function openCustomer(id) {
  busy.value = true
  try {
    selected.value = await api('customers/' + id)
    creating.value = false
    mode.value = 'detail'
    duplicates.value = []
  } catch (err) {
    ElMessage.error(err.message)
  } finally {
    busy.value = false
  }
}

function edit(item = null) {
  selected.value = item
  form.value = item ? {
    ...item, phones: item.phones.length ? [...item.phones] : [''],
    wechats: item.wechats.length ? item.wechats.map(wechat => ({ ...wechat })) : [{ account: '', qr: '' }],
    tagIds: [...item.tagIds],
  } : empty()
  showExtras.value = Boolean(item?.phones.length > 1 || item?.wechats.length > 1 || item?.sourceDetail)
  duplicates.value = []
  newTag.value = ''
  showNewTag.value = false
  triedSave.value = false
  creating.value = !item
  if (item) mode.value = 'edit'
}

async function save() {
  if (busy.value) return
  triedSave.value = true
  if (!hasContact.value) {
    document.getElementById('customer-name')?.focus()
    return
  }
  busy.value = true
  duplicates.value = []
  try {
    const body = {
      name: form.value.name, phones: form.value.phones, wechats: form.value.wechats,
      source: form.value.source, sourceDetail: form.value.sourceDetail, notes: form.value.notes,
      tagIds: form.value.tagIds,
    }
    const id = selected.value?.id
    const path = id ? 'customers/' + id : 'customers'
    const method = id ? 'PUT' : 'POST'
    const result = await api(path, method, body).catch(async err => {
      if (!err.duplicates?.length) throw err
      duplicates.value = err.duplicates
      const confirmed = await ElMessageBox.confirm(
        '已有客户使用相同的手机号或微信号。确定仍要保存这份客户档案吗？',
        '确认保存客户',
        {
          type: 'warning', confirmButtonText: '仍然保存', cancelButtonText: '返回修改',
          autofocus: false, closeOnClickModal: false,
        },
      ).then(() => true, () => false)
      if (!confirmed) return null
      return api(path, method, { ...body, allowDuplicate: true })
    })
    if (!result) return
    ElMessage.success('客户档案已保存')
    const wasCreating = creating.value
    if (wasCreating) back()
    await load()
    if (!wasCreating) await openCustomer(result.id)
  } catch (err) {
    ElMessage.error(err.message)
  } finally {
    busy.value = false
  }
}

async function remove() {
  try {
    await ElMessageBox.confirm(`删除「${label(selected.value)}」的客户档案？`, '删除客户', {
      type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消',
    })
    busy.value = true
    await api('customers/' + selected.value.id, 'DELETE')
    back()
    await load()
    ElMessage.success('客户档案已删除')
  } catch (err) {
    if (err !== 'cancel' && err !== 'close') ElMessage.error(err.message)
  } finally {
    busy.value = false
  }
}

function cancelEdit() {
  if (creating.value) {
    back()
    return
  }
  duplicates.value = []
  mode.value = 'detail'
}

function back() {
  creating.value = false
  duplicates.value = []
  mode.value = 'list'
  selected.value = null
}

async function saveTag(name, id = '', attach = false) {
  if (busy.value || !name.trim() || (attach && form.value.tagIds.length >= 30)) return
  busy.value = true
  try {
    const item = await api(id ? 'customer-tags/' + id : 'customer-tags', id ? 'PUT' : 'POST', { name })
    tags.value = [...tags.value.filter(tag => tag.id !== item.id), item].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    if (attach && !form.value.tagIds.includes(item.id)) form.value.tagIds.push(item.id)
    newTag.value = ''
  } catch (err) {
    ElMessage.error(err.message)
  } finally {
    busy.value = false
  }
}

async function renameTag(item) {
  try {
    const { value } = await ElMessageBox.prompt('改名后，使用此标签的客户档案会同步显示新名称。', '重命名标签', {
      inputValue: item.name, inputValidator: value => !!value?.trim() || '请输入标签名称',
      confirmButtonText: '保存', cancelButtonText: '取消',
    })
    await saveTag(value, item.id)
  } catch (err) {
    if (err !== 'cancel' && err !== 'close') ElMessage.error(err.message)
  }
}

function uploadQr(uploadFile, wechat) {
  const file = uploadFile.raw
  if (!file) return
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 512 * 1024) {
    ElMessage.error('请选择 512 KB 以内的 PNG、JPEG 或 WebP 图片')
    return
  }
  const reader = new FileReader()
  reader.onload = () => { wechat.qr = reader.result }
  reader.onerror = () => ElMessage.error('无法读取二维码图片')
  reader.readAsDataURL(file)
}

async function copy(value) {
  try {
    await navigator.clipboard.writeText(value)
    ElMessage.success('已复制')
  } catch {
    ElMessage.error('无法访问剪贴板，请选中文本后复制')
  }
}
</script>

<template>
  <section class="customers-page">
    <header class="customers-heading">
      <h1>客户管理</h1>
      <div class="customer-actions">
        <el-button @click="mode = 'tags'">管理标签</el-button>
        <el-button type="primary" :icon="IconPlus" @click="edit()">新增客户</el-button>
      </div>
    </header>

    <div class="customer-toolbar">
      <el-input v-model="query" clearable :prefix-icon="IconSearch" placeholder="搜索姓名、手机号、微信号或备注" aria-label="搜索客户" />
      <el-select v-model="source" clearable placeholder="全部来源" aria-label="按来源筛选">
        <el-option v-for="item in sources" :key="item" :label="item" :value="item" />
      </el-select>
      <el-select v-model="tag" filterable clearable placeholder="全部标签" aria-label="按标签筛选">
        <el-option v-for="item in tags" :key="item.id" :label="item.name" :value="item.id" />
      </el-select>
    </div>
    <el-skeleton v-if="loading" :rows="5" animated />
    <div v-else-if="error" role="alert">{{ error }} <el-button link @click="load">重试</el-button></div>
    <div v-else-if="!visible.length" class="customer-empty">
      <IconUsers :size="30" aria-hidden="true" />
      <strong>{{ customers.length ? '没有符合条件的客户' : '还没有客户档案' }}</strong>
      <span>{{ customers.length ? '试试其他关键词，或清除筛选。' : '知道姓名、手机号或微信号中的任意一项，就可以建档。' }}</span>
      <el-button v-if="customers.length" @click="query = ''; source = ''; tag = ''">清除筛选</el-button>
      <el-button v-else type="primary" @click="edit()">新增客户</el-button>
    </div>
    <template v-else>
      <el-table :data="pageRows" row-key="id" class="customer-table">
        <el-table-column label="客户" min-width="120">
          <template #default="{ row }"><el-button link type="primary" :disabled="busy" @click="openCustomer(row.id)">{{ label(row) }}</el-button></template>
        </el-table-column>
        <el-table-column label="常用手机号" min-width="120">
          <template #default="{ row }">{{ row.phones[0] || '—' }}</template>
        </el-table-column>
        <el-table-column label="常用微信号" min-width="120" show-overflow-tooltip>
          <template #default="{ row }">{{ row.wechats[0]?.account || '—' }}</template>
        </el-table-column>
        <el-table-column prop="source" label="来源" min-width="80" />
        <el-table-column label="标签" min-width="120">
          <template #default="{ row }">
            <div class="customer-tags"><el-tag v-for="id in row.tagIds" :key="id" size="small" effect="plain">{{ names.get(id) }}</el-tag></div>
          </template>
        </el-table-column>
        <el-table-column label="最近更新" min-width="100">
          <template #default="{ row }">{{ new Date(row.updated).toLocaleDateString('zh-CN') }}</template>
        </el-table-column>
      </el-table>
      <footer class="customer-pagination">
        <span>共 {{ visible.length }} 位客户</span>
        <el-pagination v-if="visible.length > pageSize" v-model:current-page="page" :page-size="pageSize" :total="visible.length" layout="prev, pager, next" />
      </footer>
    </template>
    <el-dialog
      v-if="mode === 'tags'" :model-value="true" title="管理标签" width="min(520px, 94vw)"
      append-to-body align-center :show-close="!busy" :close-on-click-modal="!busy" :close-on-press-escape="!busy"
      @update:model-value="value => { if (!value && !busy) back() }"
    >
      <div class="customer-form">
        <form class="customer-inline" @submit.prevent="saveTag(newTag)">
          <el-input v-model="newTag" aria-label="新标签名称" placeholder="例如 星海科技、老客户" maxlength="40" />
          <el-button type="primary" native-type="submit" :loading="busy">新建标签</el-button>
        </form>
        <p v-if="!tags.length" class="customer-muted">还没有标签，可用标签按组织、地区或客户类型分组。</p>
        <ul v-else class="customer-tag-list">
          <li v-for="item in tags" :key="item.id">
            <span>{{ item.name }}</span>
            <el-button link type="primary" :disabled="busy" @click="renameTag(item)">重命名</el-button>
          </li>
        </ul>
      </div>
    </el-dialog>

    <el-dialog
      v-if="mode === 'detail'" :model-value="true" :title="label(selected)" width="min(680px, 94vw)"
      append-to-body align-center :show-close="!busy" :close-on-click-modal="!busy" :close-on-press-escape="!busy"
      @update:model-value="value => { if (!value && !busy) back() }"
    >
      <template #header="{ titleId, titleClass }">
        <span class="customer-detail-kicker">客户档案</span>
        <h2 :id="titleId" :class="[titleClass, 'customer-detail-name']">{{ label(selected) }}</h2>
      </template>
      <div class="customer-detail">
        <section aria-labelledby="customer-detail-contact">
          <h3 id="customer-detail-contact">联系方式</h3>
          <dl class="customer-contact-list">
            <div class="customer-contact-group">
              <dt>手机号</dt>
              <dd>
                <div v-for="(phone, i) in selected.phones" :key="i" class="customer-contact-row">
                  <div class="customer-contact-value">
                    <span>{{ phone }}</span>
                    <el-tag v-if="i === 0 && selected.phones.length > 1" size="small" effect="plain">常用</el-tag>
                  </div>
                  <el-button text :icon="IconCopy" :aria-label="`复制手机号 ${i + 1}`" @click="copy(phone)" />
                </div>
                <span v-if="!selected.phones.length" class="customer-detail-empty">未填写</span>
              </dd>
            </div>
            <div class="customer-contact-group">
              <dt>微信</dt>
              <dd>
                <div v-for="(wechat, i) in selected.wechats" :key="i" class="customer-contact-row">
                  <div class="customer-contact-value">
                    <span>{{ wechat.account || '微信二维码' }}</span>
                    <el-tag v-if="i === 0 && selected.wechats.length > 1" size="small" effect="plain">常用</el-tag>
                  </div>
                  <div class="customer-contact-actions">
                    <el-button v-if="wechat.qr" text :icon="IconQrcode" :aria-label="`查看微信二维码 ${i + 1}`" @click="qrPreview = wechat.qr" />
                    <el-button v-if="wechat.account" text :icon="IconCopy" :aria-label="`复制微信号 ${i + 1}`" @click="copy(wechat.account)" />
                  </div>
                </div>
                <span v-if="!selected.wechats.length" class="customer-detail-empty">未填写</span>
              </dd>
            </div>
          </dl>
        </section>

        <section class="customer-detail-profile" aria-labelledby="customer-detail-profile">
          <h3 id="customer-detail-profile">档案信息</h3>
          <dl class="customer-detail-meta">
            <div>
              <dt>来源</dt>
              <dd :class="{ 'customer-detail-empty': !selected.source && !selected.sourceDetail }">
                {{ [selected.source, selected.sourceDetail].filter(Boolean).join(' · ') || '未填写' }}
              </dd>
            </div>
            <div>
              <dt>标签</dt>
              <dd class="customer-tags">
                <el-tag v-for="id in selected.tagIds" :key="id" effect="plain">{{ names.get(id) }}</el-tag>
                <span v-if="!selected.tagIds.length" class="customer-detail-empty">未分组</span>
              </dd>
            </div>
          </dl>
        </section>

        <section v-if="selected.notes" class="customer-detail-notes" aria-labelledby="customer-detail-notes">
          <h3 id="customer-detail-notes">备注</h3>
          <p class="customer-notes">{{ selected.notes }}</p>
        </section>
      </div>
      <template #footer>
        <div class="customer-detail-footer">
          <el-button type="danger" link :disabled="busy" @click="remove">删除客户</el-button>
          <el-button type="primary" :disabled="busy" @click="edit(selected)">编辑客户</el-button>
        </div>
      </template>
    </el-dialog>

    <el-dialog
      v-if="creating || mode === 'edit'" :model-value="true" :title="creating ? '新增客户' : '编辑客户'"
      width="min(600px, 94vw)" append-to-body align-center :close-on-click-modal="false"
      :close-on-press-escape="!busy" :show-close="!busy"
      @update:model-value="value => { if (!value && !busy) cancelEdit() }"
    >
      <el-form id="customer-editor" :model="form" label-position="top" class="customer-editor" :disabled="busy" @submit.prevent="save()">
        <p id="customer-contact-hint" class="customer-editor-hint" :class="{ 'is-error': triedSave && !hasContact }" aria-live="polite">
          {{ triedSave && !hasContact ? '请先填写姓名、手机号或微信号' : '姓名、手机号或微信号，填一项即可建档。' }}
        </p>

        <div class="customer-editor-grid">
          <el-form-item label="姓名 / 称呼" for="customer-name">
            <el-input id="customer-name" v-model="form.name" aria-describedby="customer-contact-hint" maxlength="100" placeholder="例如 王老师" />
          </el-form-item>
          <el-form-item label="手机号" for="customer-phone">
            <el-input id="customer-phone" v-model="form.phones[0]" type="tel" maxlength="40" placeholder="常用手机号" />
          </el-form-item>
        </div>

        <el-form-item v-for="(wechat, i) in form.wechats" v-show="i === 0 || showExtras" :key="i" :label="i === 0 ? '微信号' : `微信号 ${i + 1}`">
          <div class="customer-editor-row">
            <el-input v-model="wechat.account" maxlength="100" :aria-label="`微信号 ${i + 1}`" :placeholder="i === 0 ? '常用微信号' : '其他微信号'" />
            <template v-if="wechat.qr">
              <el-button plain :icon="IconQrcode" @click="qrPreview = wechat.qr">预览二维码</el-button>
              <el-button link type="danger" @click="wechat.qr = ''">移除图片</el-button>
            </template>
            <el-upload v-else accept="image/png,image/jpeg,image/webp" :auto-upload="false"
              :show-file-list="false" :disabled="busy" :on-change="file => uploadQr(file, wechat)">
              <el-button plain :icon="IconQrcode" :aria-label="`上传微信二维码 ${i + 1}`">上传二维码</el-button>
            </el-upload>
            <template v-if="i > 0">
              <el-button link @click="form.wechats.unshift(...form.wechats.splice(i, 1))">设为常用</el-button>
              <el-button link type="danger" @click="form.wechats.splice(i, 1)">移除微信号</el-button>
            </template>
          </div>
        </el-form-item>

        <div class="customer-editor-grid">
          <el-form-item label="来源" for="customer-source">
            <el-select id="customer-source" v-model="form.source" clearable filterable allow-create default-first-option placeholder="选择或输入来源">
              <el-option v-for="item in sources" :key="item" :label="item" :value="item" />
            </el-select>
          </el-form-item>
          <el-form-item label="标签">
            <div class="customer-editor-row">
              <el-select v-model="form.tagIds" aria-label="标签" multiple filterable collapse-tags collapse-tags-tooltip :multiple-limit="30" placeholder="选择标签">
                <el-option v-for="item in tags" :key="item.id" :label="item.name" :value="item.id" />
              </el-select>
              <el-button link type="primary" :icon="IconPlus" aria-label="新建标签" :aria-expanded="showNewTag"
                aria-controls="customer-new-tag" @click="showNewTag = !showNewTag">新建</el-button>
            </div>
          </el-form-item>
        </div>
        <Transition name="customer-reveal">
          <div v-show="showNewTag" id="customer-new-tag" class="customer-editor-row customer-editor-inset">
            <el-input v-model="newTag" maxlength="40" placeholder="新标签名称" aria-label="新标签名称" @keydown.enter="e => { if (isImeEnter(e)) return; e.preventDefault(); saveTag(newTag, '', true) }" />
            <el-button plain :disabled="!newTag.trim() || form.tagIds.length >= 30" :loading="busy" @click="saveTag(newTag, '', true)">添加标签</el-button>
          </div>
        </Transition>

        <el-form-item label="备注" for="customer-notes">
          <el-input id="customer-notes" v-model="form.notes" type="textarea" :rows="2" maxlength="5000" placeholder="记录联系偏好或其他补充信息" />
        </el-form-item>

        <el-button class="customer-editor-more" text :aria-expanded="showExtras" aria-controls="customer-editor-extras"
          @click="showExtras = !showExtras">
          <IconChevronDown :size="16" aria-hidden="true" />更多信息
        </el-button>
        <Transition name="customer-reveal">
          <div v-show="showExtras" id="customer-editor-extras" class="customer-editor-inset">
            <el-form-item v-for="i in form.phones.length - 1" :key="i" :label="`手机号 ${i + 1}`">
              <div class="customer-editor-row">
                <el-input v-model="form.phones[i]" type="tel" maxlength="40" :aria-label="`手机号 ${i + 1}`" />
                <el-button link @click="form.phones.unshift(...form.phones.splice(i, 1))">设为常用</el-button>
                <el-button link type="danger" @click="form.phones.splice(i, 1)">移除</el-button>
              </div>
            </el-form-item>
            <div class="customer-editor-row customer-editor-add">
              <el-button v-if="form.phones.length < 5" type="primary" @click="form.phones.push('')">添加手机号</el-button>
              <el-button v-if="form.wechats.length < 5" type="primary" @click="form.wechats.push({ account: '', qr: '' })">添加微信号</el-button>
            </div>
            <el-form-item label="来源详情" for="customer-source-detail">
              <el-input id="customer-source-detail" v-model="form.sourceDetail" maxlength="200" placeholder="例如 李姐介绍" />
            </el-form-item>
          </div>
        </Transition>

        <div v-if="duplicates.length" class="customer-duplicates">
          <el-alert title="已有客户使用相同的手机号或微信号" type="warning" :closable="false" show-icon />
          <div class="customer-inline">
            <el-button v-for="item in duplicates" :key="item.id" link type="primary" :disabled="busy" @click="openCustomer(item.id)">查看 {{ item.name }}</el-button>
          </div>
        </div>
      </el-form>
      <template #footer>
        <div class="customer-actions customer-save">
          <el-button :disabled="busy" @click="cancelEdit">取消</el-button>
          <el-button type="primary" native-type="submit" form="customer-editor" :loading="busy">保存客户</el-button>
        </div>
      </template>
    </el-dialog>

    <el-dialog append-to-body :model-value="!!qrPreview" title="微信二维码" width="min(420px, 92vw)" @close="qrPreview = ''">
      <img v-if="qrPreview" class="customer-qr" :src="qrPreview" alt="客户微信二维码" />
    </el-dialog>
  </section>
</template>

<style scoped>
.customers-page { min-width: 0; padding: 4px 0 24px; }
.customers-heading { display: flex; justify-content: space-between; align-items: end; flex-wrap: wrap; gap: 12px; margin-bottom: 20px; }
.customers-heading h1 { margin: 0; font-size: 1.5rem; overflow-wrap: anywhere; }
.customer-actions, .customer-inline, .customer-tags { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.customer-actions :deep(.el-button + .el-button), .customer-inline :deep(.el-button + .el-button) { margin-left: 0; }
.customer-toolbar { display: grid; grid-template-columns: minmax(200px, 340px) repeat(2, minmax(120px, 155px)); gap: 10px; margin-bottom: 14px; }
.customer-table { width: 100%; }
/* 窄窗口下表格横向滚动，滚动条常驻可见，避免最右一列被悄悄截断 */
.customer-table :deep(.el-scrollbar__bar.is-horizontal) { opacity: 1; }
.customer-pagination { display: flex; justify-content: space-between; align-items: center; margin-top: 12px; color: var(--el-text-color-secondary); font-size: .875rem; }
.customer-empty { display: grid; justify-items: center; text-align: center; gap: 10px; padding: 52px 16px; color: var(--el-text-color-secondary); }
.customer-empty strong { color: var(--el-text-color-primary); }
.customer-form { max-width: 670px; }
.customer-editor { padding: 2px; }
.customer-editor-hint { margin: 0 0 16px; color: var(--el-text-color-secondary); font-size: .875rem; }
.customer-editor-hint.is-error { color: var(--el-color-danger); }
.customer-editor-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.customer-editor :deep(.el-form-item) { margin-bottom: 14px; }
.customer-editor :deep(.el-form-item__label) { font-weight: 500; }
.customer-editor :deep(.el-input__wrapper), .customer-editor :deep(.el-select__wrapper) { min-height: 44px; }
.customer-editor :deep(.el-input__wrapper:has(input:focus-visible)),
.customer-editor :deep(.el-select__wrapper:has(input:focus-visible)),
.customer-editor :deep(textarea:focus-visible) { outline: 2px solid var(--color-focus); outline-offset: 1px; }
.customer-editor-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; width: 100%; }
.customer-editor-row :deep(.el-input), .customer-editor-row :deep(.el-select) { flex: 1 1 120px; min-width: 0; }
.customer-editor-row :deep(.el-button + .el-button) { margin-left: 0; }
.customer-editor-more.el-button { justify-content: flex-start; width: 100%; background: var(--el-fill-color-light); }
.customer-editor-more svg { transition: transform var(--duration) var(--ease); }
.customer-editor-more[aria-expanded="true"] svg { transform: rotate(180deg); }
.customer-editor-inset { padding: 12px; margin: 8px 0 14px; border: 1px solid var(--el-border-color-lighter); border-radius: var(--el-border-radius-base); }
.customer-editor-inset :deep(.el-form-item:last-child) { margin-bottom: 0; }
.customer-editor-add { margin-bottom: 14px; }
.customer-editor :deep(.el-button), :is(.customer-save, .customer-detail, .customer-detail-footer) :deep(.el-button) {
  min-height: 44px;
  transition: transform var(--duration) var(--ease), opacity var(--duration) var(--ease);
}
.customer-editor :deep(.el-button:focus-visible), :is(.customer-save, .customer-detail, .customer-detail-footer) :deep(.el-button:focus-visible) {
  outline: 2px solid var(--color-focus);
  outline-offset: 2px;
}
.customer-editor :deep(.el-button:active:not(:disabled)), :is(.customer-save, .customer-detail, .customer-detail-footer) :deep(.el-button:active:not(:disabled)) { transform: scale(.97); }
@media (hover: hover) and (pointer: fine) {
  .customer-editor :deep(.el-button:hover:not(:disabled)), :is(.customer-save, .customer-detail, .customer-detail-footer) :deep(.el-button:hover:not(:disabled)) { opacity: .84; }
}
.customer-reveal-enter-active, .customer-reveal-leave-active { transition: opacity var(--duration) var(--ease), transform var(--duration) var(--ease); }
.customer-reveal-enter-from, .customer-reveal-leave-to { opacity: 0; transform: translateY(-4px); }
@media (prefers-reduced-motion: reduce) {
  .customer-editor :deep(.el-button), :is(.customer-save, .customer-detail, .customer-detail-footer) :deep(.el-button), .customer-editor-more svg,
  .customer-reveal-enter-active, .customer-reveal-leave-active { transition: none; }
  .customer-editor :deep(.el-button:active:not(:disabled)), :is(.customer-save, .customer-detail, .customer-detail-footer) :deep(.el-button:active:not(:disabled)),
  .customer-reveal-enter-from, .customer-reveal-leave-to { transform: none; }
}
.customer-muted { color: var(--el-text-color-secondary); margin: 0 0 16px; font-size: .875rem; }
.customer-save { justify-content: flex-end; }
.customer-duplicates { margin-top: 12px; }
.customer-detail-kicker { display: block; margin-bottom: 4px; color: var(--el-text-color-secondary); font-size: .8125rem; }
.customer-detail-name.el-dialog__title { margin: 0; font-size: 1.5rem; line-height: 1.3; overflow-wrap: anywhere; }
.customer-detail { display: grid; gap: 20px; align-items: start; padding: 2px; color: var(--el-text-color-primary); }
.customer-detail h3 { margin: 0 0 10px; font-size: .9375rem; font-weight: 600; }
.customer-detail dl, .customer-detail dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
.customer-contact-group { min-width: 0; }
.customer-contact-group + .customer-contact-group { border-top: 1px solid var(--el-border-color-lighter); margin-top: 8px; padding-top: 12px; }
.customer-contact-group dt { margin-bottom: 2px; }
.customer-contact-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0 8px; min-height: 44px; }
.customer-contact-value { flex: 1 1 9ch; min-width: 0; display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; font-size: 1rem; font-variant-numeric: tabular-nums; }
.customer-contact-value span { min-width: 0; }
.customer-contact-actions { display: flex; margin-inline-start: auto; }
.customer-contact-actions :deep(.el-button + .el-button) { margin-left: 4px; }
.customer-contact-row :deep(.el-button) { width: 44px; padding-inline: 0; }
.customer-detail-profile { padding: 14px 16px; border-radius: var(--el-border-radius-base); background: var(--el-fill-color-light); }
.customer-detail-meta { display: grid; gap: 14px; }
.customer-detail-meta dt { margin-bottom: 4px; }
.customer-detail dt, .customer-detail-empty { color: var(--el-text-color-secondary); font-size: .8125rem; }
.customer-contact-group .customer-detail-empty { display: block; padding-block: 8px; }
.customer-detail-notes { border-top: 1px solid var(--el-border-color-lighter); padding-top: 14px; }
.customer-notes { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.65; }
.customer-detail-footer { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-top: 8px; border-top: 1px solid var(--el-border-color-lighter); }
@media (min-width: 600px) {
  .customer-detail { grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); column-gap: 24px; }
  .customer-detail-notes { grid-column: 1 / -1; }
}
.customer-tag-list { list-style: none; padding: 0; margin: 14px 0; }
.customer-tag-list li { display: flex; justify-content: space-between; gap: 12px; padding: 10px 0; border-bottom: 1px solid var(--el-border-color-lighter); }
.customer-qr { display: block; max-width: 100%; max-height: 60vh; margin: auto; object-fit: contain; }
@media (max-width: 600px) {
  .customer-toolbar { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .customer-toolbar > :first-child { grid-column: 1 / -1; }
}
@media (max-width: 480px) {
  .customer-editor-grid { grid-template-columns: 1fr; gap: 0; }
}
</style>
