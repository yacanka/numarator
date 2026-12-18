<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { isDemo } from '@/runtime'
import { accountsApi } from '@/api/accounts'
import { useAuthStore } from '@/stores/auth'
import { NAlert, NButton, NInput, NCard, NRadioButton, NRadioGroup, NSpace, NText, useMessage } from 'naive-ui'
import { useDisplayModeStore } from '@/stores/displayMode'
import SettingsView from './SettingsView.vue'

const display = useDisplayModeStore()
const message = useMessage()

const auth = useAuthStore()
const demo = isDemo()
const saved = ref<{domain: string; version: string}>()
const domain = ref('')
const busy = ref(false)
const error = ref('')

async function syncDomain(save = false) {
  if (demo || !auth.isAdmin || busy.value || (save && !saved.value)) return
  busy.value = true
  error.value = ''
  try {
    const result = save && saved.value
      ? await accountsApi.saveDomain(domain.value.trim(), saved.value.version)
      : await accountsApi.domain()
    saved.value = result.data
    domain.value = result.data.domain
    if (save) message.success('Varsayılan domain kaydedildi.')
  } catch (e: unknown) {
    error.value = e instanceof Error ? e.message : 'Domain ayarını kontrol edin.'
  } finally {
    busy.value = false
  }
}
onMounted(() => syncDomain())

function selectMode(mode: 'full' | 'window') {
  if (!display.select(mode)) {
    message.warning('Görünüm bu oturumda değişti ancak tarayıcıya kaydedilemedi.')
  }
}
</script>

<template>
  <settings-view>
    <template #admin-settings>
      <n-card v-if="auth.isAdmin && !demo" title="Yönetici ayarları" :bordered="false">
        <n-space v-if="display.available" vertical>
          <n-radio-group :value="display.mode" aria-label="Uygulama görünümü" @update:value="selectMode">
            <n-radio-button value="full">Tam ekran</n-radio-button>
            <n-radio-button value="window">Pencere</n-radio-button>
          </n-radio-group>
          <n-text depth="3">
            Pencere modunda sitenin üst ve yan menüleri görünür. Seçiminiz yalnızca bu tarayıcıda
            kendi hesabınız için hatırlanır.
          </n-text>
        </n-space>
        <n-space vertical :style="{ marginTop: display.available ? '20px' : '0' }">
          <label for="default-domain">Varsayılan domain</label>
          <n-input v-model:value="domain" :input-props="{ id: 'default-domain' }" :disabled="busy || !saved"
            placeholder="Örnek FİRMA" :maxlength="253" clearable />
          <n-text depth="3">Bu sitede yeni kullanıcı eklerken kısa adlara uygulanır. Alanı boş kaydederek kapatabilirsiniz.</n-text>
          <n-alert v-if="error" type="error" role="alert">{{ error }}</n-alert>
          <n-space>
            <n-button type="primary" :loading="busy" :disabled="!saved || saved.domain === domain.trim()"
              @click="syncDomain(true)">Domaini kaydet</n-button>
            <n-button v-if="error" :disabled="busy" @click="syncDomain()">Yeniden yükle</n-button>
          </n-space>
        </n-space>
      </n-card>
    </template>
  </settings-view>
</template>
