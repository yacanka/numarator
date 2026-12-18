export const managementTabs = [
  { name: 'Formats', path: '/formats', label: 'Formatlar', permission: 'formats.view' },
  { name: 'Statuses', path: '/statuses', label: 'Durumlar', permission: 'categories.view' },
  { name: 'Categories', path: '/categories', label: 'Kategoriler', permission: 'categories.view' },
] as const

export function visibleTabs(can: (permission: string) => boolean) {
  return managementTabs.filter(tab => can(tab.permission))
}

export function managementLink(can: (permission: string) => boolean, saved: string | null) {
  const tabs = visibleTabs(can)
  return (tabs.find(tab => tab.name === saved) ?? tabs[0])?.path
}
