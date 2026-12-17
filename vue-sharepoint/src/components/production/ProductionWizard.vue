<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { NAlert, NButton, NIcon, NStep, NSteps, NText } from 'naive-ui'
import { ArrowBackOutline, ArrowForwardOutline, BarcodeOutline } from '@vicons/ionicons5'
import { useProductionWizard } from '@/composables/useProductionWizard'
import type { DocumentFormat } from '@/types'
import LiveNumberPreview from './LiveNumberPreview.vue'
import ProductionInput from './ProductionInput.vue'
import ProductionResult from './ProductionResult.vue'

const props = defineProps<{ format: DocumentFormat }>()
defineEmits<{ close: [] }>()
const { steps, current, step, final, parts, value, busy, error, result, back, advance, repeat } =
  useProductionWizard(props.format)
const heading = ref<HTMLElement>()
const track = ref<HTMLElement>()

function focusStep() {
  heading.value?.focus?.()
  track.value?.querySelector?.('[aria-current="step"]')?.scrollIntoView({ block: 'nearest', inline: 'center' })
}
onMounted(focusStep)
watch([current, result], focusStep, { flush: 'post' })
</script>

<template>
  <div class="wizard">
    <production-result v-if="result" :document="result" @repeat="repeat" @close="$emit('close')" />
    <template v-else>
      <header>
        <n-button text :disabled="busy" @click="$emit('close')">
          <template #icon><n-icon :component="ArrowBackOutline" /></template>
          Formatlara dön
        </n-button>
        <h1>{{ format.name }} <n-text depth="3">{{ format.code }}</n-text></h1>
      </header>
      <live-number-preview :parts="parts" />
      <section class="panel" :aria-busy="busy">
        <div v-if="steps.length" ref="track" class="track">
          <n-steps size="small" :current="current" :style="{ minWidth: steps.length * 135 + 'px' }"
            aria-label="Üretim adımları" @update:current="back">
            <n-step v-for="(field, index) in steps" :key="field.key" :title="field.label"
              :aria-current="index + 1 === current ? 'step' : undefined" :aria-label="field.label"
              :disabled="busy || index + 1 >= current" :role="index + 1 < current ? 'button' : undefined"
              :tabindex="!busy && index + 1 < current ? 0 : undefined"
              @keydown.enter.prevent="back(index + 1)" @keydown.space.prevent="back(index + 1)" />
          </n-steps>
        </div>
        <div ref="heading" tabindex="-1" class="progress">
          {{ step ? 'Adım ' + current + ' / ' + steps.length : 'Bu format için ek bilgi gerekmiyor.' }}
        </div>
        <production-input v-if="step" :key="step.key" v-model:value="value" :step="step" :disabled="busy" />
        <n-alert v-if="error" type="error" role="alert">{{ error }}</n-alert>
        <footer>
          <n-button v-if="current > 1" :disabled="busy" @click="back(current - 1)">Geri</n-button>
          <n-button type="primary" :loading="busy" :disabled="busy" @click="advance">
            <template #icon><n-icon :component="final ? BarcodeOutline : ArrowForwardOutline" /></template>
            {{ final ? 'Numara Üret' : 'Devam et' }}
          </n-button>
        </footer>
      </section>
    </template>
  </div>
</template>

<style scoped>
.wizard { max-width: 850px; margin: 0 auto; display: grid; grid-template-columns: minmax(0, 1fr); gap: 18px; }
header, footer { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; }
header { justify-content: space-between; }
h1 { font-size: 19px; margin: 0; }
h1 .n-text { font: 14px monospace; margin-left: 6px; }
.panel {
  background: var(--app-surface-bg); border-radius: 12px; padding: clamp(14px, 2vw, 24px);
  border: 1px solid var(--line); display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px;
}
.track { overflow-x: auto; padding: 4px 4px 20px; border-bottom: 1px solid var(--line); }
.track :deep(.n-step .n-step-content .n-step-content-header .n-step-content-header__title) {
  flex: 0 1 auto; max-width: 18ch; overflow: hidden; text-overflow: ellipsis;
}
.track :deep(.n-step:focus-visible) { outline: 2px solid var(--accent); }
.progress { font-weight: 600; color: var(--accent); outline: none; scroll-margin-top: 190px; }
footer { justify-content: flex-end; border-top: 1px solid var(--line); padding-top: 14px; }
footer .n-button { min-height: 40px; }
</style>
