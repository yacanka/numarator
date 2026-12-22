<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { NAlert } from 'naive-ui'
import { feedbackApi } from '@/api/feedback'
import { replyMessages, type PendingReply } from '@/types/feedback'

const props = defineProps<{ manager: boolean; ready: boolean }>()
const emit = defineEmits<{ unread: [count: number] }>()
const current = ref<PendingReply>()
let close = () => {}

watch(() => props.manager, (manager, _, cleanup) => {
  if (!manager) return
  let generation = 0
  async function refresh() {
    const request = ++generation
    try {
      const count = await feedbackApi.unreadCount()
      if (request === generation) emit('unread', count)
    } catch {
      if (request === generation) emit('unread', 0)
    }
  }
  window.addEventListener('feedback-changed', refresh)
  cleanup(() => {
    generation++
    window.removeEventListener('feedback-changed', refresh)
  })
  void refresh()
}, { immediate: true })

watch(() => props.ready && !props.manager, (ready, _, cleanup) => {
  if (!ready) return
  let active = true
  let timer: ReturnType<typeof setTimeout>
  cleanup(() => {
    active = false
    current.value = undefined
    clearTimeout(timer)
  })
  // Recheck between alerts so deletion in another session cancels queued replies.
  async function showNext() {
    try {
      const [reply, more] = await feedbackApi.pending()
      if (!active || !reply) return
      current.value = reply
      await nextTick()
      if (!active) return
      const saved = feedbackApi.acknowledge(reply).then(() => true, () => false)
      close = () => {
        if (!current.value) return
        clearTimeout(timer)
        current.value = undefined
        if (more) void saved.then(ok => { if (ok && active) void showNext() })
      }
      timer = setTimeout(close, 5000)
    } catch {
      // A failed check leaves receipts pending for the next login.
    }
  }
  void showNext()
}, { immediate: true })
</script>

<template>
  <n-alert v-if="current" class="feedback-alert" role="status" type="info"
    title="Geri bildiriminize yanıt geldi" closable @close="close()">
    {{ replyMessages[current.code] }}
  </n-alert>
</template>

<style scoped>
.feedback-alert {
  position: fixed;
  z-index: 2100;
  right: 16px;
  bottom: 16px;
  width: min(380px, calc(100vw - 32px));
  box-shadow: 0 4px 18px rgb(0 0 0 / 14%);
}
</style>
