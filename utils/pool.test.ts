import { expect, test } from 'bun:test'

import { mapLimit } from './pool'

test('returns results in input order even when later items finish first', async () => {
  const results = await mapLimit([30, 5, 15], 3, async (delay) => {
    await Bun.sleep(delay)
    return delay * 2
  })

  expect(results).toEqual([60, 10, 30])
})

test('never runs more tasks at once than the limit', async () => {
  let running = 0
  let peak = 0

  await mapLimit(Array.from({ length: 20 }), 4, async () => {
    running++
    peak = Math.max(peak, running)
    await Bun.sleep(2)
    running--
  })

  expect(peak).toBe(4)
})

test('rejects with the first failure', async () => {
  const failing = mapLimit([1, 2, 3], 2, (value) =>
    value === 2 ? Promise.reject(new Error('boom')) : Promise.resolve(value),
  )

  expect(failing).rejects.toThrow('boom')
})
