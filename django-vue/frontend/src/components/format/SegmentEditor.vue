<!-- src/components/format/SegmentEditor.vue -->
<script setup lang="ts">
import { ref, computed } from 'vue'
import {
  NForm, NFormItem, NInput, NSelect, NInputNumber,
  NButton, NButtonGroup, NSpace, NText, NDivider, NDynamicInput, NPopconfirm,
} from 'naive-ui'
import { optionsError, useSavedLists } from '@/composables/useSavedLists'
import { editableSegment } from '@/composables/useFormatGuard'
import type { ListChoice, SegmentConfig } from '@/types'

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

const initial = JSON.stringify(editableSegment(localSegment.value))
const dirty = computed(() => initial !== JSON.stringify(editableSegment(localSegment.value)))
const choices = computed<ListChoice[]>({
  get: () => localSegment.value.config.options ?? [],
  set: options => { localSegment.value.config.options = options },
})
const {
  listOptions, selectedList, listName, loadingLists, loadFailed, listAction, savingList, canCreate, canOverwrite,
  loadLists, selectList, createList, overwriteList, deleteList,
} = useSavedLists(choices, localSegment.value.type === 'select')
defineExpose({ dirty, savingList })

function createChoice(): ListChoice {
  return { label: '', code: '' }
}

const choiceError = computed(() => {
  if (localSegment.value.type !== 'select') return ''
  const { key } = localSegment.value.config
  if (!/^[A-Za-z][A-Za-z0-9_]{0,49}$/.test(key || '') || ['constructor', 'prototype', 'user_code'].includes(key)) {
    return 'Anahtar bir harfle başlamalı ve yalnızca A–Z, a–z, 0–9 veya _ içermelidir.'
  }
  return choices.value.length ? optionsError(choices.value) : ''
})
const canApply = computed(() => !savingList.value && !choiceError.value &&
  (localSegment.value.type !== 'select' || choices.value.length > 0))

function handleSave() {
  if (!canApply.value) return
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
        <section class="saved-lists" aria-label="Kayıtlı Listeler">
          <n-text strong>Kayıtlı Listeler</n-text>
          <div v-if="loadFailed" role="alert">
            Listeler alınamadı.
            <n-button text type="primary" :loading="loadingLists" @click="loadLists">Tekrar dene</n-button>
          </div>
          <div v-else class="list-controls">
            <n-select :value="selectedList?.id ?? null" :options="listOptions" @update:value="selectList"
              :loading="loadingLists" :disabled="loadingLists || savingList" placeholder="Liste seçin"
              aria-label="Kayıtlı liste" clearable filterable>
              <template #empty>Henüz kayıtlı listeniz yok.</template>
            </n-select>
            <n-button :disabled="!canOverwrite" :loading="listAction === 'overwrite'" @click="overwriteList">
              Üzerine yaz
            </n-button>
            <n-popconfirm v-if="selectedList" positive-text="Sil" negative-text="Vazgeç" @positive-click="deleteList"
              style="max-width: min(340px, calc(100vw - 32px)); overflow-wrap: anywhere">
              <template #trigger>
                <n-button type="error" secondary :disabled="savingList" :loading="listAction === 'delete'">Sil</n-button>
              </template>
              “{{ selectedList.name }}” kayıtlı listelerinizden silinsin mi?
            </n-popconfirm>
          </div>
          <div class="list-controls">
            <n-input v-model:value="listName" placeholder="Yeni liste adı" :maxlength="100"
              :disabled="savingList" :input-props="{ 'aria-label': 'Yeni liste adı' }" @keyup.enter="createList" />
            <n-button :disabled="!canCreate" :loading="listAction === 'create'" @click="createList">
              Yeni liste olarak kaydet
            </n-button>
          </div>
          <n-text depth="3">Listeler hesabınıza kaydedilir. Değişiklikler önceki formatları etkilemez.</n-text>
        </section>
        <n-dynamic-input v-model:value="choices" :max="100" :on-create="createChoice" :disabled="savingList"
          :item-style="{ alignItems: 'center', flexWrap: 'wrap', gap: '8px' }" class="choices">
          <template #create-button-default>Seçenek ekle</template>
          <template #default="{ value, index }">
            <div class="option-row">
              <n-input v-model:value="value.label" :maxlength="100" placeholder="Seçenek adı"
                :disabled="savingList" :input-props="{ 'aria-label': (index + 1) + '. seçenek adı' }" />
              <n-input :value="value.code" @update:value="v => value.code = v.toUpperCase()"
                :maxlength="20" placeholder="Kod" :disabled="savingList"
                :input-props="{ 'aria-label': (index + 1) + '. seçenek kodu' }" />
            </div>
          </template>
          <template #action="{ index, create, remove, move }">
            <n-button-group size="small" style="margin-left: auto">
              <n-button :disabled="savingList || choices.length >= 100"
                :aria-label="(index + 1) + '. seçenekten sonra ekle'" @click="create(index)">+</n-button>
              <n-button :disabled="savingList" type="error" secondary
                :aria-label="(index + 1) + '. seçeneği kaldır'" @click="remove(index)">−</n-button>
              <n-button :disabled="savingList || index === 0"
                :aria-label="(index + 1) + '. seçeneği yukarı taşı'" @click="move('up', index)">↑</n-button>
              <n-button :disabled="savingList || index === choices.length - 1"
                :aria-label="(index + 1) + '. seçeneği aşağı taşı'" @click="move('down', index)">↓</n-button>
            </n-button-group>
          </template>
        </n-dynamic-input>
        <n-text v-if="choiceError" type="error" role="alert">{{ choiceError }}</n-text>
        <n-text v-else-if="!choices.length" depth="3">En az bir seçenek ekleyin veya kayıtlı listenizi seçin.</n-text>
        <n-text v-else depth="3">Üretimde seçim zorunludur. Numaraya yalnızca seçilen kod yazılır.</n-text>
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
      <n-button :disabled="savingList" @click="emit('cancel')">İptal</n-button>
      <n-button type="primary" :disabled="!canApply" @click="handleSave">Uygula</n-button>
    </n-space>
  </div>
</template>

<style scoped>
.saved-lists {
  display: grid;
  gap: 8px;
  padding: 12px;
  border-radius: 8px;
  background: var(--app-content-bg);
}
.list-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.list-controls > :first-child { flex: 1 1 180px; min-width: 0; }
.choices {
  margin: 16px 0 10px;
  max-height: 38vh;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.option-row {
  flex: 1 1 240px;
  min-width: 0;
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(75px, 1fr);
  align-items: center;
  gap: 8px;
}
</style>
