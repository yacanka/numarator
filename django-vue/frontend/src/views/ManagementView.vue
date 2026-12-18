<script setup lang="ts">
import { computed } from 'vue'
import { NTab, NTabs } from 'naive-ui'
import { useRoute, useRouter } from 'vue-router'
import { visibleTabs } from '@/router/management'
import { useAuthStore } from '@/stores/auth'
import FormatsView from './FormatsView.vue'
import CategoriesView from './CategoriesView.vue'

const auth = useAuthStore()
const route = useRoute()
const router = useRouter()
const tabs = computed(() => visibleTabs(auth.can))
const active = computed(() => tabs.value.find(tab => tab.name === route.name))

function switchTab(name: string) {
  if (tabs.value.some(tab => tab.name === name)) router.push({ name })
}
</script>

<template>
  <section v-if="active" aria-labelledby="management-title">
    <h1 id="management-title">Yönetim</h1>
    <n-tabs :value="active.name" @update:value="switchTab">
      <n-tab v-for="tab in tabs" :key="tab.name" :name="tab.name">{{ tab.label }}</n-tab>
    </n-tabs>
    <formats-view v-if="active.name === 'Formats'" />
    <categories-view v-else :key="active.name" :categories="active.name === 'Categories'" />
  </section>
</template>

<style scoped>
h1 { margin: 0 0 8px; font-size: 24px; font-weight: 600; }
.n-tabs { margin-bottom: 20px; }
</style>
