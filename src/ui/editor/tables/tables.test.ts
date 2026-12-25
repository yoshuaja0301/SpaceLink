// @vitest-environment jsdom
import { history, redo, undo } from '@codemirror/commands'
import { EditorState, Transaction } from '@codemirror/state'
import { EditorView, keymap, runScopeHandlers } from '@codemirror/view'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { renderMarkdown } from '../../../core/markdown/render'
import { placeOf } from '../../../core/markdown/table'
import { useAppStore } from '../../../state/store'
import { drawnBlocks } from '../blocks/frame'
import { insertTable, setHeading } from '../markdownCommands'
import { textChanges } from '../textChanges'
import { runTableAction, tableAt } from './actions'
import { tableBlocks, tableKeys, tableSupport } from './index'
import type { TableActionId } from './labels'
import { tableInUse } from './TableView'

const TABLE = '| Task | Who |\n| --- | :-: |\n| Paint | Ada |\n| Sand | Bo |'
const NOTE = `Before\n\n${TABLE}\n\nAfter`

let views: EditorView[] = []
const settled = async (): Promise<void> => void (await new Promise((done) => setTimeout(done)))
const reread = async (): Promise<void> => void (await new Promise((done) => setTimeout(done, 200)))

async function open(doc = NOTE, readOnly = false): Promise<EditorView> {
  const render = (text: string): string => renderMarkdown(text, { currentPath: 'Note.md', resolveLink: () => null })
  const view = new EditorView({
    state: EditorState.create({
      doc,
      extensions: [
        history(),
        keymap.of([...tableKeys]),
        EditorState.readOnly.of(readOnly),
        drawnBlocks({ kinds: tableBlocks, path: () => 'Note.md', render, draws: () => true }),
        tableSupport,
      ],
    }),
    parent: document.body,
  })
  views.push(view)
  await settled()
  return view
}

const text = (view: EditorView): string => view.state.doc.toString()
const cells = (view: EditorView): string[][] => [...view.dom.querySelectorAll('tr')].map((row) => [...row.children].map((cell) => (cell.querySelector('.cm-content')?.textContent ?? cell.textContent!).trim()))
const field = (view: EditorView): EditorView => EditorView.findFromDOM(view.dom.querySelector<HTMLElement>('td .cm-editor, th .cm-editor')!)!
const at = (view: EditorView) => tableInUse(view)?.at ?? null
const press = (view: EditorView, key: string, more: KeyboardEventInit = {}): boolean => runScopeHandlers(field(view), new KeyboardEvent('keydown', { key, ...more }), 'editor')
const type = (view: EditorView, letters: string): void => {
  for (const letter of letters) {
    const inner = field(view)
    inner.dispatch(inner.state.replaceSelection(letter), { userEvent: 'input.type' })
  }
}
async function go(view: EditorView, words: string): Promise<void> {
  view.focus()
  view.dispatch({ selection: { anchor: text(view).indexOf(words) } })
  await settled()
}
/** As `Editor.tsx` takes in what another device wrote. */
const fromOutside = (view: EditorView, change: (now: string) => string): void =>
  view.dispatch({ changes: textChanges(text(view), change(text(view))), annotations: Transaction.addToHistory.of(false) })

beforeAll(() => {
  const none = (): DOMRect[] => []
  Range.prototype.getClientRects = none as unknown as typeof Range.prototype.getClientRects
})
afterEach(() => {
  views.forEach((view) => view.destroy())
  views = []
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('a table in the editor', () => {
  it('is drawn as a table, with a name that says how large it is', async () => {
    const view = await open()
    expect(cells(view)).toEqual([['Task', 'Who'], ['Paint', 'Ada'], ['Sand', 'Bo']])
    expect(view.dom.querySelector('.cm-drawn')!.getAttribute('aria-label')).toBe('Table, 2 columns, 3 rows')
    expect(at(view)).toBeNull()
  })

  it('has a field where the cursor of the note is, named after its row and column', async () => {
    const view = await open()
    await go(view, 'Ada')
    expect(at(view)).toEqual({ row: 1, column: 1 })
    expect(field(view).hasFocus || document.activeElement === field(view).contentDOM).toBe(true)
    expect(field(view).contentDOM.getAttribute('aria-label')).toBe('Row 2, Who')
  })

  it('writes the letters of one cell and no others, and undo is that of the note', async () => {
    const view = await open()
    await go(view, 'Ada')
    press(view, 'End')
    field(view).dispatch({ selection: { anchor: 3 } })
    type(view, '|b')
    expect(text(view)).toBe(NOTE.replace('Ada', 'Ada\\|b'))
    expect(field(view).state.doc.toString()).toBe('Ada|b')
    press(view, 'z', { ctrlKey: true })
    await settled()
    expect(text(view)).toBe(NOTE)
    expect(field(view).state.doc.toString()).toBe('Ada')
  })

  it.each([
    ['in a cell behind it', NOTE.replace('| Bo |', '| Bo %%c%% |')],
    ['below the table', NOTE.replace('After', 'After %%c%%')],
    ['above it, without its pair', NOTE.replace('Before', '100 %% sure')],
  ])('a comment is typed while there is a %%%% %s: the table stays a table all the while', async (where, note) => {
    const view = await open(note)
    await go(view, 'Ada')
    const inner = field(view)
    inner.dispatch({ selection: { anchor: 3 } })
    for (const part of [' %%no', 't | all', '%% end']) {
      type(view, part)
      await reread()
      if (part.endsWith('end') && where.startsWith('above')) return
      expect(field(view)).toBe(inner)
    }
    expect(text(view)).toBe(note.replace('Ada', 'Ada %%not \\| all%% end'))
  })

  it('keeps a blank at the end while somebody writes on', async () => {
    const view = await open()
    await go(view, 'Bo')
    field(view).dispatch({ selection: { anchor: 2 } })
    type(view, ' ')
    expect(text(view)).toBe(NOTE)
    fromOutside(view, (now) => now.replace('Before', 'Before it'))
    await settled()
    type(view, 'x')
    expect(text(view)).toBe(NOTE.replace('Bo', 'Bo x').replace('Before', 'Before it'))
  })

  it('goes from cell to cell with the keys, and makes a row after the last', async () => {
    const view = await open()
    await go(view, 'Task')
    for (const wanted of [{ row: 0, column: 1 }, { row: 1, column: 0 }]) {
      press(view, 'Tab')
      expect(at(view)).toEqual(wanted)
    }
    press(view, 'Enter')
    expect(at(view)).toEqual({ row: 2, column: 0 })
    press(view, 'Tab', { shiftKey: true })
    expect(at(view)).toEqual({ row: 1, column: 1 })
    await go(view, 'Bo')
    press(view, 'Tab')
    type(view, 'new')
    await settled()
    expect(text(view)).toBe(NOTE.replace('| Bo |', '| Bo |\n| new |  |'))
    expect(at(view)).toEqual({ row: 3, column: 0 })
  })

  it('Ctrl+A takes the cell, and the note only when it comes twice in a row', async () => {
    const view = await open()
    const all = (): boolean => press(view, 'a', { ctrlKey: true })
    const taken = (): string => view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)
    await go(view, 'Bo')
    // Marked already, as a hit of the search or Tab leaves it.
    const from = NOTE.indexOf('Bo')
    view.dispatch({ selection: { anchor: from, head: from + 2 } })
    await settled()
    all()
    expect(taken()).toBe('Bo')
    all()
    expect(taken()).toBe(NOTE)
  })

  it('is left at its edges: Escape, Enter in the last row, the arrows', async () => {
    const view = await open()
    await go(view, 'Bo')
    press(view, 'Enter')
    await settled()
    expect(at(view)).toBeNull()
    expect(document.activeElement).toBe(view.contentDOM)
    expect(view.state.selection.main.head).toBe(NOTE.indexOf('\n\nAfter') + 1)
    await go(view, 'Task')
    press(view, 'ArrowLeft')
    await settled()
    expect(view.state.selection.main.head).toBe(NOTE.indexOf('| Task') - 1)
    expect(text(view)).toBe(NOTE)
  })

  it('makes a line to go to where there is none', async () => {
    const view = await open(TABLE)
    await go(view, 'Bo')
    press(view, 'Escape')
    await settled()
    expect(text(view)).toBe(`${TABLE}\n`)
    await go(view, 'Task')
    press(view, 'ArrowUp')
    await settled()
    expect(text(view)).toBe(`\n${TABLE}\n`)
    expect(view.state.selection.main.head).toBe(0)
  })

  it('moves rows with Alt and the arrows, and the field goes along', async () => {
    const view = await open()
    await go(view, 'Paint')
    press(view, 'ArrowDown', { altKey: true })
    await settled()
    expect(cells(view).map(([first]) => first)).toEqual(['Task', 'Sand', 'Paint'])
    expect(at(view)).toEqual({ row: 2, column: 0 })
    press(view, 'ArrowRight', { altKey: true })
    await settled()
    expect(cells(view)[0]).toEqual(['Who', 'Task'])
    press(view, 'z', { ctrlKey: true })
    press(view, 'z', { ctrlKey: true })
    await settled()
    expect(text(view)).toBe(NOTE)
  })

  it.each<TableActionId>(['row-above', 'row-below', 'column-left', 'column-right', 'move-down', 'move-right', 'copy-row', 'copy-column', 'sort-up', 'sort-down', 'align-right', 'line-up', 'delete-row', 'delete-column', 'delete-table'])(
    '%s is one step for undo',
    async (id) => {
      const view = await open(NOTE.replace('| Sand', '| Cut | Cy |\n| Sand'))
      await go(view, 'Paint')
      type(view, 'x')
      const before = text(view)
      expect(runTableAction(view, id)).toBe(true)
      expect(text(view)).not.toBe(before)
      undo(view)
      expect(text(view)).toBe(before)
    },
  )

  it('a reader gets the drawing and nothing to press', async () => {
    const view = await open(NOTE, true)
    await go(view, 'Ada')
    expect(cells(view)[1]).toEqual(['Paint', 'Ada'])
    expect(view.dom.querySelectorAll('button, .cm-editor .cm-editor')).toHaveLength(0)
    expect(runTableAction(view, 'row-below')).toBe(false)
  })
})

describe('what comes from elsewhere while a cell is written in', () => {
  it('another cell: it shows there, and the field stays', async () => {
    const view = await open()
    await go(view, 'Ada')
    const inner = field(view)
    type(view, 'x')
    fromOutside(view, (now) => now.replace('Sand', 'Sand it'))
    type(view, 'y')
    expect(field(view)).toBe(inner)
    expect(text(view)).toBe(NOTE.replace('Ada', 'xyAda').replace('Sand', 'Sand it'))
    expect(cells(view)[2]).toEqual(['Sand it', 'Bo'])
  })

  it.each<[string, (now: string) => string, { row: number; column: number }]>([
    ['a row above', (now) => now.replace('| Paint', '| Buy | Cy |\n| Paint'), { row: 2, column: 1 }],
    ['a column before', (now) => now.replace(/^\|/gm, '| n |').replace('| n | ---', '| - | ---'), { row: 1, column: 2 }],
    ['its row further down', (now) => now.replace(/(\| Paint.*\n)(\| Oil.*\n)/, '$2| Wax | Di |\n$1'), { row: 3, column: 1 }],
    ['words before the table', (now) => `Title\n\n${now}`, { row: 1, column: 1 }],
  ])('%s: the field goes with its cell', async (_name, change, wanted) => {
    const view = await open(NOTE.replace('| Sand', '| Oil | Cy |\n| Sand'))
    await go(view, 'Ada')
    type(view, 'x')
    const expected = change(text(view)).replace('xAda', 'xyAda')
    fromOutside(view, change)
    await settled()
    expect(at(view)).toEqual(wanted)
    // jsdom loses its selection when a field moves on the page. The browser suite looks at that.
    field(view).dispatch({ selection: { anchor: 1 } })
    type(view, 'y')
    expect(text(view)).toBe(expected)
  })

  it('the same cell: both are there', async () => {
    const view = await open()
    await go(view, 'Ada')
    type(view, 'x')
    fromOutside(view, (now) => now.replace('Ada', 'Ada Lovelace'))
    type(view, 'y')
    expect(text(view)).toBe(NOTE.replace('Ada', 'xyAda Lovelace'))
    expect(field(view).state.doc.toString()).toBe('xyAda Lovelace')
  })

  it('its row is deleted: nothing is written into another one', async () => {
    const view = await open()
    await go(view, 'Paint')
    fromOutside(view, (now) => now.replace('| Paint | Ada |\n', ''))
    await settled()
    expect(text(view)).toBe(NOTE.replace('| Paint | Ada |\n', ''))
    expect(cells(view)).toEqual([['Task', 'Who'], ['Sand', 'Bo']])
    expect(at(view)).toBeNull()
    expect(document.activeElement).toBe(view.contentDOM)
  })

  it('it is no table any more: its text is there, and the cursor in it', async () => {
    const view = await open()
    await go(view, 'Ada')
    fromOutside(view, (now) => now.replace('| --- | :-: |\n', ''))
    await settled()
    expect(view.dom.querySelector('table')).toBeNull()
    expect(view.contentDOM.textContent).toContain('| Paint | Ada |')
    expect(document.activeElement).toBe(view.contentDOM)
  })
})

describe('typing goes on in the cell it began in', () => {
  const [HEAD, LINE, PAINT, SAND, OIL] = ['| Task | Who | Hours |', '| --- | --- | --- |', '| Paint | Ada | 10 |', '| Sand | Bo | 9 |', '| Oil | Cy | 3 |']
  const table = (...rows: string[]): string => [HEAD, LINE, ...rows].join('\n')
  const ALL = table(PAINT, SAND, OIL)
  const without = (words: RegExp) => (now: string): string => now.replace(words, '')
  /** Types at the end of the cell Ada, has the note changed, types on, and gives the note. */
  async function typeOn(before: string, after: string, change: (now: string) => string, cell = 'Ada'): Promise<string> {
    const view = await open(before + ALL + after)
    await go(view, cell)
    field(view).dispatch({ selection: { anchor: cell.length } })
    type(view, ' x')
    fromOutside(view, change)
    await settled()
    const inner = at(view) ? field(view) : view
    for (const letter of 'yz') inner.dispatch(inner.state.replaceSelection(letter), { userEvent: 'input.type' })
    await reread()
    return text(view)
  }

  it.each<[string, (now: string) => string]>([
    ['a column before it', (now) => now.replace(/^(\| [^|]*)/gm, '$1| q ').replace('| q | ---', '| --- | ---')],
    ['a column first of all', (now) => now.replace(/^\|/gm, '| q |').replace('| q | ---', '| --- | ---')],
    ['a column behind it', (now) => now.replace(/^(\| [^|]*\|[^|]*)/gm, '$1| q ').replace('---| q |', '---| --- |')],
    ['another column deleted', (now) => now.replace(/^\| [^|]*/gm, '')],
    ['its column moved to the front', (now) => now.replace(/^(\| [^|]*)(\|[^|]*)/gm, '$2$1')],
    ['its column with another name', (now) => now.replace('Who', 'Person')],
    ['its row moved to the end', (now) => now.replace(/(\| Paint.*\n)(\| Sand.*\n\| Oil[^\n]*)(\n?)/, (_all, one: string, two: string, end: string) => `${two}\n${one.trimEnd()}${end}`)],
    ['the rows turned round', (now) => now.replace(/(\| Paint.*)\n(\| Sand.*)\n(\| Oil.*)/, '$3\n$2\n$1')],
    ['a row above it', (now) => now.replace('| Paint', '| New | Di | 1 |\n| Paint')],
    ['a row above, and a column first of all', (now) => now.replace('| Paint', '| New | Di | 1 |\n| Paint').replace(/^\|/gm, '| q |').replace('| q | ---', '| --- | ---')],
    ['a title above the table', (now) => now.replace('| Task', '# Title\n\n| Task')],
    ['another cell of its row', (now) => now.replace('| Paint', '| Paint it')],
  ])('%s', async (_what, change) => {
    for (const [before, after] of [['', ''], ['Pre\n\n', '\n\nPost'], ['', '\n'], ['Pre\n', '\n# Post']]) {
      const wanted = change(`${before}${ALL}${after}`.replace('Ada', 'Ada x')).replace('Ada x', 'Ada xyz')
      expect(await typeOn(before!, after!, change)).toBe(wanted)
    }
  })

  it.each<[string, (now: string) => string]>([
    ['its column is deleted', without(/(?<=^\| [^|]*)\|[^|]*/gm)],
    ['its row is deleted', without(/\| Paint.*\n/)],
    ['its row is deleted and another put there', (now) => now.replace(/\| Paint.*/, '| Wax | Di | 7 |')],
  ])('%s: the words go below the table, and no other cell gets them', async (_what, change) => {
    for (const [before, after] of [['', ''], ['Pre\n\n', '\n\nPost'], ['Pre\n', '\n# Post']]) {
      const now = await typeOn(before!, after!, change)
      const wanted = change(`${before}${ALL}${after}`.replace('Ada', 'Ada x'))
      expect(now).toContain(change(ALL.replace('Ada', 'Ada x')))
      const end = wanted.length - after!.length
      expect(now).toBe(`${wanted.slice(0, end)}\n\nyz${after!.replace('\n\n', '\n')}`)
    }
  })

  const DAY = '| Day | Done |\n| --- | --- |\n| Mon | no |'
  it.each([
    ['with other words', '| Tue | yes |'],
    ['with the same words in that cell', '| Tue | no |'],
    ['with as many rows, one of them new', '| Tue | no x |'],
  ])('another table with the same heads right above it, %s', async (_what, row) => {
    const view = await open(`# Log\n\n${DAY}\n\nEnd`)
    await go(view, 'no')
    const inner = field(view)
    inner.dispatch({ selection: { anchor: 2 } })
    type(view, ' x')
    const above = DAY.replace('| Mon | no |', row)
    fromOutside(view, (now) => now.replace('| Day', `${above}\n\n| Day`))
    await settled()
    expect(field(view)).toBe(inner)
    type(view, 'yz')
    await reread()
    expect(text(view)).toBe(`# Log\n\n${above}\n\n${DAY.replace('no', 'no xyz')}\n\nEnd`)
  })

  it('another table with the same heads above it, while a row is added to it too', async () => {
    const view = await open(`# Log\n\n${DAY}\n\nEnd`)
    await go(view, 'no')
    const above = DAY.replace('Mon', 'Tue')
    fromOutside(view, (now) => now.replace('| Day', `${above}\n\n| Day`).replace('| Mon | no |', '| Mon | no |\n| Wed | no |'))
    await settled()
    type(view, 'x')
    expect(text(view)).toBe(`# Log\n\n${above}\n\n${DAY.replace('no', 'xno')}\n| Wed | no |\n\nEnd`)
  })

  it('its row is deleted and the next one gets a new name: the words go below the table', async () => {
    const people = '| Who | State | Prio |\n| --- | --- | --- |\n| Ada | todo | high |\n| Bo | todo | high |\n| Cy | done | low |'
    const view = await open(people)
    await go(view, 'Ada')
    type(view, 'x')
    fromOutside(view, (now) => now.replace(/\| xAda.*\n/, '').replace('| Bo |', '| Bob |'))
    const now = text(view)
    await settled()
    expect(at(view)).toBeNull()
    view.dispatch(view.state.replaceSelection('y'), { userEvent: 'input.type' })
    expect(text(view)).toBe(`${now}\n\ny`)
  })

  const PLAN = '| Task | When | State | Note |\n| --- | --- | --- | --- |\n| Paint | 3 May | todo |  |\n| Sand | 9 May |  |  |\n|  |  |  |  |'
  it.each<[string, number, (now: string) => string, string]>([
    ['the date in its row', 2, (now) => now.replace('9 May', '8 May'), '| Sand | 8 May |  | hi |'],
    ['another cell of its empty row', 3, (now) => now.replace('|  |  |  |  |', '| Oil |  |  |  |'), '| Oil |  |  | hi |'],
    ['its state and its place', 1, (now) => now.replace(/(\| Paint.*)todo(.*)\n([^]*)$/, '$3\n$1done$2'), '| Paint | 3 May | done | hi |'],
  ])('an empty cell stays in use while others change %s', async (_what, row, change, wanted) => {
    const view = await open(PLAN)
    view.focus()
    view.dispatch({ selection: { anchor: placeOf(tableAt(view.state, 0)!.table, row, 3) } })
    await settled()
    fromOutside(view, change)
    await settled()
    type(view, 'hi')
    expect(text(view)).toBe(change(PLAN).replace(wanted.replace(' hi ', '  '), wanted))
  })

  it('its row is changed and sorted up while a new one has the same cell: the words go with the row', async () => {
    const head = '| Task | When | State | Note |\n| --- | --- | --- | --- |\n'
    const paint = '| Paint | 9 May |  | ask Bo |'
    const view = await open(`${head}${paint}\n| Buy the milk | 8 May | todo | urgent |`)
    await go(view, 'todo')
    fromOutside(view, () => `${head}| Buy the milk | 8 May | todo |  |\n${paint}\n| Sand | 8 May | todo | ask Bo |`)
    await settled()
    type(view, 'x')
    expect(text(view)).toBe(`${head}| Buy the milk | 8 May | xtodo |  |\n${paint}\n| Sand | 8 May | todo | ask Bo |`)
  })

  it('a title above keeps the field, and a blank in it that the note does not have yet', async () => {
    const view = await open(ALL)
    await go(view, 'Ada')
    const inner = field(view)
    inner.dispatch({ selection: { anchor: 3 } })
    type(view, ' ')
    fromOutside(view, (now) => `# Title\n\n${now}`)
    expect(field(view)).toBe(inner)
    type(view, 'x')
    expect(text(view)).toBe(`# Title\n\n${ALL.replace('Ada', 'Ada x')}`)
  })

  it('whatever others do to rows and columns', async () => {
    let seed = 7
    const random = (below: number): number => (seed = (seed * 48271) % 2147483647) % below
    for (let round = 0; round < 150; round += 1) {
      let rows = Array.from({ length: 4 }, (_r, r) => Array.from({ length: 3 }, (_c, c) => (r === 0 ? `Name ${c}` : random(4) === 0 ? 'same' : `${'abc'[c]}${r}`)))
      const write = (): string => {
        const [head, ...body] = rows.map((row) => `| ${row.join(' | ')} |`)
        return [head, `|${' --- |'.repeat(rows[0]!.length)}`, ...body].join('\n')
      }
      const [before, after] = [['', 'Pre\n\n', 'Pre\n'][random(3)]!, ['', '\n\nPost'][random(2)]!]
      const view = await open(before + write() + after)
      const [row, column] = [random(4), random(3)]
      const place = tableAt(view.state, before.length)!
      view.focus()
      view.dispatch({ selection: { anchor: before.length + placeOf(place.table, row, column) } })
      await settled()
      type(view, 'me')
      rows[row]![column] = `me${rows[row]![column]}`
      const mine = rows[row]![column]!
      const done: string[] = []
      for (let i = 0; i <= random(2); i += 1) {
        const [kind, one, other] = [random(6), 1 + random(rows.length - 1), random(rows[0]!.length)]
        done.push(`${kind} ${one} ${other}`)
        if (kind === 0) rows.splice(one, 0, rows[0]!.map((_n, c) => `n${i}${c}`))
        else if (kind === 1 && rows.length > 2) rows.splice(one, 1)
        else if (kind === 2) rows.push(...rows.splice(one, 1))
        else if (kind === 3) rows = rows.map((cells, r) => cells.toSpliced(other, 0, r === 0 ? `New ${i}` : ''))
        else if (kind === 4 && rows[0]!.length > 1) rows = rows.map((cells) => cells.toSpliced(other, 1))
        else if (kind === 5) rows = [rows[0]!, ...rows.slice(1).reverse()]
      }
      fromOutside(view, () => before + write() + after)
      await settled()
      const wanted = write()
      const isThere = wanted.includes(mine)
      if (at(view)) type(view, 'XYZ')
      else view.dispatch(view.state.replaceSelection('XYZ'), { userEvent: 'input.type' })
      const what = `round ${round}: ${done.join(', ')} in ${JSON.stringify(mine)}\n${text(view)}`
      if (isThere) expect(text(view), what).toBe(before + wanted.replace(mine, `meXYZ${mine.slice(2)}`) + after)
      else expect(text(view), what).toContain(`${wanted}\n\nXYZ`)
      view.destroy()
    }
  }, 60_000)
})

describe('what is written beside a table, or by a command into it', () => {
  it('words on the line below do not become a row of it', async () => {
    const view = await open()
    const below = NOTE.indexOf('\n\nAfter') + 1
    view.dispatch({ changes: { from: below, insert: 'x' }, selection: { anchor: below + 1 }, userEvent: 'input.type' })
    expect(text(view)).toBe(NOTE.replace('\n\nAfter', '\n\nx\nAfter'))
    expect(view.state.selection.main.head).toBe(below + 2)
  })

  const below = NOTE.indexOf('\n\nAfter') + 1
  /** As an input method does it: the line is replaced with each part. */
  function compose(view: EditorView, parts: readonly string[]): void {
    let length = 0
    for (const part of parts) {
      view.dispatch({ changes: { from: below, to: below + length, insert: part }, selection: { anchor: below + part.length }, userEvent: 'input.type.compose' })
      length = part.length
      expect(text(view)).toBe(NOTE.replace('\n\nAfter', `\n${part}\nAfter`))
    }
  }

  it('a letter put together from several keys is done before its blank line comes', async () => {
    const view = await open()
    compose(view, ['に', 'にほ', '日本'])
    await reread()
    expect(text(view)).toBe(NOTE.replace('\n\nAfter', '\n\n日本\nAfter'))
    expect(view.state.selection.main.head).toBe(below + 3)
    expect(cells(view)).toHaveLength(3)
    undo(view)
    expect(text(view)).toBe(NOTE)
  })

  it('one that is given up leaves nothing', async () => {
    const view = await open()
    compose(view, ['に', ''])
    await reread()
    expect(text(view)).toBe(NOTE)
  })

  it('a table that is pasted there is one of its own, and a row that is typed is none', async () => {
    const other = '| x | y |\n| --- | --- |\n| 1 | 2 |'
    const view = await open()
    view.dispatch({ changes: { from: below, insert: other }, selection: { anchor: below + other.length }, userEvent: 'input.paste' })
    expect(text(view)).toBe(NOTE.replace('\n\nAfter', `\n\n${other}\nAfter`))
    const second = await open()
    second.dispatch({ changes: { from: below, insert: '| Oil | Cy |' }, userEvent: 'input.paste' })
    expect(text(second)).toBe(NOTE.replace('\n\nAfter', '\n| Oil | Cy |\nAfter'))
  })

  it('a line beside it is not pulled into it, and Alt with an arrow takes the line past it', async () => {
    const said = vi.spyOn(useAppStore.getState(), 'pushToast').mockImplementation(() => 'x' as never)
    const start = `Pre\n${TABLE}\n\nAfter`
    const view = await open(start)
    view.dispatch({ changes: { from: 3, to: 4 }, userEvent: 'delete.forward' })
    await settled()
    expect(text(view)).toBe(start)
    expect(said).toHaveBeenCalledOnce()
    view.focus()
    view.dispatch({ selection: { anchor: 2 } })
    const alt = (key: string): boolean => runScopeHandlers(view, new KeyboardEvent('keydown', { key, altKey: true }), 'editor')
    alt('ArrowDown')
    expect(text(view)).toBe(`${TABLE}\n\nPre\n\nAfter`)
    expect(view.state.selection.main.head).toBe(TABLE.length + 4)
    await reread()
    alt('ArrowUp')
    expect(text(view)).toBe(start)
    expect(view.state.selection.main.head).toBe(2)
    view.dispatch({ changes: { from: 0, to: 4 }, userEvent: 'delete.line' })
    expect(text(view)).toBe(`${TABLE}\n\nAfter`)
  })

  it.each(['- item', '1. item', '> quote', '[^1]: note', '<b>html</b>', '  * item'])('a line that would take the table into itself keeps a blank line: %s', async (line) => {
    const view = await open(`Pre\n\n${TABLE}\n\n${line}`)
    view.focus()
    view.dispatch({ selection: { anchor: text(view).length } })
    runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true }), 'editor')
    await reread()
    expect(text(view)).toBe(`Pre\n\n${line}\n\n${TABLE}`)
    expect(view.state.selection.main.head).toBe(5 + line.length)
    expect(view.dom.querySelector('table')).not.toBeNull()
  })

  const alt = (view: EditorView, key: string): boolean => runScopeHandlers(view, new KeyboardEvent('keydown', { key, altKey: true }), 'editor')
  const tablesIn = (view: EditorView): number => view.dom.querySelectorAll('table').length

  it('another table that goes above it stays one of its own', async () => {
    const other = '| x | y |\n| --- | --- |\n| 1 | 2 |'
    const start = `${TABLE}\n\nfoo\n${other}\n\nEnd`
    const view = await open(start)
    view.focus()
    view.dispatch({ selection: { anchor: start.indexOf('foo'), head: start.indexOf('\n\nEnd') } })
    expect(alt(view, 'ArrowUp')).toBe(true)
    await reread()
    expect(text(view)).toBe(`foo\n${other}\n\n${TABLE}\n\nEnd`)
    expect(tablesIn(view)).toBe(2)
    undo(view)
    expect(text(view)).toBe(start)
  })

  it.each(['', 'Costs:', 'Costs:\nof May'])('the lines between two tables go past the upper one, and the two stay apart: %j', async (lines) => {
    const other = '| x | y |\n| --- | --- |\n| 1 | 2 |'
    const start = `${TABLE}\n${lines && `\n${lines}`}\n${other}\n\nEnd`
    const view = await open(start)
    view.focus()
    const from = start.indexOf(`${lines}\n${other}`)
    view.dispatch({ selection: { anchor: from, head: from + lines.length } })
    expect(alt(view, 'ArrowUp')).toBe(true)
    await reread()
    expect(text(view)).toBe(`${lines}\n${TABLE}\n\n${other}\n\nEnd`)
    expect(tablesIn(view)).toBe(2)
    undo(view)
    expect(text(view)).toBe(start)
  })

  it.each(['- item', '1. item', '> quote', '[^1]: note', '- item\n\n  more'])('the line between it and one that would take it into itself goes past it, and a blank one stays: %s', async (above) => {
    for (const line of ['', 'foo']) {
      const start = `${above}\n${line && `\n${line}`}\n${TABLE}\n\nEnd`
      const view = await open(start)
      view.focus()
      view.dispatch({ selection: { anchor: start.indexOf(TABLE) - 1 } })
      expect(alt(view, 'ArrowDown')).toBe(true)
      await reread()
      expect(text(view)).toBe(`${above}\n\n${TABLE}\n\n${line}\n\nEnd`)
      expect(view.state.selection.main.head).toBe(text(view).indexOf(TABLE) + TABLE.length + 2 + line.length)
      expect(tablesIn(view)).toBe(1)
      undo(view)
      expect(text(view)).toBe(start)
    }
  })

  it('a file that is put in behind a %% without its pair goes where the cursor is', async () => {
    const view = await open(NOTE.replace('After', 'After %%c%%'))
    await go(view, 'Ada')
    field(view).dispatch({ selection: { anchor: 3 } })
    type(view, ' %% ok')
    const written = 'Ada %\\% ok'
    expect(text(view)).toContain(`| ${written} |`)
    const start = text(view).indexOf(written)
    expect(view.state.selection.main.head).toBe(start + written.length)
    for (const offset of [0, 4, 6, 7, 9]) {
      field(view).dispatch({ selection: { anchor: offset } })
      expect(view.state.selection.main.head - start, String(offset)).toBe(offset < 6 ? offset : offset + 1)
    }
    // And the other way: what is selected in the note is selected in the field.
    view.dispatch({ selection: { anchor: start + 8, head: start + 10 } })
    await settled()
    expect(field(view).state.sliceDoc(field(view).state.selection.main.from, field(view).state.selection.main.to)).toBe('ok')
    view.dispatch({ changes: { from: start + 10, insert: '![[a.png]]' }, selection: { anchor: start + 20 } })
    await settled()
    expect(text(view)).toContain(`| ${written}![[a.png]] |`)
    expect(at(view)).toEqual({ row: 1, column: 1 })
  })

  it('taking away the blank line below does not pull words into it', async () => {
    const view = await open()
    const after = NOTE.indexOf('After')
    view.dispatch({ changes: { from: after - 1, to: after }, userEvent: 'delete.backward' })
    expect(text(view)).toBe(NOTE)
  })

  it('a command that would make something else of the row is refused, and says why', async () => {
    const said = vi.spyOn(useAppStore.getState(), 'pushToast').mockImplementation(() => 'x' as never)
    const view = await open()
    await go(view, 'Paint')
    setHeading(2)(view)
    await settled()
    expect(text(view)).toBe(NOTE)
    expect(said).toHaveBeenCalledOnce()
  })

  it('a file that is put in stays in its cell', async () => {
    const view = await open()
    await go(view, 'Ada')
    const { head } = view.state.selection.main
    view.dispatch({ changes: { from: head, insert: '\n![[a.png|200]]\n' }, selection: { anchor: head + 17 } })
    await settled()
    expect(text(view)).toBe(NOTE.replace('Ada', '![[a.png\\|200]]Ada'))
    expect(at(view)).toEqual({ row: 1, column: 1 })
  })

  it('a table that is put in is in use at once, apart from the text below it', async () => {
    const view = await open('one\ntwo')
    view.focus()
    view.dispatch({ selection: { anchor: 3 } })
    insertTable(view)
    await settled()
    expect(at(view)).toEqual({ row: 1, column: 0 })
    expect(text(view).endsWith('|  |  |  |\n\ntwo')).toBe(true)
    type(view, 'x')
    expect(text(view)).toContain('| x |  |  |')
  })

  it('one whose lines somebody types stays text until they leave it', async () => {
    const view = await open('\n')
    view.focus()
    view.dispatch({ changes: { from: 0, insert: '| a | b |\n|-|-|' }, selection: { anchor: 15 }, userEvent: 'input.type' })
    await reread()
    expect(view.dom.querySelector('table')).toBeNull()
    view.dispatch({ selection: { anchor: text(view).length } })
    await settled()
    expect(cells(view)).toEqual([['a', 'b']])
  })
})

describe('a menu that is open, and a grip that is held, while others change the table', () => {
  const OIL = NOTE.replace('| Sand', '| Oil | Cy |\n| Sand')
  /** The menu of a cell; a click on one of its lines is `choose`. */
  async function menuOn(view: EditorView, row: number, column: number): Promise<(label: string) => void> {
    await go(view, 'Paint')
    tableInUse(view)!.openMenu({ row, column })
    await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull())
    return (label) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((one) => one.textContent!.includes(label))!.click()
  }

  it.each<[string, (now: string) => string, string, (now: string) => string]>([
    ['a row above', (now) => now.replace('| Paint', '| New | Di |\n| Paint'), 'Delete the row', (now) => now.replace('| Sand | Bo |\n', '')],
    ['a column in front', (now) => now.replace(/^\|/gm, '| q |').replace('| q | ---', '| --- | ---'), 'Delete the column', (now) => now.replace(/^(\| [^|]*\|[^|]*)\|[^|]*/gm, '$1')],
    ['the rows turned round', (now) => now.replace(/(\| Paint.*)\n(\| Oil.*)\n(\| Sand.*)/, '$3\n$2\n$1'), 'Delete the row', (now) => now.replace('| Sand | Bo |\n', '')],
  ])('%s: what was meant is deleted', async (_what, change, label, wanted) => {
    const view = await open(OIL.replace('\n\nAfter', '\n| Wax | Eve |\n\nAfter'))
    const choose = await menuOn(view, 3, 1)
    fromOutside(view, change)
    const now = text(view)
    choose(label)
    await settled()
    expect(text(view)).toBe(wanted(now))
  })

  it.each<[string, (now: string) => string]>([
    ['its row is gone', (now) => now.replace('| Oil | Cy |\n', '')],
    ['its row is gone, and the next one has another name', (now) => now.replace('| Oil | Cy |\n| Sand | Bo |', '| Sands | Bo |')],
    ['its row has other words now', (now) => now.replace('| Oil |', '| Oil the door |')],
  ])('%s: nothing is deleted, and it says so', async (_what, change) => {
    const said = vi.spyOn(useAppStore.getState(), 'pushToast').mockImplementation(() => 'x' as never)
    const view = await open(OIL)
    const choose = await menuOn(view, 2, 0)
    fromOutside(view, change)
    const now = text(view)
    choose('Delete the row')
    await settled()
    expect(text(view)).toBe(now)
    expect(said).toHaveBeenCalledOnce()
  })
})

describe('writing, deleting and undoing around tables', () => {
  let seed = 0
  const random = (below: number): number => (seed = (seed * 48271) % 2147483647) % below
  const WHAT = ['a', '|', ' ', '\n', '#', '- ', '> ', 'x | y', '%%', '\\', '`', '\n\n', '| q | r |\n|-|-|\n| 1 | 2 |', '[[N|w]]']

  it.each([41, 7, 1234, 99])('gives the first text back and then the last, whatever was done: %i', async (from) => {
    seed = from
    vi.spyOn(useAppStore.getState(), 'pushToast').mockImplementation(() => 'x' as never)
    for (let round = 0; round < 20; round += 1) {
      const view = await open(`${NOTE}\n${TABLE}\n\n\n${TABLE}`)
      view.focus()
      const first = text(view)
      for (let step = 0; step < 25; step += 1) {
        const one = random(8)
        const place = random(view.state.doc.length)
        if (one < 2) view.dispatch({ selection: { anchor: place } })
        else if (one === 2) view.dispatch({ changes: { from: place, to: Math.min(view.state.doc.length, place + random(12)) }, userEvent: 'delete' })
        else if (one === 3) runTableAction(view, (['row-below', 'column-left', 'move-up', 'sort-down', 'delete-column', 'line-up'] as const)[random(6)]!)
        else if (one === 4) view.dispatch(view.state.replaceSelection(WHAT[random(WHAT.length)]!), { userEvent: 'input.paste' })
        else if (at(view)) type(view, WHAT[random(WHAT.length)]!)
        else view.dispatch(view.state.replaceSelection(WHAT[random(WHAT.length)]!), { userEvent: 'input.type' })
        await Promise.resolve()
        await Promise.resolve()
        if (at(view)) {
          const { row, column } = at(view)!
          const range = tableInUse(view)!.table.rows[row]!.cells[column]
          // A `%%` that would open a comment is `%\%` in the note, and in the field what was typed.
          const plain = (one: string): string => one.replace(/%\\(?=%)/g, '%').trim()
          expect(plain(field(view).state.doc.toString()), text(view)).toBe(plain((range?.raw ?? '').replace(/\\\|/g, '|').replace(/<br>/g, '\n')))
        }
      }
      const last = text(view)
      while (undo(view)) await Promise.resolve()
      expect(text(view)).toBe(first)
      while (redo(view)) await Promise.resolve()
      expect(text(view)).toBe(last)
      view.destroy()
    }
  }, 60_000)
})

describe('a table that is shown as text', () => {
  it('Tab goes from cell to cell and makes a row after the last', async () => {
    const view = await open('- one\n\n  | a | b |\n  |---|---|\n  | 1 | 2 |')
    view.focus()
    view.dispatch({ selection: { anchor: text(view).indexOf('1') } })
    const tab = (): boolean => runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'Tab' }), 'editor')
    expect(tab()).toBe(true)
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe('2')
    view.dispatch({ selection: { anchor: text(view).indexOf('2') } })
    tab()
    expect(text(view)).toBe('- one\n\n  | a | b |\n  |---|---|\n  | 1 | 2 |\n  |  |  |')
  })

  it('one with too many cells in a row is drawn as in reading, and opens as text', async () => {
    const view = await open('x\n\n| a |\n|-|\n| 1 | 2 |')
    expect(cells(view)).toEqual([['a'], ['1']])
    view.dispatch({ selection: { anchor: 6 } })
    expect(view.contentDOM.textContent).toContain('| 1 | 2 |')
  })
})
