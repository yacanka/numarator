// The classic page and the standalone Vite preview have distinct DOM roots.
export function sharePointRoot() {
  return document.getElementById('numarator-host')?.shadowRoot
}

export function applicationRoot() {
  return (sharePointRoot() ?? document).getElementById('numarator-app')
}

export function displayModeKey(web: string | undefined, user: { id: number; is_staff: boolean } | null) {
  if (!web || !user?.is_staff) return null
  return 'numarator_display:' + web + ':' + user.id
}

// Switching the outer dialog in place preserves the router, drafts and teleports.
// A non-modal dialog returns keyboard and pointer access to the classic page.
export function setWindowed(windowed: boolean) {
  const root = applicationRoot()
  const dialog = root?.parentElement
  if (!root || !(dialog instanceof HTMLDialogElement) || dialog.hasAttribute('data-windowed') === windowed) return
  const focused = sharePointRoot()?.activeElement
  dialog.close()
  dialog.toggleAttribute('data-windowed', windowed)
  dialog.style.position = windowed ? 'relative' : 'fixed'
  dialog.style.height = windowed ? 'var(--app-height)' : '100%'
  dialog.style.overflow = windowed ? 'visible' : 'hidden'
  if (windowed) dialog.show()
  else dialog.showModal()
  const icon = document.querySelector<HTMLLinkElement>('link[data-numarator-icon]')
  if (icon) icon.media = windowed ? 'not all' : 'all'
  document.title = windowed ? root.dataset.pageTitle ?? '' : 'Numaratör'
  if (focused instanceof HTMLElement) focused.focus({ preventScroll: true })
}
