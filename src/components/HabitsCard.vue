<script setup>
import { ref, reactive, computed, onMounted } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { IconFlame, IconPlus, IconCheck, IconSettings, IconTrash } from '@tabler/icons-vue'
import AppDialog from './AppDialog.vue'
import { useTaskClock } from '../state/tasks.js'
import { addDays, WEEKDAYS } from '../utils/task-rules.js'
import { scheduled, streak, recentDays, rate } from '../utils/habits.js'

// 总览里的「习惯打卡」：今天打卡、连续天数、最近 7 天。
const today = useTaskClock()
const habits = ref([]), checks = ref(new Map()), state = ref('loading'), error = ref('')
const editing = ref(null), form = reactive({ title: '', emoji: '', days: [0, 1, 2, 3, 4, 5, 6] }), saving = ref(false), manage = ref(false)

async function api(url, options) {
  const response = await fetch(url, options)
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Error(data.error || '操作失败')
  return data
}
async function load() {
  try {
    const data = await api('/api/habits?from=' + addDays(today.value, -400))
    habits.value = data.habits
    const map = new Map(data.habits.map(h => [h.id, new Set()]))
    for (const c of data.checks) map.get(c.habitId)?.add(c.day)
    checks.value = map
    state.value = 'ready'
  } catch (e) { error.value = e.message; state.value = 'error' }
}
onMounted(load)

const doneOf = id => checks.value.get(id) || new Set()
const rows = computed(() => habits.value.map(h => {
  const done = doneOf(h.id)
  return { habit: h, today: done.has(today.value), due: scheduled(h, today.value), streak: streak(h, done, today.value), days: recentDays(h, done, today.value), rate: Math.round(rate(h, done, today.value) * 100) }
}))
const progress = computed(() => { const due = rows.value.filter(r => r.due); return { done: due.filter(r => r.today).length, total: due.length } })

async function toggle(habit, day = today.value) {
  const set = doneOf(habit.id), done = !set.has(day)
  done ? set.add(day) : set.delete(day)
  checks.value = new Map(checks.value)
  try { await api(`/api/habits/${habit.id}/checks/${day}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ done }) }) }
  catch (e) { ElMessage.error(e.message); load() }
}

function edit(habit) {
  editing.value = habit || {}
  Object.assign(form, { title: habit?.title || '', emoji: habit?.emoji || '', days: [...(habit?.days || [0, 1, 2, 3, 4, 5, 6])] })
}
function toggleDay(d) { form.days = form.days.includes(d) ? form.days.filter(x => x !== d) : [...form.days, d].sort() }
async function save() {
  if (saving.value) return
  saving.value = true
  try {
    const id = editing.value?.id
    await api('/api/habits' + (id ? '/' + id : ''), { method: id ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) })
    editing.value = null
    await load()
  } catch (e) { ElMessage.error(e.message) }
  finally { saving.value = false }
}
async function remove(habit) {
  try {
    await ElMessageBox.confirm(`删除「${habit.title}」和它的全部打卡记录？`, '删除习惯', { confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning', confirmButtonClass: 'el-button--danger' })
    await api('/api/habits/' + habit.id, { method: 'DELETE' })
    await load()
  } catch (e) { if (e !== 'cancel' && e !== 'close') ElMessage.error(e.message) }
}
const presets = [['早睡', '🌙'], ['运动', '🏃'], ['阅读', '📖'], ['喝水', '💧'], ['背单词', '🔤'], ['冥想', '🧘']]
const weekOrder = [1, 2, 3, 4, 5, 6, 0]
</script>

<template>
  <section class="ov-card habits-card" aria-labelledby="ov-habits-title">
    <div class="ov-card-head">
      <h2 id="ov-habits-title" class="ov-card-title"><IconFlame :size="17" aria-hidden="true" />习惯打卡</h2>
      <div class="ov-card-actions">
        <span v-if="progress.total" class="habits-progress">{{ progress.done }} / {{ progress.total }}</span>
        <el-button text circle aria-label="添加习惯" @click="edit()"><IconPlus :size="16" /></el-button>
        <el-button v-if="habits.length" text circle aria-label="管理习惯" @click="manage = true"><IconSettings :size="16" /></el-button>
      </div>
    </div>
    <p v-if="state === 'loading'" class="ov-empty" role="status">正在读取…</p>
    <div v-else-if="state === 'error'" class="ov-empty" role="alert"><span>{{ error }}</span><el-button text type="primary" @click="load">重试</el-button></div>
    <ul v-else-if="rows.length" class="habit-list">
      <li v-for="row in rows" :key="row.habit.id" class="habit-row" :class="{ 'is-done': row.today, 'is-rest': !row.due }">
        <button type="button" class="habit-check" role="checkbox" :aria-checked="row.today" :aria-label="(row.today ? '取消今天的打卡：' : '今天打卡：') + row.habit.title" @click="toggle(row.habit)">
          <IconCheck v-if="row.today" :size="15" :stroke-width="3" aria-hidden="true" /><span v-else aria-hidden="true">{{ row.habit.emoji || row.habit.title.slice(0, 1) }}</span>
        </button>
        <span class="habit-text">
          <span class="habit-title">{{ row.habit.title }}</span>
          <small>{{ row.streak ? `连续 ${row.streak} 天` : row.due ? '今天开始' : '今天休息' }} · 近 30 天 {{ row.rate }}%</small>
        </span>
        <span class="habit-days" aria-label="最近 7 天">
          <button v-for="d in row.days" :key="d.day" type="button" class="habit-day" :class="{ done: d.done, off: !d.scheduled }" :title="d.day + (d.done ? ' 已打卡' : d.scheduled ? ' 未打卡' : ' 休息日')" :aria-label="d.day + (d.done ? ' 已打卡，点击取消' : ' 补打卡')" @click="toggle(row.habit, d.day)" />
        </span>
      </li>
    </ul>
    <div v-else class="ov-empty">
      <strong>养成一个小习惯</strong>
      <span>每天点一下打卡，看着连续天数慢慢变长。</span>
      <el-button text type="primary" @click="edit()">添加第一个习惯</el-button>
    </div>

    <AppDialog :model-value="!!editing" :title="editing?.id ? '编辑习惯' : '新建习惯'" :width="440" @update:model-value="!$event && (editing = null)">
      <el-form label-position="top" @submit.prevent="save">
        <div class="habit-form-row">
          <el-form-item label="图标" class="habit-emoji"><el-input v-model="form.emoji" maxlength="2" placeholder="🙂" /></el-form-item>
          <el-form-item label="名称"><el-input v-model="form.title" maxlength="20" placeholder="例如：早睡、运动、阅读 20 分钟" /></el-form-item>
        </div>
        <div v-if="!editing?.id" class="countdown-presets habit-presets">
          <button v-for="[name, emoji] in presets" :key="name" type="button" @click="form.title = name; form.emoji = emoji">{{ emoji }} {{ name }}</button>
        </div>
        <el-form-item label="哪几天打卡">
          <div class="habit-weekdays" role="group" aria-label="打卡日">
            <button v-for="d in weekOrder" :key="d" type="button" :class="{ selected: form.days.includes(d) }" :aria-pressed="form.days.includes(d)" @click="toggleDay(d)">{{ WEEKDAYS[d] }}</button>
          </div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editing = null">取消</el-button>
        <el-button type="primary" :loading="saving" :disabled="!form.title.trim() || !form.days.length" @click="save">保存</el-button>
      </template>
    </AppDialog>

    <AppDialog v-model="manage" title="管理习惯" :width="460">
      <ul class="feed-manage-list">
        <li v-for="row in rows" :key="row.habit.id">
          <span>{{ row.habit.emoji }} {{ row.habit.title }}<small>{{ row.habit.days.length === 7 ? '每天' : '每周 ' + weekOrder.filter(d => row.habit.days.includes(d)).map(d => WEEKDAYS[d]).join('、') }} · 连续 {{ row.streak }} 天</small></span>
          <span class="habit-manage-actions">
            <el-button text size="small" @click="manage = false; edit(row.habit)">编辑</el-button>
            <el-button text type="danger" size="small" :aria-label="'删除 ' + row.habit.title" @click="remove(row.habit)"><IconTrash :size="15" /></el-button>
          </span>
        </li>
      </ul>
      <template #footer><el-button type="primary" @click="manage = false">完成</el-button></template>
    </AppDialog>
  </section>
</template>
