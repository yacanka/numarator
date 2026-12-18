import { inject, onBeforeUnmount, ref } from 'vue'

export function useNarrowScreen() {
  // An embedded app may have less space than the browser viewport.
  const container = inject<HTMLElement | null>('layoutContainer', null)
  if (container) {
    const narrow = ref(container.clientWidth <= 800)
    const observer = new ResizeObserver(([entry]) => {
      narrow.value = entry.contentRect.width <= 800
    })
    observer.observe(container)
    onBeforeUnmount(() => observer.disconnect())
    return narrow
  }

  const media = typeof window === 'undefined' ? null : window.matchMedia('(max-width: 800px)')
  const narrow = ref(media?.matches ?? false)
  const update = (event: MediaQueryListEvent) => { narrow.value = event.matches }
  media?.addEventListener('change', update)
  onBeforeUnmount(() => media?.removeEventListener('change', update))
  return narrow
}
