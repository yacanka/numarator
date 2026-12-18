<script setup lang="ts">
import { NAlert, NButton, NCard } from 'naive-ui'

defineProps<{ state: 'denied' | 'offline' | 'signed-out' }>()
function retry() {
  window.location.reload()
}
</script>

<template>
  <main class="access-home">
    <n-card title="Numaratör · Ana sayfa" style="max-width: 520px">
      <n-alert v-if="state === 'denied'" type="warning" title="Erişim yetkiniz bulunmuyor." role="alert">
        Numaratör uygulamasını kullanabilmek için lütfen sistem yöneticinizle iletişime geçin.
      </n-alert>
      <n-alert v-else-if="state === 'offline'" type="error" role="alert">
        Bağlantı kurulamadı. Bağlantınızı kontrol edip tekrar deneyin.
      </n-alert>
      <n-alert v-else type="info">Uygulamadan çıktınız. Windows oturumunuz açık kalır.</n-alert>
      <n-button type="primary" style="margin-top: 16px" @click="retry">
        {{ state === 'signed-out' ? 'Tekrar giriş yap' : 'Tekrar dene' }}
      </n-button>
    </n-card>
  </main>
</template>

<style scoped>
.access-home {
  display: grid;
  place-items: center;
  min-height: 100%;
  padding: 16px;
  box-sizing: border-box;
}
</style>
