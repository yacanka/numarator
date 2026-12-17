// The classic page and the standalone Vite preview have distinct DOM roots.
export function sharePointRoot() {
  return document.getElementById('numarator-host')?.shadowRoot
}

export function applicationRoot() {
  return (sharePointRoot() ?? document).getElementById('numarator-app')
}
