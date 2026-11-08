<script setup>
import { computed, ref, onMounted, onUnmounted } from 'vue'
import AppDialog from '../AppDialog.vue'
import { daysUntil } from '../../utils/renewal.js'
import { hasPrice, monthlyCost, loadRates } from '../../utils/money.js'
import { IconPlus, IconAlertTriangle, IconArchive, IconKey, IconStar, IconTag } from '@tabler/icons-vue'
import { records, allTags, tagOf, openInfo, openRecord, newRecord } from '../../state/records.js'

// 信息管理汇总：记录、收藏、标签数量，30 天内到期和每月支出。
const today = ref(new Date())
const renewalsOpen = ref(false)
let timer
onMounted(() => { timer = setInterval(() => { today.value = new Date() }, 60000) })
onUnmounted(() => clearInterval(timer))

const remaining = date => daysUntil(date, today.value)
const items = computed(() => records.items)
const renewals = computed(() =>
  items.value
    .filter(item => remaining(item.renewal) !== null && remaining(item.renewal) <= 30)
    .sort((a, b) => remaining(a.renewal) - remaining(b.renewal))
)
const overdue = computed(() => renewals.value.filter(item => remaining(item.renewal) < 0).length)
// 填了费用的记录才需要到期日
const expiring = computed(() => items.value.filter(hasPrice))
const missing = computed(() => expiring.value.filter(item => remaining(item.renewal) === null).length)
const priced = computed(() => items.value.filter(hasPrice))
const rates = loadRates()
const total = computed(() =>
  priced.value.reduce((sum, item) => sum + monthlyCost(item, rates), 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
)
const dated = computed(() => expiring.value.length - missing.value)
const metrics = computed(() => [
  { id: 'all', label: '全部记录', icon: IconKey, count: items.value.length, unit: '条', query: {}, tone: 'tone-0' },
  { id: 'fav', label: '收藏', icon: IconStar, count: items.value.filter(x => x.favorite).length, unit: '条', query: { fav: '1' }, tone: 'tone-1' },
  { id: 'tags', label: '标签', icon: IconTag, count: allTags.value.length, unit: '个', query: {}, tone: 'tone-2' },
])

function status(item) {
  const days = remaining(item.renewal)
  return days < 0 ? `已过期 ${Math.abs(days)} 天` : days === 0 ? '今天到期' : `${days} 天后到期`
}
function fillMissing() {
  const first = expiring.value.find(item => remaining(item.renewal) === null)
  if (first) openRecord(first.id, true)
  else openInfo()
}
</script>

<template>
  <div class="ov-hub-wrap">
<section class="ov-card ov-asset-hub" aria-labelledby="ov-hub-title">
      <div class="ov-card-head ov-hub-header">
        <h2 id="ov-hub-title" class="ov-card-title">
          <IconArchive :size="17" aria-hidden="true" />
          信息管理
        </h2>
        <div class="ov-card-actions">
          <el-button plain @click="newRecord()"><IconPlus :size="14" aria-hidden="true" />新建记录</el-button>
        </div>
      </div>

      <div class="ov-metric-strip">
        <button v-for="metric in metrics" :key="metric.id" type="button" class="ov-metric-capsule" @click="openInfo(metric.query)">
          <span class="ov-metric-icon" :class="metric.tone"><component :is="metric.icon" :size="20" aria-hidden="true" /></span>
          <span class="ov-metric-data">
            <span class="ov-metric-num">{{ metric.count }}<small>{{ metric.unit }}</small></span>
            <span class="ov-metric-label">{{ metric.label }}</span>
          </span>
        </button>
        <button type="button" class="ov-metric-capsule" :class="{ 'has-overdue': overdue > 0 }" @click="renewalsOpen = true">
          <span class="ov-metric-icon renewal"><IconAlertTriangle :size="20" aria-hidden="true" /></span>
          <span class="ov-metric-data">
            <span class="ov-metric-num">{{ renewals.length }}<small>项</small></span>
            <span class="ov-metric-label">{{ overdue > 0 ? `${overdue} 项已过期` : '30 天内到期' }}</span>
          </span>
        </button>
      </div>

      <div class="ov-hub-split">
        <div class="ov-hub-pane">
          <div class="ov-pane-head">
            <h3 class="ov-pane-title">续费提醒</h3>
            <el-button v-if="renewals.length" text type="primary" @click="renewalsOpen = true">查看全部 →</el-button>
          </div>
          <ul v-if="renewals.length" class="ov-renewal-rows">
            <li v-for="item in renewals.slice(0, 5)" :key="item.id">
              <button type="button" class="ov-renewal-item" @click="openRecord(item.id)">
                <span v-if="tagOf(item)" class="ov-renewal-type-tag">{{ tagOf(item) }}</span>
                <span class="ov-renewal-name" :title="item.name">{{ item.name }}</span>
                <span class="ov-renewal-status" :class="{ 'is-overdue': remaining(item.renewal) <= 0 }">{{ status(item) }}</span>
              </button>
            </li>
          </ul>
          <div v-else class="ov-empty">
            <strong>{{ items.length ? '近期没有要续费的' : '还没有记录' }}</strong>
            <span>{{ items.length ? (missing ? `${missing} 项未设置到期日期` : '都不在 30 天内到期') : '在信息管理里添加记录，填了到期日的会在这里提醒' }}</span>
          </div>
        </div>

        <div class="ov-hub-pane">
          <div class="ov-pane-head">
            <h3 class="ov-pane-title">每月支出</h3>
            <el-button text type="primary" @click="openInfo()">管理 →</el-button>
          </div>
          <div class="ov-finance-amount-row">
            <span class="ov-currency-sym">¥</span>
            <span class="ov-amount-num">{{ total }}</span>
            <span class="ov-amount-unit">/ 月</span>
          </div>
          <p class="ov-finance-note">{{ priced.length }} / {{ items.length }} 项已填写费用 · 按周期折算为人民币</p>

          <div class="ov-health">
            <div class="ov-health-row">
              <span>有费用的记录已设到期日</span>
              <strong>{{ dated }} / {{ expiring.length }}</strong>
            </div>
            <div
              class="ov-health-bar"
              role="meter"
              aria-label="已设置到期日期的记录"
              :aria-valuenow="dated"
              aria-valuemin="0"
              :aria-valuemax="Math.max(expiring.length, 1)"
            >
              <span :style="{ transform: `scaleX(${expiring.length ? dated / expiring.length : 0})` }"></span>
            </div>
            <el-button v-if="missing" text type="primary" class="ov-health-action" @click="fillMissing">补全 {{ missing }} 项到期日期 →</el-button>
          </div>
        </div>
      </div>
    </section>
<AppDialog v-model="renewalsOpen" title="续费提醒" :width="720">
      <el-table v-if="renewals.length" :data="renewals">
        <el-table-column prop="name" label="名称" min-width="160" />
        <el-table-column label="标签" width="110">
          <template #default="{ row }"><el-tag v-if="tagOf(row)" size="small" type="info">{{ tagOf(row) }}</el-tag></template>
        </el-table-column>
        <el-table-column label="状态" width="140">
          <template #default="{ row }">
            <span :class="{ 'ov-text-danger': remaining(row.renewal) <= 0 }">{{ status(row) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="90" align="center">
          <template #default="{ row }">
            <el-button text type="primary" @click="renewalsOpen = false; openRecord(row.id)">查看</el-button>
          </template>
        </el-table-column>
      </el-table>
      <el-empty v-else description="30 天内没有到期的记录" />
    </AppDialog>
</div>
</template>
