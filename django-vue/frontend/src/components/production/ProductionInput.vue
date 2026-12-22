<script setup lang="ts">
import { computed, ref } from 'vue'
import { NInput, NText } from 'naive-ui'
import type { ProductionStep } from '@/composables/useProductionWizard'
import { matchesOption, showOptionSearch } from './optionSearch'

const props = defineProps<{ step: ProductionStep; value: string; disabled: boolean }>()
const emit = defineEmits<{ 'update:value': [value: string] }>()
const search = ref('')
const filtered = computed(() => {
  const options = props.step.options
  if (!options || !showOptionSearch(options) || !search.value) return options
  return options.filter(item => matchesOption(search.value, item.label, item.code))
})
</script>

<template>
  <div class="field">
    <h2 id="field-title">{{ step.label }}</h2>
    <p v-if="step.description" id="field-description">{{ step.description }}</p>
    <template v-if="step.options">
      <n-input v-if="showOptionSearch(step.options)" v-model:value="search" :disabled="disabled"
        clearable placeholder="Seçenek ara" :input-props="{ 'aria-label': 'Seçenek ara' }" />
      <div role="radiogroup" aria-labelledby="field-title" class="options" :class="{ multiple: step.options.length > 6 }"
        :aria-describedby="step.description ? 'field-description' : undefined">
        <label v-for="option in filtered" :key="option.code" :class="{ chosen: value === option.code }">
          <input type="radio" name="production-option" :value="option.code"
            :checked="value === option.code" :disabled="disabled" @change="emit('update:value', option.code)" />
          <span>{{ option.label }}</span>
          <code>{{ option.code }}</code>
        </label>
        <n-text v-if="!filtered?.length" role="status">Eşleşen seçenek yok.</n-text>
      </div>
    </template>
    <template v-else>
      <n-input :value="value" :disabled="disabled" size="large" placeholder="Değer girin"
        :input-props="{ 'aria-labelledby': 'field-title', 'aria-describedby': step.description ? 'field-description' : undefined }"
        @update:value="emit('update:value', $event)" />
      <n-text v-if="step.rules.length" depth="2">
        Büyük harf · {{ Math.max(...step.rules.map(rule => rule.min_length ?? 1)) }}–{{ Math.min(...step.rules.map(rule => rule.max_length ?? 10)) }} karakter
      </n-text>
      <n-text v-else depth="2">Numarada büyük harfle en fazla {{ step.maxLength }} karakter kullanılır.</n-text>
    </template>
  </div>
</template>

<style scoped>
.field, .options { display: grid; gap: 12px; grid-template-columns: minmax(0, 1fr); }
h2, p { margin: 0; }
h2 { font-size: 20px; }
p { color: var(--muted); white-space: pre-wrap; }
.options { max-height: clamp(150px, 30vh, 320px); overflow: auto; padding: 3px; gap: 8px; }
.options.multiple { grid-template-columns: repeat(auto-fit, minmax(min(100%, 285px), 1fr)); }
label {
  display: grid; align-items: center; gap: 12px; grid-template-columns: auto minmax(0, 1fr) minmax(0, max-content);
  padding: 12px 16px; border: 1px solid var(--line); border-radius: 8px; cursor: pointer;
}
input { accent-color: var(--accent); width: 18px; height: 18px; margin: 0; }
label:hover, .chosen { border-color: var(--accent); background: var(--tint); }
label:focus-within { outline: 2px solid var(--accent); outline-offset: 1px; }
@media (max-width: 600px) { label { padding: 10px; gap: 8px; } }
code { color: var(--accent); font-size: 14px; font-weight: 600; max-width: 20ch; }
</style>
