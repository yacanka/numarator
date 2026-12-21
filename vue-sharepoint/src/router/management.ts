export const managementTabs = [
  { name: 'Formats', path: '/formats', label: 'Formatlar', permission: 'formats.view' },
  { name: 'Statuses', path: '/statuses', label: 'Durumlar', permission: 'categories.view' },
  { name: 'Categories', path: '/categories', label: 'Kategoriler', permission: 'categories.view' },
] as const

type Can = (permission: string) => boolean

// Production needs catalog reads for selection and filtering. Keep read-only browsing
// for viewers, but a producer needs an action on the corresponding management tab.
export function canOpenPage(can: Can, permission: string) {
  if (!can(permission)) return false
  if (!can('numbers.generate')) return true
  if (permission === 'categories.view') return can('categories.manage')
  if (permission === 'formats.view') {
    return ['numbers.bulk_generate', 'formats.create', 'formats.edit', 'formats.delete', 'formats.activate'].some(can)
  }
  return true
}

export function visibleTabs(can: Can) {
  return managementTabs.filter(tab => canOpenPage(can, tab.permission))
}

export function managementLink(can: Can, saved: string | null) {
  const tabs = visibleTabs(can)
  return (tabs.find(tab => tab.name === saved) ?? tabs[0])?.path
}
