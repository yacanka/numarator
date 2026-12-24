<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import type { DocumentStats } from '@/types'

const props = defineProps<{ days: DocumentStats['activity']; canOpen?: boolean }>()
const emit = defineEmits<{ select: [date: string] }>()
const scroller = ref<HTMLElement>()
const cursor = ref(props.days.length - 1)
const selected = ref<number>()
const weekdays = ['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz']
const monthLabel = new Intl.DateTimeFormat('tr-TR', { month: 'short', timeZone: 'UTC' })
const dateLabel = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'full', timeZone: 'UTC' })
const total = computed(() => props.days.reduce((sum, day) => sum + day.count, 0))
const cells = computed(() => {
  // API dates are already local calendar days. Avoid shifting them to the browser's zone.
  const first = (new Date(props.days[0].date).getUTCDay() + 6) % 7
  const peak = Math.max(1, ...props.days.map(day => day.count))
  return props.days.map(({ date, count }, i) => {
    const day = new Date(date)
    return {
      date, column: Math.floor((first + i) / 7) + 2, row: (first + i) % 7 + 2,
      month: day.getUTCDate() === 1 && i < props.days.length - 12 ? monthLabel.format(day) : '',
      level: Math.ceil(count / peak * 4),
      label: dateLabel.format(day) + ' · ' + count.toLocaleString('tr-TR') + ' belge',
    }
  })
})

function selectDay(index: number) {
  cursor.value = selected.value = index
  if (props.canOpen) emit('select', props.days[index].date)
}

function navigate(event: KeyboardEvent) {
  const steps: Record<string, number> = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }
  if (!(event.key in steps)) return
  event.preventDefault()
  cursor.value = Math.max(0, Math.min(props.days.length - 1, cursor.value + steps[event.key]))
  nextTick(() => scroller.value?.querySelector?.<HTMLElement>('[tabindex="0"]')?.focus())
}

onMounted(() => {
  if (scroller.value) scroller.value.scrollLeft = scroller.value.scrollWidth
})
</script>

<template>
  <div class="calendar">
    <div class="summary">
      <span>Son 12 ayda <strong>{{ total.toLocaleString('tr-TR') }}</strong> belge</span>
      <span class="legend">Az <i v-for="n in 5" :key="n" :data-level="n - 1" /> Çok</span>
    </div>
    <div ref="scroller" class="scroll">
      <div class="grid" role="group" aria-label="Günlük belge sayıları" @keydown="navigate">
        <span v-for="(name, i) in weekdays" :key="name" class="weekday" :style="{ gridRow: i + 2 }">{{ name }}</span>
        <template v-for="(cell, i) in cells" :key="cell.date">
          <span v-if="cell.month" :style="{ gridColumn: cell.column, gridRow: 1 }">{{ cell.month }}</span>
          <button type="button" :data-level="cell.level" :title="cell.label" :aria-label="cell.label"
            :style="{ gridColumn: cell.column, gridRow: cell.row }" :tabindex="i === cursor ? 0 : -1"
            :aria-disabled="!canOpen" @focus="cursor = selected = i" @click="selectDay(i)" @mouseenter="selected = i"
            @mouseleave="selected = undefined" @blur="selected = undefined" />
        </template>
      </div>
    </div>
    <div class="detail" aria-live="polite">
      {{ selected === undefined ? 'Günleri incelemek için ok tuşlarını kullanabilirsiniz.' : cells[selected]?.label }}
    </div>
  </div>
</template>

<style scoped>
.calendar { --zero: #e7ecf0; --low: #a2e5b4; --mid: #50bf7a; --high: #22995a; --peak: #12633d; }
:global(#numarator-app[data-theme='dark'] .calendar) {
  --zero: #34363e; --low: #184b36; --mid: #217749; --high: #29aa60; --peak: #7ae299;
}
.summary, .legend { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.summary { justify-content: space-between; margin-bottom: 10px; }
.legend i { width: 12px; height: 12px; }
.scroll { overflow-x: auto; padding: 4px 0; }
.grid {
  display: grid; grid-template-columns: 32px; grid-auto-columns: minmax(12px, 1fr);
  gap: 3px; padding-right: 4px; align-items: center; font-size: 11px;
}
.weekday { grid-column: 1; position: sticky; left: 0; background: var(--app-surface-bg); }
[data-level] { border: 0; border-radius: 3px; padding: 0; background: var(--zero); }
button { width: 100%; aspect-ratio: 1; cursor: pointer; }
button[aria-disabled="true"] { cursor: default; }
button:focus-visible, button:hover { outline: 2px solid var(--app-text-color); }
[data-level="1"] { background: var(--low); }
[data-level="2"] { background: var(--mid); }
[data-level="3"] { background: var(--high); }
[data-level="4"] { background: var(--peak); }
.detail, .legend { font-size: 12px; }
.detail { margin-top: 8px; opacity: .8; }
</style>
