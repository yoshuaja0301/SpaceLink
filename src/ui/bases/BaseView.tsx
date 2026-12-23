/**
 * SpaceLink — a base on the screen: in its own tab, or inside a note.
 *
 * The file is read here; `useBase` runs the view and does the work, and a
 * layout draws it. The layouts for cards, a board and a calendar are fetched
 * when a view first asks for one.
 */
import type { ComponentType, JSX, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Suspense, lazy, useEffect, useRef, useState } from 'react'

import type { BaseModel } from '../../core/bases/types'
import { useDocument } from '../../state/documents'
import { plainName, useAppStore } from '../../state/store'
import type { NotePath, Tab } from '../../types'
import { Guard } from '../Guard'
import { TextFileView } from '../TextFileView'
import { BASE_EVENT } from './baseEvents'
import type { BaseRequest } from './baseEvents'
import { BaseToolbar, copyView } from './BaseToolbar'
import type { BasePanel } from './BaseToolbar'
import type { LayoutProps } from './layoutProps'
import { ListLayout } from './ListLayout'
import { TableLayout } from './TableLayout'
import { useBase, useBaseText } from './useBase'
import type { UseBase } from './useBase'
import { WebPictures } from './webPictures'

const LAYOUTS: Readonly<Record<string, ComponentType<LayoutProps>>> = {
  cards: lazy(() => import('./layouts/CardsLayout').then((m) => ({ default: m.CardsLayout }))),
  kanban: lazy(() => import('./layouts/BoardLayout').then((m) => ({ default: m.BoardLayout }))),
  'spacelink-calendar': lazy(() => import('./layouts/CalendarLayout').then((m) => ({ default: m.CalendarLayout }))),
}

export interface BaseViewProps {
  path: NotePath
  paneId: string
  /** The name of the view to show. Without it, the one last chosen here, or the first. */
  subpath?: string
}

/** Exactly one of `path` and `text`. */
export interface BaseEmbedProps {
  /** The `.base` file that is embedded. */
  path?: NotePath
  /** The text of a code block that is a base by itself. Changes to it are not kept. */
  text?: string
  viewName?: string
  /** The file it is shown in, which is what `this` means in it. */
  self: NotePath
}

interface ScreenProps extends UseBase {
  name: string
  /** Which base it is: its path, or where its block stands. */
  of: string
  /** Why changes are on this screen only, once there are some. */
  notKept: string | undefined
  onText?(): void
}

function Screen({ name, of, notKept, onText, ...options }: ScreenProps): JSX.Element {
  const base = useBase(options)
  const { drawn: layout, all, query } = base
  const { view, result } = layout
  const [panel, setPanel] = useState<BasePanel | null>(null)

  const { paneId } = options
  const latest = useRef(base)
  latest.current = base
  useEffect(() => {
    if (paneId === undefined) return undefined
    const asked = (event: Event): void => {
      // Two panes can show a base; the command is about the one that is worked in.
      if (useAppStore.getState().activePaneId !== paneId) return
      if ((event as CustomEvent<BaseRequest>).detail === 'copy') void copyView(latest.current)
      else setPanel('views')
    }
    window.addEventListener(BASE_EVENT, asked)
    return () => window.removeEventListener(BASE_EVENT, asked)
  }, [paneId])

  /** Undo, for every view. The table has it from its own keys, and stops them there. */
  const onKeyDown = (event: ReactKeyboardEvent): void => {
    if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'z' || event.defaultPrevented) return
    // What is typed in a field has an undo of its own, and so has a question in front.
    if ((event.target as Element).closest('input:not([type="checkbox"]), textarea, select, [role="dialog"]')) return
    event.preventDefault()
    event.stopPropagation()
    void base.undo()
  }

  const Layout = LAYOUTS[view.type]
  const known = Layout !== undefined || view.type === 'table' || view.type === 'list'
  const none = result.shown === 0
  // These have places to put a note in, with or without one.
  const hasPlaces = view.type === 'kanban' || view.type === 'spacelink-calendar'

  const empty = (
    <div className="base-empty" role="status">
      <p>No files match.</p>
      {all.shown > 0 && query !== '' ? (
        <button type="button" className="btn" onClick={() => base.setQuery('')}>
          Clear the search
        </button>
      ) : (
        <button type="button" className="btn" onClick={() => setPanel('filter')}>
          Change the filter
        </button>
      )}
    </div>
  )

  let body: JSX.Element
  if (Layout) {
    body = (
      <Guard key={view.type}>
        <Suspense fallback={<div className="base-empty">Loading…</div>}>
          <Layout {...layout} />
        </Suspense>
      </Guard>
    )
  } else if (view.order.length === 0) {
    body = (
      <div className="base-empty" role="status">
        <p>Choose what to show under Properties.</p>
      </div>
    )
  } else if (view.type === 'list') body = <ListLayout key={layout.viewIndex} {...layout} />
  else body = <TableLayout key={layout.viewIndex} {...layout} onUndo={() => void base.undo()} onClear={(cells) => void base.clear(cells)} />

  return (
    <>
      <BaseToolbar base={base} name={name} panel={panel} onPanel={setPanel} {...(onText ? { onText } : {})} />
      {!known && (
        <p className="base-notice" role="status">
          This view is a "{view.type}" view. SpaceLink shows it as a table and leaves it as it is.
        </p>
      )}
      {base.missing !== undefined && (
        <p className="base-notice" role="status">
          There is no view called "{base.missing}" in this base.
        </p>
      )}
      {notKept !== undefined && (
        <p className="base-notice" role="status">
          {notKept}
        </p>
      )}
      {all.problems.map((problem) => (
        <p key={problem} className="base-notice is-wrong" role="status">
          {problem}
        </p>
      ))}
      <div
        className="base-body"
        // So that a press anywhere in it, also on a card that takes no focus, brings the keys here.
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <WebPictures of={of} formulas={layout.model.formulas}>
          {none && (!hasPlaces || query !== '') ? empty : body}
        </WebPictures>
      </div>
    </>
  )
}

/** The warnings of the file, and the base itself once it can be read. */
export function BaseView({ path, paneId, subpath }: BaseViewProps): JSX.Element {
  const base = useBaseText({ path })
  const { read } = base
  if (read === null) return <TextFileView path={path} paneId={paneId} />
  if (!read.ok) return <TextFileView path={path} paneId={paneId} problem={{ line: read.line, message: read.message }} />
  return (
    <section className="base" aria-label={plainName(path)}>
      <Warnings of={read.warnings} />
      <Screen
        path={path}
        of={path}
        self={path}
        name={plainName(path)}
        model={read.model}
        change={base.change}
        notKept={base.changedHere ? base.onlyHere : undefined}
        paneId={paneId}
        {...(subpath === undefined || subpath === '' ? {} : { wanted: subpath })}
        // The tab says which view it shows, so that a link to it and a reload find it again.
        onView={(name) => useAppStore.getState().openFile(path, { paneId, subpath: name })}
        onText={() => {
          const store = useAppStore.getState()
          // The mode is that of the active pane, so claim it first.
          store.setActivePane(paneId)
          store.setViewMode('edit')
        }}
      />
    </section>
  )
}

export function BaseEmbed(props: BaseEmbedProps): JSX.Element {
  const message = (text: string): JSX.Element => (
    <div className="base is-embed">
      <p className="base-notice" role="status">
        {text}
      </p>
    </div>
  )
  // Two that show each other would never end.
  if (props.self.toLowerCase().endsWith('.base')) return message('A base inside a base is not shown.')
  return <Embedded {...props} message={message} />
}

function Embedded({ path, text, viewName, self, message }: BaseEmbedProps & { message(text: string): JSX.Element }): JSX.Element {
  const base = useBaseText(path === undefined ? { text: text ?? '' } : { path })
  const { status, error } = useDocument(path ?? '')
  const name = path === undefined ? 'This base' : `“${plainName(path)}”`
  if (base.read === null) {
    if (status === 'missing') return message(`${name} is not in this vault any more.`)
    if (status === 'failed') return message(`${name} could not be opened. ${error ?? ''}`.trim())
    return message('Loading…')
  }
  if (!base.read.ok) return message(`${name} could not be read. Line ${base.read.line}: ${base.read.message}`)
  const model: BaseModel = base.read.model
  return (
    <section className="base is-embed" aria-label={path === undefined ? 'Base' : plainName(path)}>
      <Warnings of={base.read.warnings} />
      <Screen
        self={self}
        of={path ?? `${self}#`}
        name={path === undefined ? plainName(self).replace(/\.md$/i, '') : plainName(path)}
        model={model}
        change={base.change}
        notKept={base.changedHere ? base.onlyHere : undefined}
        {...(viewName === undefined || viewName === '' ? {} : { wanted: viewName })}
      />
    </section>
  )
}

function Warnings({ of }: { of: readonly string[] }): JSX.Element | null {
  if (of.length === 0) return null
  return (
    <>
      {of.map((warning) => (
        <p key={warning} className="base-notice" role="status">
          {warning}
        </p>
      ))}
    </>
  )
}

/** What the shell draws for a tab. */
export function BaseTab({ tab, paneId }: { tab: Tab; paneId: string }): JSX.Element {
  return <BaseView path={tab.path ?? ''} paneId={paneId} {...(tab.subpath === undefined ? {} : { subpath: tab.subpath })} />
}
