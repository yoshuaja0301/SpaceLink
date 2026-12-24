import { afterEach, expect, it, vi } from 'vitest'

import { downloadBlob, downloadFile } from './download'

const [make, revoke] = [URL.createObjectURL, URL.revokeObjectURL]
afterEach(() => {
  Object.assign(URL, { createObjectURL: make, revokeObjectURL: revoke })
  vi.restoreAllMocks()
})

it('hands a text or a blob to the browser under its name', async () => {
  const given: Blob[] = []
  const names: string[] = []
  Object.assign(URL, { createObjectURL: (blob: Blob) => `blob:${given.push(blob)}`, revokeObjectURL: vi.fn() })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    names.push(`${this.download} ${this.href}`)
  })
  const zip = new Blob([new Uint8Array([80, 75])], { type: 'application/zip' })
  expect(downloadBlob('Garden.zip', zip)).toBe(true)
  expect(downloadFile('a.txt', 'é', 'text/plain')).toBe(true)
  expect(names).toEqual(['Garden.zip blob:1', 'a.txt blob:2'])
  expect(given[0]).toBe(zip)
  expect(given[1]!.type).toBe('text/plain;charset=utf-8')
  expect(given[1]!.size).toBe(2)
  await vi.waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2))
  expect(document.querySelector('a')).toBeNull()
})

it('says so when the browser refuses', () => {
  Object.assign(URL, { createObjectURL: () => { throw new Error('No.') } })
  expect(downloadBlob('a.zip', new Blob([]))).toBe(false)
  Object.assign(URL, { createObjectURL: undefined })
  expect(downloadFile('a.txt', 'a', 'text/plain')).toBe(false)
})
