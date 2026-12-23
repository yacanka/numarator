<script setup lang="ts">
import { computed, h, ref, watchEffect } from 'vue'
import { NAutoComplete, NText, type SelectOption } from 'naive-ui'
import { accountsApi, type DirectoryPerson } from '@/api/accounts'
import { everyone, isEveryone, suggestEveryone } from '@/sharepoint/principals'

const props = defineProps<{ value: string; domain: string; disabled?: boolean }>()
const emit = defineEmits<{ 'update:value': [value: string] }>()
const people = ref<DirectoryPerson[]>([])
const selected = ref<DirectoryPerson>()
const loading = ref(false)
const hint = ref('')
const group = { login: everyone.login, name: 'Everyone', email: '' }
const options = computed(() => people.value.map(({ login }) => ({ label: login, value: login })))
const instructions = computed(() => props.domain
  ? 'Öneriler için 3 karakter yazın. Elle girilen kısa adlara ' + props.domain + ' etki alanı eklenir.'
  : 'Öneriler için 3 karakter yazın veya ETKİALANI\\kullanıcı biçiminde elle girin.')

function renderPerson(option: SelectOption) {
  const person = people.value.find(item => item.login === option.value)
  if (!person) return String(option.value)
  const details = person.login === everyone.login ? 'Herkes · Kimliği doğrulanmış tüm kullanıcılar'
    : [person.login, person.email].filter(Boolean).join(' · ')
  return h('div', { style: { display: 'grid', paddingBlock: '5px', whiteSpace: 'normal', overflowWrap: 'anywhere' } }, [
    h('strong', person.name),
    h('small', { style: { fontSize: '12px' } }, details),
  ])
}

function select(login: string) {
  selected.value = people.value.find(person => person.login === login)
}

// The visible text is always the account to save, even after editing a suggestion.
watchEffect(onCleanup => {
  people.value = []
  loading.value = false
  hint.value = ''
  const person = selected.value
  if (person?.login !== props.value) selected.value = undefined
  if (person?.login === props.value) {
    hint.value = person.login === everyone.login ? 'Everyone · Kimliği doğrulanmış tüm kullanıcılar'
      : [person.name, person.email].filter(Boolean).join(' · ')
    return
  }
  const term = props.value.trim()
  if (props.disabled || term.length < 3) return
  const special = isEveryone(term) || /^c:/i.test(term)
  if (special) hint.value = isEveryone(term) ? 'Everyone · Kimliği doğrulanmış tüm kullanıcılar'
    : 'Desteklenen grup kimliği ' + everyone.login
  const controller = new AbortController()
  const { signal } = controller
  const timer = setTimeout(async () => {
    const suggestions = suggestEveryone(term) ? [group] : []
    people.value = suggestions
    if (special) return
    loading.value = true
    try {
      const { data } = await accountsApi.searchPeople(term, signal)
      if (signal.aborted) return
      people.value = [...data, ...suggestions]
      if (!people.value.length) hint.value = 'Eşleşme bulunamadı. Kullanıcı adını elle girebilirsiniz.'
    } catch {
      if (!signal.aborted) hint.value = 'Öneriler alınamadı. Kullanıcı adını elle girebilirsiniz.'
    } finally {
      if (!signal.aborted) loading.value = false
    }
  }, 300)
  onCleanup(() => {
    clearTimeout(timer)
    controller.abort()
  })
})
</script>

<template>
  <div class="picker">
    <n-auto-complete :value="value" :options="options" :loading="loading" :disabled="disabled" clearable
      placeholder="Ad soyad, kullanıcı adı veya Everyone" :render-label="renderPerson"
      :input-props="{ 'aria-label': 'Kurumsal hesap', maxlength: 255, autocomplete: 'off' }"
      @select="select" @update:value="emit('update:value', $event ?? '')" />
    <n-text depth="3" role="status">{{ hint || instructions }}</n-text>
  </div>
</template>

<style scoped>
.picker { width: 100%; font-size: 13px; overflow-wrap: anywhere; }
.picker .n-auto-complete { margin-bottom: 4px; }
.picker [role="status"] { display: block; min-height: 3em; line-height: 1.5; }
</style>
