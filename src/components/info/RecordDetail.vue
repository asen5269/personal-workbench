<script setup>
import { ref, computed, watch } from 'vue'
import { ElMessage, ElDropdown, ElDropdownMenu, ElDropdownItem } from 'element-plus'
import { IconCopy, IconEye, IconEyeOff, IconExternalLink, IconPencil, IconTrash, IconLock, IconArrowLeft, IconStar, IconStarFilled, IconDots, IconFiles } from '@tabler/icons-vue'
import RichView from './RichView.vue'
import { vault, reveal } from '../../state/vault.js'
import { setFavorite } from '../../state/records.js'
import { isSealed } from '../../utils/vault.js'
import { promptUnlock } from '../../utils/unlock-prompt.js'
import { daysUntil } from '../../utils/renewal.js'
import { hasPrice, priceLabel, nextCharge, monthlyCost, cycleOf, loadRates, formatMoney } from '../../utils/money.js'
import { localDay } from '../../utils/task-rules.js'
import { isEmptyHtml } from '../../utils/rich-text.js'

// 查看一条记录：每个字段都能一键复制，密码默认隐藏。
const props = defineProps({ record: { type: Object, required: true } })
const emit = defineEmits(['edit', 'delete', 'back', 'copy', 'tag'])
const shown = ref({}), plain = ref({})
watch(() => props.record.id, () => { shown.value = {}; plain.value = {} })
watch(() => vault.unlocked, unlocked => { if (!unlocked) { shown.value = {}; plain.value = {} } })

const fields = computed(() => (props.record.fields || []).filter(f => f.value))
const blanks = computed(() => (props.record.fields || []).length - fields.value.length)
const hasNotes = computed(() => !isEmptyHtml(props.record.notes))
const status = computed(() => {
  const days = daysUntil(props.record.renewal)
  if (days === null) return null
  return { text: days < 0 ? `已过期 ${-days} 天` : days === 0 ? '今天到期' : `剩余 ${days} 天`, level: days <= 7 ? 'danger' : days <= 30 ? 'warning' : 'success' }
})
const cost = computed(() => {
  const r = props.record
  if (!hasPrice(r)) return null
  const parts = []
  if (cycleOf(r).months > 1 || (r.currency && r.currency !== 'CNY')) parts.push(`折合 ${formatMoney(monthlyCost(r, loadRates()), '¥', 2)} / 月`)
  const next = nextCharge(r, localDay())
  if (next) parts.push(`下次扣费 ${next}`)
  return { label: priceLabel(r), detail: parts.join(' · ') }
})

async function plainOf(f) {
  if (!isSealed(f.value)) return f.value
  if (plain.value[f.id] !== undefined) return plain.value[f.id]
  if (!vault.unlocked) await promptUnlock()
  return (plain.value[f.id] = await reveal(f.value))
}
async function toggle(f) {
  try {
    if (!shown.value[f.id]) await plainOf(f)
    shown.value[f.id] = !shown.value[f.id]
  } catch (e) { if (e !== 'cancel' && e !== 'close') ElMessage.error(e.message) }
}
async function copy(f) {
  try {
    await navigator.clipboard.writeText(f.kind === 'secret' ? await plainOf(f) : f.value)
    ElMessage.success(`已复制${f.label}`)
  } catch (e) { if (e !== 'cancel' && e !== 'close') ElMessage.error(e?.message || '复制失败') }
}
const secretText = f => (shown.value[f.id] ? (isSealed(f.value) ? plain.value[f.id] : f.value) : '••••••••')
const href = value => (/^https?:\/\//i.test(value) ? value : 'https://' + value)
const stamp = ms => (ms ? new Date(ms).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '')
async function favorite() {
  try { await setFavorite(props.record.id, !props.record.favorite) } catch (e) { ElMessage.error(e.message) }
}
const onMore = command => emit(command)
</script>

<template>
  <article class="record-detail" :aria-label="record.name">
    <header class="record-detail-head">
      <el-button class="record-back" text aria-label="返回列表" @click="emit('back')"><IconArrowLeft :size="18" /></el-button>
      <span class="record-avatar" aria-hidden="true">{{ record.name.slice(0, 1).toUpperCase() }}</span>
      <div class="record-title">
        <h2>{{ record.name }}</h2>
        <p v-if="record.tags?.length || status" class="record-tags">
          <button v-for="t in record.tags" :key="t" type="button" class="record-tag" @click="emit('tag', t)">{{ t }}</button>
          <el-tag v-if="status" :type="status.level" size="small" effect="light">{{ status.text }}</el-tag>
        </p>
      </div>
      <div class="record-actions">
        <el-button text class="record-fav" :class="{ on: record.favorite }" :aria-pressed="!!record.favorite" :aria-label="record.favorite ? '取消收藏' : '收藏'" :title="record.favorite ? '取消收藏' : '收藏'" @click="favorite"><component :is="record.favorite ? IconStarFilled : IconStar" :size="18" /></el-button>
        <el-button type="primary" @click="emit('edit')"><IconPencil :size="15" />编辑</el-button>
        <el-dropdown trigger="click" @command="onMore">
          <el-button text aria-label="更多操作"><IconDots :size="18" /></el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="copy"><IconFiles :size="14" />复制为新记录</el-dropdown-item>
              <el-dropdown-item command="delete" divided class="is-danger"><IconTrash :size="14" />删除</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </header>

    <dl v-if="fields.length" class="record-fields">
      <div v-for="f in fields" :key="f.id" class="record-field" :class="['is-' + f.kind, { 'is-multiline': f.multiline }]">
        <dt>{{ f.label }}</dt>
        <dd>
          <template v-if="f.kind === 'secret'">
            <span class="record-secret" :class="{ 'is-multiline': f.multiline && shown[f.id] }">{{ secretText(f) }}</span>
            <IconLock v-if="isSealed(f.value) && !shown[f.id]" :size="13" class="record-sealed" aria-label="已加密" />
            <span class="record-tools">
              <el-button text size="small" :aria-label="(shown[f.id] ? '隐藏' : '显示') + f.label" @click="toggle(f)"><component :is="shown[f.id] ? IconEyeOff : IconEye" :size="15" /></el-button>
              <el-button text size="small" :aria-label="'复制' + f.label" @click="copy(f)"><IconCopy :size="15" /></el-button>
            </span>
          </template>
          <template v-else-if="f.kind === 'url'">
            <a class="record-link" :href="href(f.value)" target="_blank" rel="noopener noreferrer">{{ f.value }}<IconExternalLink :size="13" aria-hidden="true" /></a>
            <span class="record-tools"><el-button text size="small" :aria-label="'复制' + f.label" @click="copy(f)"><IconCopy :size="15" /></el-button></span>
          </template>
          <template v-else>
            <span class="record-value" :class="{ 'is-multiline': f.multiline }">{{ f.value }}</span>
            <span class="record-tools"><el-button text size="small" :aria-label="'复制' + f.label" @click="copy(f)"><IconCopy :size="15" /></el-button></span>
          </template>
        </dd>
      </div>
    </dl>
    <p v-else class="record-no-fields">还没有填写任何字段 · <el-button text type="primary" size="small" @click="emit('edit')">去填写</el-button></p>
    <p v-if="fields.length && blanks" class="record-empty-fields">还有 {{ blanks }} 个空字段</p>

    <dl v-if="record.renewal || cost" class="record-fields record-money">
      <div v-if="record.renewal" class="record-field">
        <dt>到期 / 续费日</dt>
        <dd><span class="record-value">{{ record.renewal }}<small v-if="status">{{ status.text }}</small></span></dd>
      </div>
      <div v-if="cost" class="record-field">
        <dt>费用</dt>
        <dd><span class="record-value"><strong>{{ cost.label }}</strong><small v-if="cost.detail">{{ cost.detail }}</small></span></dd>
      </div>
    </dl>

    <section class="record-notes" aria-label="备注">
      <h3>备注</h3>
      <RichView v-if="hasNotes" :html="record.notes" />
      <button v-else type="button" class="record-notes-empty" @click="emit('edit')">还没有备注，点这里写一点：登录方式、找回方法、注意事项……</button>
    </section>

    <footer v-if="record.created || record.updated" class="record-meta">
      <span v-if="record.created">创建于 {{ stamp(record.created) }}</span>
      <span v-if="record.updated && record.updated !== record.created">更新于 {{ stamp(record.updated) }}</span>
    </footer>
  </article>
</template>
