import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { reactive } from 'vue'
import { createVueHarness, deferred, flushPromises } from '../../test-support/vue.ts'
import { replyMessages } from '../types/feedback.ts'

const item = {
  id: '1', revision: 'v1', username: 'user', message: '<b>Öneri</b>', kind: 'suggestion',
  created_at: '2026-11-30T20:00:00Z', read: false,
  replies: [{ id: '1', code: 'review', created_at: '2026-12-01T12:00:00Z' }],
}
const result = { results: [item], count: 1 }

function setup(t: TestContext, role: 'user' | 'staff' | 'owner', overrides = {}) {
  const auth = reactive({ user: { id: 1, is_staff: role !== 'user', is_superuser: role === 'owner' } })
  const events: string[] = []
  const calls: unknown[][] = []
  const record = (name: string) => async (...args: any[]) => {
    calls.push([name, ...JSON.parse(JSON.stringify(args))])
  }
  const harness = createVueHarness({
    '@/stores/auth': { useAuthStore: () => auth },
    '@/api/feedback': { feedbackApi: {
      list: async (page: number) => { calls.push(['list', page]); return result },
      create: record('create'), markRead: record('read'), reply: record('reply'), remove: record('remove'),
      ...overrides,
    } },
  }, { Event, window: { dispatchEvent: (event: Event) => events.push(event.type) } })
  const view = harness.mount('@/views/FeedbackView.vue')
  t.after(view.unmount)
  return { ...view, auth, calls, events, messages: harness.messages, dialogs: harness.dialogs }
}

function text(node: any): string {
  return (node.text || '') + node.children.map(text).join('')
}

test('users see their form, plain text submissions and replies without management actions', async t => {
  const { state, find, calls, dialogs } = setup(t, 'user')
  await flushPromises()
  assert.ok(find('NForm'))
  assert.equal(find('p')?.text, item.message)
  const article = text(find('article'))
  assert.ok(article.includes(replyMessages.review))
  assert.doesNotMatch(article, /Yanıtla|Sil|Okunmadı/)
  const entry = state.entries[0]
  state.openReply(entry)
  state.confirmRemove(entry)
  await state.markRead(entry)
  assert.equal(dialogs.length, 0)
  assert.equal(state.target, undefined)
  assert.deepEqual(calls, [['list', 1]])
})

test('staff without owner privileges cannot load the inbox or submit a message', async t => {
  const { state, calls, find } = setup(t, 'staff')
  await flushPromises()
  assert.equal(find('NForm'), undefined)
  assert.equal(find('NCard'), undefined)
  state.draft = 'Test'
  await state.submit()
  assert.deepEqual(calls, [])
})

test('submission validates trimmed Unicode length, prevents duplicate posts and returns to page one', async t => {
  const post = deferred<void>()
  const posts: string[][] = []
  const { state, calls } = setup(t, 'user', {
    create: (...args: string[]) => { posts.push(args); return post.promise },
  })
  await flushPromises()
  await state.load(2)
  for (const invalid of ['   ', '🚲'.repeat(2001)]) {
    state.draft = invalid
    await state.submit()
  }
  const message = '🚲'.repeat(2000)
  state.kind = 'bug'
  state.draft = ' ' + message + ' '
  const first = state.submit()
  await state.submit()
  assert.deepEqual(posts, [['bug', message]])
  post.resolve()
  await first
  assert.equal(state.draft, '')
  assert.deepEqual(calls, [['list', 1], ['list', 2], ['list', 1]])
})

test('failed submissions keep the user’s draft', async t => {
  const { state, messages } = setup(t, 'user', { create: async () => { throw new Error('offline') } })
  await flushPromises()
  state.draft = 'Mesaj'
  await state.submit()
  assert.equal(state.draft, 'Mesaj')
  assert.equal(messages.at(-1)?.[0], 'error')
  assert.equal(state.saving, false)
})

test('owners mark read and send only a selected template, notifying the layout on each update and refresh', async t => {
  const { state, calls, find, events } = setup(t, 'owner')
  await flushPromises()
  assert.equal(find('NForm'), undefined)
  assert.ok(text(find('article')).includes(item.username))
  await state.markRead(state.entries[0])
  state.openReply(state.entries[0])
  await state.reply()
  state.replyCode = 'constructor'
  await state.reply()
  state.replyCode = 'resolved'
  await state.reply()
  assert.equal(state.target, undefined)
  await state.refresh()
  assert.deepEqual(calls, [
    ['list', 1], ['read', item], ['list', 1], ['reply', item, 'resolved'], ['list', 1], ['list', 1],
  ])
  assert.deepEqual(events, Array(3).fill('feedback-changed'))
})

test('deleting the only item on the last page requires confirmation and loads the previous page', async t => {
  const { state, calls, dialogs, events, find } = setup(t, 'owner', {
    list: async (page: number) => ({ results: page === 2 ? [item] : [], count: 21 }),
  })
  await flushPromises()
  assert.equal(find('NPagination')?.props['page-size'], 20)
  await state.load(2)
  state.confirmRemove(state.entries[0])
  assert.equal(calls.length, 0)
  assert.equal(dialogs.length, 1)
  await dialogs[0].onPositiveClick()
  assert.deepEqual(calls, [['remove', item]])
  assert.equal(state.entries.length, 0)
  assert.equal(state.page, 1)
  assert.deepEqual(events, ['feedback-changed'])
})

test('stale feedback refreshes the inbox without resending a reply', async t => {
  let revision = 'v1'
  const { state, events, messages } = setup(t, 'owner', {
    list: async () => ({ count: 1, results: [{ ...item, revision }] }),
    reply: async () => { revision = 'v2'; throw { response: { status: 409 } } },
  })
  await flushPromises()
  state.openReply(state.entries[0])
  state.replyCode = 'review'
  await state.reply()
  assert.equal(state.entries[0].revision, 'v2')
  assert.equal(state.target, undefined)
  assert.equal(messages.at(-1)?.[0], 'warning')
  assert.deepEqual(events, ['feedback-changed'])
})

test('refresh recovers if a concurrent deletion has removed the current page', async t => {
  let removed = false
  const { state } = setup(t, 'user', {
    list: async (page: number) => ({
      count: removed ? 20 : 21,
      results: removed && page === 2 ? [] : [item],
    }),
  })
  await flushPromises()
  await state.load(2)
  removed = true
  await state.refresh()
  assert.equal(state.page, 1)
  assert.equal(state.entries.length, 1)
})

test('an inbox request finishing after a role change cannot expose previous messages', async t => {
  const pending = deferred<typeof result>()
  const { state, auth } = setup(t, 'owner', { list: () => pending.promise })
  auth.user.is_superuser = false
  await flushPromises()
  pending.resolve(result)
  await flushPromises()
  assert.equal(state.entries.length, 0)
  assert.equal(state.allowed, false)
})
