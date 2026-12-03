<script setup>
import { ref, computed, onMounted } from 'vue'
import { IconTrendingUp, IconRefresh } from '@tabler/icons-vue'
import {
  MARKET_META, financeData, financeLoading, financeError, loadFinance,
  displayCode, fmtPrice, fmtPct, trendClass,
} from '../../state/finance.js'

const emit = defineEmits(['navigate'])
const tab = ref('indices') // indices | watchlist | crypto

const rows = computed(() => {
  if (tab.value === 'indices') return (financeData.value.indices || []).slice(0, 5)
  if (tab.value === 'crypto') return (financeData.value.watchlist || []).filter(i => i.market === 'crypto').slice(0, 5)
  return (financeData.value.watchlist || []).slice(0, 5)
})

const hasData = computed(() => (financeData.value.indices?.length || 0) > 0 || (financeData.value.watchlist?.length || 0) > 0)

onMounted(() => {
  if (!hasData.value) loadFinance().catch(() => {})
})
</script>

<template>
  <section class="ov-card ov-fin-card" aria-labelledby="ov-finance-title">
    <div class="ov-card-head">
      <h2 id="ov-finance-title" class="ov-card-title">
        <IconTrendingUp :size="17" aria-hidden="true" />
        金融看板
      </h2>
      <div class="ov-card-actions">
        <el-button
          text
          size="small"
          class="ov-fin-refresh"
          :loading="financeLoading"
          title="刷新行情"
          @click="loadFinance({ refresh: true }).catch(() => {})"
        >
          <IconRefresh v-if="!financeLoading" :size="14" aria-hidden="true" />
        </el-button>
        <el-button text type="primary" @click="emit('navigate', 'finance')">详情 →</el-button>
      </div>
    </div>

    <div class="ov-fin-tabs" role="tablist" aria-label="行情视图">
      <button type="button" role="tab" :aria-selected="tab === 'indices'" :class="{ active: tab === 'indices' }" @click="tab = 'indices'">指数</button>
      <button type="button" role="tab" :aria-selected="tab === 'watchlist'" :class="{ active: tab === 'watchlist' }" @click="tab = 'watchlist'">自选</button>
      <button type="button" role="tab" :aria-selected="tab === 'crypto'" :class="{ active: tab === 'crypto' }" @click="tab = 'crypto'">加密</button>
    </div>

    <p v-if="financeLoading && !hasData" class="ov-empty" role="status">正在读取行情…</p>
    <div v-else-if="financeError && !hasData" class="ov-empty" role="alert">
      <span>{{ financeError }}</span>
      <el-button size="small" text type="primary" @click="loadFinance({ refresh: true }).catch(() => {})">重试</el-button>
    </div>
    <p v-else-if="!rows.length" class="ov-empty">暂无行情数据</p>
    <ul v-else class="ov-fin-list">
      <li v-for="item in rows" :key="item.market + ':' + item.symbol">
        <button type="button" class="ov-fin-row" @click="emit('navigate', 'finance')">
          <span class="ov-fin-left">
            <span class="ov-fin-tag" :style="{ '--mkt': MARKET_META[item.market]?.color }">{{ MARKET_META[item.market]?.tag }}</span>
            <span class="ov-fin-name" :title="`${item.name} (${displayCode(item)})`">{{ item.name }}</span>
          </span>
          <span class="ov-fin-right">
            <strong class="ov-fin-price">{{ fmtPrice(item.price, item.market) }}</strong>
            <span class="ov-fin-pct" :class="trendClass(item.changePercent)">{{ fmtPct(item.changePercent) }}</span>
          </span>
        </button>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.ov-fin-card { display: flex; flex-direction: column; gap: 8px; }
.ov-fin-refresh { padding: 4px !important; }
.ov-fin-tabs { display: inline-flex; gap: 4px; }
.ov-fin-tabs button {
  border: 1px solid var(--color-line);
  background: transparent;
  color: var(--color-muted);
  font: inherit;
  font-size: 11.5px;
  padding: 2px 9px;
  border-radius: 999px;
  cursor: pointer;
}
.ov-fin-tabs button.active {
  border-color: var(--color-accent);
  background: var(--color-accent-soft);
  color: var(--color-accent-strong);
  font-weight: 600;
}
.ov-fin-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.ov-fin-row {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 6px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--color-ink);
  font: inherit;
  cursor: pointer;
  transition: background .14s;
}
.ov-fin-row:hover { background: color-mix(in srgb, var(--color-accent-soft) 55%, transparent); }
.ov-fin-left { display: flex; align-items: center; gap: 6px; min-width: 0; }
.ov-fin-tag {
  flex-shrink: 0;
  font-size: 10px;
  font-weight: 600;
  padding: 0 5px;
  line-height: 16px;
  border-radius: 4px;
  color: var(--mkt, var(--color-accent));
  background: color-mix(in srgb, var(--mkt, var(--color-accent)) 12%, transparent);
}
.ov-fin-name { font-size: 12.5px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ov-fin-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; font-variant-numeric: tabular-nums; }
.ov-fin-price { font-size: 12.5px; font-weight: 600; }
.ov-fin-pct { min-width: 56px; text-align: right; font-size: 11.5px; font-weight: 600; padding: 1px 6px; border-radius: 5px; }
.ov-fin-pct.is-red { background: rgba(220, 38, 38, 0.11); color: #dc2626; }
.ov-fin-pct.is-green { background: rgba(22, 163, 74, 0.11); color: #16a34a; }
.ov-fin-pct.is-flat { background: var(--color-line); color: var(--color-muted); }
</style>
