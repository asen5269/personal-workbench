<script setup>
import { ref, computed, watch, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { IconPlus, IconSearch, IconInbox, IconLayoutGrid, IconStar, IconStarFilled, IconTag, IconLock } from '@tabler/icons-vue'
import RecordDetail from '../components/info/RecordDetail.vue'
import RecordForm from '../components/info/RecordForm.vue'
import SubscriptionStats from '../components/SubscriptionStats.vue'
import { records, loadRecords, allTags, removeRecord } from '../state/records.js'
import { vault, plainCount } from '../state/vault.js'
import { openSettings } from '../state/ui.js'
import { daysUntil } from '../utils/renewal.js'
import { hasPrice } from '../utils/money.js'
import { htmlText } from '../utils/record-fields.js'
import '../css/info.css'

// 信息管理：左边是全部 / 收藏 / 标签，中间是记录列表，右边查看或编辑。选中状态放在地址栏里，刷新和返回都能回到原处。
const route = useRoute(), router = useRouter()
const search = ref(''), filter = ref('all')
const sort = ref((() => { try { return localStorage.getItem('workbench-info-sort') || 'due' } catch { return 'due' } })())
watch(sort, value => { try { localStorage.setItem('workbench-info-sort', value) } catch {} })
const formRef = ref(null)
onMounted(loadRecords)

const tag = computed(() => (typeof route.query.tag === 'string' ? route.query.tag : ''))
const fav = computed(() => route.query.fav === '1')
const selectedId = computed(() => Number(route.query.id) || null)
const current = computed(() => records.items.find(x => x.id === selectedId.value) || null)
const copyFrom = computed(() => records.items.find(x => x.id === Number(route.query.copy)) || null)
const mode = computed(() => (route.query.new ? 'new' : current.value && route.query.edit ? 'edit' : current.value ? 'view' : 'none'))
const scopeQuery = computed(() => ({ tag: tag.value || undefined, fav: fav.value ? '1' : undefined }))
const scopeName = computed(() => (fav.value ? '收藏' : tag.value || '全部记录'))

const scoped = computed(() => records.items.filter(x => (!fav.value || x.favorite) && (!tag.value || x.tags?.includes(tag.value))))
const days = item => daysUntil(item.renewal)
const isDue = item => { const d = days(item); return d !== null && d >= 0 && d <= 30 }
const isOverdue = item => { const d = days(item); return d !== null && d < 0 }
const counts = computed(() => ({ all: scoped.value.length, due: scoped.value.filter(isDue).length, overdue: scoped.value.filter(isOverdue).length }))
const favCount = computed(() => records.items.filter(x => x.favorite).length)

const searchable = item => [item.name, ...(item.fields || []).filter(f => f.kind !== 'secret').flatMap(f => [f.label, f.value]), ...(item.tags || []), htmlText(item.notes)].join(' ').toLowerCase()
const list = computed(() => {
  const q = search.value.trim().toLowerCase()
  const rows = scoped.value.filter(item => (filter.value === 'all' || (filter.value === 'due' && isDue(item)) || (filter.value === 'overdue' && isOverdue(item))) && (!q || searchable(item).includes(q)))
  const byName = (a, b) => a.name.localeCompare(b.name, 'zh-CN')
  if (sort.value === 'name') return rows.sort(byName)
  if (sort.value === 'updated') return rows.sort((a, b) => (b.updated || b.id) - (a.updated || a.id))
  // 默认：收藏在前，再按到期日，最后按名称
  return rows.sort((a, b) => {
    if (!!a.favorite !== !!b.favorite) return a.favorite ? -1 : 1
    const x = days(a), y = days(b)
    return x === null && y === null ? byName(a, b) : x === null ? 1 : y === null ? -1 : x - y
  })
})

// 列表第二行：第一个非密码字段的内容，没有就显示标签
function subtitle(item) {
  const field = (item.fields || []).find(f => f.kind !== 'secret' && f.value && !f.multiline)
  return field?.value || (item.tags || []).join(' · ')
}
const hasSecret = item => (item.fields || []).some(f => f.kind === 'secret' && f.value)
function badge(item) {
  const d = days(item)
  if (d === null || d > 30) return null
  return { text: d < 0 ? `过期 ${-d} 天` : d === 0 ? '今天到期' : `${d} 天后`, level: d <= 7 ? 'danger' : 'warning' }
}

// —— 地址栏 ——
async function go(query, replace = true) {
  if ((mode.value === 'edit' || mode.value === 'new') && formRef.value?.dirty) {
    try { await ElMessageBox.confirm('修改还没有保存，确定离开？', '放弃修改', { confirmButtonText: '放弃修改', cancelButtonText: '继续编辑', type: 'warning' }) } catch { return }
  }
  const next = Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== ''))
  replace ? router.replace({ name: 'info', query: next }) : router.push({ name: 'info', query: next })
}
const selectScope = scope => { filter.value = 'all'; go(scope, false) }
const select = id => go({ ...scopeQuery.value, id })
const startNew = () => go({ ...scopeQuery.value, new: '1' })
const startEdit = () => go({ ...scopeQuery.value, id: selectedId.value, edit: '1' })
const startCopy = () => go({ ...scopeQuery.value, new: '1', copy: selectedId.value })
const closeDetail = () => go(scopeQuery.value)
const saved = id => router.replace({ name: 'info', query: { ...JSON.parse(JSON.stringify(scopeQuery.value)), id } })
const cancelForm = () => go({ ...scopeQuery.value, id: mode.value === 'edit' ? selectedId.value : undefined })
async function remove() {
  const item = current.value
  try {
    await ElMessageBox.confirm(`确定删除「${item.name}」？删除后无法恢复。`, '删除确认', { confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning', confirmButtonClass: 'el-button--danger' })
    await removeRecord(item.id)
    router.replace({ name: 'info', query: JSON.parse(JSON.stringify(scopeQuery.value)) })
    ElMessage.success('已删除')
  } catch (e) { if (e !== 'cancel' && e !== 'close') ElMessage.error(e.message) }
}

const plainEntries = computed(() => plainCount(records.items))
const scopePriced = computed(() => scoped.value.some(hasPrice))
const detailOpen = computed(() => mode.value !== 'none')
</script>

<template>
  <section class="info-page" :class="{ 'has-detail': detailOpen }" aria-label="信息管理">
    <aside class="info-types" aria-label="分组">
      <h1 class="info-title">信息管理</h1>
      <nav class="info-type-list">
        <button type="button" class="info-type" :class="{ selected: !tag && !fav }" :aria-current="!tag && !fav ? 'page' : undefined" @click="selectScope({})">
          <IconLayoutGrid :size="17" aria-hidden="true" /><span class="info-type-name">全部</span><span class="info-type-count">{{ records.items.length }}</span>
        </button>
        <button type="button" class="info-type" :class="{ selected: fav }" :aria-current="fav ? 'page' : undefined" @click="selectScope({ fav: '1' })">
          <IconStar :size="17" aria-hidden="true" /><span class="info-type-name">收藏</span><span class="info-type-count">{{ favCount }}</span>
        </button>
      </nav>
      <h2 v-if="allTags.length" class="info-tags-title">标签</h2>
      <nav v-if="allTags.length" class="info-type-list" aria-label="标签">
        <button v-for="t in allTags" :key="t.name" type="button" class="info-type" :class="{ selected: tag === t.name }" :aria-current="tag === t.name ? 'page' : undefined" @click="selectScope({ tag: t.name })">
          <IconTag :size="16" aria-hidden="true" /><span class="info-type-name">{{ t.name }}</span><span class="info-type-count">{{ t.count }}</span>
        </button>
      </nav>
    </aside>

    <div class="info-list">
      <div class="info-list-head">
        <el-input v-model="search" class="info-search" placeholder="搜索名称、字段、标签和备注" aria-label="搜索记录" clearable>
          <template #prefix><IconSearch :size="16" /></template>
        </el-input>
        <el-button type="primary" class="info-new" @click="startNew"><IconPlus :size="15" />新建</el-button>
      </div>
      <div class="info-filters">
        <div class="info-segments" role="group" aria-label="按到期状态筛选" title="将到期：30 天内到期">
          <button v-for="[id, label] in [['all', '全部'], ['due', '将到期'], ['overdue', '已过期']]" :key="id" type="button" :class="{ selected: filter === id }" :aria-pressed="filter === id" @click="filter = id">{{ label }}<span>{{ counts[id] }}</span></button>
        </div>
        <el-select v-model="sort" size="small" class="info-sort" aria-label="排序">
          <el-option value="due" label="收藏和到期优先" /><el-option value="updated" label="最近更新" /><el-option value="name" label="名称" />
        </el-select>
      </div>

      <ul v-if="list.length" class="info-rows" aria-label="记录">
        <li v-for="item in list" :key="item.id">
          <button type="button" class="info-row" :class="{ selected: item.id === selectedId }" :aria-current="item.id === selectedId ? 'true' : undefined" @click="select(item.id)">
            <span class="info-row-icon" aria-hidden="true">{{ item.name.slice(0, 1).toUpperCase() }}</span>
            <span class="info-row-text">
              <strong>{{ item.name }}<IconStarFilled v-if="item.favorite" :size="12" class="info-row-fav" aria-label="已收藏" /></strong>
              <small v-if="subtitle(item)">{{ subtitle(item) }}</small>
            </span>
            <IconLock v-if="hasSecret(item)" :size="14" class="info-row-lock" aria-label="有密码" />
            <el-tag v-if="badge(item)" class="info-row-badge" :type="badge(item).level" size="small" effect="light">{{ badge(item).text }}</el-tag>
          </button>
        </li>
      </ul>
      <div v-else-if="records.loaded" class="info-empty">
        <IconInbox :size="28" aria-hidden="true" />
        <p v-if="scoped.length">没有符合条件的记录</p>
        <p v-else-if="fav">还没有收藏的记录</p>
        <p v-else>还没有任何记录<br><small>账号密码、服务器、域名、Wi-Fi……字段都能自己定</small></p>
        <el-button v-if="scoped.length" text type="primary" @click="search = ''; filter = 'all'">清除筛选</el-button>
        <el-button v-else-if="!fav" type="primary" plain @click="startNew">添加第一条</el-button>
      </div>
      <el-alert v-if="records.error" :title="records.error" type="error" show-icon :closable="false" />
    </div>

    <div class="info-detail">
      <div v-if="mode === 'new' || mode === 'edit'" class="info-form-wrap">
        <h2 class="info-form-title">{{ mode === 'new' ? (copyFrom ? '复制「' + copyFrom.name + '」' : '新建记录') : '编辑「' + current.name + '」' }}</h2>
        <RecordForm ref="formRef" :key="mode + (current?.id || '') + (copyFrom?.id || '')" :record="mode === 'edit' ? current : null" :copy-from="mode === 'new' ? copyFrom : null" :default-tags="mode === 'new' && tag ? [tag] : []" @saved="saved" @cancel="cancelForm" />
      </div>
      <RecordDetail v-else-if="mode === 'view'" :record="current" @edit="startEdit" @delete="remove" @copy="startCopy" @back="closeDetail" @tag="t => selectScope({ tag: t })" />
      <div v-else class="info-summary">
        <h2>{{ scopeName }}</h2>
        <p class="info-summary-sub">{{ scoped.length }} 条记录<template v-if="counts.due || counts.overdue"> · {{ counts.due }} 条 30 天内到期<template v-if="counts.overdue">，{{ counts.overdue }} 条已过期</template></template></p>
        <el-alert v-if="vault.loaded && !vault.meta && plainEntries" type="warning" show-icon :closable="false" class="vault-alert" :title="`有 ${plainEntries} 条记录的密码以明文保存在本机数据库`">
          <span>设置主密码后会加密保存，备份文件里也只有密文。</span>
          <el-button text type="primary" @click="openSettings('vault')">设置主密码</el-button>
        </el-alert>
        <SubscriptionStats v-if="scopePriced" :items="scoped" @edit="item => select(item.id)" />
        <p class="info-summary-tip">点一条记录查看详情。每条记录的字段都能自己加、自己起名：账号、密码、网址、密钥、恢复码……填了到期日或费用的记录会进续费提醒和支出统计。</p>
      </div>
    </div>
  </section>
</template>
