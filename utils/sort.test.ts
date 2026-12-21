import { describe, expect, test } from 'bun:test'

import { likedTracksToResave, targetRanks } from './sort'

const info = (id: string, date: string, albumName = 'Album', name = id) => ({ id, date, albumName, name })

describe('targetRanks', () => {
  test('puts the newest release first', () => {
    expect(targetRanks([info('old', '2019-05-01'), info('new', '2024-01-01'), info('mid', '2021-03-10')])).toEqual([
      2, 0, 1,
    ])
  })

  test('orders tracks released the same day by album name, then by track name', () => {
    const tracks = [
      info('b-two', '2022-01-01', 'B', 'Two'),
      info('a-zed', '2022-01-01', 'A', 'Zed'),
      info('b-one', '2022-01-01', 'B', 'One'),
    ]

    expect(targetRanks(tracks)).toEqual([2, 0, 1])
  })

  test('keeps entries without a track at the end, in the order they were in', () => {
    expect(targetRanks([null, info('old', '2019'), null, info('new', '2024')])).toEqual([2, 1, 3, 0])
  })

  test('leaves identical tracks in their current order', () => {
    expect(targetRanks([info('a', '2020'), info('a', '2020')])).toEqual([0, 1])
  })
})

describe('likedTracksToResave', () => {
  const ids = (tracks: Array<{ id: string }>) => tracks.map((item) => item.id)

  test('needs nothing when the library is already newest release first', () => {
    expect(likedTracksToResave([info('c', '2023'), info('b', '2022'), info('a', '2021')])).toEqual([])
  })

  test('needs nothing when the newly liked track is also the newest release', () => {
    expect(likedTracksToResave([info('new', '2025'), info('c', '2023'), info('b', '2022')])).toEqual([])
  })

  test('re-saves only the tracks that must end up above a newly liked older release', () => {
    // Library order is most recently saved first; "old" was just liked but belongs third.
    const library = [info('old', '2021'), info('d', '2024'), info('c', '2023'), info('b', '2020'), info('a', '2019')]

    expect(ids(likedTracksToResave(library))).toEqual(['c', 'd'])
  })

  test('saves the oldest release first so the newest ends up on top', () => {
    const library = [info('a', '2019'), info('b', '2020'), info('c', '2023')]

    expect(ids(likedTracksToResave(library))).toEqual(['b', 'c'])
  })
})
