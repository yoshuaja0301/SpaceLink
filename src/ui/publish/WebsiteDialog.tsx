/**
 * SpaceLink — the dialog that makes a website of a folder: the choices, what is
 * to be looked at before anything is written, and the zip.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'

import { siteTitle } from '../../core/publish/page'
import { MAX_PAGES, notesOf } from '../../core/publish/plan'
import type { SiteChoices } from '../../core/publish/plan'
import { dirName } from '../../core/vault/paths'
import { loadVaultList, saveVaultList } from '../../core/vaultLists'
import { useAppStore } from '../../state/store'
import type { NotePath } from '../../types'
import type { WebsiteRequest } from '../ask'
import { Icon } from '../Icon'
import { Modal } from '../Modal'
import type { OverlayProps } from '../Overlays'
import { keptFor, likelyFirst, withChosen } from './choices'
import type { Chosen } from './choices'
import { Linked, Rest } from './LookAt'
import { asideNow } from './source'
import { useWebsite } from './useWebsite'
import type { Progress } from './useWebsite'
import { counted, inside, linkedNotPublished, sumOf } from './words'
import '../../styles/publish.css'

const store = () => useAppStore.getState()

/** From here on the list of all pages is most of what a website weighs, as every page has all of it. */
const MANY_PAGES = 300

/** The notes of `folder` that would go along, and those left aside. */
function notesIn(folder: string): { pages: NotePath[]; aside: NotePath[] } {
  const { notes } = store()
  const choices: SiteChoices = { folder, name: '', first: null, list: false, outside: false, words: 'keep', lang: '' }
  const [without, all] = [notesOf({ notes }, { ...choices, aside: asideNow() }), notesOf({ notes }, choices)]
  const kept = new Set([...without.pages.map(({ path }) => path), ...without.optedOut])
  return {
    pages: without.pages.map(({ path }) => path),
    aside: [...all.pages.map(({ path }) => path), ...all.optedOut].filter((path) => !kept.has(path)),
  }
}

/** What was chosen for `folder` the last time, or what most people would choose. */
function startWith(folder: string): Chosen {
  const { pages } = notesIn(folder)
  const kept = keptFor(loadVaultList('websites', store().listsOf), {
    folder,
    name: siteTitle(folder, store().vaultName),
    first: likelyFirst(pages, folder),
    list: true,
    outside: false,
    words: 'keep',
    lang: navigator.language || 'en',
  })
  return kept.first === null || pages.includes(kept.first) ? kept : { ...kept, first: null }
}

/** As `pageHtml` takes it; for anything else that writes `en`. */
const isLanguage = (lang: string): boolean => /^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(lang)

/** What is being done, for the eye. */
function shownOf({ what, done, all }: Progress, isMaking: boolean): string {
  // The one it is at, which is the one after those that are done.
  if (isMaking) return `${what === 'pages' ? 'Page' : 'File'} ${Math.min(done + 1, all)} of ${all}`
  if (what === 'files') return 'Looking into the pictures and files…'
  return all === 0 ? 'Looking through the notes…' : `Looking through ${counted(all, 'note')}… ${Math.round((100 * done) / all)}%`
}

/** The same for the ear: every tenth page, or nobody could follow. */
function spokenOf({ what, done, all }: Progress, isMaking: boolean): string {
  if (!isMaking) return all === 0 ? '' : `Looking through ${counted(all, 'note')}…`
  const tens = Math.floor(done / 10) * 10
  return tens === 0 ? 'Making the website…' : `${what === 'pages' ? 'Page' : 'File'} ${tens} of ${all}`
}

function Work({ progress, isMaking }: { progress: Progress; isMaking: boolean }): JSX.Element {
  return (
    <div className="website-work" aria-hidden="true">
      <span>{shownOf(progress, isMaking)}</span>
      <progress max={Math.max(progress.all, 1)} value={progress.done} />
    </div>
  )
}

export function WebsiteDialog({ detail, onClose }: OverlayProps): JSX.Element | null {
  const id = useId()
  const notes = useAppStore((state) => state.notes)
  const settings = useAppStore((state) => state.settings)
  const epoch = useAppStore((state) => state.vaultEpoch)
  const [started] = useState(epoch)
  const [chosen, setChosen] = useState(() => startWith((detail as WebsiteRequest).folder))
  const website = useWebsite(chosen)
  const { looking, making, problem, canTry, made, stopped, outdated, ready } = website
  // Never the lists of the folder chosen before under the name of this one.
  const seen = website.seen?.choices.folder === chosen.folder ? website.seen : null
  const linked = useRef<HTMLElement>(null)
  const state = useRef<HTMLDivElement>(null)
  const { folder, name, first, list, outside, words, lang } = chosen

  // The notes of the vault before are no longer on this screen, and not to be published from here.
  const isGone = epoch !== started
  const wasMaking = useRef(false)
  useEffect(() => void (wasMaking.current = making !== null))
  useEffect(() => {
    if (!isGone) return
    if (wasMaking.current) store().pushToast('Another vault was opened, so no website was made.', 'info')
    onClose()
  }, [isGone, onClose])

  // What came of a press at the foot may be written far above it.
  useEffect(() => {
    if (problem !== null || stopped) state.current?.scrollIntoView({ block: 'nearest' })
  }, [problem, stopped])

  const { pages, aside } = useMemo(
    () => notesIn(folder),
    // The two are read in there.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [notes, settings, folder],
  )
  const folders = useMemo(() => {
    const all = new Set([folder])
    for (const path of notes.keys()) for (let dir = dirName(path); dir !== ''; dir = dirName(dir)) all.add(dir)
    all.delete('')
    return [...all].sort((a, b) => a.localeCompare(b, 'en'))
  }, [notes, folder])
  // Deleted or renamed since it was chosen: the website begins with the list then, and this says so.
  useEffect(() => {
    if (first !== null && !pages.includes(first)) setChosen((now) => ({ ...now, first: null }))
  }, [first, pages])
  if (isGone) return null

  const choose = (change: Partial<Chosen>): void => {
    const next = { ...chosen, ...change }
    setChosen(next)
    // Read again each time: another window may have made a website meanwhile.
    saveVaultList('websites', store().listsOf, withChosen(loadVaultList('websites', store().listsOf), next))
  }

  const isBusy = making !== null
  const plan = seen?.plan ?? null
  const links = plan?.private ?? []
  const isEmpty = pages.length === 0

  const title = `Make a website of ${folder === '' ? 'the whole vault' : `"${folder.slice(folder.lastIndexOf('/') + 1)}"`}`
  /** While it is being made the way out is *Stop*; what was chosen is still there after it. */
  const leave = isBusy ? website.stop : onClose

  const said = making
    ? spokenOf(making, true)
    : looking
      ? spokenOf(looking, false)
      : made
        ? `Made "${made.name}" with ${counted(made.pages, 'page')}.`
        : stopped
          ? 'Stopped. No zip was made.'
          : plan && problem === null
            ? `${sumOf(plan)}.${links.length > 0 ? ` ${linkedNotPublished(links)}.` : ''}`
            : ''

  const toTheList = (): void => {
    linked.current?.closest('details')?.setAttribute('open', '')
    linked.current?.scrollIntoView({ block: 'start' })
    linked.current?.focus({ preventScroll: true })
  }

  const footer = made ? (
    <>
      <button type="button" className="btn btn-ghost" onClick={website.back}>
        Back to the choices
      </button>
      <button type="button" className="btn btn-primary" key="go" onClick={onClose}>
        Close
      </button>
    </>
  ) : (
    <>
      {/* Down here it is in sight wherever one has scrolled to. */}
      {making ? (
        <Work progress={making} isMaking />
      ) : outdated ? (
        <span className="website-reminder">The notes have changed</span>
      ) : (
        links.length > 0 &&
        !canTry && (
          <button type="button" className="website-reminder" onClick={toTheList}>
            {linkedNotPublished(links)}
          </button>
        )
      )}
      <button type="button" className="btn btn-ghost" onClick={leave}>
        {isBusy ? 'Stop' : 'Cancel'}
      </button>
      {canTry && !isBusy ? (
        <button type="button" className="btn btn-primary" key="go" onClick={website.lookAgain}>
          {problem !== null ? 'Try again' : 'Look again'}
        </button>
      ) : (
        <button type="button" className="btn btn-primary" key="go" aria-disabled={!ready} onClick={website.make}>
          {isBusy ? 'Making the zip…' : links.length > 0 ? 'Make the zip anyway' : 'Make the zip'}
        </button>
      )}
    </>
  )

  return (
    <Modal open title={title} onClose={leave} width={680} footer={footer}>
      <div className="website">
        {/* There from the start, or its words are not always read out. */}
        <p className="website-spoken" role="status">
          {said}
        </p>
        {made ? (
          <div className="website-made">
            <Icon name="check" size={20} />
            <p>
              <strong>
                Made "{made.name}" with {counted(made.pages, 'page')}.
              </strong>
            </p>
            <p>It is where your browser puts what you download. Unpack it, and open index.html to look at it before you put it anywhere.</p>
            <p>Replace the whole folder on your website each time. Pages you deleted here stay there otherwise.</p>
          </div>
        ) : (
          <>
            <p className="website-about">SpaceLink makes a zip with plain web pages. Put them where you like. Nothing is sent anywhere.</p>

            <fieldset className="website-choices" disabled={isBusy}>
              <legend className="website-spoken">What to make</legend>
              <label htmlFor={`${id}-folder`}>Folder</label>
              <select
                id={`${id}-folder`}
                className="select"
                value={folder}
                onChange={(event) => setChosen(startWith(event.currentTarget.value))}
              >
                <option value="">The whole vault</option>
                {folders.map((one) => (
                  <option key={one} value={one}>
                    {one}
                  </option>
                ))}
              </select>
              <label htmlFor={`${id}-name`}>Name of the website</label>
              <input
                id={`${id}-name`}
                className="input"
                value={name}
                maxLength={120}
                autoComplete="off"
                onChange={(event) => choose({ name: event.currentTarget.value })}
                // A website has to be called something.
                onBlur={() => name.trim() === '' && choose({ name: siteTitle(folder, store().vaultName) })}
              />
              <label htmlFor={`${id}-first`}>First page</label>
              <select
                id={`${id}-first`}
                className="select"
                value={first ?? ''}
                onChange={(event) => choose({ first: event.currentTarget.value || null })}
              >
                <option value="">A list of all pages</option>
                {pages.slice(0, MAX_PAGES).map((path) => (
                  <option key={path} value={path}>
                    {inside(path, folder)}
                  </option>
                ))}
              </select>
              <div className="website-ticks">
                <label>
                  <input type="checkbox" checked={list} onChange={(event) => choose({ list: event.currentTarget.checked })} />
                  <span>A list of all pages on every page</span>
                </label>
                {list && pages.length > MANY_PAGES && (
                  <p>
                    With {pages.length.toLocaleString('en')} pages this list is most of what the website weighs, since every page has all of it. Take
                    it off to make the website much smaller. The links in your notes work without it.
                  </p>
                )}
                {(outside || (plan !== null && plan.outside.length > 0)) && (
                  <label>
                    <input type="checkbox" checked={outside} onChange={(event) => choose({ outside: event.currentTarget.checked })} />
                    <span>
                      Take along files from outside this folder
                      {plan !== null && ` (${plan.outside.length.toLocaleString('en')})`}
                    </span>
                  </label>
                )}
              </div>
              <details className="website-more">
                <summary>More</summary>
                <label htmlFor={`${id}-lang`}>Language of the text</label>
                <input
                  id={`${id}-lang`}
                  className="input"
                  value={lang}
                  maxLength={35}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={!isLanguage(lang)}
                  aria-describedby={`${id}-lang-about`}
                  onChange={(event) => choose({ lang: event.currentTarget.value.trim() })}
                />
                <p id={`${id}-lang-about`}>
                  {isLanguage(lang)
                    ? 'It tells screen readers how to say the words.'
                    : 'Write a short code, such as en, id or de-AT. The pages say en otherwise.'}
                </p>
              </details>
            </fieldset>

            {/* What is on the way, how large it gets, or what is wrong. */}
            <div className="website-state" ref={state}>
              {looking ? (
                <Work progress={looking} isMaking={false} />
              ) : problem !== null ? (
                <p className="website-problem" role="alert">
                  {problem}
                  {!canTry &&
                    (plan !== null && list && pages.length > MANY_PAGES
                      ? ' Take off the list of all pages on every page, which is a large part of it, or choose a smaller folder.'
                      : ' Choose a smaller folder.')}
                </p>
              ) : outdated ? (
                <p className="website-problem" role="alert">
                  The notes have changed since they were looked through. Look through them once more.
                </p>
              ) : (
                <p>
                  {isEmpty ? 'There is no note in this folder that can be published.' : plan && sumOf(plan)}
                  {stopped && <span> Stopped. No zip was made.</span>}
                </p>
              )}
            </div>

            {plan !== null && !isEmpty && (
              <section className="website-look" aria-labelledby={`${id}-look`} aria-busy={looking !== null}>
                <h3 id={`${id}-look`}>Look at this first</h3>
                {plan.unread.length > 0 && (
                  <details className="website-line" open>
                    <summary>{counted(plan.unread.length, 'file')} could not be read</summary>
                    <ul className="website-list">
                      {plan.unread.map((path) => (
                        <li key={path}>{inside(path, folder)}</li>
                      ))}
                    </ul>
                  </details>
                )}
                {links.length > 0 ? (
                  <Linked key={folder} plan={plan} folder={folder} words={words} isFixed={isBusy} onWords={(value) => choose({ words: value })} heading={linked} />
                ) : (
                  <p className="website-fine">
                    <Icon name="check" size={16} /> Every note that these pages link to is published too.
                  </p>
                )}
                <Rest plan={plan} choices={seen!.choices} aside={aside} />
                <p>
                  What you typed goes along as it stands. The name of a private note that is written as plain words, in a table, a formula or
                  in code is not a link, and is not on these lists. Its address, such as Work/Plan.md, is. Properties and comments stay out.
                </p>
              </section>
            )}
            <p className="website-everybody">
              Everyone who can open the website can read these pages. Others may not be allowed to read these notes here.
            </p>
          </>
        )}
      </div>
    </Modal>
  )
}

export default WebsiteDialog
