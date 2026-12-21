import { describe, expect, test } from 'bun:test'

import { applyMove, planMoves } from './reorder'

const inOrder = (length: number) => Array.from({ length }, (_, index) => index)

function applyPlan(ranks: number[]) {
  const moves = planMoves(ranks)
  const result = moves.reduce((order, move) => applyMove(order, move), ranks)
  return { moves, result }
}

// The algorithm the app used before: walk the target order and pull each misplaced track up, one request per track.
function legacyMoveCount(ranks: number[]) {
  const positions = ranks.map((rank, position) => ({ rank, position })).sort((a, b) => a.rank - b.rank)
  let changed = 0
  positions.forEach((track, target) => {
    if (track.position === target) return
    for (const other of positions) {
      if (other.position >= target && other.position < track.position) other.position += 1
    }
    track.position = target
    changed++
  })
  return changed
}

function shuffled(length: number, random: () => number) {
  const values = inOrder(length)
  for (let i = values.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[values[i], values[j]] = [values[j], values[i]]
  }
  return values
}

function seededRandom(seed: number) {
  let state = seed
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296
    return state / 4294967296
  }
}

describe('applyMove', () => {
  test('moves the first item to the last position like the Spotify docs example', () => {
    expect(applyMove(inOrder(10), { rangeStart: 0, insertBefore: 10, rangeLength: 1 })).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 0,
    ])
  })

  test('moves the last item to the start like the Spotify docs example', () => {
    expect(applyMove(inOrder(10), { rangeStart: 9, insertBefore: 0, rangeLength: 1 })).toEqual([
      9, 0, 1, 2, 3, 4, 5, 6, 7, 8,
    ])
  })

  test('moves a range of two items to the start like the Spotify docs example', () => {
    expect(applyMove(inOrder(11), { rangeStart: 9, insertBefore: 0, rangeLength: 2 })).toEqual([
      9, 10, 0, 1, 2, 3, 4, 5, 6, 7, 8,
    ])
  })
})

describe('planMoves', () => {
  test('plans nothing for a playlist that is already in order', () => {
    expect(planMoves(inOrder(50))).toEqual([])
  })

  test('plans nothing for an empty playlist', () => {
    expect(planMoves([])).toEqual([])
  })

  test('moves a track added at the end straight to the top in one request', () => {
    expect(planMoves([1, 2, 3, 4, 0])).toEqual([{ rangeStart: 4, insertBefore: 0, rangeLength: 1 }])
  })

  test('moves a top track that belongs at the bottom in one request', () => {
    const { moves, result } = applyPlan([4, 0, 1, 2, 3])

    expect(moves).toHaveLength(1)
    expect(result).toEqual(inOrder(5))
  })

  test('moves tracks that are already together as a single block', () => {
    const { moves, result } = applyPlan([2, 3, 4, 5, 6, 0, 1])

    expect(moves).toEqual([{ rangeStart: 5, insertBefore: 0, rangeLength: 2 }])
    expect(result).toEqual(inOrder(7))
  })

  test('sorts a fully reversed playlist', () => {
    const { moves, result } = applyPlan([4, 3, 2, 1, 0])

    expect(result).toEqual(inOrder(5))
    expect(moves).toHaveLength(4)
  })

  test('sorts any shuffled playlist and never needs more requests than the old algorithm', () => {
    const random = seededRandom(42)

    for (let round = 0; round < 500; round++) {
      const ranks = shuffled(1 + Math.floor(random() * 40), random)
      const { moves, result } = applyPlan(ranks)

      expect(result).toEqual(inOrder(ranks.length))
      expect(moves.length).toBeLessThanOrEqual(legacyMoveCount(ranks))
    }
  })

  test('never plans a request that leaves the playlist unchanged', () => {
    const random = seededRandom(7)

    for (let round = 0; round < 200; round++) {
      const ranks = shuffled(1 + Math.floor(random() * 30), random)
      let order = ranks
      for (const move of planMoves(ranks)) {
        const next = applyMove(order, move)
        expect(next).not.toEqual(order)
        order = next
      }
    }
  })
})
