import { onBeforeUnmount, ref } from 'vue'

export function useNarrowScreen() {
  const media = typeof window === 'undefined' ? null : window.matchMedia('(max-width: 800px)')
  const narrow = ref(media?.matches ?? false)
  const update = (event: MediaQueryListEvent) => { narrow.value = event.matches }
  media?.addEventListener('change', update)
  onBeforeUnmount(() => media?.removeEventListener('change', update))
  return narrow
}
