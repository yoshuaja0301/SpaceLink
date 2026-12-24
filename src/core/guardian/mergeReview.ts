/**
 * Two changes made to the review note, put together finding by finding.
 *
 * Every finding is a line of its own, and new ones go to the end of the same
 * section. So two AI apps that each filed one changed the same place, and to
 * take one of them whole would lose what the other had filed.
 */
import { ENTRY, NEW_REVIEW, addUnder } from './reviewNote'

interface Line {
  text: string
  isTicked: boolean
  /** The `## ` heading it stands under. */
  heading: string | null
}

/** What SpaceLink writes at the top says nothing that could be lost. */
const START = new Set(NEW_REVIEW.split('\n').map((line) => line.trim()))

/** The findings by what they say, ticked or not, and what else is written there. */
function readLines(text: string): { findings: Map<string, Line>; others: Set<string> } {
  const findings = new Map<string, Line>()
  const others = new Set<string>()
  let heading: string | null = null
  for (const line of text.split(/\r?\n/)) {
    if (/^## /.test(line)) heading = line.trimEnd()
    const found = line.length > 5_000 ? null : ENTRY.exec(line)
    const said = line.trim()
    if (!found) {
      if (said !== '' && !START.has(said)) others.add(said)
      continue
    }
    const key = ticked(said, false)
    const isTicked = found[1] !== ' '
    const known = findings.get(key)
    // Settled anywhere is settled.
    findings.set(key, known ? { ...known, isTicked: known.isTicked || isTicked } : { text: line.trimEnd(), isTicked, heading })
  }
  return { findings, others }
}

const ticked = (line: string, isTicked: boolean): string => line.replace(/\[[ xX]\]/, isTicked ? '[x]' : '[ ]')

/**
 * `ours` with what `theirs` did to the findings of `base`. Null when that is not
 * all it did, or when it was done to a finding somebody worked on since: then it
 * is for the reader to say.
 */
export function mergeReview(base: string, ours: string, theirs: string): string | null {
  const [old, mine, other] = [readLines(base), readLines(ours), readLines(theirs)]
  if (other.findings.size === 0 && old.findings.size === 0) return null
  // A section comes and goes with what stands in it.
  const sections = new Set([old, mine, other].flatMap(({ findings }) => [...findings.values()].map(({ heading }) => heading)))
  const isOther = (line: string): boolean => !sections.has(line)
  for (const line of other.others) if (isOther(line) && !old.others.has(line) && !mine.others.has(line)) return null
  for (const line of old.others) if (isOther(line) && !other.others.has(line) && mine.others.has(line)) return null

  /** By what they say: ticked, not ticked, or null for a line to take away. */
  const changed = new Map<string, boolean | null>()
  const added: Line[] = []
  for (const [key, line] of other.findings) {
    const [before, now] = [old.findings.get(key), mine.findings.get(key)]
    if (!before && !now) added.push(line)
    // Filed by both: what the person has settled stays so.
    else if (!before) changed.set(key, now!.isTicked || line.isTicked)
    else if (before.isTicked !== line.isTicked) {
      if (!now) return null
      changed.set(key, line.isTicked)
    }
  }
  for (const [key, before] of old.findings) {
    const now = mine.findings.get(key)
    if (other.findings.has(key) || !now) continue
    if (now.isTicked !== before.isTicked) return null
    changed.set(key, null)
  }

  const kept = ours.split('\n').flatMap((line) => {
    if (line.length > 5_000 || !ENTRY.test(line)) return [line]
    const next = changed.get(ticked(line.trim(), false))
    if (next === undefined) return [line]
    return next === null ? [] : [ticked(line, next)]
  })
  return added.reduce((text, { text: line, heading }) => addUnder(text, heading, line), kept.join('\n'))
}
