import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  COMPOSE_EVENT,
  PREVIEW_EVENT,
  SLIDES_EVENT,
  TEMPLATE_EVENT,
  WORKSPACES_EVENT,
  askForPreview,
  askForTemplate,
  askToCompose,
  openWorkspaces,
  startSlides,
} from './ask'
import type { OverlayProps } from './Overlays'
import { Overlays } from './Overlays'

const shown = vi.hoisted(() => vi.fn())
const stub = (name: string) => ({
  default: ({ detail }: OverlayProps): null => {
    shown(name, detail)
    return null
  },
})
vi.mock('./TemplatePicker', () => stub('TemplatePicker'))
vi.mock('./NoteComposer', () => stub('NoteComposer'))
vi.mock('./Slides', () => stub('Slides'))
vi.mock('./WorkspacesDialog', () => stub('WorkspacesDialog'))

afterEach(() => {
  cleanup()
  shown.mockClear()
})

describe('asking for a dialog', () => {
  it.each([
    [TEMPLATE_EVENT, 'TemplatePicker', () => askForTemplate({ paneId: 'p1' }), { paneId: 'p1' }],
    [COMPOSE_EVENT, 'NoteComposer', () => askToCompose({ mode: 'extract', path: 'A.md' }), { mode: 'extract', path: 'A.md' }],
    [SLIDES_EVENT, 'Slides', () => startSlides({ path: 'A.md' }), { path: 'A.md' }],
    [WORKSPACES_EVENT, 'WorkspacesDialog', openWorkspaces, null],
  ])('%s opens %s', async (_event, name, ask, detail) => {
    render(<Overlays />)
    await act(async () => ask())
    await vi.waitFor(() => expect(shown).toHaveBeenCalledWith(name, detail))
  })
})

describe('askForPreview', () => {
  it('says what the link around an element leads to, and where it was written', () => {
    const heard = vi.fn()
    window.addEventListener(PREVIEW_EVENT, heard)
    document.body.innerHTML = '<p>no link</p><a data-preview="Plan#Risks" data-preview-from="Home.md"><b>Plan</b></a>'
    askForPreview(document.querySelector('p'))
    expect(heard).not.toHaveBeenCalled()
    askForPreview(document.querySelector('b'))
    const anchor = document.querySelector('a')
    expect((heard.mock.calls[0]![0] as CustomEvent).detail).toEqual({ target: 'Plan#Risks', from: 'Home.md', anchor })
    window.removeEventListener(PREVIEW_EVENT, heard)
    document.body.innerHTML = ''
  })
})
