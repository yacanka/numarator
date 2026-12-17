<!-- src/components/format/SegmentEditor.vue -->
<script setup lang="ts">
import { ref, computed } from 'vue'
import {
  NForm, NFormItem, NInput, NSelect, NInputNumber,
  NButton, NSpace, NText, NDivider,
} from 'naive-ui'
import type { SegmentConfig } from '@/types'

const props = defineProps<{
  segment: SegmentConfig
}>()

const emit = defineEmits<{
  update: [segment: SegmentConfig]
  cancel: []
}>()

const localSegment = ref<SegmentConfig>(JSON.parse(JSON.stringify(props.segment)))

const dateFormatOptions = [
  { label: 'YYYY (2024)', value: 'YYYY' },
  { label: 'YY (24)', value: 'YY' },
  { label: 'MM (01)', value: 'MM' },
  { label: 'DD (15)', value: 'DD' },
  { label: 'YYYYMMDD (20240115)', value: 'YYYYMMDD' },
  { label: 'YYYYMM (202401)', value: 'YYYYMM' },
  { label: 'DDMMYYYY (15012024)', value: 'DDMMYYYY' },
  { label: 'Q (Çeyrek: 1,2,3,4)', value: 'Q' },
  { label: 'WW (ISO hafta numarası)', value: 'WW' },
  { label: 'IYYY (ISO hafta yılı)', value: 'IYYY' },
  { label: 'IYYYWW (ISO hafta yılı ve hafta)', value: 'IYYYWW' },
]

const charTypeOptions = [
  { label: 'Sayısal (0-9)', value: 'numeric' },
  { label: 'Alfabetik (A-Z)', value: 'alpha' },
  { label: 'Alfanümerik (A-Z, 0-9)', value: 'alphanumeric' },
  { label: 'Hex (0-9, A-F)', value: 'hex' },
]

const checksumOptions = [
  { label: 'Luhn Algoritması', value: 'luhn' },
  { label: 'Mod 10', value: 'mod10' },
  { label: 'Mod 11', value: 'mod11' },
  { label: 'Basit Toplam', value: 'simple' },
]

const separatorOptions = [
  { label: '- (Tire)', value: '-' },
  { label: '/ (Eğik çizgi)', value: '/' },
  { label: '. (Nokta)', value: '.' },
  { label: '_ (Alt çizgi)', value: '_' },
  { label: '| (Dikey çizgi)', value: '|' },
  { label: ': (İki nokta)', value: ':' },
]

interface Choice { label: string; code: string }
const choices = computed<Choice[]>(() => localSegment.value.config.options ?? [])
const choiceError = computed(() => {
  if (localSegment.value.type !== 'select') return ''
  const { key } = localSegment.value.config
  if (!/^[A-Za-z][A-Za-z0-9_]{0,49}$/.test(key || '') || ['constructor', 'prototype', 'user_code'].includes(key)) {
    return 'Anahtar bir harfle başlamalı ve yalnızca A–Z, a–z, 0–9 veya _ içermelidir.'
  }
  if (!choices.value.length) return 'En az bir seçenek ekleyin.'
  if (choices.value.some(item => !item.label.trim() || !/^[A-Z0-9_-]{1,20}$/.test(item.code))) {
    return 'Her satıra ad ve kod girin. Kod için A–Z, 0–9, _ ve - kullanabilirsiniz.'
  }
  if (new Set(choices.value.map(item => item.code)).size !== choices.value.length) return 'Kodlar farklı olmalı.'
  return ''
})

function moveChoice(index: number, step: number) {
  const [choice] = choices.value.splice(index, 1)
  choices.value.splice(index + step, 0, choice)
}

function handleSave() {
  if (choiceError.value) return
  emit('update', localSegment.value)
}
</script>

<template>
  <div>
    <n-form label-placement="top" size="small">
      <!-- Label -->
      <n-form-item label="Segment Etiketi">
        <n-input
          v-model:value="localSegment.label"
          placeholder="Özel etiket (opsiyonel)"
        />
      </n-form-item>

      <n-form-item label="Segment Kısa Açıklaması">
        <n-input v-model:value="localSegment.description" type="textarea" :rows="2"
          :maxlength="200" show-count placeholder="Üretim sırasında gösterilecek açıklama (isteğe bağlı)" />
      </n-form-item>

      <n-divider>Segment Konfigürasyonu</n-divider>

      <!-- Static -->
      <template v-if="localSegment.type === 'static'">
        <n-form-item label="Sabit Değer">
          <n-input
            v-model:value="localSegment.config.value"
            placeholder="DOC"
            :maxlength="50"
            show-count
          />
        </n-form-item>
      </template>

      <!-- Date -->
      <template v-else-if="localSegment.type === 'date'">
        <n-form-item label="Tarih Formatı">
          <n-select
            v-model:value="localSegment.config.format"
            :options="dateFormatOptions"
          />
        </n-form-item>
      </template>

      <template v-else-if="localSegment.type === 'select'">
        <n-form-item label="Seçim anahtarı">
          <n-input v-model:value="localSegment.config.key" placeholder="birim" :maxlength="50" />
        </n-form-item>
        <div v-for="(choice, index) in choices" :key="index" class="option-row">
          <n-input v-model:value="choice.label" :maxlength="100" placeholder="Seçenek adı" aria-label="Seçenek adı" />
          <n-input :value="choice.code" @update:value="v => choice.code = v.toUpperCase()"
            :maxlength="20" placeholder="Kod" aria-label="Kod" />
          <n-button text :disabled="index === 0" aria-label="Yukarı taşı" @click="moveChoice(index, -1)">↑</n-button>
          <n-button text :disabled="index === choices.length - 1" aria-label="Aşağı taşı" @click="moveChoice(index, 1)">↓</n-button>
          <n-button text type="error" @click="choices.splice(index, 1)">Kaldır</n-button>
        </div>
        <n-space vertical>
          <n-button :disabled="choices.length >= 100" @click="choices.push({ label: '', code: '' })">+ Seçenek ekle</n-button>
          <n-text v-if="choiceError" type="error" role="alert">{{ choiceError }}</n-text>
          <n-text v-else depth="3">Üretimde seçim zorunludur. Numaraya yalnızca seçilen kod yazılır.</n-text>
        </n-space>
      </template>
      <n-text v-else-if="localSegment.type === 'user_code'">
        Oturumdaki kullanıcı adı aynen yazılır. Özel API üzerinden üretimde anahtar sahibinin kullanıcı adı kullanılır.
      </n-text>
      <template v-else-if="localSegment.type === 'sequence'">
        <n-form-item label="Basamak Sayısı (Padding)">
          <n-input-number
            v-model:value="localSegment.config.padding"
            :min="1"
            :max="20"
            style="width: 100%"
          />
        </n-form-item>
        <n-text depth="3">
          Başlangıç değeri ve adım, formatın Sıra Numarası Ayarları bölümünden belirlenir.
        </n-text>
      </template>

      <!-- Random -->
      <template v-else-if="localSegment.type === 'random'">
        <n-form-item label="Uzunluk">
          <n-input-number
            v-model:value="localSegment.config.length"
            :min="1"
            :max="20"
            style="width: 100%"
          />
        </n-form-item>
        <n-form-item label="Karakter Tipi">
          <n-select
            v-model:value="localSegment.config.char_type"
            :options="charTypeOptions"
          />
        </n-form-item>
      </template>

      <!-- Checksum -->
      <template v-else-if="localSegment.type === 'checksum'">
        <n-form-item label="Algoritma">
          <n-select
            v-model:value="localSegment.config.algorithm"
            :options="checksumOptions"
          />
        </n-form-item>
      </template>

      <!-- Context -->
      <template v-else-if="localSegment.type === 'context'">
        <n-form-item label="Context Anahtarı">
          <n-input
            v-model:value="localSegment.config.key"
            placeholder="department"
          />
        </n-form-item>
        <n-form-item label="Varsayılan Değer">
          <n-input
            v-model:value="localSegment.config.default"
            placeholder="GEN"
          />
        </n-form-item>
        <n-form-item label="Maksimum Uzunluk">
          <n-input-number
            v-model:value="localSegment.config.max_length"
            :min="1"
            :max="20"
            style="width: 100%"
          />
        </n-form-item>
      </template>

      <!-- Separator -->
      <template v-else-if="localSegment.type === 'separator'">
        <n-form-item label="Ayraç">
          <n-select
            v-model:value="localSegment.config.value"
            :options="separatorOptions"
          />
        </n-form-item>
      </template>
    </n-form>

    <n-space justify="end" style="margin-top: 16px">
      <n-button @click="emit('cancel')">İptal</n-button>
      <n-button type="primary" :disabled="!!choiceError" @click="handleSave">Uygula</n-button>
    </n-space>
  </div>
</template><style scoped>
.option-row {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(65px, 1fr) auto auto auto;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}
</style>
