import { describe, expect, it } from 'vitest'
import { makeNote } from '../state/store'
import {
  askingTagRename,
  isTagOrBelow,
  planTagRename,
  renameTagIn,
  saidTagRename,
  saidTagUndo,
  tagProblem,
  tagRenamer,
  tagUndoer,
  undoTagIn,
  usesTag,
} from './tagRename'

const now = (text: string, from = 'work', to = 'job'): string | null => renameTagIn(text, 'Note.md', from, to)

describe('a name for a tag', () => {
  it.each(['job', '#job', ' job ', 'Job/plan', 'größe', '値段', 'a_b-c', '2026w'])('can be %j', (name) => {
    expect(tagProblem('work', name)).toBeNull()
  })

  it.each(['', '#', '##job', 'my job', 'job.', 'a.b', '2026', 'job/', 'job-', '/job', 'a\n#b', '#a #b', '[[a]]', '`a`', '%%'])(
    'cannot be %j',
    (name) => {
      // A slash at the start is one the parser takes.
      const said = tagProblem('work', name)
      if (name === '/job') expect(said).toBeNull()
      else expect(said).toBe('This cannot be a tag. Use letters, digits, - _ and /.')
    },
  )

  it('can differ in case only, and not in nothing', () => {
    expect(tagProblem('Work', '#work')).toBeNull()
    expect(tagProblem('#work', 'work')).toBe('This is its name already.')
  })
})

describe('a tag in one note', () => {
  it('is renamed in the text, and those below it', () => {
    expect(now('#work and #work/plan, (#Work) #WORK/a/b\n- [ ] do #work')).toBe('#job and #job/plan, (#job) #job/a/b\n- [ ] do #job')
  })

  it('is another one when it only begins the same', () => {
    expect(now('#workshop #work-place #work_a #a/work #homework')).toBe('#workshop #work-place #work_a #a/work #homework')
    expect(now('#work #workshop #work')).toBe('#job #workshop #job')
  })

  it('stays where it is no tag', () => {
    const text = '`#work` %%#work%% [[Note#work]] [a](#work) https://x.org/#work \\\n```\n#work\n```\n<!-- #work -->\n'
    expect(now(`${text}#work`)).toBe(`${text}#job`)
    expect(now(text)).toBe(text)
  })

  it('keeps every other character', () => {
    expect(now('---\r\ntags: [work, home] # mine\r\n---\r\n\r\n#work\r\n  #home\r\n')).toBe(
      '---\r\ntags: [job, home] # mine\r\n---\r\n\r\n#job\r\n  #home\r\n',
    )
    expect(now('😀 #work 😀 #work/😀')).toBe('😀 #job 😀 #job/😀')
  })

  it.each([
    ['tags: work', 'tags: job'],
    ['tags: work, home', 'tags: job, home'],
    ['tags: work home job', 'tags: job, home'],
    ['tags: "work, home"', 'tags:\n  - job\n  - home'],
    ['tags: [work, home]', 'tags: [job, home]'],
    ['tags:\n  - home\n  - Work/plan # why', 'tags:\n  - home\n  - job/plan # why'],
    ['tag: work', 'tag: job'],
    ['tag: work, home', 'tag: job, home'],
    ['tag: "#work home"', 'tag: "#job home"'],
    ['tag: [work, home]', 'tag: [job, home]'],
    ['title: work\nstatus: "#work"', 'title: work\nstatus: "#work"'],
    ['tags: [workshop]', 'tags: [workshop]'],
    ['tags: [work, home, job]', 'tags: [job, home]'],
    ['tag: work, home, job', 'tag: job, home'],
  ])('is renamed in the properties: %j', (yaml, wanted) => {
    expect(now(`---\n${yaml}\n---\nText\n`)).toBe(`---\n${wanted}\n---\nText\n`)
  })

  it('leaves properties that cannot be changed safely, and with them the note', () => {
    for (const yaml of ['tags: [work]\ntags: [home, work]', 'tags:\n  - work\n  - a: b', 'tags: [work, {a: work}]']) {
      expect({ yaml, now: now(`---\n${yaml}\n---\n#work\n`) }).toEqual({ yaml, now: null })
    }
  })

  it('leaves a note where the new name would not be found', () => {
    // `#1` is a number: nobody can choose it, but it can be asked for.
    expect(now('a #work b', 'work', '1')).toBeNull()
    expect(now('a #work b', 'work', 'a.b')).toBeNull()
  })

  it('can go into itself and out again', () => {
    expect(now('#work #work/a', 'work', 'work/old')).toBe('#work/old #work/old/a')
    expect(now('#work/old #work/old/a #work', 'work/old', 'work')).toBe('#work #work/a #work')
  })

  it('is told apart', () => {
    expect(['work', 'WORK', 'work/a', 'workshop', 'wor', ''].map((tag) => isTagOrBelow(tag, 'work'))).toEqual([
      true, true, true, false, false, false,
    ])
    expect(usesTag('A card with #Work/x', '#work')).toBe(true)
    expect(usesTag('A card with #workshop', 'work')).toBe(false)
  })
})

describe('Undo', () => {
  const back = (before: string, change: (after: string) => string, from = 'work', to = 'job'): string | null => {
    const after = now(before, from, to)!
    return undoTagIn(change(after), before, after, from, to)
  }

  it('puts the exact text back where nothing happened since', () => {
    const before = '---\ntags: [work, job]\n---\n#Work #job #work/x\n'
    expect(back(before, (text) => text)).toBe(before)
  })

  it('takes back only the names where the note was changed since', () => {
    expect(back('One #work two #Work/a', (text) => `New. ${text} #home`)).toBe('New. One #work two #Work/a #home')
    expect(back('---\ntags: [Work]\n---\n#work\n', (text) => `${text}More\n`)).toBe('---\ntags: [Work]\n---\n#work\nMore\n')
    // One of them was deleted since.
    expect(back('One #work two #work', (text) => text.replace('One #job', 'One'))).toBe('One two #work')
  })

  it('leaves a note where the new name was there, or was written since', () => {
    expect(back('#work #job', (text) => `${text}!`)).toBeNull()
    expect(back('#work #job/x', (text) => `${text}!`)).toBeNull()
    expect(back('#work', (text) => `${text} #job`)).toBeNull()
    expect(back('#work', () => 'nothing')).toBeNull()
  })

  it('works for a change of case', () => {
    expect(back('#work a #work/b', (text) => `${text}!`, 'work', 'Work')).toBe('#work a #work/b!')
    expect(back('#work a #Work', (text) => `${text}!`, 'work', 'Work')).toBeNull()
  })
})

describe('a rename that is tried again on what came meanwhile', () => {
  const notes = (text: string) => new Map([['a.md', makeNote('a.md', text, 0)]])
  /** What is made of `text`, and then of what `since` makes of that. */
  const twice = (text: string, from: string, to: string, since: (after: string) => string): (string | null)[] => {
    const rename = tagRenamer(notes(text), from, to)
    const after = rename('a.md', text)
    return [after, rename('a.md', since(after ?? text))]
  }

  it.each<[string, string, string, string]>([
    ['#work', 'work', 'work/old', '#work/old'],
    ['#work #work/plan', 'work', 'work/old', '#work/old #work/old/plan'],
    ['#work/old', 'work/old', 'work', '#work'],
    ['#work/old/old', 'work/old', 'work', '#work/old'],
    ['#work #work/old #work/old/old', 'work/old', 'work', '#work #work #work/old'],
    ['#work #work/old', 'work', 'work/old', '#work/old #work/old/old'],
    ['---\ntags: [work, home]\n---\n', 'work', 'work/old', '---\ntags: [work/old, home]\n---\n'],
    ['#work', 'work', 'job', '#job'],
    ['#work', 'work', 'Work', '#Work'],
  ])('%j: %s to %s happens once', (text, from, to, after) => {
    expect(twice(text, from, to, (now) => now)).toEqual([after, null])
    expect(twice(text, from, to, (now) => `${now} and more`)).toEqual([after, null])
  })

  it('goes with the text of another device that does not have it', () => {
    expect(twice('#work', 'work', 'work/old', () => '#work and more')).toEqual(['#work/old', '#work/old and more'])
    expect(twice('#work/old', 'work/old', 'work', () => 'x #work/old')).toEqual(['#work', 'x #work'])
    expect(twice('#work/old/old', 'work/old', 'work', () => 'x #work/old/old')).toEqual(['#work/old', 'x #work/old'])
  })

  it('takes along what was added to the text it is in already', () => {
    expect(twice('#work', 'work', 'work/old', (now) => `${now} #work/new`)[1]).toBe('#work/old #work/old/new')
    expect(twice('#work', 'work', 'job', (now) => `${now} #work`)[1]).toBe('#job #job')
  })

  it('knows a note that another device renamed the same way, since the notes were listed', () => {
    expect(tagRenamer(notes('#work'), 'work', 'work/old')('a.md', '#work/old')).toBeNull()
  })

  it('has nothing for a note without it, or one that cannot be changed safely', () => {
    const rename = tagRenamer(new Map(), 'work', 'job')
    expect(rename('a.md', '#home')).toBeNull()
    expect(rename('a.md', '---\ntags: [work, {a: b}]\n---\n')).toBeNull()
  })

  it('is taken back once', () => {
    const undone = (before: string, from: string, to: string, since = (now: string): string => now): (string | null)[] => {
      const after = now(before, from, to)!
      const undo = tagUndoer(new Map([['a.md', { before, after }]]), from, to)
      const back = undo('a.md', since(after))
      return [back, undo('a.md', back ?? after), undo('a.md', `${back ?? after} and more`)]
    }
    expect(undone('#work/old', 'work/old', 'work')).toEqual(['#work/old', null, null])
    expect(undone('#work', 'work', 'work/old')).toEqual(['#work', null, null])
    expect(undone('#work/old', 'work/old', 'work', (text) => `${text} more`)).toEqual(['#work/old more', null, null])
    expect(undone('#work', 'work', 'job', (text) => `${text} #job`)[0]).toBeNull()
  })
})

describe('the plan for all notes', () => {
  const notesFrom = (files: Record<string, string>) =>
    new Map(Object.entries(files).map(([path, text]) => [path, makeNote(path, text, 0)]))
  const notes = notesFrom({
    'a.md': '#work',
    'b.md': '#work/plan #Work/Plan #work/x',
    'read-only.md': 'x #work',
    'odd.md': '---\ntags: [work, {a: b}]\n---\n',
    'other.md': '#workshop `#work`',
    'new.md': '#job/a',
  })
  const mayChange = (path: string): boolean => path !== 'read-only.md'

  it('says which notes would change, and what goes along', () => {
    expect(planTagRename(notes, '#work', '#job', mayChange)).toEqual({
      from: 'work', to: 'job', rename: ['a.md', 'b.md'], denied: ['read-only.md'], unsafe: ['odd.md'],
      below: ['work/plan', 'work/x'], merges: true,
    })
    expect(planTagRename(notes, 'work', 'work/old', mayChange).merges).toBe(false)
    expect(planTagRename(notes, 'job', 'Job', mayChange)).toMatchObject({ rename: ['new.md'], below: ['job/a'], merges: false })
  })

  it('does not count a note that has the new spelling', () => {
    expect(planTagRename(notesFrom({ 'a.md': '#Work', 'b.md': '#work' }), 'work', 'Work', () => true).rename).toEqual(['b.md'])
  })

  it('asks in words', () => {
    const plan = planTagRename(notes, 'work', 'job', mayChange)
    const none = { changed: 0, left: [] }
    expect(askingTagRename({ ...plan, merges: false, denied: [], unsafe: [], below: [] }, none)).toEqual({
      title: 'Rename "#work" to "#job" in 2 notes?',
      message: '',
    })
    expect(
      askingTagRename(
        { ...plan, rename: Array(1_229).fill('x'), below: ['work/plan', 'work/x', 'work/y'], denied: ['a', 'b', 'c'], unsafe: ['d', 'e'] },
        { changed: 1, left: ['Tasks.base'] },
      ),
    ).toEqual({
      title: 'Rename "#work" to "#job" in 1,234 notes?',
      message:
        '#work/plan and 2 more below it go along. "#job" is there already. Both become one, and only Undo can part them. ' +
        'You can read 3 of them but not change them. 2 are written in a way SpaceLink cannot change safely. ' +
        '1 base uses the name and is changed as well. "Tasks.base" uses it in a way that is not changed.',
    })
    expect(askingTagRename({ ...plan, rename: [], unsafe: [], below: ['work/x'], merges: false }, { changed: 2, left: [] })).toEqual({
      title: 'Rename "#work" to "#job" in 1 note?',
      message: '#work/x goes along. You can read 1 of them but not change it. 2 bases use the name and are changed as well.',
    })
  })

  it('says what came of it', () => {
    expect(saidTagRename(34, 0, 0, false)).toBe('Renamed in 34 notes.')
    expect(saidTagRename(1, 2, 1, true)).toBe(
      'Renamed in 1 note. 2 were left as they are, 1 could not be saved. Your bookmarks and canvases are not changed.',
    )
    expect(saidTagUndo(31, 3)).toBe('31 are back. 3 were changed since and are left as they are.')
    expect(saidTagUndo(1, 1)).toBe('1 is back. 1 was changed since and is left as it is.')
    expect(saidTagUndo(34, 0)).toBe('34 are back.')
  })
})

describe('notes made to be slow', () => {
  it.each<[string, string]>([
    ['many tags', '#work '.repeat(50_000)],
    ['one long tag', `#work${'/a'.repeat(200_000)}`],
    ['many signs', '#'.repeat(300_000)],
    ['many in the properties', `---\ntags: [${'work/a, '.repeat(5_000)}work]\n---\n#work\n`],
    ['many different ones', `---\ntags: [${Array.from({ length: 2_000 }, (_, at) => `work/${at}`).join(', ')}]\n---\n#work\n`],
  ])('%s', (_, text) => {
    const start = performance.now()
    const after = now(text)
    if (after !== null) undoTagIn(`${after} `, text, after, 'work', 'job')
    expect(performance.now() - start).toBeLessThan(4_000)
  })
})
