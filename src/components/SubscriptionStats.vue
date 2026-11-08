<script setup>
import { ref, computed } from 'vue'
import { ElPopover } from 'element-plus'
import { IconCoin, IconCalendarDollar, IconChartBar, IconArrowsExchange } from '@tabler/icons-vue'
import { monthlyCost, chargeCost, nextCharge, hasPrice, formatMoney, priceLabel, currencyOf, cycleOf, loadRates, saveRates, CURRENCIES, DEFAULT_RATES } from '../utils/money.js'
import { localDay, diffDays } from '../utils/task-rules.js'
import { tagOf } from '../state/records.js'

// 信息管理支出统计：按月/年折算（人民币），按分类拆分，列出未来 30 天的扣费。
const props = defineProps({ items: { type: Array, required: true } })
const emit = defineEmits(['edit'])
const rates = ref(loadRates())
const today = localDay()

// 按第一个标签分组
const categoryOf = item => tagOf(item) || '未分类'
const priced = computed(() => props.items.filter(hasPrice))
const recurring = computed(() => priced.value.filter(item => cycleOf(item).months))
const monthly = computed(() => recurring.value.reduce((sum, item) => sum + monthlyCost(item, rates.value), 0))
const usedCurrencies = computed(() => [...new Set(priced.value.map(item => currencyOf(item).id))].filter(id => id !== 'CNY'))

const categories = computed(() => {
  const map = new Map()
  for (const item of recurring.value) {
    const key = categoryOf(item)
    const row = map.get(key) || { name: key, value: 0, count: 0 }
    row.value += monthlyCost(item, rates.value)
    row.count++
    map.set(key, row)
  }
  const rows = [...map.values()].sort((a, b) => b.value - a.value)
  const max = rows[0]?.value || 1
  return rows.map(row => ({ ...row, share: monthly.value ? row.value / monthly.value : 0, width: row.value / max }))
})

const upcoming = computed(() => priced.value
  .map(item => ({ item, date: nextCharge(item, today) }))
  .filter(x => x.date && x.date >= today && diffDays(x.date, today) <= 30)
  .map(x => ({ ...x, days: diffDays(x.date, today), cost: chargeCost(x.item, rates.value) }))
  .sort((a, b) => a.date.localeCompare(b.date)))
const upcomingTotal = computed(() => upcoming.value.reduce((sum, x) => sum + x.cost, 0))

const top = computed(() => [...recurring.value].sort((a, b) => monthlyCost(b, rates.value) - monthlyCost(a, rates.value)).slice(0, 5))
const money = value => formatMoney(value, '¥', value >= 1000 ? 0 : 2)
const when = days => (days === 0 ? '今天' : days === 1 ? '明天' : `${days} 天后`)

function setRate(id, value) {
  const next = { ...rates.value, [id]: Number(value) > 0 ? Number(value) : DEFAULT_RATES[id] }
  rates.value = next
  try { saveRates(next) } catch {}
}
</script>

<template>
  <section class="spend-stats" aria-label="支出统计">
    <div class="spend-kpis">
      <div class="spend-kpi">
        <span class="spend-kpi-label"><IconCoin :size="15" aria-hidden="true" />每月支出</span>
        <strong>{{ money(monthly) }}</strong>
        <small>{{ recurring.length }} 项周期费用，折合人民币</small>
      </div>
      <div class="spend-kpi">
        <span class="spend-kpi-label"><IconChartBar :size="15" aria-hidden="true" />每年支出</span>
        <strong>{{ money(monthly * 12) }}</strong>
        <small>{{ priced.length }} / {{ items.length }} 项填写了费用</small>
      </div>
      <div class="spend-kpi">
        <span class="spend-kpi-label"><IconCalendarDollar :size="15" aria-hidden="true" />未来 30 天扣费</span>
        <strong>{{ money(upcomingTotal) }}</strong>
        <small>{{ upcoming.length ? `${upcoming.length} 笔，最近一笔${when(upcoming[0].days)}` : '没有即将扣费的项目' }}</small>
      </div>
      <ElPopover v-if="usedCurrencies.length" placement="bottom-end" :width="260" trigger="click">
        <template #reference>
          <button type="button" class="spend-rates-button"><IconArrowsExchange :size="15" aria-hidden="true" />汇率</button>
        </template>
        <div class="spend-rates">
          <p>1 单位外币折合人民币（手动设置的近似值）</p>
          <label v-for="id in usedCurrencies" :key="id">
            <span>{{ CURRENCIES.find(c => c.id === id).label }} {{ id }}</span>
            <el-input-number :model-value="rates[id]" :min="0.0001" :step="0.01" :precision="4" size="small" controls-position="right" @update:model-value="setRate(id, $event)" />
          </label>
        </div>
      </ElPopover>
    </div>

    <div v-if="priced.length" class="spend-panels">
      <div class="spend-panel">
        <h3>按分类（每月）</h3>
        <ul class="spend-bars">
          <li v-for="row in categories" :key="row.name" :title="`${row.name}：${money(row.value)} / 月，${row.count} 项，占 ${Math.round(row.share * 100)}%`">
            <span class="spend-bar-name">{{ row.name }}</span>
            <span class="spend-bar-track"><i :style="{ transform: `scaleX(${Math.max(row.width, 0.02)})` }" /></span>
            <span class="spend-bar-value">{{ money(row.value) }}<small>{{ Math.round(row.share * 100) }}%</small></span>
          </li>
        </ul>
        <p v-if="!categories.length" class="spend-empty">只有一次性费用</p>
      </div>
      <div class="spend-panel">
        <h3>{{ upcoming.length ? '即将扣费' : '花费最多' }}</h3>
        <ul class="spend-list">
          <template v-if="upcoming.length">
            <li v-for="x in upcoming.slice(0, 5)" :key="x.item.id">
              <button type="button" @click="emit('edit', x.item)">
                <span class="spend-list-name">{{ x.item.name }}<small>{{ x.date.slice(5).replace('-', '月') }}日 · {{ when(x.days) }}</small></span>
                <span class="spend-list-value">{{ priceLabel(x.item) }}</span>
              </button>
            </li>
          </template>
          <template v-else>
            <li v-for="item in top" :key="item.id">
              <button type="button" @click="emit('edit', item)">
                <span class="spend-list-name">{{ item.name }}<small>{{ categoryOf(item) }}</small></span>
                <span class="spend-list-value">{{ money(monthlyCost(item, rates)) }} / 月</span>
              </button>
            </li>
          </template>
        </ul>
      </div>
    </div>
    <p v-else class="spend-empty">给记录填上费用和计费周期，这里会统计每月、每年的支出和即将扣费的项目。</p>
  </section>
</template>
