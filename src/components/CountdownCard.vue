<script setup>
import { ref, computed, onMounted } from 'vue'
import { IconHourglass, IconPlus, IconPinFilled } from '@tabler/icons-vue'
import CountdownEditor from './CountdownEditor.vue'
import { countdownStore, loadCountdowns } from '../state/countdowns.js'
import { sortCountdowns } from '../utils/countdown.js'
import { useTaskClock } from '../state/tasks.js'

// 总览里的「倒数日」：第一项大字显示，其余列在下面。
const today = useTaskClock()
const editing = ref(null)
onMounted(() => loadCountdowns())
const sorted = computed(() => sortCountdowns(countdownStore.items, today.value))
const hero = computed(() => sorted.value[0])
const rest = computed(() => sorted.value.slice(1, 5))
const dateText = date => { const [y, m, d] = date.split('-'); return `${y === today.value.slice(0, 4) ? '' : y + '年'}${Number(m)}月${Number(d)}日` }
</script>

<template>
  <section class="ov-card countdown-card" aria-labelledby="ov-countdown-title">
    <div class="ov-card-head">
      <h2 id="ov-countdown-title" class="ov-card-title"><IconHourglass :size="17" aria-hidden="true" />倒数日</h2>
      <div class="ov-card-actions">
        <el-button text type="primary" @click="editing = {}"><IconPlus :size="14" aria-hidden="true" />添加</el-button>
      </div>
    </div>
    <p v-if="countdownStore.error" class="ov-empty" role="alert">{{ countdownStore.error }}</p>
    <p v-else-if="!countdownStore.loaded" class="ov-empty" role="status">正在读取…</p>
    <template v-else-if="hero">
      <button type="button" class="countdown-hero" :class="{ 'is-past': hero.info.past, 'is-today': hero.info.days === 0 }" @click="editing = hero.item">
        <span class="countdown-hero-text">
          <span class="countdown-hero-title"><IconPinFilled v-if="hero.item.pinned" :size="13" aria-hidden="true" />{{ hero.item.title }}</span>
          <small>{{ dateText(hero.info.date) }} · {{ hero.info.text }}</small>
        </span>
        <span class="countdown-hero-number"><strong>{{ hero.info.number }}</strong>{{ hero.info.unit }}</span>
      </button>
      <ul v-if="rest.length" class="countdown-rows">
        <li v-for="{ item, info } in rest" :key="item.id">
          <button type="button" @click="editing = item">
            <span class="countdown-row-title">{{ item.title }}<small>{{ dateText(info.date) }}</small></span>
            <span class="countdown-row-days" :class="{ 'is-past': info.past }">{{ info.days === 0 ? '今天' : `${info.past ? '已' : ''}${info.number} 天` }}</span>
          </button>
        </li>
      </ul>
    </template>
    <div v-else class="ov-empty">
      <strong>记下重要的日子</strong>
      <span>生日、纪念日、发工资、旅行出发……到了当天会提醒你。</span>
      <el-button text type="primary" @click="editing = {}">添加第一个</el-button>
    </div>
    <CountdownEditor :item="editing" @close="editing = null" />
  </section>
</template>
