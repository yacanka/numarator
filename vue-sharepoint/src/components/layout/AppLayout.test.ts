import assert from 'node:assert/strict'
import { test } from 'node:test'
import { h, nextTick, reactive, type App } from 'vue'
import { createVueHarness } from '../../../test-support/vue.ts'

function mount(isAdmin: boolean, requiresAdmin = false, owner = false) {
  const route = reactive({ name: requiresAdmin ? 'Users' : 'Dashboard', meta: { requiresAdmin } })
  const user = reactive({ id: 1, is_superuser: owner, username: 'login', first_name: '', last_name: '' })
  const auth = { user, isAdmin, can: () => true, beginAnnouncementCheck: () => false }
  const harness = createVueHarness({
    '../../assets/numarator.svg': {},
    '../../../package.json': { version: 'test' },
    'vue-router': { useRouter: () => ({}), useRoute: () => route },
    '@/stores/auth': { useAuthStore: () => auth },
    '@/stores/publicationWait': { usePublicationWaitStore: () => ({ waiting: false }) },
    './FeedbackAlerts.vue': { render: () => null },
    '@/components/announcements/AnnouncementDialog.vue': {},
  })
  const layout = harness.mount('@/components/layout/AppLayout.vue', {}, [(app: App) => {
    app.component('RouterView', () => null)
    app.component('RouterLink', (props) => h('a', props))
  }])
  const nav = () => layout.find('nav')!
  const toggle = () => layout.find('button', nav())
  return { ...layout, route, nav, toggle, user }
}

test('avatar follows Turkish initials including multiple names and has no login fallback', async t => {
  const view = mount(false)
  t.after(view.unmount)
  assert.equal(view.state.initials, '')
  view.user.first_name = '  ibrahim  ışık '
  view.user.last_name = ' şahin '
  await nextTick()
  assert.equal(view.state.initials, 'İIŞ')
  view.user.first_name = ''
  await nextTick()
  assert.equal(view.state.initials, 'Ş')
})

test('ordinary users retain settings without the admin menu', t => {
  const { unmount, nav, toggle } = mount(false)
  t.after(unmount)
  assert.equal(toggle(), undefined)
  assert.equal(nav().children.some(node => node.props.to === '/settings'), true)
  assert.equal(nav().children.some(node => node.props.id === 'admin-links'), false)
})

test('admin disclosure toggles the ordered links and opens when entering an admin route', async t => {
  const { unmount, nav, toggle, route } = mount(true)
  t.after(unmount)
  const button = toggle()!
  const links = nav().children.find(node => node.props.id === button.props['aria-controls'])!
  assert.equal(button.props['aria-label'], 'Yönetici')
  assert.equal(button.props['aria-expanded'], false)
  assert.equal(links.props.hidden, true)
  button.props.onClick()
  await nextTick()
  assert.equal(button.props['aria-expanded'], true)
  assert.equal(links.props.hidden, false)
  assert.deepEqual(links.children.filter(node => node.type === 'a').map(node => [node.props.title, node.props.to]), [
    ['Sistem ve kurtarma', '/system'],
    ['Kullanım Analizi', '/settings/analytics'],
    ['Entegrasyonlar', '/settings/integrations'],
    ['Duyurular', '/settings/announcements'],
    ['Kullanıcılar', '/settings/users'],
  ])
  button.props.onClick()
  await nextTick()
  assert.equal(links.props.hidden, true)
  route.name = 'Users'
  route.meta.requiresAdmin = true
  await nextTick()
  assert.equal(button.props['aria-expanded'], true)
})

test('direct admin links start expanded', t => {
  const { unmount, toggle } = mount(true, true)
  t.after(unmount)
  assert.equal(toggle()!.props['aria-expanded'], true)
})

test('feedback appears last for senders and owners, but never for ordinary admins', t => {
  for (const [admin, owner, visible] of [[false, false, true], [true, true, true], [true, false, false]]) {
    const { nav, unmount } = mount(admin, false, owner)
    t.after(unmount)
    const links = nav().children.filter(node => node.type === 'a')
    assert.equal(links.at(-1)?.props.to === '/feedback', visible)
  }
})
