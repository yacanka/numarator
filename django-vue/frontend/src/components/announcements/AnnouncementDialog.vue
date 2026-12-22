<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NButton, NCarousel, NCarouselItem, NIcon, NModal, NTag, NText, useMessage } from 'naive-ui'
import { ArrowBackOutline, ArrowForwardOutline, CheckmarkDoneOutline } from '@vicons/ionicons5'
import { acknowledgeAnnouncements, pendingAnnouncements } from '@/api/announcements'
import type { AnnouncementSlide } from '@/types/announcements'
import { useAuthStore } from '@/stores/auth'
import { kinds } from './kinds'

const emit = defineEmits<{ done: [] }>()
const auth = useAuthStore()
const message = useMessage()
const slides = ref<AnnouncementSlide[]>([])
const current = ref(0)
const seen = ref(new Set<number>())
const saving = ref(false)
const last = computed(() => current.value === slides.value.length - 1)
const complete = computed(() => last.value && seen.value.size === slides.value.length)
let generation = 0

function move(index: number) {
  if (saving.value || !slides.value[index]) return
  current.value = index
  seen.value.add(index)
}

function dismiss() {
  if (slides.value.length) emit('done')
  slides.value = []
  seen.value.clear()
  current.value = 0
}

watch(() => auth.user?.id, async (id, _, onCleanup) => {
  const request = ++generation
  onCleanup(() => { generation++ })
  dismiss()
  saving.value = false
  if (!id) return
  try {
    const pending = await pendingAnnouncements()
    if (request !== generation) return
    if (!pending.length) emit('done')
    slides.value = pending
    move(0)
  } catch {
    if (request === generation) emit('done')
    if (request === generation) message.warning('Duyurular alınamadı. Uygulamayı kullanmaya devam edebilirsiniz.')
  }
}, { immediate: true })

async function acknowledge() {
  if (!complete.value || saving.value) return
  const request = generation
  saving.value = true
  try {
    await acknowledgeAnnouncements(slides.value.map(({ id, revision }) => ({ id, revision })))
    if (request === generation) dismiss()
  } catch (error: any) {
    if (request !== generation) return
    if (error.response?.status === 409) {
      dismiss()
      message.warning('Duyurular değişti. Güncel duyurular bir sonraki girişte gösterilecek.')
    } else {
      message.error('Okuma onayı kaydedilemedi. Tekrar deneyebilir veya pencereyi kapatabilirsiniz.')
    }
  } finally {
    if (request === generation) saving.value = false
  }
}
</script>

<template>
  <n-modal :show="!!slides.length" preset="card" title="Duyurular" aria-label="Duyurular"
    style="width: min(560px, calc(100vw - 28px))" :mask-closable="!saving"
    :close-on-esc="!saving" :closable="!saving" @update:show="show => { if (!show) dismiss() }">
    <template #header-extra>
      <n-text depth="2" role="status" aria-live="polite" class="counter">
        {{ current + 1 }} / {{ slides.length }}
      </n-text>
    </template>
    <n-carousel v-if="slides.length" :current-index="current" :loop="false" :autoplay="false"
      :show-dots="false" :touchable="!saving" @update:current-index="move" style="height: auto">
      <n-carousel-item v-for="(item, index) in slides" :key="item.id">
        <article class="slide" :aria-label="item.title" :tabindex="index === current ? 0 : -1">
          <n-tag round size="small" :type="item.kind" :bordered="false">
            <template #icon><n-icon :component="kinds[item.kind].icon" /></template>
            {{ kinds[item.kind].label }}
          </n-tag>
          <h2>{{ item.title }}</h2>
          <p>{{ item.description }}</p>
        </article>
      </n-carousel-item>
    </n-carousel>
    <template #footer>
      <div class="actions">
        <n-button v-if="slides.length > 1" :disabled="current === 0 || saving" @click="move(current - 1)">
          <template #icon><n-icon :component="ArrowBackOutline" /></template>Önceki
        </n-button>
        <n-button v-if="!last" type="primary" icon-placement="right" @click="move(current + 1)">
          Sonraki<template #icon><n-icon :component="ArrowForwardOutline" /></template>
        </n-button>
        <n-button v-else type="primary" :disabled="!complete" :loading="saving" @click="acknowledge">
          <template #icon><n-icon :component="CheckmarkDoneOutline" /></template>Tümünü Okudum
        </n-button>
      </div>
      <n-text v-if="last && !complete" depth="2">Onaylamak için önce tüm duyuruları görüntüleyin.</n-text>
    </template>
  </n-modal>
</template>

<style scoped>
.counter { font-variant-numeric: tabular-nums; font-size: 14px; }
.slide {
  max-height: min(52dvh, 430px);
  overflow: auto;
  overflow-wrap: anywhere;
  padding: 4px 10px 6px 2px;
  outline-offset: -2px;
}
h2 { font-size: clamp(20px, 4vw, 26px); line-height: 1.25; margin: 14px 0 10px; text-wrap: balance; }
p { white-space: pre-wrap; line-height: 1.65; font-size: 16px; margin: 0; }
.actions { display: flex; gap: 10px; flex-wrap: wrap; justify-content: flex-end; }
.actions > :first-child:not(:only-child) { margin-right: auto; }
</style>
