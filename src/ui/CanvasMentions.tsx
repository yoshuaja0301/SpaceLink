/** SpaceLink — in the backlinks: the cards of canvases that show the note, or link to it in their text. */
import type { JSX } from 'react'
import { memo, useEffect, useMemo, useState } from 'react'

import { leadTo, useCanvasLinks } from '../state/canvasLinks'
import type { CanvasLink } from '../state/canvasLinks'
import { plainName, useAppStore } from '../state/store'
import type { NotePath } from '../types'
import { Section, ShowMore, splitContext } from './BacklinksPanel'
import { Icon } from './Icon'
import { useRested } from './useRested'

const COLLAPSE_KEY = 'spacelink.canvasMentionsCollapsed'
const SHOWN = 20
const STEP = 200

function loadCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSE_KEY) === 'true'
  } catch {
    return false
  }
}

const openCard = ({ canvas, node }: CanvasLink): void => useAppStore.getState().openFile(canvas, { subpath: node })

function Words({ link }: { link: CanvasLink }): JSX.Element {
  // What a card shows is this very note, or a part of it.
  if (link.kind === 'file') return <>{`Shown on a card ${link.context.slice(link.target.length)}`.trim()}</>
  const { before, match, after } = splitContext(link.context, link.target)
  return (
    <>
      {before}
      {match && <mark className="backlink-match">{match}</mark>}
      {after}
    </>
  )
}

function OneCanvas({ path, links }: { path: NotePath; links: readonly CanvasLink[] }): JSX.Element {
  const [shown, setShown] = useState(SHOWN)
  return (
    <div className="backlink-group">
      <button type="button" className="nav-item" title={path} onClick={() => useAppStore.getState().openFile(path)}>
        <Icon name="canvas" size={13} />
        <span className="nav-item-title">{plainName(path)}</span>
        <span className="tag-count">{links.length}</span>
      </button>
      {links.slice(0, shown).map((link, at) => (
        <button type="button" className="backlink-context" key={at} title="Go to this card" onClick={() => openCard(link)}>
          <Words link={link} />
        </button>
      ))}
      <ShowMore total={links.length} showing={shown} onClick={() => setShown(shown + STEP)} />
    </div>
  )
}

const said = (count: number, one: string, many: string): string => (count === 1 ? `1 canvas ${one}` : `${count} canvases ${many}`)

export interface CanvasMentionsProps {
  path: NotePath
  /** How many there are, for the number at the top of the pane. */
  onCount: (count: number) => void
}

/** Drawn again only for what it reads itself: the pane around it is, with every letter that is typed. */
export const CanvasMentions = memo(function CanvasMentions({ path, onCount }: CanvasMentionsProps): JSX.Element | null {
  const { links, left, failed } = useCanvasLinks()
  const epoch = useAppStore((state) => state.vaultEpoch)
  const index = useRested(useAppStore((state) => state.index), epoch)
  const attachments = useAppStore((state) => state.attachments)
  const [collapsed, setCollapsed] = useState(loadCollapsed)

  const groups = useMemo(() => {
    const byCanvas = new Map<NotePath, CanvasLink[]>()
    for (const link of leadTo(links, path, index, attachments)) {
      const group = byCanvas.get(link.canvas)
      if (group) group.push(link)
      else byCanvas.set(link.canvas, [link])
    }
    return [...byCanvas].sort(([a], [b]) => plainName(a).localeCompare(plainName(b)) || a.localeCompare(b))
  }, [links, path, index, attachments])
  const count = groups.reduce((total, [, all]) => total + all.length, 0)

  useEffect(() => {
    onCount(count)
    return () => onCount(0)
  }, [count, onCount])

  if (count === 0 && left === 0 && failed === 0) return null
  const toggle = (): void => {
    setCollapsed(!collapsed)
    try {
      localStorage.setItem(COLLAPSE_KEY, String(!collapsed))
    } catch {
      /* private mode: it just opens again next time */
    }
  }
  return (
    <Section title="In canvases" count={count} collapsed={collapsed} onToggle={toggle}>
      {groups.map(([canvas, all]) => (
        <OneCanvas key={`${path} ${canvas}`} path={canvas} links={all} />
      ))}
      {(left > 0 || failed > 0) && (
        <div className="empty-state">
          {left > 0 && <p>{`${said(left, 'is', 'are')} too large to look through.`}</p>}
          {failed > 0 && <p>{`${said(failed, 'could', 'could')} not be read. Check the connection and open this list again.`}</p>}
        </div>
      )}
    </Section>
  )
})

export default CanvasMentions
