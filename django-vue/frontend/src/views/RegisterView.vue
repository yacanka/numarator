<script setup lang="ts">
import { reactive, ref } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { NAlert, NButton, NCard, NForm, NFormItem, NInput, NSpace, useMessage } from 'naive-ui'
import { accountsApi } from '@/api/accounts'
import { fetchCsrfToken } from '@/api/auth'

const router = useRouter()
const message = useMessage()
const token = useRoute().hash.slice(1)
if (token) void router.replace({ name: 'Register', hash: '' })
const form = reactive({ username: '', first_name: '', last_name: '', password: '' })
const confirmation = ref('')
const busy = ref(false)
const error = ref(token ? '' : 'Davet bağlantısını yeniden açın veya yöneticinizden yeni bir davet isteyin.')

async function submit() {
  if (!token || busy.value) return
  if (form.password !== confirmation.value) {
    error.value = 'Şifreler eşleşmiyor.'
    return
  }
  busy.value = true
  error.value = ''
  try {
    await fetchCsrfToken()
    await accountsApi.register({ ...form, token })
    message.success('Hesabınız oluşturuldu. Kullanıcı adınızla giriş yapabilirsiniz.')
    await router.replace({ name: 'Login' })
  } catch (err: any) {
    error.value = err.response?.data?.error?.message || 'Kayıt tamamlanamadı. Lütfen tekrar deneyin.'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="register">
    <n-card style="width: min(420px, calc(100vw - 32px))" title="Numarator’a katıl">
      <n-alert v-if="error" type="error" role="alert" style="margin-bottom: 16px">{{ error }}</n-alert>
      <n-form v-if="token" :disabled="busy" @submit.prevent="submit">
        <n-form-item label="Kullanıcı adı">
          <n-input v-model:value="form.username" autocomplete="username" :maxlength="150" />
        </n-form-item>
        <n-form-item label="Ad">
          <n-input v-model:value="form.first_name" autocomplete="given-name" :maxlength="150" />
        </n-form-item>
        <n-form-item label="Soyad">
          <n-input v-model:value="form.last_name" autocomplete="family-name" :maxlength="150" />
        </n-form-item>
        <n-form-item label="Şifre (en az 12 karakter)">
          <n-input v-model:value="form.password" type="password" autocomplete="new-password" />
        </n-form-item>
        <n-form-item label="Şifre tekrarı">
          <n-input v-model:value="confirmation" type="password" autocomplete="new-password" />
        </n-form-item>
        <n-button block type="primary" attr-type="submit" :loading="busy">Hesap oluştur</n-button>
      </n-form>
      <n-space justify="center" style="margin-top: 16px"><RouterLink to="/login">Giriş yap</RouterLink></n-space>
    </n-card>
  </main>
</template>

<style scoped>
.register { display: grid; place-items: center; min-height: 100dvh; padding-block: 16px; box-sizing: border-box; }
</style>
