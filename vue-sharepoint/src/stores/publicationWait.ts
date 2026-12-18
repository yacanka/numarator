import { computed, ref } from 'vue'
import { defineStore } from 'pinia'

// Multiple local actions may be waiting for the same publication.
export const usePublicationWaitStore = defineStore('publication-wait', () => {
  const count = ref(0)
  function begin() {
    count.value++
    return () => { count.value-- }
  }
  return { waiting: computed(() => count.value > 0), begin }
})
