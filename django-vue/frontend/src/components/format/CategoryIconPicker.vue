<script setup lang="ts">
import { computed, ref } from 'vue'
import { NButton, NIcon, NInput, NText } from 'naive-ui'
import { categoryIcon, categoryIcons } from './categoryIcons'

const props = defineProps<{ value: string; disabled: boolean }>()
const emit = defineEmits<{ 'update:value': [value: string] }>()
const selected = computed(() => categoryIcon(props.value))
const search = ref('')
const matches = computed(() => {
  const query = search.value.trim().toLocaleLowerCase('tr')
  return categoryIcons.filter(item => item.label.toLocaleLowerCase('tr').includes(query))
})
</script>

<template>
  <div class="picker">
    <div class="selection">
      <n-icon v-if="selected" :component="selected.icon" :size="20" aria-hidden="true" />
      <strong>{{ selected?.label || value || 'Simge yok' }}</strong>
      <n-button v-if="value" text size="small" :disabled="disabled" @click="emit('update:value', '')">
        Simgeyi kaldır
      </n-button>
    </div>
    <n-input v-model:value="search" clearable placeholder="Simge ara" :input-props="{ 'aria-label': 'Simge ara' }"
      :disabled="disabled" size="small" @keydown.enter.prevent />
    <div class="icons" role="group" aria-label="Kategori simgeleri">
      <button v-for="item in matches" :key="item.key" type="button" :disabled="disabled"
        :aria-pressed="item.key === value" @click="emit('update:value', item.key)">
        <n-icon :component="item.icon" :size="20" aria-hidden="true" />
        {{ item.label }}
      </button>
      <n-text v-if="!matches.length" depth="3" role="status">Simge bulunamadı.</n-text>
    </div>
  </div>
</template>

<style scoped>
.picker { width: 100%; display: grid; gap: 8px; min-width: 0; }
.selection { display: flex; align-items: center; gap: 6px; overflow-wrap: anywhere; }
.selection .n-button { margin-left: auto; }
.icons {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(70px, 1fr));
  gap: 4px;
  max-height: 124px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.icons button {
  background: transparent;
  color: inherit;
  cursor: pointer;
  display: grid;
  justify-items: center;
  gap: 4px;
  font: inherit;
  font-size: 12px;
  padding: 7px 2px;
  border-radius: 6px;
  border: 1px solid transparent;
}
.icons button:hover, .icons button[aria-pressed="true"] { background: rgb(24 144 255 / 12%); }
.icons button[aria-pressed="true"] { border-color: #1890ff; }
.icons button:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }
.icons .n-text { grid-column: 1 / -1; }
</style>
