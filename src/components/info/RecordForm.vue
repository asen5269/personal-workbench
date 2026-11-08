<script setup>
import { ref, computed, watch, nextTick } from 'vue'
import { ElMessage, ElDropdown, ElDropdownMenu, ElDropdownItem } from 'element-plus'
import { IconLock, IconPlus, IconDots, IconTrash, IconArrowUp, IconArrowDown, IconStar, IconStarFilled, IconCalendarDollar } from '@tabler/icons-vue'
import NoteEditor from '../NoteEditor.vue'
import PasswordGenerator from './PasswordGenerator.vue'
import TagInput from './TagInput.vue'
import { vault, reveal } from '../../state/vault.js'
import { allTags, saveRecord } from '../../state/records.js'
import { isSealed } from '../../utils/vault.js'
import { promptUnlock } from '../../utils/unlock-prompt.js'
import { openSettings } from '../../state/ui.js'
import { CYCLES, CURRENCIES, hasPrice } from '../../utils/money.js'
import { FIELD_KINDS, QUICK_FIELDS, LIMITS, newFieldId } from '../../utils/record-fields.js'
import { notesHtml, isEmptyHtml } from '../../utils/rich-text.js'

// 新建或编辑一条记录：字段完全自定义，名字自己起，类型只决定怎么显示（文本 / 密码 / 网址）。
// defaultTags：在某个标签下新建时，默认带上这个标签
const props = defineProps({ record: { type: Object, default: null }, copyFrom: { type: Object, default: null }, defaultTags: { type: Array, default: () => [] } })
const emit = defineEmits(['saved', 'cancel'])
const formRef = ref(null), form = ref(null), saving = ref(false), busy = ref(false), error = ref(''), list = ref(null)
const showCost = ref(false)
let snapshot = ''
const dirty = computed(() => !!form.value && JSON.stringify(form.value) !== snapshot)

const blank = () => ['账号', '密码', '网址'].map(label => ({ ...QUICK_FIELDS.find(f => f.label === label), id: newFieldId(), value: '' }))
function reset() {
  const source = props.record || props.copyFrom
  const data = source ? JSON.parse(JSON.stringify(source)) : {}
  form.value = {
    name: props.copyFrom ? `${data.name} 副本` : data.name || '',
    // 复制时只带字段结构，不带内容
    fields: source ? (data.fields || []).map(f => ({ ...f, id: props.copyFrom ? newFieldId() : f.id, value: props.copyFrom ? '' : f.value })) : blank(),
    tags: data.tags || [...props.defaultTags],
    favorite: !props.copyFrom && !!data.favorite,
    renewal: props.copyFrom ? '' : data.renewal || '',
    price: !props.copyFrom && hasPrice(data) ? Number(data.price) : undefined,
    cycle: data.cycle || 'month',
    currency: data.currency || 'CNY',
    notes: props.copyFrom ? '' : notesHtml(data.notes),
  }
  showCost.value = !!(form.value.renewal || form.value.price !== undefined)
  snapshot = JSON.stringify(form.value)
  error.value = ''
  if (vault.unlocked) revealAll().catch(e => { error.value = e.message })
}
watch(() => [props.record?.id, props.copyFrom?.id], reset, { immediate: true })

async function revealAll() {
  const before = JSON.parse(snapshot)
  for (const [i, f] of form.value.fields.entries()) {
    if (f.kind !== 'secret' || !isSealed(f.value)) continue
    f.value = await reveal(f.value)
    if (before.fields[i]?.id === f.id) before.fields[i].value = f.value // 解密不算修改
  }
  snapshot = JSON.stringify(before)
}
async function unlock() {
  try { await promptUnlock(); await revealAll() } catch (e) { if (e !== 'cancel' && e !== 'close') error.value = e.message }
}

async function addField(preset = { label: '', kind: 'text' }) {
  if (form.value.fields.length >= LIMITS.fields) return ElMessage.warning(`字段最多 ${LIMITS.fields} 个`)
  form.value.fields.push({ id: newFieldId(), label: preset.label, kind: preset.kind, value: '', ...(preset.multiline ? { multiline: true } : {}) })
  await nextTick()
  const inputs = list.value?.querySelectorAll(preset.label ? '.field-value input, .field-value textarea' : '.field-label input')
  inputs?.[inputs.length - 1]?.focus()
}
function move(index, delta) {
  const fields = form.value.fields, [item] = fields.splice(index, 1)
  fields.splice(index + delta, 0, item)
}
function onMenu(command, index) {
  const f = form.value.fields[index]
  if (command === 'up') move(index, -1)
  else if (command === 'down') move(index, 1)
  else if (command === 'remove') form.value.fields.splice(index, 1)
  else if (command === 'multiline') { if (f.multiline) delete f.multiline; else f.multiline = true }
  else if (command.startsWith('kind:')) setKind(f, command.slice(5))
}
function setKind(f, kind) {
  if (f.kind === 'secret' && kind !== 'secret' && isSealed(f.value)) return ElMessage.warning('先解锁查看这个密码，才能改成其他类型')
  f.kind = kind
}
const kindLabel = kind => FIELD_KINDS.find(k => k.id === kind)?.label

async function save() {
  if (saving.value || busy.value) return
  if (!(await formRef.value.validate().catch(() => false))) return
  saving.value = true
  error.value = ''
  try {
    const { price, cycle, currency, renewal, notes, ...rest } = form.value
    const body = { ...rest, fields: rest.fields.map(f => ({ ...f, label: f.label.trim() || '未命名字段' })) }
    if (showCost.value && renewal) body.renewal = renewal
    if (showCost.value && hasPrice({ price })) Object.assign(body, { price, cycle, currency })
    if (!isEmptyHtml(notes)) body.notes = notes
    const id = await saveRecord(body, props.record?.id)
    snapshot = JSON.stringify(form.value)
    ElMessage.success('已保存')
    emit('saved', id)
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') error.value = e.message
  } finally { saving.value = false }
}
defineExpose({ save, dirty })
const nameRules = [{ required: true, whitespace: true, message: '请填写名称', trigger: 'blur' }]
</script>

<template>
  <el-form v-if="form" ref="formRef" class="record-form" :model="form" label-position="top" @submit.prevent="save" @keydown.ctrl.enter="save" @keydown.meta.enter="save">
    <div class="record-form-name">
      <el-form-item label="名称" prop="name" :rules="nameRules">
        <el-input v-model="form.name" placeholder="比如：GitHub、阿里云 ECS、家里 Wi-Fi" autocomplete="off" :maxlength="LIMITS.name" />
      </el-form-item>
      <button type="button" class="record-fav-toggle" :class="{ on: form.favorite }" :aria-pressed="form.favorite" :aria-label="form.favorite ? '取消收藏' : '收藏'" :title="form.favorite ? '取消收藏' : '收藏'" @click="form.favorite = !form.favorite">
        <component :is="form.favorite ? IconStarFilled : IconStar" :size="18" />
      </button>
    </div>

    <section class="record-form-section" aria-label="字段">
      <h3>字段</h3>
      <ol v-if="form.fields.length" ref="list" class="field-rows">
        <li v-for="(f, i) in form.fields" :key="f.id" class="field-row" :class="{ 'is-multiline': f.multiline }">
          <el-input v-model="f.label" class="field-label" placeholder="字段名" :maxlength="LIMITS.label" :aria-label="`第 ${i + 1} 个字段的名称`" />
          <div class="field-value">
            <div v-if="f.kind === 'secret' && isSealed(f.value)" class="secret-locked">
              <IconLock :size="16" aria-hidden="true" /><span>已加密保存</span>
              <el-button text type="primary" @click="unlock">解锁查看</el-button>
              <el-button text @click="f.value = ''">清空重填</el-button>
            </div>
            <template v-else-if="f.kind === 'secret'">
              <el-input v-if="f.multiline" v-model="f.value" type="textarea" :autosize="{ minRows: 3, maxRows: 10 }" spellcheck="false" :placeholder="f.label || '内容'" :aria-label="(f.label || '字段') + ' 的内容'" />
              <el-input v-else v-model="f.value" type="password" show-password autocomplete="new-password" :placeholder="f.label || '内容'" :aria-label="(f.label || '字段') + ' 的内容'" />
              <PasswordGenerator v-if="!f.multiline" @use="f.value = $event" />
            </template>
            <el-input v-else-if="f.multiline" v-model="f.value" type="textarea" :autosize="{ minRows: 2, maxRows: 10 }" :placeholder="f.label || '内容'" :aria-label="(f.label || '字段') + ' 的内容'" />
            <el-input v-else v-model="f.value" :placeholder="f.kind === 'url' ? 'https://' : f.label || '内容'" autocomplete="off" :aria-label="(f.label || '字段') + ' 的内容'" />
          </div>
          <el-dropdown trigger="click" @command="onMenu($event, i)">
            <el-button text class="field-menu" :aria-label="`${f.label || '字段'}：${kindLabel(f.kind)}，更多操作`"><span class="field-kind">{{ kindLabel(f.kind) }}</span><IconDots :size="15" /></el-button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item v-for="k in FIELD_KINDS" :key="k.id" :command="'kind:' + k.id" :class="{ 'is-current': f.kind === k.id }">{{ k.id === f.kind ? '✓ ' : '' }}{{ k.label }}</el-dropdown-item>
                <el-dropdown-item v-if="f.kind !== 'url'" command="multiline" divided>{{ f.multiline ? '✓ ' : '' }}多行</el-dropdown-item>
                <el-dropdown-item command="up" :disabled="i === 0" divided><IconArrowUp :size="14" />上移</el-dropdown-item>
                <el-dropdown-item command="down" :disabled="i === form.fields.length - 1"><IconArrowDown :size="14" />下移</el-dropdown-item>
                <el-dropdown-item command="remove" divided class="is-danger"><IconTrash :size="14" />删除字段</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </li>
      </ol>
      <div class="field-quick" role="group" aria-label="添加字段">
        <button v-for="q in QUICK_FIELDS" :key="q.label" type="button" @click="addField(q)"><IconPlus :size="13" />{{ q.label }}</button>
        <button type="button" class="is-custom" @click="addField()"><IconPlus :size="13" />自定义字段</button>
      </div>
      <p v-if="form.fields.some(f => f.kind === 'secret')" class="secret-hint-line">
        <template v-if="vault.loaded && !vault.meta">密码目前明文保存 · <el-button text type="primary" size="small" @click="openSettings('vault')">设置主密码加密</el-button></template>
        <template v-else-if="vault.meta">密码字段保存时用主密码加密</template>
      </p>
    </section>

    <section class="record-form-section" aria-label="标签">
      <h3>标签</h3>
      <TagInput v-model="form.tags" :suggestions="allTags.map(t => t.name)" />
    </section>

    <section class="record-form-section" aria-label="到期与费用">
      <h3>到期与费用 <small>可选，填了会进续费提醒、日历和支出统计</small></h3>
      <button v-if="!showCost" type="button" class="record-cost-toggle" @click="showCost = true"><IconCalendarDollar :size="16" />添加到期日或费用</button>
      <div v-else class="record-cost">
        <el-form-item label="到期 / 续费日">
          <el-date-picker v-model="form.renewal" type="date" value-format="YYYY-MM-DD" format="YYYY-MM-DD" placeholder="选择日期" clearable />
        </el-form-item>
        <el-form-item label="费用">
          <div class="cost-row">
            <el-input-number v-model="form.price" :min="0" :precision="2" :step="1" controls-position="right" placeholder="金额" aria-label="金额" />
            <el-select v-model="form.cycle" aria-label="计费周期"><el-option v-for="c in CYCLES" :key="c.id" :label="c.label" :value="c.id" /></el-select>
            <el-select v-model="form.currency" aria-label="币种"><el-option v-for="c in CURRENCIES" :key="c.id" :label="c.label + ' ' + c.id" :value="c.id" /></el-select>
          </div>
        </el-form-item>
        <el-button text size="small" class="record-cost-remove" @click="showCost = false; form.renewal = ''; form.price = undefined">不需要到期日和费用</el-button>
      </div>
    </section>

    <section class="record-form-section" aria-label="备注">
      <h3>备注</h3>
      <NoteEditor v-model="form.notes" label="备注" @busy="busy = $event" />
    </section>

    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />
    <div class="record-form-actions">
      <el-button :disabled="saving" @click="emit('cancel')">取消</el-button>
      <el-button type="primary" :loading="saving" :disabled="busy" @click="save">保存</el-button>
    </div>
  </el-form>
</template>
