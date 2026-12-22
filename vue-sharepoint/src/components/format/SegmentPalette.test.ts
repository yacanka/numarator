import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createVueHarness, deferred, flushPromises } from '../../../test-support/vue.ts'

const response = (ids: string[]) => ({ data: { data: ids } })

function setup(context: any, api: any) {
  const harness = createVueHarness({ '@/api/segmentFavorites': { segmentFavoritesApi: api } })
  const added: string[] = []
  const view = harness.mount('@/components/format/SegmentPalette.vue', {
    segmentTypes: [
      { type: 'static', label: 'Sabit' }, { type: 'context', label: 'Dinamik Alan' }, { type: 'date', label: 'Tarih' },
    ],
    onAdd: (type: string) => added.push(type),
  })
  context.after(view.unmount)
  function buttons(node: any): any[] {
    return node.type === 'button' ? [node.props] : node.children.flatMap(buttons)
  }
  const controls = () => buttons(view.find('NGrid'))
  const stars = () => controls().filter(button => button['aria-label'])
  return { added, controls, stars, messages: harness.messages, find: view.find }
}

test('stars reorder the palette independently of adding segments and restore the default order', async context => {
  let ids = ['date']
  const { stars, controls, added } = setup(context, {
    list: async () => response(ids),
    set: async (type: string, favorite: boolean) => {
      ids = favorite ? [...ids, type] : ids.filter(id => id !== type)
      return response(ids)
    },
  })
  await flushPromises()
  assert.equal(stars()[0]['aria-label'], 'Tarih favorilerden çıkar')
  assert.equal(stars()[2]['aria-label'], 'Dinamik Alan favorilere ekle')
  await stars()[2].onClick({})
  await flushPromises()
  assert.deepEqual(stars().map(item => item['aria-pressed']), [true, true, false])
  assert.equal(stars()[0]['aria-label'], 'Tarih favorilerden çıkar')
  await stars()[0].onClick({})
  await flushPromises()
  assert.equal(stars()[0]['aria-label'], 'Dinamik Alan favorilerden çıkar')
  await stars()[0].onClick({})
  await flushPromises()
  assert.deepEqual(stars().map(item => item['aria-label']),
    ['Sabit favorilere ekle', 'Dinamik Alan favorilere ekle', 'Tarih favorilere ekle'])
  assert.deepEqual(added, [])
  controls()[0].onClick()
  assert.deepEqual(added, ['static'])
})

test('a pending or failed star cannot cause overlapping writes or change the saved order', async context => {
  const save = deferred<any>()
  let calls = 0
  const { stars, messages } = setup(context, {
    list: async () => response(['date']),
    set: () => { calls++; return save.promise },
  })
  await flushPromises()
  stars()[0].onClick({})
  stars()[1].onClick({})
  assert.equal(calls, 1)
  save.reject(new Error('offline'))
  await flushPromises()
  assert.equal(stars()[0]['aria-label'], 'Tarih favorilerden çıkar')
  assert.equal(messages[0][0], 'error')
})

test('the palette still adds segments when stars fail to load and allows retrying', async context => {
  let offline = true
  const { added, controls, stars, find } = setup(context, {
    list: async () => {
      if (offline) throw new Error('offline')
      return response(['date'])
    },
  })
  await flushPromises()
  assert.equal(stars()[0].disabled, true)
  controls()[0].onClick()
  assert.deepEqual(added, ['static'])
  offline = false
  await find('button', find('p'))!.props.onClick()
  await flushPromises()
  assert.equal(stars()[0].disabled, false)
  assert.equal(stars()[0]['aria-label'], 'Tarih favorilerden çıkar')
})
