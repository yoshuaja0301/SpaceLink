/**
 * SpaceLink — the note of the week. Each device tries, and the one that comes
 * first makes it: a note that is there is never written over, whoever made it.
 */
import { useEffect } from 'react'

import { boardOf, memoryFolder, readTasks } from '../core/tasks'
import type { Finding } from '../core/guardian'
import { weekAt, weekNote, weekPath, type Week } from '../core/guardian/week'
import { loadVaultList, saveVaultList } from '../core/vaultLists'
import { whyNotMake } from '../core/vault/access'
import { indexNow, linkResolver, makeOnce, personName, useAppStore } from '../state/store'
import { useReview } from './reviewState'
import { lookAgain, watch } from './useGuardian'

const store = () => useAppStore.getState()

/** The weeks that need not be asked about again: what `localStorage` may not hold as well. */
const written = new Set<string>()

const keyOf = (week: Week): string => `${store().listsOf[0] ?? ''} ${week.name}`
const isDealtWith = (week: Week): boolean =>
  written.has(keyOf(week)) || loadVaultList('weekWritten', store().listsOf).includes(week.name)

function dealtWith(week: Week): void {
  written.add(keyOf(week))
  saveVaultList('weekWritten', store().listsOf, [week.name])
}

function textFor(week: Week, findings: readonly Finding[], now: number): string | null {
  const { notes, adapter } = store()
  const board = boardOf(readTasks(notes), now, linkResolver(indexNow()), personName(adapter))
  return weekNote({ week, board, findings, now })
}

/** Writes about the week that has ended, once, when the setting asks for it. Says nothing: nobody waits for it. */
export async function writeLastWeek(): Promise<void> {
  const { report, at } = useReview.getState()
  const { settings, notes, vaultEpoch } = store()
  if (!settings.weeklyReview || report === null) return
  const week = weekAt(at, -1)
  if (isDealtWith(week)) return
  const path = weekPath(report.folder, week)
  if (notes.has(path)) return dealtWith(week)
  const text = textFor(week, report.findings, at)
  // While the vault cannot be written to, or does not answer, it is tried again after the next look.
  const outcome = text === null ? 'there' : await makeOnce(path, text)
  if (store().vaultEpoch === vaultEpoch && (outcome === 'made' || outcome === 'there')) dealtWith(week)
}

/** Writes about this week, as asked for by the person, or opens what is there. */
export async function writeThisWeek(): Promise<void> {
  const { pushToast, openPath, vaultEpoch } = store()
  const week = weekAt(Date.now())
  const there = weekPath(memoryFolder(store().notes), week)
  if (store().notes.has(there)) return openPath(there)
  const leave = watch()
  await lookAgain()
  const { report, at, failed } = useReview.getState()
  leave()
  if (store().vaultEpoch !== vaultEpoch) return
  if (report === null) return pushToast(`The review note was not written.${failed === null ? '' : ` ${failed}`}`, 'error')

  const path = weekPath(report.folder, week)
  const refusal = store().adapter?.writable ? whyNotMake(store().adapter, path) : 'This vault is read-only.'
  if (refusal !== null) return pushToast(refusal, 'error')
  const text = textFor(week, report.findings, at)
  if (text === null) return pushToast('There is nothing to write about this week yet.', 'info')
  const outcome = await makeOnce(path, text)
  if (store().vaultEpoch !== vaultEpoch) return
  if (outcome === 'made' || outcome === 'there') openPath(path)
  else pushToast('The review note could not be written. Try again in a moment.', 'error')
}

export function useWeeklyReview(): void {
  const isOn = useAppStore((state) => state.settings.weeklyReview)
  const report = useReview((state) => state.report)
  useEffect(() => {
    if (isOn && report !== null) void writeLastWeek()
  }, [isOn, report])
}
