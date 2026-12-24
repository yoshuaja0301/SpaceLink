/**
 * SpaceLink — the graph view.
 *
 * A canvas rendering of the vault's link graph: notes as circles, links as
 * lines, tags, unresolved links and canvases as optional extra nodes. The component
 * itself is deliberately thin — it turns store state into `GraphData`, renders
 * the controls, and hands the canvas to `useGraphCanvas`, which owns the
 * simulation, the painting and every pointer/keyboard gesture.
 *
 * Two shapes are supported by the same component:
 *
 *  - the full-tab graph (`local: false`) — the whole vault;
 *  - the local graph (`local: true`) — the current note plus everything within
 *    N hops, with N adjustable from the controls.
 *
 * `compact` drops the chrome for the sidebar embedding.
 */
import type { ChangeEvent, JSX } from 'react'
import { memo, useCallback, useMemo, useState } from 'react'

import type { AppState } from '../state/store'
import type { GraphData, Note, NotePath, VaultIndex } from '../types'
import { buildGraphData, isCanvasNode } from '../core/graph/index'
import type { GraphOptions } from '../core/graph/index'
import { endOfLink, useCanvasLinks } from '../state/canvasLinks'
import type { CanvasLinks } from '../state/canvasLinks'
import { useAppStore } from '../state/store'
import { useGraphCanvas } from './graph/useGraphCanvas'
import { useRested } from './useRested'

/** Hops shown around the focused note in a local graph, before the user changes it. */
const DEFAULT_LOCAL_DEPTH = 1
const MIN_LOCAL_DEPTH = 1
const MAX_LOCAL_DEPTH = 5

/** Slider ranges. Repulsion is shown as a positive magnitude of a negative charge. */
const LINK_DISTANCE_MIN = 20
const LINK_DISTANCE_MAX = 220
const REPULSION_MIN = 20
const REPULSION_MAX = 600

/** Zoom multiplier for the +/- buttons. */
const ZOOM_BUTTON_STEP = 1.3

export interface GraphViewProps {
  /** Note the graph centres on. Defaults to the active note. */
  focusPath?: NotePath | null
  /** Restrict the graph to `focusPath` and everything within N hops. */
  local?: boolean
  /** Drop the controls and legend (used by the sidebar embedding). */
  compact?: boolean
}

/** Path of the note in the active tab, or null when the tab is not a note. */
function selectActivePath(state: AppState): NotePath | null {
  const pane = state.panes.find((candidate) => candidate.id === state.activePaneId)
  if (!pane) return null
  return pane.tabs.find((tab) => tab.id === pane.activeTabId)?.path ?? null
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * A cheap fingerprint of everything `buildGraphData` turns into a node or an
 * edge: every note path, every link leaving it (the resolved target, or the
 * text of one that resolves to nothing) and every tag membership. One linear
 * pass over the same data the build would read — no per-link vault scans.
 *
 * Editing prose replaces both `notes` and `index` on every character but
 * leaves this string alone, which is the point: an unchanged signature lets
 * the memo below hand back the very same `GraphData` object, and only a new
 * object reaches `ForceLayout.setData` — the call that reheats the simulation
 * and makes a settled graph jump.
 *
 * Node labels (a note's title) are deliberately left out: a retitled note
 * picks its new label up the next time the link structure moves, which is a
 * better trade than restarting the layout on every keystroke in a heading.
 * Every part carries a type prefix, so a path can never read as a link target.
 */
function graphSignature(notes: Map<NotePath, Note>, index: VaultIndex): string {
  const parts: string[] = []
  for (const path of notes.keys()) {
    parts.push(`.${path}`)
    for (const edge of index.outgoing.get(path) ?? []) {
      parts.push(edge.to === null ? `?${edge.targetText}` : `>${edge.to}`)
    }
  }
  for (const [tag, paths] of index.tags) parts.push(`#${tag}:${paths.join(',')}`)
  return parts.join('\n')
}

/** The canvases and where their cards lead, or undefined while they are not shown. The same object until one of them leads elsewhere. */
function useCanvasNodes(on: boolean, { links }: CanvasLinks): GraphOptions['canvases'] {
  const attachments = useAppStore((state) => state.attachments)
  const epoch = useAppStore((state) => state.vaultEpoch)
  const index = useRested(useAppStore((state) => state.index), epoch)
  const now = useMemo(() => {
    if (!on) return undefined
    // What the graph can show is a note or a canvas: a link to a picture needs no looking up.
    const files = attachments.filter(({ path }) => /\.canvas$/i.test(path))
    const to = new Map<NotePath, NotePath[]>(files.map(({ path }) => [path, []]))
    for (const link of links) {
      const end = endOfLink(link, index, files)
      if (end !== null) to.get(link.canvas)?.push(end)
    }
    return [...to].map(([path, ends]) => ({ path, to: ends }))
  }, [on, attachments, links, index])
  const signature = useMemo(() => JSON.stringify(now), [now])
  // The index is another one after every pause in typing. The graph would be laid out anew each time.
  return useMemo(() => now, [signature])
}

const MOST_SPOKEN = 200

/** The drawing says nothing to a screen reader. That its nodes are of two kinds is said here. */
const SpokenCanvases = memo(function SpokenCanvases({ data }: { data: GraphData }): JSX.Element | null {
  const canvases = data.nodes.filter(isCanvasNode)
  if (canvases.length === 0) return null
  return (
    <ul className="finding-spoken" aria-label="Canvases in the graph">
      {canvases.slice(0, MOST_SPOKEN).map(({ id, label, degree }) => (
        <li key={id}>{`Canvas "${label}", ${plural(degree, 'link', 'links')}`}</li>
      ))}
      {canvases.length > MOST_SPOKEN && <li>{`and ${canvases.length - MOST_SPOKEN} more`}</li>}
    </ul>
  )
})

export function GraphView({ focusPath = null, local = false, compact = false }: GraphViewProps): JSX.Element {
  const notes = useAppStore((state) => state.notes)
  const index = useAppStore((state) => state.index)
  const showUnresolved = useAppStore((state) => state.settings.graphShowUnresolved)
  const showTags = useAppStore((state) => state.settings.graphShowTags)
  const showCanvases = useAppStore((state) => state.settings.graphShowCanvases)
  const linkDistance = useAppStore((state) => state.settings.graphLinkDistance)
  const charge = useAppStore((state) => state.settings.graphChargeStrength)
  const hoveredPath = useAppStore((state) => state.hoveredPath)
  const activePath = useAppStore(selectActivePath)

  const openPath = useAppStore((state) => state.openPath)
  const openFile = useAppStore((state) => state.openFile)
  const openView = useAppStore((state) => state.openView)
  const setHoveredPath = useAppStore((state) => state.setHoveredPath)
  const setSearchQuery = useAppStore((state) => state.setSearchQuery)
  const updateSettings = useAppStore((state) => state.updateSettings)
  const pushToast = useAppStore((state) => state.pushToast)

  const [depth, setDepth] = useState(DEFAULT_LOCAL_DEPTH)

  /** The note the graph revolves around: the explicit prop, else the active tab. */
  const centre = focusPath ?? activePath

  /**
   * `notes` and `index` are new objects after every keystroke anywhere in the
   * vault, so the model is keyed on the link structure instead of on their
   * identity. Both are still read from the current render, so the rebuilds
   * that do happen always see fresh data.
   */
  const cards = useCanvasLinks(showCanvases)
  const canvases = useCanvasNodes(showCanvases, cards)
  const signature = useMemo(() => graphSignature(notes, index), [notes, index])
  const data = useMemo(
    () =>
      buildGraphData(notes, index, {
        showUnresolved,
        showTags,
        canvases,
        focus: local && centre ? { path: centre, depth } : null,
      }),
    // `signature` deliberately stands in for `notes` and `index` here.
    [signature, showUnresolved, showTags, canvases, local, centre, depth],
  )

  /**
   * Node ids are not all note paths: `#tag` marks a tag node, `?target` an
   * unresolved link, and a canvas has its own path. A real note always wins the lookup, so a file whose name
   * happens to start with one of those characters still opens.
   */
  const handleOpen = useCallback(
    (id: string, newTab: boolean) => {
      if (notes.has(id)) {
        openPath(id, { newTab })
        return
      }
      const node = data.nodes.find((one) => one.id === id)
      if (node && isCanvasNode(node)) {
        openFile(id, { newTab })
        return
      }
      if (id.startsWith('#')) {
        // Tag nodes hand off to search rather than opening anything.
        setSearchQuery(`tag:${id.slice(1)}`)
        openView('search')
        return
      }
      const label = node?.label ?? id.replace(/^\?/, '')
      pushToast(`"${label}" has no note yet`, 'info')
    },
    [data, notes, openFile, openPath, openView, pushToast, setSearchQuery],
  )

  const handleHover = useCallback(
    (id: string | null) => {
      // Only real notes are worth broadcasting: the rest of the app highlights
      // by path, and a tag id would never match anything.
      setHoveredPath(id !== null && notes.has(id) ? id : null)
    },
    [notes, setHoveredPath],
  )

  const { containerRef, canvasRef, fit, zoomBy } = useGraphCanvas({
    data,
    linkDistance,
    charge,
    currentId: centre,
    hoveredId: hoveredPath,
    onHover: handleHover,
    onOpen: handleOpen,
  })

  const summary = `${plural(data.nodes.length, 'node', 'nodes')} · ${plural(data.edges.length, 'link', 'links')}`

  const onLinkDistance = (event: ChangeEvent<HTMLInputElement>): void => {
    updateSettings({ graphLinkDistance: Number(event.target.value) })
  }
  const onRepulsion = (event: ChangeEvent<HTMLInputElement>): void => {
    // The slider is a magnitude; the stored charge is negative.
    updateSettings({ graphChargeStrength: -Number(event.target.value) })
  }

  return (
    <div className={compact ? 'graph-view is-compact' : 'graph-view'} ref={containerRef}>
      <canvas
        ref={canvasRef}
        className="graph-canvas"
        tabIndex={0}
        role="application"
        aria-label={`Knowledge graph — ${summary}`}
      />
      <SpokenCanvases data={data} />

      {!compact && (
        <div className="graph-controls">
          <label>
            <span>Show unresolved</span>
            <input
              type="checkbox"
              className="switch"
              checked={showUnresolved}
              onChange={(event) => updateSettings({ graphShowUnresolved: event.target.checked })}
            />
          </label>
          <label>
            <span>Show tags</span>
            <input
              type="checkbox"
              className="switch"
              checked={showTags}
              onChange={(event) => updateSettings({ graphShowTags: event.target.checked })}
            />
          </label>
          <label>
            <span>Show canvases</span>
            <input
              type="checkbox"
              className="switch"
              checked={showCanvases}
              onChange={(event) => updateSettings({ graphShowCanvases: event.target.checked })}
            />
          </label>

          <div className="graph-field">
            <span>Link distance</span>
            <input
              type="range"
              className="slider"
              aria-label="Link distance"
              min={LINK_DISTANCE_MIN}
              max={LINK_DISTANCE_MAX}
              step={5}
              value={clamp(Math.round(linkDistance), LINK_DISTANCE_MIN, LINK_DISTANCE_MAX)}
              onChange={onLinkDistance}
            />
          </div>
          <div className="graph-field">
            <span>Repulsion</span>
            <input
              type="range"
              className="slider"
              aria-label="Repulsion"
              min={REPULSION_MIN}
              max={REPULSION_MAX}
              step={10}
              value={clamp(Math.round(Math.abs(charge)), REPULSION_MIN, REPULSION_MAX)}
              onChange={onRepulsion}
            />
          </div>

          {local && (
            <div className="graph-field">
              <span>Depth</span>
              <button
                type="button"
                className="btn btn-ghost"
                aria-label="Decrease depth"
                disabled={depth <= MIN_LOCAL_DEPTH}
                onClick={() => setDepth((current) => Math.max(MIN_LOCAL_DEPTH, current - 1))}
              >
                −
              </button>
              <span className="graph-depth">{depth}</span>
              <button
                type="button"
                className="btn btn-ghost"
                aria-label="Increase depth"
                disabled={depth >= MAX_LOCAL_DEPTH}
                onClick={() => setDepth((current) => Math.min(MAX_LOCAL_DEPTH, current + 1))}
              >
                +
              </button>
            </div>
          )}

          <div className="graph-field">
            <button type="button" className="btn btn-ghost" aria-label="Zoom out" onClick={() => zoomBy(1 / ZOOM_BUTTON_STEP)}>
              −
            </button>
            <button type="button" className="btn" onClick={fit}>
              Fit
            </button>
            <button type="button" className="btn btn-ghost" aria-label="Zoom in" onClick={() => zoomBy(ZOOM_BUTTON_STEP)}>
              +
            </button>
          </div>

          <span className="graph-counts">{summary}</span>
          {showCanvases && cards.state === 'reading' && <span className="graph-counts" role="status">Reading the canvases…</span>}
          {cards.left > 0 && (
            <span className="graph-counts">{`${plural(cards.left, 'canvas is', 'canvases are')} too large to look through.`}</span>
          )}
          {cards.failed > 0 && <span className="graph-counts">{`${plural(cards.failed, 'canvas', 'canvases')} could not be read.`}</span>}
          {data.nodes.length === 0 && <span className="graph-empty">Nothing to graph yet.</span>}
        </div>
      )}

      {!compact && (
        <div className="graph-legend">
          <span>Note</span>
          {showUnresolved && <span className="is-unresolved">Unresolved</span>}
          {showTags && <span className="is-tag">Tag</span>}
          {showCanvases && <span className="is-canvas">Canvas</span>}
        </div>
      )}
    </div>
  )
}

export default GraphView
