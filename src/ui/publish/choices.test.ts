/** What was chosen for a folder comes back, also when the storage holds rubbish. */
import { describe, expect, it } from 'vitest'

import { keptFor, likelyFirst, withChosen } from './choices'
import type { Chosen } from './choices'

const USUAL: Chosen = { folder: 'Garden', name: 'Garden', first: null, list: true, outside: false, words: 'keep', lang: 'en' }

describe('the choices for a website', () => {
  it('come back for the same folder, and for no other', () => {
    const chosen: Chosen = { ...USUAL, name: 'My garden', first: 'Garden/Start.md', list: false, outside: true, words: 'hide', lang: 'id' }
    const entries = withChosen(withChosen([], { ...USUAL, folder: 'Work' }), chosen)
    expect(keptFor(entries, USUAL)).toEqual(chosen)
    expect(keptFor(entries, { ...USUAL, folder: 'Other' })).toEqual({ ...USUAL, folder: 'Other' })
    // One entry for each folder, the newest last.
    expect(withChosen(entries, { ...USUAL, folder: 'Work', name: 'Again' })).toHaveLength(2)
  })

  it('are the usual ones where the storage holds something else', () => {
    const rubbish = ['', 'x', 'null', '[1]', '7', '{"folder":"Garden","name":"  ","first":7,"list":"no","outside":1,"words":"loud","lang":[]}']
    expect(keptFor(rubbish, USUAL)).toEqual(USUAL)
    expect(withChosen(rubbish, USUAL)).toHaveLength(6)
  })

  it('are kept for fifty folders', () => {
    let entries: string[] = []
    for (let at = 0; at < 60; at += 1) entries = withChosen(entries, { ...USUAL, folder: `F${at}`, name: `Site ${at}` })
    expect(entries).toHaveLength(50)
    expect(keptFor(entries, { ...USUAL, folder: 'F9' }).name).toBe('Garden')
    expect(keptFor(entries, { ...USUAL, folder: 'F59' }).name).toBe('Site 59')
  })

  it('begin with the page most people mean', () => {
    expect(likelyFirst(['Garden/Beds.md', 'Garden/Sub/Index.md', 'Garden/Start.md', 'Garden/README.md'], 'Garden')).toBe('Garden/Start.md')
    expect(likelyFirst(['Garden/Garden.md', 'Garden/A.md'], 'Garden')).toBe('Garden/Garden.md')
    expect(likelyFirst(['Home.md', 'A/Index.md'], '')).toBe('Home.md')
    expect(likelyFirst(['Garden/Beds.md'], 'Garden')).toBeNull()
  })
})
