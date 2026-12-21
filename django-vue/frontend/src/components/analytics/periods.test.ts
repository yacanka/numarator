import assert from 'node:assert/strict'
import { test } from 'node:test'
import { change, duration, percent, periodRange, preceding, trend, trendWindow } from './periods.ts'

test('date presets and comparison use adjacent inclusive calendar ranges', () => {
  const month = periodRange('lastMonth', '2024-03-25')!
  assert.deepEqual(month, ['2024-02-01', '2024-02-29'])
  assert.equal(duration(month), 29)
  assert.deepEqual(preceding(month), ['2024-01-03', '2024-01-31'])
  assert.deepEqual(periodRange('lastMonth', '2025-01-01'), ['2024-12-01', '2024-12-31'])
  assert.deepEqual(periodRange('thirty', '2026-01-01'), ['2025-12-03', '2026-01-01'])
  assert.deepEqual(periodRange('week', '2026-01-01'), ['2025-12-26', '2026-01-01'])
  assert.deepEqual(preceding(['2026-01-01', '2026-01-01']), ['2025-12-31', '2025-12-31'])
  assert.equal(periodRange('all', '2026-01-01'), null)
})

test('trends clip partial ISO weeks, fill empty days and respect month boundaries', () => {
  const days = [{ date: '2026-01-31', count: 2 }, { date: '2026-02-02', count: 4 }]
  const range: [string, string] = ['2026-01-31', '2026-02-03']
  assert.deepEqual(trend(days, range, 'day').map(p => p.count), [2, 0, 4, 0])
  assert.deepEqual(trend(days, range, 'week'), [
    { from: '2026-01-31', to: '2026-02-01', count: 2 },
    { from: '2026-02-02', to: '2026-02-03', count: 4 },
  ])
  assert.deepEqual(trend(days, range, 'month').map(p => p.count), [2, 4])
  assert.deepEqual(trend(days, ['2026-01-01', '2026-01-31'], 'month').map(p => p.count), [2])
})

test('no undefined percentages on empty periods', () => {
  assert.equal(percent(0, 0), '—')
  assert.equal(change(10, 0), '+10 adet')
  assert.equal(change(75, 100), '−%25')
  assert.equal(percent(30, 200), '%15')
})

test('trend pages cover the range without gaps across weeks, months and years', () => {
  const daily = trendWindow(['2026-01-01', '2026-02-01'], 'day', 31)
  assert.equal(daily.pages, 2)
  assert.deepEqual(daily.bounds(1), ['2026-01-01', '2026-01-01'])
  assert.deepEqual(daily.bounds(2), ['2026-01-02', '2026-02-01'])
  const weeks = trendWindow(['2026-01-31', '2026-02-12'], 'week', 2)
  assert.deepEqual(weeks.bounds(1), ['2026-01-31', '2026-02-01'])
  assert.deepEqual(weeks.bounds(2), ['2026-02-02', '2026-02-12'])
  const months = trendWindow(['2024-02-13', '2026-02-10'], 'month', 12)
  assert.equal(months.pages, 3)
  assert.deepEqual(months.bounds(2), ['2024-03-01', '2025-02-28'])
})
