<script setup lang="ts">
import { ref } from 'vue'
import { isAxiosError } from 'axios'
import { useRoute, useRouter } from 'vue-router'
import { NAlert, NButton, NCard, NForm, NFormItem, NInput, NSpace, useMessage } from 'naive-ui'
import { useAuthStore } from '@/stores/auth'
import { maintenanceNotice } from '@/stores/maintenance'

const props = defineProps<{ maintenance?: boolean }>()
defineEmits<{ back: [] }>()

const route = useRoute()
const router = useRouter()
const message = useMessage()
const authStore = useAuthStore()
const username = ref('')
const password = ref('')
const loading = ref(false)
const errorMessage = ref('')

async function submitLogin() {
  loading.value = true
  errorMessage.value = ''
  try {
    await authStore.login(username.value, password.value)
    if (props.maintenance) {
      await router.replace(authStore.isAdmin ? '/settings' : '/')
      maintenanceNotice.value = null
    } else {
      await router.push((route.query.redirect as string) || '/')
    }
  } catch (error) {
    if (isAxiosError(error) && error.response?.data?.error?.details?.maintenance) return
    errorMessage.value = props.maintenance ? 'Kullanıcı adı veya şifre geçersiz.' : 'Invalid username or password.'
    message.error(errorMessage.value)
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <main class="login-page">
    <n-card class="login-card">
      <template #header>
        <n-space align="center">
          <img src="../assets/numarator.svg" width="32" height="32" alt="" style="display: block" />
          {{ maintenance ? 'Yönetici girişi' : 'Numarator Login' }}
        </n-space>
      </template>
      <n-space vertical size="large">
        <n-alert v-if="errorMessage" type="error">{{ errorMessage }}</n-alert>
        <n-form @submit.prevent="submitLogin">
          <n-form-item :label="maintenance ? 'Kullanıcı adı' : 'Username'">
            <n-input v-model:value="username" autocomplete="username" />
          </n-form-item>
          <n-form-item :label="maintenance ? 'Şifre' : 'Password'">
            <n-input v-model:value="password" type="password" autocomplete="current-password" />
          </n-form-item>
          <n-button type="primary" block attr-type="submit" :loading="loading">{{ maintenance ? 'Giriş yap' : 'Login' }}</n-button>
        </n-form>
        <n-button v-if="maintenance" block :disabled="loading" @click="$emit('back')">Geri dön</n-button>
      </n-space>
    </n-card>
  </main>
</template>

<style scoped>
.login-page {
  display: grid;
  min-height: 100vh;
  place-items: center;
}
.login-card {
  width: min(420px, calc(100vw - 32px));
}
</style>
