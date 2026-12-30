import { describe, expect, it } from 'vitest'

import { fittingLines, headingOver, partsOf, quotedLines } from './askLines'
import type { Line } from './askLines'

/** A line as it is read, what is marked between brackets, and what is crossed out between hyphens. */
const read = (lines: Line[] | null) =>
  lines?.map(({ line, pieces }) => `${line}: ${pieces.map(({ text, isMarked, isStruck }) => [text].map((one) => (isStruck ? `-${one}-` : one)).map((one) => (isMarked ? `[${one}]` : one))[0]).join('')}`)

describe('the lines a quote is in', () => {
  it('are whole, with the quote marked, and none beside them', () => {
    expect(read(quotedLines('Before.\nWe chose Rust on 12 March 2025, at last.\nAfter.', 7, 'Rust on 12 March'))).toEqual(['8: We chose [Rust on 12 March] 2025, at last.'])
  })

  it('are all those it goes over', () => {
    expect(read(quotedLines('One two\n\nthree four', 1, 'two\n\nthree'))).toEqual(['1: One [two]', '3: [three] four'])
  })

  it('are those of each part, where words were left out between them', () => {
    expect(read(quotedLines('It costs 9 euros a month.\nNothing.\nAnna pays.', 1, '9 euros … Anna'))).toEqual(['1: It costs [9 euros] a month.', '3: [Anna] pays.'])
    // Nor is the order of the note always that of the answer.
    expect(read(quotedLines('First.\nSecond.', 1, 'Second … First'))).toEqual(['1: [First].', '2: [Second].'])
  })

  it('are none when the note does not say it, or only a part of it', () => {
    expect(quotedLines('We chose Go.', 1, 'Rust')).toBeNull()
    expect(quotedLines('We chose Go.', 1, 'Go … Rust')).toBeNull()
  })

  it('stand without the marks of Markdown, though the quote has them', () => {
    const text = '## The **big** plan\n> [!note]- A *hint* with `code`\n- [x] Ask [[People/Anna|Anna]] and [the shop](https://shop.test) ^a1'
    expect(read(quotedLines(text, 1, text))).toEqual(['1: [The big plan]', '2: [A hint with code]', '3: [Ask Anna and the shop]'])
  })

  it('say what is crossed out, and what stands in the box of a task', () => {
    expect(read(quotedLines('It is ~~25 thousand a day~~ nothing since March.', 1, '25 thousand'))).toEqual(['1: It is [-25 thousand-]- a day- nothing since March.'])
    expect(read(quotedLines(`~~${'old '.repeat(80)}one~~ the point`, 1, 'the point'))![0]).toMatch(/^1: -… old .*one- \[the point\]$/)
    const boxes = (text: string) => quotedLines(text, 1, 'Pay the tax')!.map(({ box }) => box)
    expect(['- [ ] Pay the tax', '1. [x] Pay the tax', '> * [-] Pay the tax', '- Pay the tax'].map(boxes)).toEqual([[' '], ['x'], ['-'], [undefined]])
  })

  it('are as they stand in the note where they are code or maths', () => {
    const line = 'items.len() == 4 && 2*3*4 > 1 || self.__init__'
    expect(read(quotedLines(`So \`${line}\` holds.`, 1, line))).toEqual([`1: So [${line}] holds.`])
    const code = ['if temp == 40 { stop() }', 'let a: Vec<String>, b: HashMap<u8, i64>;', '# not a **heading** ~~at all~~', '- [ ] *nor* a [[task]]']
    expect(read(quotedLines(['Then:', '```rust', ...code, '```', 'and *so* on.'].join('\n'), 1, `${code.join('\n')}\n\`\`\`\nand *so* on`))).toEqual([...code.map((one, at) => `${at + 3}: [${one}]`), '8: [and so on].'])
    expect(read(quotedLines(`Then:\n\n    ${code[2]}\n\nThat *was* it.`, 1, 'That *was* it'))).toEqual(['5: [That was it].'])
    expect(read(quotedLines(`Then:\n\n    ${code[2]}`, 1, code[2]!))).toEqual([`3:     [${code[2]}]`])
    expect(read(quotedLines('With $a_1 * b_1 * c$ and $$x_{*} = _y_$$ it costs $5 and *more* than $6.', 1, '$a_1 * b_1 * c$ and $$x_{*} = _y_$$'))).toEqual(['1: With [$a_1 * b_1 * c$ and $$x_{*} = _y_$$] it costs $5 and more than $6.'])
    // A single sign is no mark either.
    expect(read(quotedLines('It is 2 ** 3, and x == 4.', 1, '2 ** 3, and x == 4'))).toEqual(['1: It is [2 ** 3, and x == 4].'])
  })

  it('are those the quote was found on, where its words stand on several', () => {
    const text = 'The till may not delete a sale.\r\nIt may add one.\r\nThe owner may delete a sale.\nNobody else.'
    expect(read(quotedLines(text, 11, 'delete a sale', [13]))).toEqual(['13: The owner may [delete a sale].'])
    expect(read(quotedLines(text, 11, 'delete a sale', [11]))).toEqual(['11: The till may not [delete a sale].'])
    // Each part by itself. The note may have moved a little since.
    expect(read(quotedLines(`New.\n${text}`, 11, 'Nobody … delete a sale', [16, 15]))).toEqual(['14: The owner may [delete a sale].', '15: [Nobody] else.'])
    // The second part of one quote comes after the first.
    expect(read(quotedLines(text, 11, 'owner … delete a sale', [13, 0]))).toEqual(['13: The [owner] may [delete a sale].'])
    expect(read(quotedLines(text, 11, 'may add one.\nThe owner', [12]))).toEqual(['12: It [may add one.]', '13: [The owner] may delete a sale.'])
  })

  it('are those of a table without its bars', () => {
    expect(read(quotedLines('| Item | Price |\n| --- | ---: |\n| Server | 9 |', 1, '| Server | 9 |'))).toEqual(['3: [Server | 9]'])
  })

  it('hold no comment, unless the answer rests on it', () => {
    expect(read(quotedLines('Open %%not for Anna%% till five.', 1, 'till five'))).toEqual(['1: Open  [till five].'])
    expect(read(quotedLines('Open %%not for Anna%% till five.', 1, 'not for Anna'))).toEqual(['1: Open [not for Anna] till five.'])
    expect(read(quotedLines('Open <!-- not for Anna --> till five.', 1, 'till five'))).toEqual(['1: Open  [till five].'])
    expect(read(quotedLines('Open <!-- not for Anna --> till five.', 1, 'not for Anna'))).toEqual(['1: Open  [not for Anna]  till five.'])
  })

  it('are cut around the quote where they are very long, at a word', () => {
    const [line] = read(quotedLines(`${'before '.repeat(80)}the point ${'after '.repeat(80)}`, 1, 'the point'))!
    expect(line).toMatch(/^1: … before .*before \[the point\] after .*after …$/)
    expect(line!.length).toBeLessThan(360)
  })

  it('find a letter with its accent, however it is written', () => {
    expect(read(quotedLines('Cafe\u0301 opens.', 1, 'Café'))).toEqual(['1: [Café] opens.'])
  })
})

describe('the parts of a quote', () => {
  const text = 'Meals are ~~25 thousand a day~~ paid.\n- [ ] Pay the tax\n- [x] Pay the rent\n- [-] Pay the club\n%%Rina lied%%\n`~~[ ]~~` is a sign.'
  const are = (quote: string, ...on: number[]) => partsOf(text, 11, quote, on).map(({ is }) => is)

  it('know what the note does with them', () => {
    expect(partsOf(text, 11, '25 thousand … Pay the tax', [11, 12])).toEqual([{ line: 11, is: 'struck' }, { line: 12, is: 'open' }])
    expect([are('Pay the rent', 13), are('Pay the club', 14), are('Rina lied', 15), are('[ ]', 16)]).toEqual([[undefined], ['cancelled'], ['remark'], [undefined]])
    // Some of its words still hold, and the others are crossed out all the same.
    expect(partsOf(text, 11, '25 thousand a day~~ paid', [11])).toEqual([{ line: 11, is: 'struck', some: true }])
    expect(are('paid', 11)).toEqual([undefined])
    // One that is not done among some that are.
    expect(are('Pay the tax\n- [x] Pay the rent', 12)).toEqual(['open'])
  })

  it('know what is crossed out in another way, and what goes on from an undone task', () => {
    const other = '<del>25 thousand a day</del> paid\n<s>gone</s>\n- [ ] Pay the tax\n  at the counter\n- Pay the rent\n\n%%Rina%% lied'
    const is = (quote: string, on: number) => partsOf(other, 1, quote, [on])[0]
    expect([is('25 thousand', 1), is('gone', 2)]).toEqual([{ line: 1, is: 'struck' }, { line: 2, is: 'struck' }])
    expect([is('at the counter', 4), is('Pay the rent', 5)]).toEqual([{ line: 4, is: 'open' }, { line: 5 }])
    expect(is('Rina%% lied', 7)).toEqual({ line: 7, is: 'remark', some: true })
    expect(quotedLines(other, 1, '25 thousand a day', [1])![0]!.pieces[0]).toEqual({ text: '25 thousand a day', isMarked: true, isStruck: true })
  })

  it('are nothing more where the note does not hold them', () => {
    expect(partsOf(text, 11, 'Nobody said that', [12])).toEqual([{ line: 12 }])
  })
})

describe('the lines that fit a question', () => {
  it('begin before the best one, with the words marked', () => {
    expect(read(fittingLines('Something.\n\nThe server:\nRust, since March.\nMore.', 3, ['rust', 'march']))).toEqual(['5: The server:', '6: [Rust], since [March].', '7: More.'])
  })

  it('are the first ones where no word does', () => {
    expect(read(fittingLines('One.\nTwo.', 1, ['rust']))).toEqual(['1: One.', '2: Two.'])
  })

  it('are not more than one can read at a glance', () => {
    const lines = read(fittingLines(Array.from({ length: 60 }, (_, at) => `Line ${at} has words in it.`).join('\n'), 1, []))!
    expect(lines.join('').length).toBeLessThan(600)
  })
})

describe('the heading a line stands under', () => {
  const text = '# Plan\n\nOne.\n\n## The **big** part\n\nTwo.'
  it('is the last one above it, without its marks', () => {
    expect([headingOver(text, 11, 13), headingOver(text, 11, 17), headingOver('Two.', 1, 1)]).toEqual(['Plan', 'The big part', undefined])
  })
})
