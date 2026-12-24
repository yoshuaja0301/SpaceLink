/** SpaceLink — what the commands ask of the canvas on the screen. Part of the first download, so names only. */
export const CANVAS_EVENT = 'spacelink:canvas'

export type CanvasRequest = 'picture'

export const askCanvas = (request: CanvasRequest): void =>
  void window.dispatchEvent(new CustomEvent<CanvasRequest>(CANVAS_EVENT, { detail: request }))
