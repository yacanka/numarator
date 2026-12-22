import type { SegmentConfig } from '@/types'
import { acceptsInput, hasRules, valueError } from '@/engine/segmentRules'

export interface ProductionStep {
  key: string
  label: string
  description?: string
  options?: { label: string; code: string }[]
  required: boolean
  maxLength: number
  initial: string
  rules: SegmentConfig['config'][]
}

export function inputSteps(segments: SegmentConfig[]) {
  const fields = new Map<string, ProductionStep>()
  for (const { type, config, label, description } of segments) {
    if (type !== 'context' && type !== 'select') continue
    const key = config.key
    const required = type === 'select' || config.default === undefined
    const existing = fields.get(key)
    if (existing) {
      // Repeated context segments share a single value but can render different lengths.
      if (hasRules(config)) existing.rules.push(config)
      existing.required ||= required
      existing.maxLength = Math.max(existing.maxLength, config.max_length ?? 10)
      continue
    }
    fields.set(key, {
      key, label: label?.trim() || key, description,
      options: type === 'select' ? config.options : undefined,
      rules: type === 'context' && hasRules(config) ? [config] : [],
      required, maxLength: config.max_length ?? 10,
      initial: type === 'context' ? String(config.default ?? '') : '',
    })
  }
  return [...fields.values()]
}

export function acceptsAnswer(field: ProductionStep, text: string) {
  return field.rules.every(rule => acceptsInput(rule, text))
}

export function answerError(field: ProductionStep, text: string) {
  if (field.options) return field.options.some(option => option.code === text) ? '' : 'Listeden bir seçenek belirleyin.'
  if (field.required && !text.trim()) return 'Bu alanı doldurun.'
  for (const rule of field.rules) {
    const problem = valueError(rule, text)
    if (problem) return problem
  }
  return ''
}
