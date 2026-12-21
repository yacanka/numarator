<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { NAlert, NButton, NCard, NInput, NModal, NSpace, NSwitch, NText, useMessage } from 'naive-ui'
import { loadSettings, saveSettings, type MaintenanceSettings } from '@/api/maintenance'
import MaintenanceView from '@/views/MaintenanceView.vue'

const message = useMessage()
const saved = ref<MaintenanceSettings>()
const form = ref<MaintenanceSettings>()
const busy = ref(false)
const preview = ref(false)
const error = ref('')
const complete = computed(() => !!(form.value?.title.trim() && form.value.description.trim()))
const changed = computed(() => form.value && saved.value && (
  form.value.enabled !== saved.value.enabled ||
  form.value.title.trim() !== saved.value.title ||
  form.value.description.trim() !== saved.value.description
))

async function sync(save = false) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const current = save && form.value && saved.value
      ? await saveSettings(form.value.enabled ? { ...form.value } : { ...saved.value, enabled: false })
      : await loadSettings()
    saved.value = current
    form.value = { ...current }
    if (save) message.success(current.enabled ? 'Bakım modu etkin. Kullanıcı erişimi kapalı.' : 'Kullanıcı erişimi açık.')
  } catch (cause) {
    const failure = cause as { status?: number; response?: { status?: number } }
    error.value = [409, 412].includes(failure.response?.status ?? failure.status ?? 0)
      ? 'Başka bir yönetici bu ayarı değiştirdi. Güncel ayarı yeniden yükleyin.'
      : 'Bakım ayarı doğrulanamadı. Bağlantınızı kontrol edip ayarı yeniden yükleyin.'
  } finally {
    busy.value = false
  }
}
onMounted(() => sync())
</script>

<template>
  <n-card title="Bakım modu" :bordered="false">
    <template #header-extra>
      <n-switch v-if="form" v-model:value="form.enabled" :disabled="busy" aria-label="Bakım modu" />
    </template>
    <n-space vertical :size="14">
      <n-alert v-if="error" type="error" role="alert">
        {{ error }}
        <n-button size="small" :disabled="busy" @click="sync()">Yeniden yükle</n-button>
      </n-alert>
      <template v-if="form">
        <n-text :type="saved?.enabled ? 'warning' : 'default'" strong>
          {{ saved?.enabled ? 'Kullanıcı erişimi kapalı' : 'Kullanıcı erişimi açık' }}
        </n-text>
        <n-text v-if="form.enabled && !saved?.enabled" depth="2">
          “Bakımı başlat” seçeneğiyle erişim yalnızca yöneticilere açık kalır. Diğer kullanıcılar bu mesajı görür.
        </n-text>
        <n-text v-else-if="!form.enabled && saved?.enabled" depth="2">
          Bakımı sonlandırmak ve kullanıcıların girişine izin vermek için “Erişimi aç” düğmesine basın.
        </n-text>
        <n-text v-else depth="2">
          Bakım modunda yalnızca yöneticiler uygulamaya girebilir. Diğer kullanıcılar bilgilendirme mesajını görür.
        </n-text>
        <template v-if="form.enabled">
          <div>
            <label for="maintenance-title">Başlık</label>
            <n-input v-model:value="form.title" :input-props="{ id: 'maintenance-title' }" :maxlength="120"
              :disabled="busy" placeholder="Örn. Planlı bakım" />
          </div>
          <div>
            <label for="maintenance-description">Açıklama</label>
            <n-input v-model:value="form.description" type="textarea" :maxlength="2000" show-count
              :input-props="{ id: 'maintenance-description' }" :autosize="{ minRows: 3, maxRows: 8 }"
              :disabled="busy" placeholder="Bakım nedenini ve varsa tahmini bitiş saatini yazın." />
          </div>
        </template>
        <n-space v-if="form.enabled || saved?.enabled" justify="end">
          <n-button v-if="form.enabled" :disabled="!complete" @click="preview = true">Önizle</n-button>
          <n-button type="primary" :loading="busy" :disabled="!changed || (form.enabled && !complete)"
            @click="sync(true)">
            {{ !form.enabled ? 'Erişimi aç' : saved?.enabled ? 'Mesajı güncelle' : 'Bakımı başlat' }}
          </n-button>
        </n-space>
        <n-modal v-model:show="preview" preset="card" title="Mesaj önizlemesi" style="width: min(640px, 94vw)">
          <MaintenanceView :notice="form" preview />
        </n-modal>
      </template>
      <n-text v-else-if="busy">Ayarlar yükleniyor…</n-text>
    </n-space>
  </n-card>
</template>

<style scoped>
label { display: block; margin-bottom: 6px; }
</style>
