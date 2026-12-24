import { describe, expect, it } from 'vitest'

import { readCanvas, sameValue, writeCanvas } from './canvasFile'
import {
  addEdge,
  addNode,
  moveNodes,
  NO_STEPS,
  raise,
  recorded,
  redo,
  removeEdge,
  removeNodes,
  undo,
  updateEdge,
  updateNodes,
} from './ops'
import { arrow, below, bigCanvas, card, modelOf, pick, randomFrom, randomValue, usualTime } from './testing'
import { MOST_BYTES } from './types'
import type { CanvasModel } from './types'

const PLAN = `{
	"nodes":[
		{"id":"8f1c","type":"group","x":-40,"y":-60,"width":700,"height":420,"label":"This week","color":"4"},
		{"id":"1a2b","type":"text","x":0,"y":0,"width":260,"height":120,"text":"**Decide** the format"},
		{"id":"2b3c","type":"file","x":340,"y":0,"width":300,"height":300,"file":"Plans/Launch.md","subpath":"#Risks"},
		{"id":"3c4d","type":"link","x":340,"y":420,"width":300,"height":120,"url":"https://example.com/"}
	],
	"edges":[
		{"id":"9d8c","fromNode":"1a2b","fromSide":"right","toNode":"2b3c","toSide":"left","label":"leads to"}
	]
}`

/** Another program's file: its own keys, order, spaces, numbers and a card over several lines. */
const FOREIGN = `\uFEFF{ "version" : 1.0,
  "edges" : [ { "toNode":"b" , "id":"e1", "fromNode":"a", "weight": 12345678901234567890 } ],
  "nodes" : [
    {
      "height": 1e2, "width": 200.0,
      "id": "a", "type": "text", "x": 0.5, "y": 0,
      "text": "\\u0041 \\/ b", "2": "two", "1": "one", "__proto__": {"deep": [1, 2]}
    },
      { "id": "b", "type": "sticker", "x": 300, "y": 0, "width": 200, "height": 100, "sticker": {"n": 1.10} } ,
    { "id": "c", "type": "text", "x": 600, "y": 0, "width": 200, "height": 100, "text": "c" }
  ],
  "view": { "zoom": 0.50, "nodes": [1] }
}
`

/** The lines of `after` that are not in `before` at the same place. */
function changedLines(before: string, after: string): string[] {
  const old = before.split('\n')
  return after.split('\n').filter((line, index) => line !== old[index])
}

const problem = (text: string): string => {
  const read = readCanvas(text)
  return read.ok ? 'sound' : read.line === undefined ? read.message : `Line ${read.line}: ${read.message}`
}

describe('reading a canvas', () => {
  it('gives what is in the file', () => {
    const model = modelOf(PLAN)
    expect(model).toEqual(JSON.parse(PLAN))
    expect(Object.keys(model)).toEqual(['nodes', 'edges'])
  })

  it('takes an empty file for an empty canvas', () => {
    for (const text of ['', '  \n\t\r\n', '\uFEFF', '\uFEFF \n', '{}', '{"nodes":[]}'])
      expect(modelOf(text)).toEqual({ nodes: [], edges: [] })
  })

  it('keeps keys and cards it does not know, and arrows to nothing', () => {
    const model = modelOf(FOREIGN)
    expect(model['view']).toEqual({ zoom: 0.5, nodes: [1] })
    expect(model.nodes[1]).toMatchObject({ type: 'sticker', sticker: { n: 1.1 } })
    expect(Object.hasOwn(model.nodes[0]!, '__proto__')).toBe(true)
    expect(Object.getPrototypeOf(model.nodes[0]!)).toBe(Object.prototype)
    expect(modelOf('{"edges":[{"id":"e","fromNode":"gone"}]}').edges).toHaveLength(1)
  })

  it('says what is wrong, and in which line', () => {
    const node = (rest: string): string =>
      `{\n"nodes":[\n{"id":"a","type":"text","x":0,"y":0,"width":1,"height":1},\n${rest}\n]}`
    const cases: [string, string][] = [
      ['hello', 'Line 1: a "{" was expected.'],
      ['\n[]', 'Line 2: a "{" was expected.'],
      ['{"nodes":{}}', 'Line 1: "nodes" is not a list.'],
      ['{\n"edges":null}', 'Line 2: "edges" is not a list.'],
      ['{"nodes":[', 'Line 1: the file ends too early.'],
      ['{"nodes":[]\n"edges":[]}', 'Line 2: a "," or "}" was expected.'],
      ['{"nodes":[],\n}', 'Line 2: a name in quotes was expected.'],
      ['{"nodes"\n[]}', 'Line 2: a ":" was expected.'],
      ['{"a":\n01}', 'Line 2: a "," or "}" was expected.'],
      ['{"a":\n.5}', 'Line 2: a value was expected.'],
      ['{"a":\n"b\nc"}', 'Line 2: a text is not closed.'],
      ['{"a":"\\x"}', 'Line 1: a text has a "\\" that means nothing.'],
      ['{}\n{}', 'Line 2: the file goes on after its end.'],
      [node('{"id":"a","type":"text","x":0,"y":0,"width":1,"height":1}'), 'Line 4: two cards have the same id "a".'],
      [node('{"type":"text","x":0,"y":0,"width":1,"height":1}'), 'Line 4: a card has no id.'],
      [node('{"id":7,"x":0,"y":0,"width":1,"height":1}'), 'Line 4: a card has no id.'],
      [node('{"id":"b","x":"0","y":0,"width":1,"height":1}'), 'Line 4: the "x" of the card "b" is not a number.'],
      [node('{"id":"b","x":0,"y":1e999,"width":1,"height":1}'), 'Line 4: the "y" of the card "b" is not a number.'],
      [node('{"id":"b","x":0,"y":0,"width":1}'), 'Line 4: the "height" of the card "b" is not a number.'],
      [node('null'), 'Line 4: a card was expected.'],
      ['{"edges":[{"id":"e"},\n{"id":"e"}]}', 'Line 2: two arrows have the same id "e".'],
      ['{"edges":[[]]}', 'Line 1: an arrow was expected.'],
    ]
    for (const [text, message] of cases) expect(problem(text)).toBe(message)
  })

  it('does not put a long id on the screen', () => {
    const one = `{"id":"${'x'.repeat(100_000)}","x":0,"y":0,"width":1,"height":1}`
    expect(problem(`{"nodes":[${one},${one}]}`).length).toBeLessThan(120)
  })

  it('takes exactly what JSON.parse takes', () => {
    const random = randomFrom(1)
    const bits = [
      '{',
      '}',
      '[',
      ']',
      ',',
      ':',
      '"',
      '\\',
      '\\u00',
      '1',
      '-',
      '.',
      'e',
      '0',
      'true',
      'nul',
      ' ',
      '\n',
      '\u0001',
      '\u00a0',
    ]
    let sound = 0
    for (let turn = 0; turn < 6000; turn += 1) {
      let value = JSON.stringify(randomValue(random), null, below(random, 3))
      for (let left = below(random, 3); left > 0; left -= 1) {
        const at = below(random, value.length + 1)
        value = value.slice(0, at) + pick(random, bits) + value.slice(at + below(random, 2))
      }
      const text = `{"view":${value}}`
      let expected: unknown
      try {
        expected = JSON.parse(text)
      } catch {
        expect(problem(text)).not.toBe('sound')
        continue
      }
      // The change may have made a second key of it.
      if (Object.keys(expected as object).join() !== 'view') continue
      sound += 1
      expect(modelOf(text)['view']).toEqual((expected as CanvasModel)['view'])
    }
    expect(sound).toBeGreaterThan(1500)
  })
})

describe('hostile files', () => {
  const quickly = (run: () => void): void => {
    const start = performance.now()
    run()
    expect(performance.now() - start).toBeLessThan(10_000)
  }

  it('refuses too many cards and arrows with their number', () => {
    const many = (length: number): string => Array.from({ length }, () => '{}').join()
    expect(problem(`{"nodes":[${many(8214)}]}`)).toBe('This canvas has 8,214 cards. SpaceLink opens up to 5,000.')
    expect(problem(`{"edges":[${many(10_001)}]}`)).toBe('This canvas has 10,001 arrows. SpaceLink opens up to 10,000.')
  })

  it('ends soon on 5 MB of anything', () => {
    const size = 5_200_000
    const fill = (bit: string): string => bit.repeat(Math.floor(size / bit.length))
    for (const text of [
      fill('['),
      `{"a":${fill('[')}`,
      `{"a":${fill('{"a":')}`,
      `{"nodes":[${fill('0,')}0]}`,
      `{"nodes":[${fill('{},')}{}]}`,
      `{"a":"${fill('\\')}`,
      `{"a":"${fill('x')}`,
      `{"a":${fill('1')}`,
      `{"a":-${fill('0')}`,
      fill(' '),
      `{${fill('\n')}`,
      `{${fill('"a":1,')}"a":1}`,
    ])
      quickly(() => void readCanvas(text))
    expect(problem(fill('  '))).toBe('sound')
    expect(problem(' '.repeat(6_000_000))).toMatch(/^This canvas is too large/)
  }, 60_000)

  it('does not run out of stack', () => {
    const deep = (levels: number): string => `{"nodes":[],"a":${'['.repeat(levels)}${']'.repeat(levels)}}`
    expect(problem(deep(100_000))).toBe('Line 1: this is nested too deeply.')
    const model = modelOf(deep(190))
    expect(writeCanvas(addNode(model, card('a')), deep(190))).toContain('['.repeat(190))
  })
})

describe('writing a canvas', () => {
  it('gives back every byte when nothing changed', () => {
    for (const text of [
      PLAN,
      FOREIGN,
      '',
      ' \n',
      '{}',
      '{ }',
      '{"nodes":[ ]}',
      PLAN.replaceAll('\n', '\r\n'),
      JSON.stringify(JSON.parse(PLAN)),
    ])
      expect(writeCanvas(modelOf(text), text)).toBe(text)
  })

  it('writes a new canvas with one card on a line', () => {
    expect(writeCanvas(modelOf(PLAN))).toBe(PLAN)
    expect(writeCanvas({ nodes: [], edges: [] }, ' ')).toBe(' ')
    const one = addNode({ nodes: [], edges: [] }, { id: 'a', type: 'text', x: 1, y: 2, width: 3, height: 4, text: 'x' })
    const text =
      '{\n\t"nodes":[\n\t\t{"id":"a","type":"text","x":1,"y":2,"width":3,"height":4,"text":"x"}\n\t],\n\t"edges":[]\n}'
    expect(writeCanvas(one)).toBe(text)
    // As empty as other programs leave it.
    for (const empty of ['{}', '{"nodes":[],"edges":[]}', '{\n\t"nodes":[],\n\t"edges":[]\n}'])
      expect(writeCanvas(one, empty)).toContain('[\n\t\t{"id":"a"')
  })

  it('changes one line for one card', () => {
    const model = modelOf(PLAN)
    const moved = moveNodes(model, ['1a2b'], 20, 0)
    expect(changedLines(PLAN, writeCanvas(moved, PLAN))).toEqual([
      '\t\t{"id":"1a2b","type":"text","x":20,"y":0,"width":260,"height":120,"text":"**Decide** the format"},',
    ])
    const colored = updateNodes(model, ['2b3c'], { color: '1', subpath: undefined })
    expect(changedLines(PLAN, writeCanvas(colored, PLAN))).toEqual([
      '\t\t{"id":"2b3c","type":"file","x":340,"y":0,"width":300,"height":300,"file":"Plans/Launch.md","color":"1"},',
    ])
    const named = updateEdge(model, '9d8c', { label: 'so "then"' })
    expect(changedLines(PLAN, writeCanvas(named, PLAN))).toHaveLength(1)
  })

  it('leaves the ways of another program alone', () => {
    const model = modelOf(FOREIGN)
    const text = writeCanvas(updateNodes(model, ['a'], { y: 40, color: '2' }), FOREIGN)
    expect(text).toBe(
      FOREIGN.replace('"x": 0.5, "y": 0', '"x": 0.5, "y": 40').replace('[1, 2]}\n', '[1, 2]}, "color": "2"\n'),
    )
    // A number longer than JavaScript can hold is still the same number.
    const edge = writeCanvas(updateEdge(model, 'e1', { label: 'x' }), FOREIGN)
    expect(edge).toContain('"weight": 12345678901234567890 , "label":"x" }')
  })

  it('keeps the spaces of the brackets when the first or the last card goes', () => {
    const model = modelOf(PLAN)
    const lines = PLAN.split('\n')
    expect(writeCanvas(removeNodes(model, ['8f1c']), PLAN).split('\n')).toEqual(lines.toSpliced(2, 1))
    const end = writeCanvas(removeNodes(model, ['3c4d']), PLAN).split('\n')
    expect(end).toEqual(lines.toSpliced(5, 1).map((line, at) => (at === 4 ? line.slice(0, -1) : line)))
    const front = writeCanvas(raise(model, ['8f1c']), PLAN).split('\n')
    expect(front.map((line) => line.replace(/,$/, '')).sort()).toEqual(
      lines.map((line) => line.replace(/,$/, '')).sort(),
    )
  })

  it('stays on one line, and with other line ends, where the file does', () => {
    const one = '{"nodes":[{"id":"a","type":"text","x":0,"y":0,"width":9,"height":9,"text":""}],"edges":[]}'
    const added = addEdge(addNode(modelOf(one), card('b')), arrow('e', 'a', 'b'))
    expect(writeCanvas(added, one)).not.toContain('\n')
    const windows = PLAN.replaceAll('\n', '\r\n')
    const text = writeCanvas(addNode(modelOf(windows), card('n')), windows)
    expect(text.replaceAll('\r\n', '')).not.toContain('\n')
  })

  it('writes an undone deletion as it was', () => {
    const model = modelOf(FOREIGN)
    const gone = removeNodes(model, ['a', 'b'])
    const without = writeCanvas(gone, FOREIGN)
    expect(without).not.toContain('"a"')
    const back = undo(recorded(NO_STEPS, model, gone), gone)!.model
    const text = writeCanvas(back, without)
    expect(modelOf(text)).toEqual(model)
    expect(text).toContain('"text": "\\u0041 \\/ b", "2": "two", "1": "one"')
    expect(text).toContain('12345678901234567890')
    const plain = modelOf(PLAN)
    expect(writeCanvas(plain, writeCanvas(removeNodes(plain, ['1a2b', '3c4d']), PLAN))).toBe(PLAN)
  })

  it('gives back the very bytes of every step that is undone or done again', () => {
    const random = randomFrom(11)
    const layouts: ((model: CanvasModel) => string)[] = [
      (model) => writeCanvas(model),
      (model) => writeCanvas(model).replaceAll('\n', '\r\n'),
      (model) => JSON.stringify(model),
      (model) => JSON.stringify(model, null, 2),
      (model) => JSON.stringify(model).replace('},{', '},\n  {').replace('[{', '[ {').replace('"edges":', '"edges": '),
      ({ nodes }) => (nodes.length > 0 ? JSON.stringify({ nodes }) : pick(random, ['', '\n', '{}', '{"nodes": [ ]}'])),
    ]
    const some = (key: string): Record<string, unknown> => (random() < 0.5 ? { [key]: 'x', color: '4' } : {})
    let undone = 0
    for (let turn = 0; turn < 900; turn += 1) {
      const nodes = Array.from({ length: below(random, 4) }, (_, at) => card(`n${at}`, at * 300, 0, some('own')))
      const edges = nodes.slice(1).map((node, at) => arrow(`e${at}`, `n${at}`, node.id, some('label')))
      const texts = [layouts[turn % layouts.length]!({ nodes, edges })]
      let model = modelOf(texts[0]!)
      let steps = NO_STEPS
      for (let step = 0; step < 6; step += 1) {
        const id = pick(random, model.nodes)?.id ?? ''
        const line = pick(random, model.edges)?.id ?? ''
        const next = pick(random, [
          () => moveNodes(model, [id], 5, 7),
          () => updateNodes(model, [id], { [pick(random, ['own', 'color'])]: pick(random, [undefined, '5']) }),
          () => updateEdge(model, line, { label: pick(random, [undefined, 'new']) }),
          () => removeNodes(model, [id]),
          () => removeEdge(model, line),
          () => addNode(model, card(`new${step}`)),
          () => addEdge(model, arrow(`new${step}`, id, model.nodes[0]?.id ?? '')),
          () => raise(model, [id]),
        ])()
        if (next === model) continue
        steps = recorded(steps, model, next)
        model = next
        texts.push(writeCanvas(model, texts.at(-1)))
      }
      for (const go of [undo, redo, undo]) {
        let text = go === undo ? texts.at(-1)! : texts[0]!
        for (const wanted of (go === undo ? texts.toReversed() : texts).slice(1)) {
          ;({ model, steps } = go(steps, model)!)
          text = writeCanvas(model, text)
          expect(text).toBe(wanted)
          undone += 1
        }
      }
    }
    expect(undone).toBeGreaterThan(5000)
  }, 30_000)

  it('is not fooled by an object that was changed in place', () => {
    const model = modelOf(PLAN)
    model.nodes[1]!['text'] = 'new'
    expect(writeCanvas(model)).toContain('"text":"new"')
    expect(writeCanvas(model, PLAN)).toContain('"text":"new"')
  })

  it('does not replace a file that cannot be read', () => {
    expect(() => writeCanvas(modelOf(PLAN), PLAN.slice(0, -1))).toThrow(
      'This canvas could not be changed safely. Use "Edit as text".',
    )
  })

  it('makes nothing that could not be opened again', () => {
    const large = updateNodes(modelOf(PLAN), ['1a2b'], { text: 'x'.repeat(MOST_BYTES) })
    for (const before of [PLAN, '', '\n'])
      expect(() => writeCanvas(large, before)).toThrow(
        'This canvas would be too large to open again. The limit is 5 MB.',
      )
  })

  it('takes the last of two keys with one name, as other programs do', () => {
    const text = '{"nodes":[],"nodes":[{"id":"a","type":"text","x":1,"x":2,"y":0,"width":9,"height":9}]}'
    const model = modelOf(text)
    expect(model.nodes[0]!.x).toBe(2)
    expect(writeCanvas(moveNodes(model, ['a'], 5, 0), text)).toBe(text.replace('"x":2', '"x":7'))
    expect(modelOf(writeCanvas(updateNodes(model, ['a'], { type: undefined }), text)).nodes[0]).not.toHaveProperty(
      'type',
    )
  })

  it('gives any model back, whatever the text before it', () => {
    const random = randomFrom(2)
    const make = (): CanvasModel => {
      const extra = (): object =>
        Object.fromEntries([[pick(random, ['color', 'nodes', '__proto__', '1', 'z']), randomValue(random)]])
      const nodes = ['a', 'b', 'c', 'd']
        .filter(() => random() < 0.6)
        .map((id) => ({ ...card(id, below(random, 3)), ...extra() }))
      const edges = ['e', 'f'].filter(() => random() < 0.5).map((id) => ({ ...arrow(id, 'a', 'b'), ...extra() }))
      const rest = Object.fromEntries([[pick(random, ['view', '__proto__', '7']), randomValue(random)]])
      const model = { ...rest, nodes: random() < 0.5 ? nodes : nodes.toReversed(), edges }
      return model as CanvasModel
    }
    for (let turn = 0; turn < 1500; turn += 1) {
      const before = JSON.stringify(make(), null, pick(random, [0, 1, 2, '\t']))
      const model = make()
      const text = writeCanvas(model, before)
      const read = modelOf(text)
      expect(sameValue(read, model)).toBe(true)
      expect(read.nodes.map((node) => node.id)).toEqual(model.nodes.map((node) => node.id))
      expect(writeCanvas(read, text)).toBe(text)
    }
  })

  it('reads and writes 2,000 cards within a moment', () => {
    const model = bigCanvas(2000)
    const text = writeCanvas(model)
    const start = modelOf(text)
    const read = usualTime(() => readCanvas(text), 7)
    const write = usualTime((turn) => writeCanvas(moveNodes(start, ['c500'], turn + 1, 0), text), 7)
    console.info(
      `2,000 cards, ${Math.round(text.length / 1024)} KB: read ${read.toFixed(1)} ms, write ${write.toFixed(1)} ms`,
    )
    // Far more than it takes, for a machine that is busy with other things.
    expect(read).toBeLessThan(1000)
    expect(write).toBeLessThan(2000)
  }, 30_000)
})
