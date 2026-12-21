/** One reorder request, with the meaning Spotify gives to range_start, insert_before and range_length. */
export interface Move {
  rangeStart: number
  insertBefore: number
  rangeLength: number
}

export function applyMove<T>(items: readonly T[], { rangeStart, insertBefore, rangeLength }: Move): T[] {
  const next = [...items]
  const block = next.splice(rangeStart, rangeLength)
  next.splice(insertBefore > rangeStart ? insertBefore - rangeLength : insertBefore, 0, ...block)
  return next
}

/**
 * Plans the reorder requests that sort a playlist.
 *
 * `ranks[position]` is the position the item should end up in. Items that are already next to each other in the
 * right order travel as one block, and the largest set of blocks that is already in order stays where it is, so
 * only the remaining blocks cost a request.
 */
export function planMoves(ranks: readonly number[]): Move[] {
  const blocks: Array<{ first: number; length: number }> = []
  for (const rank of ranks) {
    const last = blocks.at(-1)
    if (last && rank === last.first + last.length) {
      last.length++
    } else {
      blocks.push({ first: rank, length: 1 })
    }
  }

  const kept = blocksToKeep(blocks)
  const moving = blocks.filter((_, index) => !kept.has(index)).sort((a, b) => a.first - b.first)

  const moves: Move[] = []
  let order = [...ranks]

  // Lowest ranks first: by the time a block moves, the item it has to follow is already in its final place.
  for (const block of moving) {
    const rangeStart = order.indexOf(block.first)
    const insertBefore = block.first === 0 ? 0 : order.indexOf(block.first - 1) + 1
    if (insertBefore === rangeStart) continue

    const move = { rangeStart, insertBefore, rangeLength: block.length }
    moves.push(move)
    order = applyMove(order, move)
  }

  return moves
}

/**
 * Picks the blocks that stay put: the largest set of blocks already in increasing order and, among equally large
 * sets, the one holding the most items, so a lone track moves instead of the rest of the playlist around it.
 */
function blocksToKeep(blocks: ReadonlyArray<{ first: number; length: number }>): Set<number> {
  const count: number[] = []
  const items: number[] = []
  const previous: number[] = []
  let best = -1

  blocks.forEach((block, index) => {
    count[index] = 1
    items[index] = block.length
    previous[index] = -1

    for (let earlier = 0; earlier < index; earlier++) {
      if (blocks[earlier].first > block.first) continue
      const candidateCount = count[earlier] + 1
      const candidateItems = items[earlier] + block.length
      if (candidateCount > count[index] || (candidateCount === count[index] && candidateItems > items[index])) {
        count[index] = candidateCount
        items[index] = candidateItems
        previous[index] = earlier
      }
    }

    if (best < 0 || count[index] > count[best] || (count[index] === count[best] && items[index] > items[best])) {
      best = index
    }
  })

  const kept = new Set<number>()
  for (let index = best; index >= 0; index = previous[index]) {
    kept.add(index)
  }
  return kept
}
