import { computed, onBeforeUnmount, reactive, ref } from 'vue'
import { useFormatsStore } from '@/stores/formats'
import { useAuthStore } from '@/stores/auth'
import type { DocumentFormat, GeneratedDocument, SegmentConfig } from '@/types'

import { lengthBounds } from '@/engine/segmentRules'
import { acceptsAnswer, answerError, inputSteps, type ProductionStep } from './productionFields'
export type { ProductionStep } from './productionFields'

function segmentText(segment: SegmentConfig, value: string, dates: Record<string, string>, user: string) {
  const config = segment.config ?? {}
  switch (segment.type) {
    case 'static': return config.value
    case 'separator': return config.value ?? '-'
    case 'date': return dates[config.format ?? 'YYYY'] ?? '[TARİH]'
    case 'user_code': return user || '[KULLANICI]'
    case 'sequence': return '#'.repeat(config.padding ?? 4)
    case 'random': return 'X'.repeat(lengthBounds(config, true).min)
    case 'checksum': return '#'
    case 'select': return value
    case 'context': return [...value.toUpperCase()].slice(0, lengthBounds(config).max).join('')
  }
}

/** One mounted wizard owns one format and its in-memory answers. Only the final action writes. */
export function useProductionWizard(format: DocumentFormat) {
  const store = useFormatsStore()
  const auth = useAuthStore()
  const segments = [...format.segments_config].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  const steps = inputSteps(segments)
  const answers = reactive(new Map(steps.map(step => [step.key, step.initial])))
  const current = ref(1)
  const step = computed<ProductionStep | undefined>(() => steps[current.value - 1])
  const final = computed(() => current.value >= steps.length)
  const busy = ref(false)
  const result = ref<GeneratedDocument | null>(null)
  const error = ref('')
  let disposed = false
  onBeforeUnmount(() => { disposed = true })

  const value = computed({
    get: () => step.value ? answers.get(step.value.key) ?? '' : '',
    set: (text: string) => {
      if (!step.value || busy.value || result.value) return
      if (!acceptsAnswer(step.value, text)) {
        error.value = 'Karakter türünü ve alan uzunluğunu kontrol edin.'
        return
      }
      answers.set(step.value.key, text)
      error.value = ''
    },
  })
  const parts = computed(() => segments.map(segment => {
    const key = segment.type === 'select' || segment.type === 'context' ? segment.config.key : undefined
    const text = segmentText(segment, answers.get(key) ?? '', format.preview_dates ?? {}, auth.user?.username ?? '')
    const missing = key && !text && (segment.type === 'select' || segment.config.default === undefined)
    return {
      text: missing ? `[${key.toUpperCase()}]` : text,
      active: key !== undefined && key === step.value?.key,
      pending: !!missing || ['sequence', 'random', 'checksum'].includes(segment.type),
    }
  }))

  function back(target: number) {
    if (busy.value || result.value || !Number.isInteger(target) || target < 1 || target >= current.value) return
    current.value = target
    error.value = ''
  }

  async function advance() {
    if (disposed || busy.value || result.value || !auth.can('numbers.generate')) return
    const invalid = steps.slice(0, current.value).findIndex(field => answerError(field, answers.get(field.key) ?? ''))
    if (invalid !== -1) {
      current.value = invalid + 1
      error.value = answerError(steps[invalid], answers.get(steps[invalid].key) ?? '')
      return
    }
    error.value = ''
    if (!final.value) {
      current.value++
      return
    }
    busy.value = true
    try {
      const doc = await store.generateNumber(format.id, {
        count: 1,
        context_data: Object.fromEntries(answers),
        expected_revision: format.revision,
      })
      if (!disposed) result.value = doc
    } catch (err: any) {
      if (disposed) return
      const response = err.response
      error.value = !response?.status || response.status >= 500
        ? 'Üretim sonucu doğrulanamadı. Tekrar denemeden önce belge kaydını kontrol edin.'
        : response.data?.error?.message || 'Numara üretilemedi. Formatı ve girdiğiniz değerleri kontrol edin.'
    } finally {
      if (!disposed) busy.value = false
    }
  }

  function repeat() {
    if (!result.value) return
    result.value = null
    current.value = 1
    error.value = ''
  }

  return { steps, step, current, final, value, parts, busy, error, result, back, advance, repeat }
}
