<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef } from 'vue'
import { NAlert, NButton, NIcon, NModal, NPagination, NSelect, NSpin, useMessage } from 'naive-ui'
import { ArrowUndoOutline, MoveOutline, ReorderThreeOutline } from '@vicons/ionicons5'
import { fetchAllFormats, formatsApi, type FormatOption } from '@/api/formats'
import { useFormatGuard } from '@/composables/useFormatGuard'

const props = defineProps<{ initialPage: number }>()
const emit = defineEmits<{ cancel: []; saved: [] }>()
const message = useMessage()
const pageSize = 20
const page = ref(props.initialPage)
const offset = computed(() => (page.value - 1) * pageSize)
const original = shallowRef<string[]>([])
const cards = shallowRef<FormatOption[]>([])
const history = ref<{ from: number; to: number }[]>([])
const dirty = computed(() => cards.value.some((item, i) => item.id !== original.value[i]))
useFormatGuard(dirty)
const saving = ref(false)
const loading = ref(false)
const conflict = ref(false)
const error = ref('')
const announcement = ref('')
const grid = ref<HTMLElement>()
const source = ref<number | null>(null)
const target = ref<string | null>(null)
const destinations = computed(() => cards.value.map((card, i) => ({
  label: (i + 1) + ' · ' + card.name + ' (' + card.code + ')', value: card.id,
})).filter((_, i) => i !== source.value))

async function load() {
  loading.value = true
  error.value = ''
  try {
    const all = await fetchAllFormats({ compact: 1 })
    const ids = all.map(item => item.id)
    if (ids.length !== new Set(ids).size) throw new Error('Catalog changed')
    original.value = ids
    cards.value = all
    history.value = []
    conflict.value = false
    page.value = Math.min(page.value, Math.max(1, Math.ceil(all.length / pageSize)))
  } catch {
    error.value = 'Format listesi alınamadı. Yeniden deneyin.'
  } finally {
    loading.value = false
  }
}
onMounted(load)

function moved(from: number, to: number) {
  const copy = cards.value.slice()
  const [card] = copy.splice(from, 1)
  copy.splice(to, 0, card)
  return copy
}

function move(from: number, to: number, undo = false) {
  if (saving.value || from === to || !cards.value[from] || !cards.value[to]) return
  if (!undo) history.value.push({ from, to })
  cards.value = moved(from, to)
  page.value = Math.floor(to / pageSize) + 1
  announcement.value = cards.value[to].name + ', ' + (to + 1) + '. sırada.'
  nextTick(() => grid.value?.querySelectorAll<HTMLButtonElement>('.grip')[to % pageSize]?.focus())
}

function undo() {
  const step = history.value.pop()
  if (step) move(step.to, step.from, true)
}

function placeBefore() {
  const index = cards.value.findIndex(item => item.id === target.value)
  if (source.value === null || index < 0) return
  move(source.value, index > source.value ? index - 1 : index)
  source.value = null
}

function keyboard(event: KeyboardEvent, index: number) {
  if (drag.value) {
    if (event.key === 'Escape') drag.value = null
    return
  }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    target.value = null
    source.value = index
    return
  }
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
  event.preventDefault()
  move(index, index + (['ArrowUp', 'ArrowLeft'].includes(event.key) ? -1 : 1))
}

// Capture on the stationary grid. Cards move under the pointer during the preview.
const drag = shallowRef<{
  pointer: number; from: number; to: number; slots: DOMRect[]; dx: number; dy: number; x: number; y: number
} | null>(null)
const visible = computed(() => {
  const state = drag.value
  const ordered = state ? moved(state.from, state.to) : cards.value
  return ordered.slice(offset.value, offset.value + pageSize)
})
function startDrag(event: PointerEvent, index: number) {
  if (!grid.value || drag.value || saving.value || !event.isPrimary || event.button !== 0) return
  const slots = Array.from(grid.value.querySelectorAll('.tile'), tile => tile.getBoundingClientRect())
  const rect = slots[index - offset.value]
  grid.value.setPointerCapture(event.pointerId)
  drag.value = { pointer: event.pointerId, from: index, to: index, slots,
    dx: event.clientX - rect.left, dy: event.clientY - rect.top, x: rect.left, y: rect.top }
}

function preview(event: PointerEvent) {
  const state = drag.value
  if (!state || state.pointer !== event.pointerId) return
  const x = event.clientX - state.dx
  const y = event.clientY - state.dy
  const to = state.slots.findIndex(rect => Math.abs(rect.left - x) < rect.width / 2 &&
    Math.abs(rect.top - y) < rect.height / 2)
  drag.value = { ...state, x, y, to: to < 0 ? state.to : offset.value + to }
}
function drop(event: PointerEvent) {
  const state = drag.value
  if (!state || state.pointer !== event.pointerId) return
  drag.value = null
  move(state.from, state.to)
}

async function save() {
  if (!dirty.value || saving.value || conflict.value || drag.value) return
  saving.value = true
  error.value = ''
  try {
    await formatsApi.reorder(original.value, cards.value.map(card => card.id))
    original.value = cards.value.map(card => card.id)
    message.success('Format sırası kaydedildi.')
    emit('saved')
  } catch (err: any) {
    conflict.value = err.response?.status === 409
    error.value = conflict.value
      ? 'Liste değişti. Güncel sırayı yüklediğinizde kaydetmediğiniz değişiklikler silinecek.'
      : 'Sıra kaydedilemedi. Tekrar deneyin.'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section class="order" aria-label="Format sırası">
    <header>
      <h2>Format sırası</h2>
      <span>Taşıma simgesini sürükleyin veya yön tuşlarını kullanın. Başka bir sayfaya taşımak için Taşı’yı seçin.</span>
    </header>
    <n-spin v-if="loading" description="Formatlar yükleniyor" />
    <p v-else-if="!cards.length && !error">Henüz format yok.</p>
    <div ref="grid" @pointermove="preview" @pointerup="drop" @lostpointercapture="drag = null"
      @pointercancel="drag = null">
      <transition-group tag="div" name="slide" class="tiles">
        <article v-for="(card, i) in visible" :key="card.id" class="tile"
          :class="{ placeholder: drag?.to === offset + i, changed: original[offset + i] !== card.id }">
          <button class="grip" type="button" :disabled="saving" :aria-label="card.name + ' sırasını değiştir'"
            @pointerdown="startDrag($event, offset + i)" @keydown="keyboard($event, offset + i)">
            <n-icon :component="ReorderThreeOutline" />
            {{ String(offset + i + 1).padStart(2, '0') }}
          </button>
          <div class="caption"><strong>{{ card.name }}</strong><small>{{ card.code }}</small></div>
          <n-button quaternary circle :aria-label="card.name + ' taşı'" title="Taşı" :disabled="saving"
            @click="target = null; source = offset + i">
            <template #icon><n-icon :component="MoveOutline" /></template>
          </n-button>
        </article>
      </transition-group>
      <div v-if="drag" class="tile floating" aria-hidden="true"
        :style="{ left: drag.x + 'px', top: drag.y + 'px', width: drag.slots[0].width + 'px' }">
        <n-icon :component="ReorderThreeOutline" />
        <div class="caption"><strong>{{ cards[drag.from].name }}</strong><small>{{ cards[drag.from].code }}</small></div>
      </div>
    </div>
    <n-pagination v-if="cards.length > pageSize" v-model:page="page" simple
      :item-count="cards.length" :page-size="pageSize" :disabled="saving || !!drag" />
    <footer>
      <n-alert v-if="error" type="error" role="alert">
        {{ error }}
        <n-button v-if="conflict || !cards.length" :disabled="loading" @click="load">Yeniden yükle</n-button>
      </n-alert>
      <div class="actions">
        <n-button :disabled="!history.length || saving || !!drag || loading" @click="undo">
          <template #icon><n-icon :component="ArrowUndoOutline" /></template>Geri al
        </n-button>
        <span class="info" aria-live="polite">{{ announcement }}</span>
        <n-button :disabled="saving" @click="emit('cancel')">Vazgeç</n-button>
        <n-button type="primary" :loading="saving" :disabled="!dirty || conflict || !!drag || loading" @click="save">
          Kaydet
        </n-button>
      </div>
    </footer>
    <n-modal :show="source !== null" preset="card" title="Formatı taşı" style="width: min(420px, 94vw)"
      @update:show="source = null">
      <template v-if="source !== null">
        <p><strong>{{ cards[source].name }}</strong> hangi formatın önüne taşınsın?</p>
        <n-select v-model:value="target" filterable :options="destinations" placeholder="Format adı veya kodu"
          aria-label="Hedef format" />
        <div class="modal-actions">
          <n-button @click="source = null">Vazgeç</n-button>
          <n-button type="primary" :disabled="!target" @click="placeBefore">Taşı</n-button>
        </div>
      </template>
    </n-modal>
  </section>
</template>

<style scoped>
.order {
  --accent: var(--n-primary-color, #1677df);
  --line: color-mix(in srgb, currentColor 15%, transparent);
  display: flex; flex-direction: column; min-height: calc(var(--app-height, 100dvh) - 218px);
}
header { margin: 18px 0; }
h2 { margin: 0 0 4px; font-size: 18px; }
header span, small, .info { opacity: .78; }
.tiles { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; }
.tile {
  display: flex; align-items: center; gap: 12px; padding: 12px; height: 94px; box-sizing: border-box;
  background: var(--app-surface-bg); border: 1px solid var(--line); border-radius: 12px;
}
.tile.changed { border-color: color-mix(in srgb, var(--accent) 65%, transparent); }
.grip {
  background: transparent; color: inherit; border: 0; border-right: 1px solid var(--line);
  display: grid; justify-items: center; gap: 4px; padding: 4px 12px 4px 2px; font: 600 13px monospace;
  cursor: grab; touch-action: none; user-select: none;
}
.grip:hover, .grip:focus-visible { color: var(--accent); }
.grip .n-icon, .floating > .n-icon { font-size: 24px; }
.caption { min-width: 0; flex: 1; }
.caption strong { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.caption small { display: block; font-family: monospace; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.placeholder { border: 2px dashed var(--accent); background: color-mix(in srgb, var(--accent) 7%, transparent); }
.placeholder > * { visibility: hidden; }
.floating { position: fixed; z-index: 20; pointer-events: none; transform: rotate(-1deg) scale(1.025);
  box-shadow: 0 12px 32px #10285433; border-color: var(--accent); }
.slide-move { transition: transform .18s ease-out; }
footer { position: sticky; bottom: 8px; z-index: 5; margin-top: auto; padding-top: 18px; }
.actions, .modal-actions { display: flex; align-items: center; justify-content: flex-end; gap: 10px; }
.modal-actions { margin-top: 20px; }
.actions { padding: 12px; background: var(--app-surface-bg); border: 1px solid var(--line);
  border-radius: 12px; box-shadow: 0 6px 18px #10285416; flex-wrap: wrap; }
.info { flex: 1; font-size: 13px; overflow-wrap: anywhere; }
footer :deep(.n-alert) { margin-bottom: 8px; }
.n-pagination { margin-top: 16px; justify-content: center; }
@media (max-width: 1100px) { .tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 720px) {
  .tiles { grid-template-columns: 1fr; gap: 8px; }
  .actions { padding: 8px; gap: 6px; }
  .info { flex-basis: 100%; order: -1; }
  .info:empty { display: none; }
  .actions :deep(.n-button) { flex: 1; padding-inline: 7px; }
}
@media (prefers-reduced-motion: reduce) { .slide-move { transition: none; } .floating { transform: none; } }
</style>
