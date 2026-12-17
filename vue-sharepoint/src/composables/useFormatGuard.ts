import { inject, onBeforeUnmount, watchEffect, type InjectionKey, type Ref, type ShallowRef } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import { useDialog } from 'naive-ui'
import type { ListChoice, SegmentConfig } from '@/types'

// Logging out clears the session before the router navigates. Prompt before that irreversible step.
export const beforeLogoutKey: InjectionKey<ShallowRef<(() => Promise<boolean>) | undefined>> = Symbol('beforeLogout')

// Empty optional text may be absent, and storage can reorder an option's JSON keys.
export function editableSegment({ type, label = '', description = '', order, config }: SegmentConfig) {
  if (type === 'select' && Array.isArray(config.options)) {
    config = { ...config, options: config.options.map((item: ListChoice) => [item?.label, item?.code]) }
  }
  return { type, label, description, order, config }
}

export function useFormatGuard(dirty: Ref<boolean>) {
  const dialog = useDialog()
  const beforeLogout = inject(beforeLogoutKey, null)
  let confirming = false

  async function confirmDiscard(segment = false) {
    if (confirming) return false
    confirming = true
    try {
      return await new Promise<boolean>(resolve => {
        dialog.warning({
          title: 'Kaydedilmemiş değişiklikler var',
          content: segment ? 'Pencereyi kapatırsanız segmente uygulamadığınız değişiklikler kaybolacaktır.'
            : 'Bu sayfadan ayrılırsanız yaptığınız değişiklikler kaybolacaktır.',
          style: { width: 'min(460px, calc(100vw - 24px))' },
          negativeText: 'Düzenlemeye devam et',
          positiveText: segment ? 'Uygulamadan kapat' : 'Kaydetmeden ayrıl',
          onPositiveClick: () => resolve(true),
          onNegativeClick: () => resolve(false),
          onAfterLeave: () => resolve(false),
        })
      })
    } finally {
      confirming = false
    }
  }

  const leave = async () => !dirty.value || confirmDiscard()
  if (beforeLogout) beforeLogout.value = leave
  onBeforeUnmount(() => {
    if (beforeLogout?.value === leave) beforeLogout.value = undefined
  })
  onBeforeRouteLeave(leave)
  onBeforeRouteUpdate((to, from) => to.params.id === from.params.id || leave())

  function beforeUnload(event: BeforeUnloadEvent) {
    event.preventDefault()
    event.returnValue = ''
  }
  watchEffect(onCleanup => {
    if (!dirty.value) return
    window.addEventListener('beforeunload', beforeUnload)
    onCleanup(() => window.removeEventListener('beforeunload', beforeUnload))
  })
  return { confirmDiscard }
}
