import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPinia } from 'pinia'
import { nextTick } from 'vue'
import { usePreferencesStore } from './preferences.ts'

const cases = [
  { name: 'new installations use the light theme', saved: {}, theme: 'light' },
  {
    name: 'legacy theme is copied without migrating other preferences',
    saved: { docnumber_theme: 'dark', docnumber_density: 'compact' },
    theme: 'dark',
  },
  {
    name: 'saved theme takes precedence over the legacy value',
    saved: {
      numarator_theme: 'light', numarator_density: 'comfortable',
      docnumber_theme: 'dark', docnumber_density: 'compact',
    },
    theme: 'light',
  },
  {
    name: 'invalid legacy theme falls back to light',
    saved: { docnumber_theme: 'invalid', docnumber_density: 'invalid' },
    theme: 'light',
  },
]

for (const scenario of cases) {
  test(scenario.name, async (context) => {
    const storage = new Map(Object.entries(scenario.saved))
    const dataset: Record<string, string> = {}
    const replacements = {
      localStorage: {
        getItem: (key: string) => {
          assert.ok(['numarator_theme', 'docnumber_theme'].includes(key))
          return storage.get(key) ?? null
        },
        setItem: (key: string, value: string) => storage.set(key, value),
      },
      document: { getElementById(id: string) {
        if (id === 'numarator-host') return null
        assert.equal(id, 'numarator-app')
        return { dataset }
      } },
    }
    for (const [key, value] of Object.entries(replacements)) {
      const descriptor = Object.getOwnPropertyDescriptor(globalThis, key)
      Object.defineProperty(globalThis, key, { configurable: true, value })
      context.after(() => {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor)
        else Reflect.deleteProperty(globalThis, key)
      })
    }

    const store = usePreferencesStore(createPinia())
    context.after(() => store.$dispose())
    assert.equal(store.theme, scenario.theme)
    assert.equal(storage.get('numarator_theme'), scenario.theme)
    assert.equal(storage.get('numarator_density'), scenario.saved.numarator_density)
    assert.equal(dataset.theme, scenario.theme)

    store.setTheme(store.theme === 'light' ? 'dark' : 'light')
    await nextTick()
    assert.equal(storage.get('numarator_theme'), store.theme)
    assert.equal(storage.get('numarator_density'), scenario.saved.numarator_density)
    assert.equal(dataset.theme, store.theme)
    assert.equal(storage.get('docnumber_theme'), scenario.saved.docnumber_theme)
    assert.equal(storage.get('docnumber_density'), scenario.saved.docnumber_density)
  })
}
