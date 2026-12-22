<!-- src/components/format/SegmentEditor.vue -->
<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import {
  NForm, NFormItem, NInput, NSelect, NInputNumber, NAutoComplete, NCollapse, NCollapseItem, NIcon,
  NButton, NButtonGroup, NSpace, NText, NDivider, NDynamicInput, NPopconfirm, NCheckbox,
} from 'naive-ui'
import { AddOutline, SaveOutline, TrashOutline } from '@vicons/ionicons5'
import { optionsError, useSavedLists } from '@/composables/useSavedLists'
import { charTypeOptions, hasRules, legacyPattern, ruleError, sampleRandom, valueError } from '@/engine/segmentRules'
import { editableSegment } from '@/composables/useFormatGuard'
import type { ListChoice, SegmentConfig } from '@/types'

const props = defineProps<{
  segment: SegmentConfig
  groupingLocked?: boolean
  userCodeHelp?: string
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

const config = computed(() => localSegment.value.config)
const sample = ref('')
const isDynamic = computed(() => localSegment.value.type === 'context')
const hasCharacterSettings = computed(() => isDynamic.value || localSegment.value.type === 'random')
const advanced = computed(() => config.value.char_types?.includes('advanced') === true)
const legacy = computed(() => !hasRules(config.value) ||
  config.value.char_types?.some((type: string) => ['hex', 'turkish', 'custom'].includes(type)) ||
  (!!config.value.pattern && !advanced.value))
const rulesError = computed(() => hasCharacterSettings.value
  ? ruleError(localSegment.value.type, config.value) : '')
const sampleError = computed(() => isDynamic.value && sample.value && !rulesError.value
  ? valueError(config.value, sample.value) : '')

watch(config, () => { sample.value = '' }, { deep: true })

function setDefault(value: string) {
  if (value === '') delete config.value.default
  else config.value.default = value
}

// Merely opening an old format must not opt it into strict input rules.
function enableRules() {
  const c = config.value
  if (isDynamic.value) {
    c.min_length ??= 1
    c.max_length ??= 10
    if (c.default === '') delete c.default
  }
  const types: string[] = c.char_types ?? (c.char_type === 'alphanumeric'
    ? ['alpha', 'numeric'] : c.char_type ? [c.char_type] : [])
  const needsPattern = c.pattern || types.includes('hex') ||
    (types.includes('custom') && (types.includes('special') || /[^\p{P}\p{S}]/u.test(c.custom_chars)))
  if (needsPattern) {
    c.pattern = legacyPattern(c, !isDynamic.value)
    setCharacterTypes(['advanced'])
  } else {
    const mapped = types.map(type => type === 'turkish' ? 'alpha' : type === 'custom' ? 'special' : type)
    setCharacterTypes([...new Set(mapped)])
  }
  delete c.char_type
}

function setCharacterTypes(types: string[] | null) {
  const c = config.value
  const selected = types ?? []
  // The last selection wins in both directions, including keyboard selection.
  const next = selected.includes('advanced') && (!advanced.value || selected.length === 1)
    ? ['advanced'] : selected.filter(type => type !== 'advanced')
  c.char_types = next
  if (!next.includes('special')) delete c.custom_chars
  if (next.includes('advanced')) return
  delete c.pattern
  if (isDynamic.value) {
    c.min_length ??= 1
    c.max_length ??= 10
  } else c.length ??= 6
}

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

function setGrouping(checked: boolean) {
  if (props.groupingLocked) return
  if (checked) localSegment.value.config.group_sequence = true
  else delete localSegment.value.config.group_sequence
}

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
const canApply = computed(() => !savingList.value && !choiceError.value && !rulesError.value &&
  (localSegment.value.type !== 'select' || choices.value.length > 0))

function handleSave() {
  if (!canApply.value) return
  if (advanced.value) {
    delete config.value.length
    delete config.value.min_length
    delete config.value.max_length
  }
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
          <n-input v-model:value="localSegment.config.key" placeholder="birim" :maxlength="50"
            :disabled="groupingLocked && localSegment.config.group_sequence === true" />
        </n-form-item>
        <div class="grouping">
          <n-checkbox :checked="localSegment.config.group_sequence === true" :disabled="groupingLocked"
            :aria-disabled="groupingLocked"
            @update:checked="setGrouping">Her seçenek için ayrı sayaç kullan</n-checkbox>
          <n-text v-if="groupingLocked" depth="3">
            Bu formatla numara üretildiği için sayaç gruplandırması değiştirilemez.
            Farklı bir yapılandırma için formatı kopyalayabilirsiniz.
          </n-text>
          <n-text v-else depth="3">
            Birden fazla listede etkinleştirildiğinde her seçim kombinasyonu ayrı numaralandırılır.
            İlk üretimden sonra bu ayar kilitlenir.
          </n-text>
        </div>
        <n-collapse class="saved-lists">
          <n-collapse-item title="Kayıtlı Listeler" name="saved">
            <div v-if="loadFailed" role="alert">
              Listeler alınamadı.
              <n-button text type="primary" :loading="loadingLists" @click="loadLists">Tekrar dene</n-button>
            </div>
            <div v-else class="list-controls">
              <n-auto-complete :value="listName ?? ''" @update:value="listName = $event" :options="listOptions" @select="selectList"
                :get-show="() => true" size="medium" clearable blur-after-select placeholder="Liste seçin veya yazın"
                :input-props="{ 'aria-label': 'Kayıtlı liste', maxlength: 100 }"
                :loading="loadingLists" :disabled="loadingLists || savingList">
                <template #suffix><span aria-hidden="true">▾</span></template>
              </n-auto-complete>
              <n-button aria-label="Ekle" :disabled="!canCreate" :loading="listAction === 'create'" @click="createList">
                <n-icon class="compact-action" :component="AddOutline" /><span class="action-label">Ekle</span>
              </n-button>
              <n-button aria-label="Güncelle" :disabled="!canOverwrite" :loading="listAction === 'overwrite'" @click="overwriteList">
                <n-icon class="compact-action" :component="SaveOutline" /><span class="action-label">Güncelle</span>
              </n-button>
              <n-popconfirm :disabled="!selectedList || savingList" positive-text="Sil" negative-text="Vazgeç"
                @positive-click="deleteList" style="max-width: min(340px, calc(100vw - 32px)); overflow-wrap: anywhere">
                <template #trigger>
                  <n-button type="error" secondary aria-label="Sil" :disabled="!selectedList || savingList"
                    :loading="listAction === 'delete'">
                    <n-icon class="compact-action" :component="TrashOutline" /><span class="action-label">Sil</span>
                  </n-button>
                </template>
                “{{ selectedList?.name }}” kayıtlı listelerinizden silinsin mi?
              </n-popconfirm>
            </div>
            <n-text depth="3">Listeler hesabınıza kaydedilir. Değişiklikler önceki formatları etkilemez.</n-text>
          </n-collapse-item>
        </n-collapse>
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
        {{ userCodeHelp || 'Oturumdaki kullanıcı adı aynen yazılır.' }}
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
        <n-form-item v-if="!advanced" label="Uzunluk">
          <n-input-number
            v-model:value="localSegment.config.length"
            :min="1"
            :max="20"
            style="width: 100%"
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
            :value="config.default == null ? '' : String(config.default)" @update:value="setDefault"
            placeholder="GEN"
          />
        </n-form-item>
        <div v-if="!advanced" :class="{ lengths: hasRules(config) }">
          <n-form-item v-if="hasRules(config)" label="Minimum Uzunluk">
            <n-input-number v-model:value="config.min_length" :min="1" :max="20" />
          </n-form-item>
          <n-form-item label="Maksimum Uzunluk">
            <n-input-number v-model:value="config.max_length" :min="1" :max="20" />
          </n-form-item>
        </div>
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
      <template v-if="hasCharacterSettings">
        <template v-if="legacy">
          <n-text depth="3">Mevcut alan eski kuralları kullanıyor.</n-text>
          <code v-if="config.pattern">{{ config.pattern }}</code>
          <n-button block secondary @click="enableRules">Yeni karakter kurallarına geç</n-button>
        </template>
        <template v-else>
          <n-form-item label="Karakter Tipleri">
            <n-select :value="config.char_types ?? []" :options="charTypeOptions" multiple clearable
              aria-label="Karakter Tipleri" :placeholder="isDynamic ? 'Serbest' : 'A–Z ve 0–9'"
              @update:value="setCharacterTypes" />
          </n-form-item>
          <template v-if="config.char_types?.includes('special')">
            <n-form-item label="Özel karakterler kümesi">
              <n-input v-model:value="config.custom_chars" placeholder="Örn. -_/" />
            </n-form-item>
            <n-text depth="3">Boş bırakırsanız varsayılan işaretler kullanılır. Belirli işaretlere izin vermek için onları yan yana yazın.</n-text>
          </template>
          <template v-if="advanced">
            <n-form-item label="Regex">
              <n-input v-model:value="config.pattern" placeholder="[A-ZÇĞİÖŞÜ]{2}[0-9]{4}" />
            </n-form-item>
            <n-text depth="3">
              Sabit metin, [A-Z] veya [A-ZÇĞİÖŞÜ] gibi sınıflar ve {{ '{2}, {2,4}' }} gibi tekrarlar kullanın.
              Desen 1–20 karakterlik değerin tamamını belirler.
              {{ isDynamic ? 'Boşsa 1–10 karakter kabul edilir.' : 'Boşsa A–Z ve 0–9 ile 6 karakter üretilir.' }}
            </n-text>
          </template>
          <n-form-item v-if="isDynamic" label="Örnek değer" class="sample">
            <n-input v-model:value="sample" placeholder="Değer deneyin" />
          </n-form-item>
          <n-space v-else class="sample" align="center">
            <n-button secondary :disabled="!!rulesError" @click="sample = sampleRandom(config)">Örnek Üret</n-button>
            <code aria-live="polite">{{ sample }}</code>
          </n-space>
          <div aria-live="polite">
            <n-text v-if="rulesError || sampleError" type="error">{{ rulesError || sampleError }}</n-text>
            <n-text v-else-if="sample && isDynamic" type="success">Geçerli değer · {{ sample.toUpperCase() }}</n-text>
          </div>
        </template>
      </template>
    </n-form>

    <n-space justify="end" style="margin-top: 16px">
      <n-button :disabled="savingList" @click="emit('cancel')">İptal</n-button>
      <n-button type="primary" :disabled="!canApply" @click="handleSave">Uygula</n-button>
    </n-space>
  </div>
</template>

<style scoped>
.lengths { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.sample { margin-top: 12px; }
.sample code { white-space: pre-wrap; overflow-wrap: anywhere; }
.grouping {
  display: grid;
  gap: 4px;
  margin-bottom: 16px;
}
.saved-lists {
  box-sizing: border-box;
  padding: 12px;
  border-radius: 8px;
  background: var(--app-content-bg);
}
.list-controls {
  display: grid;
  grid-template-columns: minmax(0, 1fr) repeat(3, auto);
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
}
.list-controls > :first-child { min-width: 0; }
@media (max-width: 520px) {
  .saved-lists { padding: 8px; }
  .list-controls { gap: 4px; }
  .list-controls :deep(.n-button) { padding-inline: 6px; }
}
.list-controls .compact-action { display: none; }
@media (max-width: 374px) {
  .list-controls .action-label { display: none; }
  .list-controls .compact-action { display: inline-flex; font-size: 18px; }
  .list-controls :deep(.n-button) { width: 34px; }
  .saved-lists { margin-inline: -10px; width: calc(100% + 20px); }
}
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
