<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NCard, NPagination, NRadioButton, NRadioGroup } from 'naive-ui'
import type { AnalysisReport } from '@/types/analytics'
import { displayDate, displayRange, number, trend, trendWindow, type DateRange, type Interval } from './periods'

const props = defineProps<{ report: AnalysisReport; range: DateRange }>()
const interval = ref<Interval>('day')
const page = ref(1)
const pageSize = 31
const windowed = computed(() => trendWindow(props.range, interval.value, pageSize))
watch(windowed, ({ pages }) => { page.value = pages }, { immediate: true, flush: 'sync' })
const visible = computed(() => trend(props.report.days, windowed.value.bounds(page.value), interval.value))
const max = computed(() => visible.value.reduce((n, item) => Math.max(n, item.count), 1))
const selected = ref(0)
const focus = computed(() => visible.value[selected.value])
watch(visible, rows => {
  selected.value = Math.max(0, rows.findIndex(row => row.count === max.value))
}, { immediate: true })
const labels = ['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz']
const hourly = computed(() => {
  const grid = Array.from({ length: 7 }, () => Array<number>(24).fill(0))
  let peak = 0
  for (const { weekday, hour, count } of props.report.hours) {
    grid[weekday][hour] = count
    peak = Math.max(peak, count)
  }
  return { grid, peak }
})
const slot = ref('')
const activeHour = ref(0)
function navigate(event: KeyboardEvent, index: number, columns: number, size: number) {
  const shifts: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }
  const delta = shifts[event.key]
  if (!delta || event.altKey || event.ctrlKey || event.metaKey) return
  event.preventDefault()
  const next = index + delta
  if (next < 0 || next >= size) return
  const parent = (event.currentTarget as HTMLElement).parentElement
  parent?.querySelectorAll('button')[next]?.focus()
}
watch(hourly, ({ grid, peak }) => {
  const day = grid.findIndex(row => row.includes(peak))
  if (day >= 0) slot.value = describe(day, grid[day].indexOf(peak), peak)
}, { immediate: true })
function describe(day: number, hour: number, count: number) {
  return labels[day] + ' ' + String(hour).padStart(2, '0') + ':00 · ' + number(count) + ' üretim'
}
</script>

<template>
  <n-card size="small">
    <div class="chart-head">
      <h2>Üretim trendi</h2>
      <n-radio-group v-model:value="interval" size="small" aria-label="Grafik aralığı">
        <n-radio-button value="day">Günlük</n-radio-button>
        <n-radio-button value="week">Haftalık</n-radio-button>
        <n-radio-button value="month">Aylık</n-radio-button>
      </n-radio-group>
    </div>
    <p v-if="focus" class="detail">{{ displayRange([focus.from, focus.to]) }} · <b>{{ number(focus.count) }} üretim</b></p>
    <div class="plot" aria-label="Dönemlere göre üretim">
      <button v-for="(item, i) in visible" :key="item.from" type="button"
        :aria-label="displayRange([item.from, item.to]) + ' · ' + item.count + ' üretim'"
        :tabindex="selected === i ? 0 : -1" @keydown="navigate($event, i, 1, visible.length)"
        :class="{ selected: selected === i }" @focus="selected = i" @mouseenter="selected = i" @click="selected = i">
        <span :style="{ height: (item.count / max * 100) + '%', opacity: item.count ? 1 : 0.25 }" />
      </button>
    </div>
    <div v-if="visible.length" class="chart-head axis">
      <span>{{ displayDate(visible[0].from) }}</span>
      <span>{{ displayDate(visible[visible.length - 1].to) }}</span>
    </div>
    <n-pagination v-if="windowed.pages > 1" v-model:page="page" simple :page-count="windowed.pages" />
  </n-card>

  <n-card size="small">
    <div class="chart-head"><h2>Yoğunluk haritası</h2><span class="muted">Türkiye saati</span></div>
    <p class="detail">{{ slot }}</p>
    <div class="heat-scroll">
      <div class="matrix">
        <span />
        <span v-for="i in 24" :key="i">{{ (i - 1) % 3 === 0 ? String(i-1).padStart(2, '0') : '' }}</span>
        <template v-for="(row, day) in hourly.grid" :key="day">
          <span>{{ labels[day] }}</span>
          <button v-for="(count, hour) in row" :key="hour" type="button" :aria-label="describe(day,hour,count)"
            :title="describe(day,hour,count)" :style="{ '--level': count ? 0.22 + 0.78 * count / hourly.peak : 0 }"
            :tabindex="activeHour === day * 24 + hour ? 0 : -1" @keydown="navigate($event, day * 24 + hour, 24, 168)"
            @click="slot = describe(day,hour,count)" @focus="activeHour = day * 24 + hour; slot = describe(day,hour,count)"
            @mouseenter="slot = describe(day,hour,count)" />
        </template>
      </div>
    </div>
    <div class="legend">Az <span /> Çok</div>
  </n-card>
</template>

<style scoped>
h2 { font-size: 17px; margin: 0; }
.chart-head { display: flex; flex-wrap: wrap; gap: 8px; justify-content: space-between; align-items: center; }
.muted, .axis, .legend { font-size: 12px; opacity: .78; }
.detail { margin: 14px 0; font-variant-numeric: tabular-nums; }
.plot { display: flex; align-items: stretch; height: 164px; gap: 2px;
  background: repeating-linear-gradient(0deg, #8495ad2a 0 1px, transparent 1px 25%); }
button { padding: 0; border: 0; cursor: pointer; background: transparent; }
.plot button { flex: 1; display: flex; justify-content: center; align-items: flex-end; }
.plot span { width: 100%; max-width: 58px; min-height: 3px; background: #4786ed; border-radius: 4px 4px 0 0; }
.plot .selected { background: #3187fa13; }
.selected span { background: #10a493; }
.axis { margin: 6px 0 8px; }
.heat-scroll { overflow-x: auto; }
.matrix { display: grid; grid-template-columns: 30px repeat(24, minmax(12px,1fr)); gap: 3px; min-width: 393px; }
.matrix span { font-size: 11px; opacity: .8; }
.matrix button { min-height: 19px; background: #8598ab22; border-radius: 3px; position: relative; }
.matrix button::after { content: ''; position: absolute; inset: 0; background: #0b9e8f; border-radius: inherit; opacity: var(--level); }
.matrix button:hover, button:focus-visible { outline: 2px solid #398be8; outline-offset: -1px; }
.legend { display: flex; gap: 6px; align-items: center; justify-content: flex-end; margin-top: 12px; }
.legend span { width: 66px; height: 8px; border-radius: 2px; background: linear-gradient(90deg,#0b9e8f1a,#0b9e8f); }
</style>
