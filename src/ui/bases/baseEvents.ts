/** SpaceLink — what the commands ask of the base on the screen. Part of the first download, so names only. */
export const BASE_EVENT = 'spacelink:base'

export type BaseRequest = 'add-view' | 'copy'

export const askBase = (request: BaseRequest): void =>
  void window.dispatchEvent(new CustomEvent<BaseRequest>(BASE_EVENT, { detail: request }))
