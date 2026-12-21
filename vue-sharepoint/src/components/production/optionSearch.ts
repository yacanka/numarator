export function showOptionSearch(options: readonly unknown[]) {
  return options.length > 12
}

export function matchesOption(query: string, label: string, code: string) {
  const text = query.trim()
  return label.toLocaleLowerCase('tr').includes(text.toLocaleLowerCase('tr')) ||
    code.toLowerCase().includes(text.toLowerCase())
}
