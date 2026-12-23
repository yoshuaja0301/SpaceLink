import { describe, expect, it } from 'vitest'

import type { Actor, ChangeEntry, NotePath } from '../../types'
import { merge3, mergedText } from './merge'
import { below, pick, randomFrom } from './testing'
import { nameBefore, planCounts, undoPlan, type UndoStep } from './undo'

const AI: Actor = { kind: 'ai', id: 'claude-code', name: 'Claude Code', via: 'app' }
const PERSON: Actor = { kind: 'person', id: 'owner', name: 'Owner', via: 'token' }

/**
 * A vault that keeps a history as the server does. A text is its own hash:
 * what matters here is only which are the same.
 */
class Vault {
  files = new Map<NotePath, string>()
  entries: ChangeEntry[] = []

  private keep(actor: Actor, entry: Pick<ChangeEntry, 'action' | 'path'> & Partial<ChangeEntry>): void {
    const count = this.entries.length
    this.entries.push({
      id: `${String(count).padStart(9, '0')}-00000000`,
      time: count,
      actor,
      undone: false,
      textKept: true,
      ...entry,
    })
  }

  write(actor: Actor, path: NotePath, text: string): void {
    const before = this.files.get(path)
    if (before === text) return
    this.files.set(path, text)
    this.keep(actor, before === undefined ? { action: 'create', path, after: text } : { action: 'edit', path, before, after: text })
  }

  remove(actor: Actor, path: NotePath): void {
    this.keep(actor, { action: 'remove', path, before: this.files.get(path)! })
    this.files.delete(path)
  }

  rename(actor: Actor, from: NotePath, path: NotePath): void {
    this.files.set(path, this.files.get(from)!)
    this.files.delete(from)
    this.keep(actor, { action: 'rename', from, path, after: this.files.get(path)! })
  }

  by(actor: Actor): ChangeEntry[] {
    return this.entries.filter((entry) => entry.actor === actor)
  }

  /** Carries a plan out as the app does. Answers the steps that need the reader. */
  undo(steps: UndoStep[]): UndoStep[] {
    const left: UndoStep[] = []
    const names = new Map<number, NotePath>()
    for (const step of steps) {
      const path = names.get(step.file) ?? step.path
      const now = this.files.get(path)
      const [after, before] = [step.newest.after, step.oldest.before]
      if (step.problem) left.push(step)
      else if (step.action === 'remove') {
        if (now === undefined) this.files.set(path, before!)
        else left.push(step)
      } else if (now === undefined) continue
      else if (step.action === 'create') {
        if (now === after) this.files.delete(path)
        else left.push(step)
      } else if (step.action === 'rename') {
        const back = nameBefore(step.newest, path)
        if (back === null || this.files.has(back)) left.push(step)
        else {
          this.files.delete(path)
          this.files.set(back, now)
          names.set(step.file, back)
        }
      } else {
        const merge = merge3(after!, now, before!)
        if (merge.conflicts > 0) left.push(step)
        else this.files.set(path, mergedText(merge))
      }
    }
    return left
  }
}

const shapes = (steps: UndoStep[]) => steps.map(({ action, path, ids }) => [action, path, ids.length])

describe('undoPlan', () => {
  it('takes changes that follow on each other in one step', () => {
    const vault = new Vault()
    vault.write(PERSON, 'Plan.md', 'one\n')
    for (const text of ['two\n', 'three\n', 'four\n']) vault.write(AI, 'Plan.md', text)
    const steps = undoPlan(vault.by(AI))
    expect(steps).toHaveLength(1)
    expect(steps[0]).toMatchObject({ action: 'edit', path: 'Plan.md', newest: { after: 'four\n' }, oldest: { before: 'one\n' } })
    expect(steps[0]!.ids).toEqual(vault.by(AI).map(({ id }) => id).reverse())
  })

  it('makes two steps where somebody else wrote in between, and keeps what they wrote', () => {
    const vault = new Vault()
    vault.write(PERSON, 'Plan.md', 'a\nb\nc\nd\ne\nf\ng\n')
    vault.write(AI, 'Plan.md', 'A\nb\nc\nd\ne\nf\ng\n')
    vault.write(PERSON, 'Plan.md', 'A\nb\nc\nmine\ne\nf\ng\n')
    vault.write(AI, 'Plan.md', 'A\nb\nc\nmine\ne\nf\nG\n')
    const steps = undoPlan(vault.by(AI), vault.entries)
    expect(shapes(steps)).toEqual([['edit', 'Plan.md', 1], ['edit', 'Plan.md', 1]])
    expect(vault.undo(steps)).toEqual([])
    expect(vault.files.get('Plan.md')).toBe('a\nb\nc\nmine\ne\nf\ng\n')
  })

  it('leaves out what is undone already, and what came to nothing', () => {
    const vault = new Vault()
    vault.write(PERSON, 'Plan.md', 'one\n')
    vault.write(AI, 'Plan.md', 'two\n')
    vault.write(AI, 'Plan.md', 'one\n')
    vault.write(AI, 'Draft.md', 'x')
    vault.rename(AI, 'Draft.md', 'Draft 2.md')
    vault.remove(AI, 'Draft 2.md')
    vault.write(AI, 'Plan.md', 'three\n')
    vault.entries.at(-1)!.undone = true
    expect(undoPlan(vault.by(AI))).toEqual([])
  })

  it('uses the name a file has now, and says so of a rename that was renamed over', () => {
    const vault = new Vault()
    vault.write(PERSON, 'Work/Plan.md', 'one\n')
    vault.write(AI, 'Work/Plan.md', 'two\n')
    vault.rename(PERSON, 'Work/Plan.md', 'Work/Plan 2026.md')
    vault.rename(AI, 'Work/Plan 2026.md', 'Work/Old.md')
    vault.rename(PERSON, 'Work/Old.md', 'Work/Mine.md')
    const steps = undoPlan(vault.by(AI), vault.entries)
    expect(steps.map(({ action, path, problem }) => [action, path, problem])).toEqual([
      ['rename', 'Work/Mine.md', 'renamed'],
      ['edit', 'Work/Mine.md', undefined],
    ])
    expect(planCounts(steps)).toEqual({ changes: 1, notes: 1, stuck: 1 })
    vault.undo(steps)
    expect([...vault.files]).toEqual([['Work/Mine.md', 'one\n']])
  })

  it('gives a note its old name back before another one that took it comes back', () => {
    const vault = new Vault()
    vault.write(PERSON, 'A.md', 'a\n')
    vault.write(PERSON, 'B.md', 'b\n')
    vault.remove(AI, 'A.md')
    vault.rename(AI, 'B.md', 'A.md')
    vault.write(AI, 'A.md', 'b!\n')
    const steps = undoPlan(vault.by(AI), vault.entries)
    expect(shapes(steps)).toEqual([['edit', 'A.md', 1], ['rename', 'A.md', 1], ['remove', 'A.md', 1]])
    expect(vault.undo(steps)).toEqual([])
    expect([...vault.files].sort()).toEqual([['A.md', 'a\n'], ['B.md', 'b\n']])
  })

  it('takes a file that was deleted and made anew for one that was edited', () => {
    const vault = new Vault()
    vault.write(PERSON, 'Plan.md', 'one\n')
    vault.remove(AI, 'Plan.md')
    vault.write(AI, 'Plan.md', 'two\n')
    expect(shapes(undoPlan(vault.by(AI)))).toEqual([['edit', 'Plan.md', 2]])
  })

  it('never names more changes in one step than the server takes', () => {
    const vault = new Vault()
    vault.write(PERSON, 'Plan.md', 'start\n')
    for (let count = 0; count < 250; count += 1) vault.write(AI, 'Plan.md', `${count}\n`)
    const steps = undoPlan(vault.by(AI))
    expect(steps.map(({ ids }) => ids.length)).toEqual([100, 100, 50])
    expect(vault.undo(steps)).toEqual([])
    expect(vault.files.get('Plan.md')).toBe('start\n')

    for (let count = 0; count < 130; count += 1) vault.write(AI, 'New.md', `${count}\n`)
    for (let count = 0; count < 100; count += 1) vault.rename(AI, count ? `New ${count}.md` : 'New.md', `New ${count + 1}.md`)
    const more = undoPlan(vault.by(AI).filter(({ path }) => path !== 'Plan.md'))
    expect(Math.max(...more.map(({ ids }) => ids.length))).toBe(100)
    expect(vault.undo(more)).toEqual([])
    expect([...vault.files.keys()]).toEqual(['Plan.md'])
  })

  it('goes as far back as there is a text to go back to, and says why no further', () => {
    const vault = new Vault()
    vault.write(PERSON, 'Plan.md', 'one\n')
    for (const text of ['two\n', 'three\n', 'four\n']) vault.write(AI, 'Plan.md', text)
    const [first, second, third] = vault.by(AI) as [ChangeEntry, ChangeEntry, ChangeEntry]
    // A text in the middle that is gone is not needed.
    second.textKept = false
    expect(undoPlan([first, second, third])).toMatchObject([{ ids: [third.id, second.id, first.id] }])
    first.textKept = false
    expect(undoPlan([first, second, third]).map(({ ids, problem }) => [ids.length, problem])).toEqual([[1, undefined], [2, 'gone']])
    expect(undoPlan([{ ...first, before: undefined, noBefore: 'unknown' }])[0]!.problem).toBe('unknown')
    expect(undoPlan([{ ...third, after: undefined, noAfter: 'too-big' }])[0]!.problem).toBe('unknown')
    expect(undoPlan([{ ...first, action: 'create', before: undefined, textKept: true }])[0]!.problem).toBeUndefined()
  })

  /** 60 changes to four names; `who` says whose turn it is. */
  function randomVault(random: () => number, who: () => Actor, text: (actor: Actor, now: string) => string): Vault {
    const vault = new Vault()
    const names = ['A.md', 'B.md', 'Sub/A.md', 'Sub/C.md']
    for (const name of names.slice(0, 2)) vault.write(PERSON, name, text(PERSON, ''))
    for (let left = 60; left > 0; left -= 1) {
      const actor = who()
      const path = pick(random, names)
      const now = vault.files.get(path)
      const act = below(random, 8)
      if (now === undefined || act < 5) vault.write(actor, path, text(actor, now ?? ''))
      else if (act === 5) vault.remove(actor, path)
      else {
        const to = pick(random, names)
        if (!vault.files.has(to)) vault.rename(actor, path, to)
      }
    }
    return vault
  }

  it('brings back exactly what was there when nobody else did anything (2,000 random histories)', () => {
    const random = randomFrom(5)
    for (let round = 0; round < 2000; round += 1) {
      let changes = 0
      let start: [NotePath, string][] = []
      const vault: Vault = randomVault(
        random,
        () => AI,
        () => `${(changes += 1) % 3 ? below(random, 4) : changes}\n`,
      )
      start = [...vault.entries.slice(0, 2)].map(({ path, after }) => [path, after!])
      const steps = undoPlan(vault.by(AI), vault.entries)
      expect(vault.undo(steps)).toEqual([])
      expect([...vault.files].sort()).toEqual(start.sort())
    }
  })

  it('never takes away a line a person wrote and left there (2,000 random histories)', () => {
    const random = randomFrom(6)
    let steps = 0
    for (let round = 0; round < 2000; round += 1) {
      let line = 0
      const vault = randomVault(
        random,
        () => (random() < 0.5 ? AI : PERSON),
        (actor, now) => {
          // Each puts a line of its own somewhere, or takes one of the AI's out.
          const lines = now.split('\n').filter(Boolean)
          const at = below(random, lines.length + 1)
          if (lines[at]?.startsWith('ai') && random() < 0.5) lines.splice(at, 1)
          else lines.splice(at, 0, `${actor.kind} ${(line += 1)}`)
          return lines.map((one) => `${one}\n`).join('')
        },
      )
      const typed = (): string[] => [...vault.files.values()].flatMap((text) => text.match(/person \d+/g) ?? [])
      const before = typed()
      const plan = undoPlan(vault.by(AI), vault.entries)
      steps += plan.length
      const named = plan.flatMap(({ ids }) => ids)
      expect(new Set(named).size).toBe(named.length)
      vault.undo(plan)
      expect(typed()).toEqual(expect.arrayContaining(before))
    }
    expect(steps).toBeGreaterThan(2000)
  })
})

describe('nameBefore', () => {
  const rename = (from: string, path: string) => ({ action: 'rename', from, path }) as ChangeEntry

  it('takes the folder and the name back each by itself', () => {
    expect(nameBefore(rename('Work/Plan.md', 'Archive/Plan.md'), 'Archive/Plan.md')).toBe('Work/Plan.md')
    expect(nameBefore(rename('Work/Plan.md', 'Archive/Plan.md'), 'Archive/Mine.md')).toBe('Work/Mine.md')
    expect(nameBefore(rename('Plan.md', 'Work/Old.md'), 'Home/Old.md')).toBe('Home/Plan.md')
    expect(nameBefore(rename('Plan.md', 'Old.md'), 'Mine.md')).toBeNull()
    expect(nameBefore(rename('Sub/Plan.md', 'Plan.md'), 'Plan.md')).toBe('Sub/Plan.md')
  })
})
