<script setup>
import { ref, reactive, computed, watch, onMounted, onUnmounted } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  IconRefresh, IconPlus, IconSearch, IconStar, IconStarFilled,
  IconChartLine, IconTrash, IconPencil, IconTrendingUp, IconArrowsSort,
} from '@tabler/icons-vue'
import AppDialog from '../components/AppDialog.vue'
import KlineChart from '../components/finance/KlineChart.vue'
import {
  MARKET_TABS, MARKET_META, colorScheme, financeData, financeLoading, financeError,
  loadFinance, searchFinance, fetchFinanceHistory, addWatchlistItem, updateWatchlistItem, removeWatchlistItem,
  displayCode, currencySign, fmtPrice, fmtSigned, fmtPct, fmtVol, trendClass,
} from '../state/finance.js'

const activeMarket = ref('all')
const filterText = ref('')
const sortBy = ref('default') // default | pctDesc | pctAsc | priceDesc

// ---- 自动刷新（30秒，隐藏标签页暂停） ----
let timer = null
function startAutoRefresh() {
  stopAutoRefresh()
  timer = setInterval(() => {
    if (!document.hidden) loadFinance({ refresh: true }).catch(() => {})
  }, 30_000)
}
function stopAutoRefresh() {
  if (timer) { clearInterval(timer); timer = null }
}

onMounted(() => {
  loadFinance().catch(() => {})
  startAutoRefresh()
})
onUnmounted(stopAutoRefresh)

async function manualRefresh() {
  try {
    await loadFinance({ refresh: true })
    ElMessage.success('行情已更新')
  } catch (e) {
    ElMessage.error(e.message || '刷新失败')
  }
}

const updatedLabel = computed(() => {
  if (!financeData.value.updatedAt) return ''
  return new Date(financeData.value.updatedAt).toLocaleTimeString('zh-CN', { hour12: false })
})

const filteredWatchlist = computed(() => {
  let list = financeData.value.watchlist || []
  if (activeMarket.value !== 'all') list = list.filter(i => i.market === activeMarket.value)
  const kw = filterText.value.trim().toLowerCase()
  if (kw) {
    list = list.filter(i =>
      i.name.toLowerCase().includes(kw) ||
      i.symbol.toLowerCase().includes(kw) ||
      displayCode(i).toLowerCase().includes(kw),
    )
  }
  if (sortBy.value === 'pctDesc') return [...list].sort((a, b) => (b.changePercent ?? -999) - (a.changePercent ?? -999))
  if (sortBy.value === 'pctAsc') return [...list].sort((a, b) => (a.changePercent ?? 999) - (b.changePercent ?? 999))
  if (sortBy.value === 'priceDesc') return [...list].sort((a, b) => (b.price ?? -1) - (a.price ?? -1))
  return list
})

const marketCounts = computed(() => {
  const counts = { all: 0, cn: 0, hk: 0, us: 0, crypto: 0 }
  for (const item of financeData.value.watchlist || []) {
    counts.all++
    if (counts[item.market] !== undefined) counts[item.market]++
  }
  return counts
})

// 按币种汇总持仓市值与浮动盈亏
const portfolioSummary = computed(() => {
  const byCur = {}
  for (const item of financeData.value.watchlist || []) {
    if (!(item.shares > 0) || item.price == null) continue
    const cur = item.currency || 'USD'
    byCur[cur] ??= { currency: cur, value: 0, pnl: 0, cost: 0, count: 0 }
    byCur[cur].value += item.marketValue || 0
    if (item.pnl !== null) {
      byCur[cur].pnl += item.pnl
      byCur[cur].cost += (item.shares * item.cost)
    }
    byCur[cur].count++
  }
  return Object.values(byCur).map(g => ({
    ...g,
    pnlPct: g.cost > 0 ? +((g.pnl / g.cost) * 100).toFixed(2) : null,
  }))
})

// ---- 置顶（控制总览卡片优先展示） & 删除 ----
async function togglePin(item) {
  try {
    await updateWatchlistItem(item.id, { pinned: item.pinned ? 0 : 1 })
    ElMessage.success(item.pinned ? '已取消总览置顶' : '已置顶，总览小卡片将优先展示')
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function removeItem(item) {
  try {
    await ElMessageBox.confirm(`将「${item.name}」从自选列表中移除？`, '移除自选', {
      confirmButtonText: '移除',
      cancelButtonText: '取消',
      type: 'warning',
    })
  } catch { return }
  try {
    await removeWatchlistItem(item.id)
    ElMessage.success('已移除')
  } catch (e) {
    ElMessage.error(e.message)
  }
}

// ---- 添加自选弹窗 ----
const addDialog = reactive({
  open: false,
  market: 'all',
  query: '',
  searching: false,
  results: [],
  adding: '',
})
let searchTimer = null

function openAddDialog() {
  addDialog.market = activeMarket.value === 'all' ? 'all' : activeMarket.value
  addDialog.query = ''
  addDialog.results = []
  addDialog.open = true
  if (addDialog.market === 'crypto') runSearch()
}

async function runSearch() {
  const q = addDialog.query.trim()
  if (!q && addDialog.market !== 'crypto') {
    addDialog.results = []
    return
  }
  addDialog.searching = true
  try {
    const res = await searchFinance(q, addDialog.market)
    addDialog.results = res.items || []
  } catch {
    addDialog.results = []
  } finally {
    addDialog.searching = false
  }
}

watch(() => [addDialog.query, addDialog.market], () => {
  if (!addDialog.open) return
  clearTimeout(searchTimer)
  searchTimer = setTimeout(runSearch, 280)
})

const existingKeys = computed(() => new Set((financeData.value.watchlist || []).map(i => `${i.market}:${i.symbol}`)))

async function quickAdd(candidate) {
  const key = `${candidate.market}:${candidate.symbol}`
  if (addDialog.adding) return
  addDialog.adding = key
  try {
    await addWatchlistItem({
      market: candidate.market,
      symbol: candidate.symbol,
      secid: candidate.secid || '',
      name: candidate.name,
    })
    ElMessage.success(`已添加「${candidate.name}」到自选`)
  } catch (e) {
    ElMessage.error(e.message || '添加失败')
  } finally {
    addDialog.adding = ''
  }
}

// ---- 持仓编辑弹窗 ----
const holdDialog = reactive({ open: false, saving: false, item: null, name: '', shares: 0, cost: 0, pinned: false })

function openHoldDialog(item) {
  holdDialog.item = item
  holdDialog.name = item.name
  holdDialog.shares = Number(item.shares) || 0
  holdDialog.cost = Number(item.cost) || 0
  holdDialog.pinned = Boolean(item.pinned)
  holdDialog.open = true
}

async function saveHolding() {
  if (!holdDialog.item || holdDialog.saving) return
  holdDialog.saving = true
  try {
    await updateWatchlistItem(holdDialog.item.id, {
      name: holdDialog.name.trim() || holdDialog.item.name,
      shares: Math.max(0, Number(holdDialog.shares) || 0),
      cost: Math.max(0, Number(holdDialog.cost) || 0),
      pinned: holdDialog.pinned ? 1 : 0,
    })
    holdDialog.open = false
    ElMessage.success('持仓设置已保存')
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    holdDialog.saving = false
  }
}

// ---- 详情 & 专业 K 线走势弹窗 ----
const detail = reactive({
  open: false,
  item: null,
  interval: '1d',
  loading: false,
  points: [],
})

async function openDetail(item) {
  detail.item = item
  detail.interval = '1d'
  detail.open = true
  await loadDetailHistory()
}

async function loadDetailHistory() {
  if (!detail.item) return
  detail.loading = true
  detail.points = []
  try {
    const res = await fetchFinanceHistory({
      market: detail.item.market,
      symbol: detail.item.symbol,
      secid: detail.item.secid || '',
      days: 240,
      interval: detail.interval,
    })
    detail.points = res.points || []
  } catch {
    detail.points = []
  } finally {
    detail.loading = false
  }
}

function setHistoryInterval(iv) {
  if (detail.interval === iv) return
  detail.interval = iv
  loadDetailHistory()
}
</script>

<template>
  <section class="fin-page" aria-label="金融看板">
    <header class="fin-head">
      <div class="fin-title-wrap">
        <h1><IconTrendingUp :size="22" aria-hidden="true" />金融看板</h1>
        <span class="fin-sub">
          A股 · 港股 · 美股 · 加密货币免费实时行情
          <template v-if="updatedLabel"> · 更新于 {{ updatedLabel }}</template>
        </span>
      </div>
      <div class="fin-head-actions">
        <div class="fin-scheme-toggle" role="group" aria-label="涨跌配色">
          <button type="button" :class="{ active: colorScheme === 'cn' }" @click="colorScheme = 'cn'">红涨绿跌</button>
          <button type="button" :class="{ active: colorScheme === 'us' }" @click="colorScheme = 'us'">绿涨红跌</button>
        </div>
        <el-button :loading="financeLoading" @click="manualRefresh">
          <IconRefresh v-if="!financeLoading" :size="15" aria-hidden="true" />刷新
        </el-button>
        <el-button type="primary" @click="openAddDialog">
          <IconPlus :size="15" aria-hidden="true" />添加自选
        </el-button>
      </div>
    </header>

    <!-- 全球核心指数 -->
    <section class="fin-indices" aria-label="全球核心指数">
      <button
        v-for="idx in financeData.indices"
        :key="idx.market + ':' + idx.symbol"
        type="button"
        class="fin-index-card"
        @click="openDetail(idx)"
      >
        <div class="fin-index-top">
          <span class="fin-index-name">{{ idx.name }}</span>
          <span class="fin-mkt-dot" :style="{ '--mkt': MARKET_META[idx.market]?.color }">{{ MARKET_META[idx.market]?.tag }}</span>
        </div>
        <strong class="fin-index-price" :class="trendClass(idx.changePercent)">
          {{ fmtPrice(idx.price, idx.market) }}
        </strong>
        <div class="fin-index-chg" :class="trendClass(idx.changePercent)">
          <span>{{ fmtSigned(idx.change, idx.market === 'crypto' ? 1 : 2) }}</span>
          <span>{{ fmtPct(idx.changePercent) }}</span>
        </div>
      </button>
    </section>

    <!-- 持仓汇总（仅当设置了持仓数量时显示） -->
    <section v-if="portfolioSummary.length" class="fin-portfolio" aria-label="持仓汇总">
      <span class="fin-portfolio-label">自选持仓汇总</span>
      <div class="fin-portfolio-items">
        <div v-for="g in portfolioSummary" :key="g.currency" class="fin-portfolio-chip">
          <span class="fin-p-cur">{{ g.currency }} 市值</span>
          <strong>{{ currencySign(g.currency) }}{{ g.value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }}</strong>
          <span v-if="g.pnlPct !== null" class="fin-p-pnl" :class="trendClass(g.pnl)">
            盈亏 {{ fmtSigned(g.pnl) }} ({{ fmtPct(g.pnlPct) }})
          </span>
        </div>
      </div>
    </section>

    <!-- 自选筛选工具栏 -->
    <div class="fin-toolbar">
      <div class="fin-tabs" role="tablist" aria-label="市场切换">
        <button
          v-for="tab in MARKET_TABS"
          :key="tab.id"
          type="button"
          role="tab"
          :aria-selected="activeMarket === tab.id"
          :class="{ active: activeMarket === tab.id }"
          @click="activeMarket = tab.id"
        >
          {{ tab.label }}
          <small>{{ marketCounts[tab.id] || 0 }}</small>
        </button>
      </div>
      <div class="fin-filter-right">
        <el-input v-model="filterText" clearable size="small" placeholder="筛选名称或代码" class="fin-search">
          <template #prefix><IconSearch :size="14" /></template>
        </el-input>
        <el-select v-model="sortBy" size="small" class="fin-sort">
          <template #prefix><IconArrowsSort :size="14" /></template>
          <el-option value="default" label="默认排序" />
          <el-option value="pctDesc" label="涨幅从高到低" />
          <el-option value="pctAsc" label="跌幅从高到低" />
          <el-option value="priceDesc" label="价格从高到低" />
        </el-select>
      </div>
    </div>

    <!-- 自选列表 -->
    <div class="fin-table-card">
      <div v-if="financeError && !financeData.watchlist.length" class="fin-empty">
        <p>{{ financeError }}</p>
        <el-button size="small" @click="manualRefresh">重试</el-button>
      </div>
      <div v-else-if="!filteredWatchlist.length" class="fin-empty">
        <p>{{ filterText ? '没有匹配的自选标的' : '当前市场还没有自选标的' }}</p>
        <el-button type="primary" size="small" @click="openAddDialog">添加自选</el-button>
      </div>
      <div v-else class="fin-table-wrap">
        <table class="fin-table">
          <thead>
            <tr>
              <th style="width: 36px"></th>
              <th>名称 / 代码</th>
              <th class="is-num">最新价</th>
              <th class="is-num">涨跌额</th>
              <th class="is-num">涨跌幅</th>
              <th class="is-num fin-col-hide-sm">今开 / 最高 / 最低</th>
              <th class="is-num fin-col-hide-md">持仓 / 盈亏</th>
              <th class="is-actions">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in filteredWatchlist" :key="item.id" @click="openDetail(item)">
              <td @click.stop>
                <button
                  type="button"
                  class="fin-pin-btn"
                  :class="{ pinned: item.pinned }"
                  :title="item.pinned ? '取消总览置顶' : '置顶到总览小卡片'"
                  @click="togglePin(item)"
                >
                  <component :is="item.pinned ? IconStarFilled : IconStar" :size="15" />
                </button>
              </td>
              <td>
                <div class="fin-name-cell">
                  <strong>{{ item.name }}</strong>
                  <div class="fin-code-row">
                    <span class="fin-mkt-badge" :style="{ '--mkt': MARKET_META[item.market]?.color }">{{ MARKET_META[item.market]?.tag }}</span>
                    <code>{{ displayCode(item) }}</code>
                  </div>
                </div>
              </td>
              <td class="is-num fin-price-cell" :class="trendClass(item.changePercent)">
                <small class="fin-cur-sign">{{ currencySign(item.currency) }}</small>{{ fmtPrice(item.price, item.market) }}
              </td>
              <td class="is-num" :class="trendClass(item.changePercent)">
                {{ fmtSigned(item.change, item.market === 'crypto' ? 2 : 2) }}
              </td>
              <td class="is-num">
                <span class="fin-pct-pill" :class="trendClass(item.changePercent)">
                  {{ fmtPct(item.changePercent) }}
                </span>
              </td>
              <td class="is-num fin-ohl fin-col-hide-sm">
                <span>{{ fmtPrice(item.open, item.market) }}</span>
                <em>/</em>
                <span>{{ fmtPrice(item.high, item.market) }}</span>
                <em>/</em>
                <span>{{ fmtPrice(item.low, item.market) }}</span>
              </td>
              <td class="is-num fin-col-hide-md" @click.stop="openHoldDialog(item)">
                <template v-if="item.shares > 0">
                  <div class="fin-hold-val">{{ currencySign(item.currency) }}{{ item.marketValue.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }}</div>
                  <div v-if="item.pnl !== null" class="fin-hold-pnl" :class="trendClass(item.pnl)">
                    {{ fmtSigned(item.pnl) }} ({{ fmtPct(item.pnlPercent) }})
                  </div>
                </template>
                <span v-else class="fin-hold-empty">+ 记持仓</span>
              </td>
              <td class="is-actions" @click.stop>
                <el-button text size="small" title="查看走势" @click="openDetail(item)"><IconChartLine :size="16" /></el-button>
                <el-button text size="small" title="编辑持仓/置顶" @click="openHoldDialog(item)"><IconPencil :size="15" /></el-button>
                <el-button text size="small" type="danger" title="移除自选" @click="removeItem(item)"><IconTrash :size="15" /></el-button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- 添加自选弹窗 -->
    <AppDialog v-model="addDialog.open" title="添加自选标的" description="支持搜索 A股、港股、美股代码/中文名，或输入加密货币符号（如 BTC、ETH、SOL、PEPE）" :width="560">
      <div class="fin-add-controls">
        <el-select v-model="addDialog.market" style="width: 120px">
          <el-option value="all" label="全部市场" />
          <el-option value="cn" label="A股" />
          <el-option value="hk" label="港股" />
          <el-option value="us" label="美股" />
          <el-option value="crypto" label="加密货币" />
        </el-select>
        <el-input
          v-model="addDialog.query"
          clearable
          placeholder="例如：茅台、600519、00700、NVDA、BTC…"
          @keydown.enter.prevent="runSearch"
        >
          <template #prefix><IconSearch :size="15" /></template>
        </el-input>
      </div>
      <div class="fin-search-list">
        <p v-if="addDialog.searching" class="fin-search-hint">正在搜索…</p>
        <p v-else-if="!addDialog.results.length" class="fin-search-hint">
          {{ addDialog.query.trim() ? '未找到匹配标的，试试输入更完整的代码或切换市场' : '输入代码、简称或拼音开始搜索' }}
        </p>
        <div v-for="c in addDialog.results" :key="c.market + ':' + c.symbol" class="fin-search-row">
          <div>
            <strong>{{ c.name }}</strong>
            <div class="fin-code-row">
              <span class="fin-mkt-badge" :style="{ '--mkt': MARKET_META[c.market]?.color }">{{ c.tag || MARKET_META[c.market]?.tag }}</span>
              <code>{{ displayCode(c) }}</code>
            </div>
          </div>
          <el-button
            size="small"
            :type="existingKeys.has(c.market + ':' + c.symbol) ? 'default' : 'primary'"
            :disabled="existingKeys.has(c.market + ':' + c.symbol)"
            :loading="addDialog.adding === (c.market + ':' + c.symbol)"
            @click="quickAdd(c)"
          >
            {{ existingKeys.has(c.market + ':' + c.symbol) ? '已在自选' : '加入自选' }}
          </el-button>
        </div>
      </div>
    </AppDialog>

    <!-- 持仓设置弹窗 -->
    <AppDialog v-model="holdDialog.open" :title="holdDialog.item ? `编辑 · ${holdDialog.item.name}` : '编辑持仓'" :width="420">
      <el-form label-position="top" @submit.prevent="saveHolding">
        <el-form-item label="显示名称">
          <el-input v-model="holdDialog.name" maxlength="60" />
        </el-form-item>
        <div class="fin-hold-grid">
          <el-form-item label="持有数量（股 / 枚）">
            <el-input-number v-model="holdDialog.shares" :min="0" :precision="4" :controls="false" style="width: 100%" />
          </el-form-item>
          <el-form-item :label="`成本价（${holdDialog.item?.currency || 'USD'}）`">
            <el-input-number v-model="holdDialog.cost" :min="0" :precision="4" :controls="false" style="width: 100%" />
          </el-form-item>
        </div>
        <el-form-item>
          <el-checkbox v-model="holdDialog.pinned">置顶（优先显示在总览金融小卡片）</el-checkbox>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="holdDialog.open = false">取消</el-button>
        <el-button type="primary" :loading="holdDialog.saving" @click="saveHolding">保存</el-button>
      </template>
    </AppDialog>

    <!-- 详情与专业交互式 K 线走势弹窗 -->
    <AppDialog
      v-model="detail.open"
      :title="detail.item ? `${detail.item.name} (${displayCode(detail.item)})` : ''"
      :description="detail.item ? `${MARKET_META[detail.item.market]?.label || ''} · ${detail.item.currency}` : ''"
      :width="920"
    >
      <template v-if="detail.item">
        <div class="fin-detail-top">
          <div class="fin-detail-price-box" :class="trendClass(detail.item.changePercent)">
            <strong class="fin-detail-price">{{ currencySign(detail.item.currency) }}{{ fmtPrice(detail.item.price, detail.item.market) }}</strong>
            <span>{{ fmtSigned(detail.item.change) }} ({{ fmtPct(detail.item.changePercent) }})</span>
          </div>
          <div class="fin-stats-inline">
            <div><span>今开</span><strong>{{ fmtPrice(detail.item.open, detail.item.market) }}</strong></div>
            <div><span>昨收</span><strong>{{ fmtPrice(detail.item.prevClose, detail.item.market) }}</strong></div>
            <div><span>最高</span><strong>{{ fmtPrice(detail.item.high, detail.item.market) }}</strong></div>
            <div><span>最低</span><strong>{{ fmtPrice(detail.item.low, detail.item.market) }}</strong></div>
            <div><span>成交量/额</span><strong>{{ fmtVol(detail.item.volume) }}</strong></div>
          </div>
        </div>

        <KlineChart
          :points="detail.points"
          :market="detail.item.market"
          :interval="detail.interval"
          :loading="detail.loading"
          @update:interval="setHistoryInterval"
        />
      </template>
    </AppDialog>
  </section>
</template>

<style scoped>
.fin-page { display: flex; flex-direction: column; gap: 16px; color: var(--color-ink); }
.fin-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; }
.fin-title-wrap { display: flex; align-items: baseline; flex-wrap: wrap; gap: 10px; }
.fin-title-wrap h1 { margin: 0; font-size: 22px; font-weight: 700; display: inline-flex; align-items: center; gap: 8px; }
.fin-sub { font-size: 13px; color: var(--color-muted); }
.fin-head-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.fin-head-actions .el-button { display: inline-flex; align-items: center; gap: 5px; }

.fin-scheme-toggle { display: inline-flex; padding: 2px; border: 1px solid var(--color-line); border-radius: 999px; background: var(--color-surface); }
.fin-scheme-toggle button { border: 0; background: transparent; color: var(--color-muted); font: inherit; font-size: 12px; padding: 4px 10px; border-radius: 999px; cursor: pointer; }
.fin-scheme-toggle button.active { background: var(--color-accent-soft); color: var(--color-accent-strong); font-weight: 600; }

.fin-indices { display: grid; grid-template-columns: repeat(auto-fit, minmax(156px, 1fr)); gap: 10px; }
.fin-index-card { display: flex; flex-direction: column; gap: 6px; padding: 12px 14px; border: 1px solid var(--color-line); border-radius: var(--radius-card); background: var(--color-surface); text-align: left; cursor: pointer; transition: border-color .16s, transform .16s; font: inherit; }
.fin-index-card:hover { border-color: var(--color-accent-line); transform: translateY(-1px); }
.fin-index-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.fin-index-name { font-size: 13px; font-weight: 600; color: var(--color-ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fin-mkt-dot { font-size: 10.5px; font-weight: 600; padding: 1px 6px; border-radius: 999px; color: var(--mkt, var(--color-accent)); background: color-mix(in srgb, var(--mkt, var(--color-accent)) 12%, transparent); }
.fin-index-price { font-size: 19px; font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1.15; }
.fin-index-chg { display: flex; gap: 8px; font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; }

.fin-portfolio { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; padding: 10px 14px; border: 1px solid var(--color-line); border-radius: var(--radius-card); background: var(--color-surface); }
.fin-portfolio-label { font-size: 12.5px; font-weight: 600; color: var(--color-muted); }
.fin-portfolio-items { display: flex; flex-wrap: wrap; gap: 14px; }
.fin-portfolio-chip { display: inline-flex; align-items: baseline; gap: 8px; font-variant-numeric: tabular-nums; }
.fin-p-cur { font-size: 12px; color: var(--color-muted); }
.fin-p-pnl { font-size: 12.5px; font-weight: 600; }

.fin-toolbar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; }
.fin-tabs { display: flex; flex-wrap: wrap; gap: 6px; }
.fin-tabs button { display: inline-flex; align-items: center; gap: 5px; height: 32px; padding: 0 13px; border: 1px solid var(--color-line); border-radius: 999px; background: var(--color-surface); color: var(--color-ink-2); font: inherit; font-size: 13px; cursor: pointer; }
.fin-tabs button small { font-size: 11px; color: var(--color-muted); }
.fin-tabs button.active { border-color: var(--color-accent); background: var(--color-accent-soft); color: var(--color-accent-strong); font-weight: 600; }
.fin-tabs button.active small { color: var(--color-accent-strong); }
.fin-filter-right { display: flex; align-items: center; gap: 8px; }
.fin-search { width: 190px; }
.fin-sort { width: 145px; }

.fin-table-card { border: 1px solid var(--color-line); border-radius: var(--radius-card); background: var(--color-surface); overflow: hidden; }
.fin-table-wrap { overflow-x: auto; }
.fin-table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
.fin-table th { padding: 10px 12px; text-align: left; font-size: 12px; font-weight: 600; color: var(--color-muted); border-bottom: 1px solid var(--color-line); white-space: nowrap; }
.fin-table td { padding: 11px 12px; border-bottom: 1px solid color-mix(in srgb, var(--color-line) 65%, transparent); vertical-align: middle; }
.fin-table tbody tr { cursor: pointer; transition: background .14s; }
.fin-table tbody tr:hover { background: color-mix(in srgb, var(--color-accent-soft) 45%, transparent); }
.fin-table tbody tr:last-child td { border-bottom: 0; }
.fin-table .is-num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.fin-table .is-actions { text-align: right; white-space: nowrap; }

.fin-pin-btn { border: 0; background: transparent; color: var(--color-muted); cursor: pointer; padding: 4px; display: inline-flex; border-radius: 6px; }
.fin-pin-btn.pinned { color: #f59e0b; }
.fin-pin-btn:hover { background: var(--color-accent-soft); }

.fin-name-cell { display: flex; flex-direction: column; gap: 2px; }
.fin-name-cell strong { font-size: 14px; font-weight: 600; color: var(--color-ink); }
.fin-code-row { display: inline-flex; align-items: center; gap: 6px; }
.fin-code-row code { font-size: 11.5px; color: var(--color-muted); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.fin-mkt-badge { font-size: 10.5px; font-weight: 600; padding: 0 5px; border-radius: 4px; color: var(--mkt, var(--color-accent)); background: color-mix(in srgb, var(--mkt, var(--color-accent)) 12%, transparent); }

.fin-price-cell { font-size: 15px; font-weight: 700; }
.fin-cur-sign { font-size: 11px; font-weight: 500; margin-right: 2px; opacity: .75; }
.fin-pct-pill { display: inline-block; min-width: 68px; text-align: center; padding: 3px 8px; border-radius: 6px; font-size: 12.5px; font-weight: 600; }
.fin-ohl { font-size: 12.5px; color: var(--color-ink-2); }
.fin-ohl em { font-style: normal; color: var(--color-muted); margin: 0 4px; }
.fin-hold-val { font-size: 13px; font-weight: 600; color: var(--color-ink); }
.fin-hold-pnl { font-size: 11.5px; font-weight: 600; }
.fin-hold-empty { font-size: 12px; color: var(--color-muted); opacity: .7; }
.fin-hold-empty:hover { color: var(--color-accent); opacity: 1; }

.is-red { color: #dc2626; }
.is-green { color: #16a34a; }
.is-flat { color: var(--color-muted); }
.fin-pct-pill.is-red { background: rgba(220, 38, 38, 0.11); color: #dc2626; }
.fin-pct-pill.is-green { background: rgba(22, 163, 74, 0.11); color: #16a34a; }
.fin-pct-pill.is-flat { background: var(--color-line); color: var(--color-muted); }

.fin-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; padding: 48px 20px; color: var(--color-muted); }
.fin-empty p { margin: 0; font-size: 13.5px; }

.fin-add-controls { display: flex; gap: 8px; margin-bottom: 12px; }
.fin-search-list { max-height: 340px; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; }
.fin-search-hint { text-align: center; color: var(--color-muted); font-size: 13px; padding: 28px 0; margin: 0; }
.fin-search-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 9px 12px; border: 1px solid var(--color-line); border-radius: 10px; }
.fin-hold-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }

.fin-detail-top { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; margin-bottom: 12px; }
.fin-detail-price-box { display: flex; align-items: baseline; gap: 10px; font-variant-numeric: tabular-nums; }
.fin-detail-price { font-size: 28px; font-weight: 700; line-height: 1; }
.fin-stats-inline { display: flex; flex-wrap: wrap; gap: 16px; padding: 8px 14px; border-radius: 10px; background: color-mix(in srgb, var(--color-line) 24%, transparent); }
.fin-stats-inline div { display: flex; flex-direction: column; gap: 2px; }
.fin-stats-inline span { font-size: 11px; color: var(--color-muted); }
.fin-stats-inline strong { font-size: 13px; font-variant-numeric: tabular-nums; }

@media (max-width: 960px) { .fin-col-hide-md { display: none; } }
@media (max-width: 720px) { .fin-col-hide-sm { display: none; } }
</style>
