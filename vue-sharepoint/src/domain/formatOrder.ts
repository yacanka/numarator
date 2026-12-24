// Keep old integer positions and subdivide each gap into exact binary fractions.
// Arithmetic uses safe integer ticks, including after JSON storage and recovery.
const unit = 2 ** 20

export function validDisplayOrder(value: unknown) {
  return typeof value === 'number' && value > 0 &&
    (Number.isSafeInteger(value) || Number.isSafeInteger(value * unit))
}

// To retain positions i and j there must be at least j-i ticks between them.
// Subtracting the index turns that constraint into a longest nondecreasing
// subsequence. This also rebalances only as many neighbors as needed when a
// previously subdivided gap runs out of space.
function preservedIndices(ticks: number[]) {
  const offsets = ticks.map((tick, index) => tick - index)
  const tails: number[] = []
  const previous: number[] = []
  for (const [index, offset] of offsets.entries()) {
    // Leave room for a leading and trailing run of cards.
    if (!Number.isSafeInteger(ticks[index]) || offset < 1 || offset > Number.MAX_SAFE_INTEGER - ticks.length) continue
    let low = 0
    let high = tails.length
    while (low < high) {
      const middle = Math.floor((low + high) / 2)
      if (offsets[tails[middle]] <= offset) low = middle + 1
      else high = middle
    }
    previous[index] = low ? tails[low - 1] : -1
    tails[low] = index
  }
  const result: number[] = []
  for (let i = tails.at(-1) ?? -1; i >= 0; i = previous[i]) result.push(i)
  return result.reverse()
}

/** Input positions follow the requested card order. Legacy unranked cards use zero. */
export function displayOrders(current: number[]): number[] {
  const ticks = current.map(value => value * unit)
  let left = -1
  for (const right of [...preservedIndices(ticks), ticks.length]) {
    const lower = left < 0 ? 0 : ticks[left]
    const distance = right - left
    const available = right < ticks.length ? ticks[right] - lower
      : Math.min(unit * distance, Number.MAX_SAFE_INTEGER - lower)
    const step = Math.floor(available / distance)
    for (let i = left + 1; i < right; i++) ticks[i] = lower + step * (i - left)
    left = right
  }
  return ticks.map(value => value / unit)
}
