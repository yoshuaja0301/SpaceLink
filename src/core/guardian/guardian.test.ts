import { buildIndex } from '../graph/index'
import { DEMO_NOTES } from '../vault/demoVault'
import { groupsOf, inspect, inspectNow, type Finding, type Input } from './index'
import { measure } from './testing/measure'
import { FOURTH } from './testing/mixed'
import { FIRST, NOW, notesOf, SECOND, THIRD } from './testing/notes'
import type { Rule } from './types'

const inputOf = (texts: Record<string, string>, more: Partial<Input> = {}): Input => {
  const notes = notesOf(texts)
  return { notes, index: buildIndex(notes), now: NOW, ...more }
}
const look = (texts: Record<string, string>, more: Partial<Input> = {}): Finding[] => inspectNow(inputOf(texts, more)).findings
/** The sentences of one rule. */
const said = (rule: Rule, texts: Record<string, string>, more: Partial<Input> = {}): string[] =>
  look(texts, more).filter((finding) => finding.rule === rule).map(({ text }) => text)

const memory = (...lines: string[]): string => lines.map((line) => `- ${line}`).join('\n')
const talk = (day: string, title: string, text: string): Record<string, string> => ({
  [`Memory/Conversations/${day} ${title}.md`]: `---\ndate: ${day}\ntags: [conversation]\n---\n# ${title}\n\n${text}`,
})

describe('realistic notes in English and Indonesian', () => {
  // Nine of ten have to be worth the look. What is found now is held here, so that a change shows what it costs.
  it.each([
    ['first', FIRST, 31, 0, 0],
    ['second', SECOND, 45, 0, 1],
    ['third', THIRD, 27, 2, 1],
    ['fourth', FOURTH, 77, 10, 3],
  ] as const)('has at most the known false alarms in the %s set', (_name, set, right, wrong, missed) => {
    const found = measure(set)
    expect(found.wrong.map(({ text }) => text).slice(wrong)).toEqual([])
    expect(found.missed.slice(missed)).toEqual([])
    expect(found.right.length).toBeGreaterThanOrEqual(right)
  })

  it('finds nothing in the notes of the demo, where nothing is wrong', () => {
    expect(look({ ...DEMO_NOTES })).toEqual([])
    expect(look({ ...DEMO_NOTES }, { now: NOW + 200 * 86_400_000 })).toEqual([])
  })
})

describe('two values for the same thing', () => {
  it('tells which one is older when there are days', () => {
    const found = look({ 'Memory/Site.md': memory('2026-10-02 (Claude): Port: 8080', '2026-11-20 (Codex): Port: 9090') })
    expect(found).toMatchObject([{
      rule: 'same-key',
      text: '"Port" was 8080 on 2 Oct; the later line says 9090.',
      places: [{ path: 'Memory/Site.md', line: 1 }, { path: 'Memory/Site.md', line: 2 }],
    }])
    expect(found[0]!.id).toMatch(/^p-/)
  })

  it.each([
    ['two addresses of one server', '- Base URL: https://api.shop.example/v1\n- Base URL: https://api.shop.example/v2/'],
    ['another number of the same unit', '- Timeout: 30s\n- Timeout: 60 seconds'],
    ['another unit', '- Timeout: 30 seconds\n- Timeout: 30 minutes'],
    ['two names further apart', '- Hosting: Hetzner\n- Port: 22\n- Hosting: Netlify'],
    ['where a thing is', memory('2026-06-01 (Codex): Hosted: Hetzner', '2026-07-01 (Codex): Hosted: Vercel')],
    ['a no', '- Friday deploys: allowed\n- Friday deploys: not allowed'],
  ])('finds %s', (_name, text) => {
    expect(said('same-key', { 'Memory/A.md': text })).toHaveLength(1)
  })

  it('finds it in two notes when both name the thing', () => {
    expect(said('same-key', { 'Memory/Shop.md': '- Hosting: Hetzner', 'Memory/Servers.md': '- Shop hosting: Netlify' })).toHaveLength(1)
  })

  it.each([
    ['two servers', { 'Memory/S.md': '## A\n\n- Port: 22\n\n## B\n\n- Port: 23' }],
    ['two servers in a list', { 'Memory/S.md': '- A\n  - Port: 22\n- B\n  - Port: 23' }],
    ['two servers below labels', { 'Memory/S.md': 'Server A:\n\n- Port: 22\n\nServer B:\n\n- Port: 23' }],
    ['the lead of two projects', { 'Memory/A.md': '- Project lead: Budi', 'Memory/B.md': '- Project lead: Siti' }],
    ['the same said in more words', { 'Memory/A.md': '- Gudang: Bekasi\n- Gudang: Bekasi, dekat tol' }],
    ['a number written in two ways', { 'Memory/A.md': '- Harga: Rp 15.000\n- Harga: rp 15000' }],
    ['a date written in two ways', { 'Memory/A.md': '- Launch: 1 May 2027\n- Launch: 2027-05-01' }],
    ['what one may have two of', { 'Memory/A.md': '- Phone: 0812\n- Phone: 0813\n- Language: English\n- Language: Dutch' }],
    ['values for two cases', { 'Memory/A.md': '- Editor: Vim at work\n- Editor: Zed at home' }],
    ['an amount with and without its cents', { 'Memory/A.md': '- Harga: Rp 18.000\n- Harga: Rp18.000,00', 'Memory/B.md': '- Fee: $1,200.00\n- Fee: $1200' }],
    ['a number in words, and units in short', {
      'Memory/A.md': '- Jumlah perawat: 4\n- Jumlah perawat: empat', 'Memory/B.md': '- Timeout: 30s\n- Timeout: 30 seconds',
      'Memory/C.md': '- Rate limit: 100 per minute\n- Rate limit: 100/min', 'Memory/D.md': '- Lama rapat: 2 jam\n- Lama rapat: dua jam',
    }],
    ['thousands in words, and one or more of a thing', {
      'Memory/A.md': '- Tarif oli: Rp 50 ribu\n- Tarif oli: Rp50.000', 'Memory/B.md': '- Budget: 1,5 juta\n- Budget: Rp 1.500.000',
      'Memory/C.md': '- Newsletter day: Friday\n- Newsletter day: Fridays',
    }],
    ['what a value is not', { 'Memory/A.md': '- Package manager: uv\n- Package manager: uv (not pip)' }],
    ['a value that begins on a day', { 'Memory/A.md': '- Tax rate: 11%\n- Tax rate: 12% from 2027-01-01', 'Memory/B.md': '- Tarif: 5%\n- Tarif: 6% mulai 2027' }],
    ['the lines of a talk', { 'Memory/A.md': 'Budi: Senin\nSiti: Selasa\nBudi: Rabu\nSiti: Kamis' }],
    ['what happens again and again', {
      'Memory/A.md': memory('2026-06-01 (Claude): Finished book: Pulang', '2026-07-01 (Claude): Finished book: Laut Bercerita'),
      'Memory/B.md': memory('2026-06-01 (Claude): Dibeli: printer', '2026-07-01 (Claude): Dibeli: kursi kantor'),
      'Memory/C.md': memory('2026-06-01 (Claude): Invoice: INV-1', '2026-07-01 (Claude): Invoice: INV-2'),
    }],
    ['what was done, and then something else', {
      'Memory/A.md': memory('2026-06-01 (Codex): Planted: tomatoes', '2026-07-01 (Codex): Planted: beans'),
      'Memory/B.md': memory('2026-06-01 (Codex): Bug found: login loop', '2026-07-01 (Codex): Bug found: empty cart'),
      'Memory/C.md': memory('2026-06-01 (Codex): Ditransfer: Rp 2 juta', '2026-07-01 (Codex): Ditransfer: Rp 1 juta'),
    }],
    ['what is measured from time to time', {
      'Memory/A.md': memory('2026-06-01 (Claude): Tekanan darah: 130/85', '2026-07-01 (Claude): Tekanan darah: 125/80'),
      'Memory/B.md': memory('2026-06-01 (Claude): Blood pressure: 130/85', '2026-07-01 (Claude): Blood pressure: 125/80'),
    }],
    ['two names one below the other', {
      'Memory/A.md': '- Nama kucing: Miko\n- Nama kucing: Oyen', 'Memory/B.md': memory('2026-06-01 (Claude): Hotel: Granbell', '2026-06-01 (Claude): Hotel: Kyoto Tower'),
    }],
    ['a person\'s own notes', { 'A.md': '- Port: 1\n- Port: 2', 'Memory/B.md': 'x' }],
  ])('says nothing about %s', (_name, texts) => {
    expect(said('same-key', texts as Record<string, string>)).toEqual([])
  })
})

describe('still open', () => {
  it('finds what the last talk about something left open, in both languages', () => {
    expect(said('still-open', { ...talk('2026-12-12', 'Move', '**Still open:** change the DNS') })).toEqual([
      'Still open since 12 Dec: change the DNS',
    ])
    expect(said('still-open', { ...talk('2026-12-12', 'Pindah', '## Masih terbuka\n\n- Ubah DNS\n- Beri tahu pelanggan') })).toHaveLength(2)
  })

  const left = talk('2026-11-02', 'Move', 'Still open:\n- Change the DNS records')
  it.each([
    ['nothing left', talk('2026-11-02', 'Move', 'Still open: nothing')],
    ['nothing left, in more words', { ...talk('2026-11-02', 'Trip', 'Next: nothing, all booked.'), ...talk('2026-11-02', 'Tamu', 'Belum selesai: tidak ada, semua sudah siap') }],
    ['nothing left, as people say it', {
      ...talk('2026-11-02', 'A', 'Next: nothing urgent.'), ...talk('2026-11-02', 'B', 'Masih terbuka: belum ada.'),
      ...talk('2026-11-02', 'C', 'Selanjutnya: tidak ada lagi untuk hari ini.'), ...talk('2026-11-02', 'D', 'Next: see you tomorrow!'),
      ...talk('2026-11-02', 'E', 'Still open: none so far'), ...talk('2026-11-02', 'I', 'Next steps: none needed.'), ...talk('2026-11-02', 'F', 'Berikutnya: nggak ada'),
      ...talk('2026-11-02', 'G', 'Next: nothing to do for now'), ...talk('2026-11-02', 'H', 'Selanjutnya: sampai jumpa besok'),
    }],
    ['nothing left for one of the two', talk('2026-11-02', 'Letter', 'Still open:\n- Me: nothing\n- Saya: tidak ada')],
    ['a talk of yesterday', talk('2026-12-22', 'Move', 'Still open: change the DNS')],
    ['a talk of a year ago', talk('2025-11-02', 'Move', 'Still open: change the DNS')],
    ['a ticked item', talk('2026-11-02', 'Move', 'Still open:\n- [x] Change the DNS')],
    ['a day that has not come', talk('2026-11-02', 'Move', 'Still open: publish on 5 January 2027')],
    ['what a later talk of the same title leaves out', { ...left, ...talk('2026-11-09', 'Move', 'All is well.') }],
    ['what a later talk says was done', { ...left, ...talk('2026-11-09', 'Other', '- The DNS records are changed.') }],
    ['what a memory says was done', { ...left, 'Memory/Site.md': '- 2026-11-12 (Claude): Changed the DNS records' }],
    ['what is a task by now', { ...left, 'Memory/Tasks/Change the DNS records.md': '---\ntype: task\nstatus: todo\n---\n' }],
    ['what a later part of the talk settles', talk('2026-11-02', 'Move', '## 10:00, Claude\n\nStill open:\n- Change the DNS records\n\n## 11:00, Claude\n\nThe DNS records are changed.')],
  ])('says nothing about %s', (_name, texts) => {
    expect(said('still-open', texts)).toEqual([])
  })
})

describe('dates that have passed', () => {
  it.each([
    ['The offer is valid until 2026-11-30.', 'This held until 30 Nov: The offer is valid until 2026-11-30.'],
    ['Polis berlaku sampai 30 November 2026.', 'This held until 30 Nov: Polis berlaku sampai 30 November 2026.'],
    ['Deadline: Dec 1, 2026', 'This was due on 1 Dec: Deadline: Dec 1, 2026'],
    ['Bayar pajak paling lambat 1 Desember 2026', 'This was due on 1 Dec: Bayar pajak paling lambat 1 Desember 2026'],
    ['Please reply before 1 December 2026.', 'This was due on 1 Dec: Please reply before 1 December 2026.'],
    ['Must be sent by 1 December 2026.', 'This was due on 1 Dec: Must be sent by 1 December 2026.'],
  ])('finds "%s"', (line, text) => {
    expect(said('past-date', { 'A.md': line })).toEqual([text])
  })

  it('finds it in the properties', () => {
    const [found] = look({ 'A.md': '---\ntags: [a]\nvalid until: 2026-12-01\n---\nx' })
    expect(found).toMatchObject({ rule: 'past-date', places: [{ line: 3, quote: 'valid until: 2026-12-01' }] })
  })

  it('finds what an AI app was told of a plan, and leaves the plans of a person', () => {
    const line = '- 2026-11-01 (Claude): The launch is planned for 1 December 2026.'
    expect(said('past-date', { 'Memory/A.md': line })).toEqual(['This was planned for 1 Dec: The launch is planned for 1 December 2026.'])
    expect(said('past-date', { 'A.md': line.slice(24) })).toEqual([])
  })

  it.each([
    'Apples picked on 1 December 2026.',
    'We lived there until 1 December 2026.',
    'The offer was valid until 1 December 2026.',
    'The hedge was planted by 1 December 2026.',
    'Before 1 December 2026 there was no shed.',
    'Must be sent by 1 December 2026. Sent.',
    'Return due by 1 November 2026. Extension granted to 1 December 2026.',
    'Nilai semester lalu masuk paling lambat 1 Desember 2026',
    'Proposal harus masuk sebelum 1 Desember 2026 (sudah masuk 12 November)',
    'Quote valid until 1 December 2026, accepted 20 November.',
    'Medical certificate valid until 1 December 2026 [new one uploaded]',
    'Surat dokter berlaku sampai 1 Desember 2026, yang baru sudah ada.',
    'The certificate expires on 1 December 2026 and renews by itself.',
    'Langganan berlaku sampai 1 Desember 2026, diperpanjang otomatis.',
    '- The boiler has to be serviced before 1 December 2026.\n- Boiler serviced by Van Dam, all fine.',
    'The report of last month was due by 1 December 2026',
    'Pay by 1 December 2026 (done)',
    'The deadline of 1 December 2026 was moved to 9 January 2027.',
    'Deadline: 1 December 2026, now 9 January 2027',
    'Bayar sebelum 1 Desember 2026, sudah lunas.',
    'Cuti dari 1 November 2026 sampai 1 Desember 2026.',
    'The post is late due to snow on 1 December 2026.',
    'SIM A habis masa berlaku 1 Desember 2026, sudah perpanjang tgl 5 Juli',
    'Paspor berlaku sampai 1 Desember 2026, sudah diperpanjang.',
    'Hosting is paid until 1 December 2026, moved to the new host since.',
    'Kontrak lama berlaku sampai 1 Desember 2026.',
    'Museum closed until 1 December 2026 for repairs.',
    'Toko tutup sampai 1 Desember 2026.',
    '- Pajak November paling lambat dibayar 1 Desember 2026.\n- Pajak November sudah dibayar.',
    '- 2026-11-01 (Claude): Submit the report by 1 December 2026.\n- 2026-11-20 (Claude): The report was submitted.',
    'The offer is valid until 1 December 2027.',
    'The offer is valid until 1 December 2024.',
    'The offer is valid until December.',
    '> The offer is valid until 1 December 2026.',
    '~~The offer is valid until 1 December 2026.~~',
    '`The offer is valid until 2026-12-01.`',
    'She said "pay by 1 December 2026" and laughed.',
    '- [x] Pay by 1 December 2026',
    '- 2026-11-01: pay by 1 December 2026',
    '## History\n\nThe offer is valid until 1 December 2026.',
    '## Meeting\n\n### 3 November 2026\n\nThe offer is valid until 1 December 2026.',
    'Kartu berlaku hingga 2 Februari 2026, sudah saya perpanjang.',
    'Deadline Chevening: 7 October 2026 - rejected.',
    'Batas waktu beasiswa: 15 Oktober 2026. Hasil: lolos administrasi.',
    'Kontrak pertama berlaku sampai 31 Agustus 2026. Kontrak kedua berlaku sampai 31 Agustus 2028.',
  ])('says nothing about "%s"', (line) => {
    expect(said('past-date', { 'A.md': line })).toEqual([])
  })

  it('is not told that something is done by a line about something else', () => {
    const line = '- Pay the tax for November by 1 December 2026.'
    for (const other of ['The tax for October was paid.', 'The tax for November must be paid.', '\n## Other\n\nThe tax for November was paid.'])
      expect(said('past-date', { 'A.md': `${line}\n- ${other}` })).toHaveLength(1)
    // What an AI app was told goes on being said until somebody changes it.
    expect(said('past-date', { 'Memory/A.md': '- The shop is closed until 1 December 2026.' })).toHaveLength(1)
    expect(said('still-open', talk('2026-11-02', 'Move', 'Still open: nothing but the DNS records'))).toHaveLength(1)
  })

  it.each(['2026-11-01', '2026-11-01 Meeting', 'Rapat 1 November 2026', 'Archive/Lease', 'Templates/Offer', 'Work/Templates/Offer', 'Offer template', 'Templat penawaran'])('says nothing in %s', (name) => {
    expect(look({ [`${name}.md`]: 'The offer is valid until 1 December 2026.' })).toEqual([])
  })

  it.each(['Selesai', 'submitted', 'published', 'expired', 'Shipped', 'terbit', 'ditolak'])('says nothing in a project that is over: %s', (status) => {
    expect(look({ 'A.md': `---\nstatus: ${status}\ndeadline: 2026-12-01\n---\nDue 1 December 2026\n- [ ] a (due 2026-12-01)` })).toEqual([])
  })
})

describe('overdue boxes', () => {
  it('finds one and can tick it', () => {
    const text = '# A\n\n- [ ] Pay the rent (due 2026-12-01)\n'
    const [found] = look({ 'A.md': text })
    expect(found).toMatchObject({ rule: 'overdue-box', fix: { label: 'Tick it' }, places: [{ line: 3 }] })
    expect(found!.fix!.edit(text)).toContain('- [x] Pay the rent')
  })

  it.each([
    '- [ ] a', '- [x] a (due 2026-12-01)', '- [ ] a (due 2026-12-24)', '- [-] a (due 2026-12-01)', '- [x] a\n  - [ ] b (due 2026-12-01)',
    '```\n- [ ] a (due 2026-12-01)\n```',
  ])('says nothing about %s', (text) => {
    expect(said('overdue-box', { 'A.md': text })).toEqual([])
  })
})

describe('broken links', () => {
  it('finds a heading that is gone and mends one that is written wrong', () => {
    const texts = { 'A.md': 'x [[B#Budgte|money]] and [[B#Costs]]', 'B.md': '## Budget\n' }
    const found = look(texts)
    expect(found.map(({ text }) => text)).toEqual([
      '"B" has no heading "Budgte". Did you mean "Budget"?', '"B" has no heading "Costs".',
    ])
    expect(found[0]!.fix!.edit(texts['A.md'])).toBe('x [[B#Budget|money]] and [[B#Costs]]')
    expect(found[1]!.fix).toBeUndefined()
  })

  it('finds a name with a slip and links to the note, wherever the line is now', () => {
    const [found] = look({ 'A.md': 'see [[Readinglist]]', 'Sub/Reading list.md': 'x' })
    expect(found).toMatchObject({ text: '[[Readinglist]] leads nowhere. Did you mean "Reading list"?', fix: { label: 'Link to "Reading list"' } })
    expect(found!.fix!.edit('new\nsee [[Readinglist]]')).toBe('new\nsee [[Reading list]]')
    expect(found!.fix!.edit('[[Readinglist]] or\n[[Readinglist]]\nx')).toBe('[[Reading list]] or\n[[Readinglist]]\nx')
    expect(found!.fix!.edit('see nothing')).toHaveProperty('refused')
  })

  it('finds a picture that is not there, once the list of files is', () => {
    const texts = { 'A.md': '![[a.png]] ![[b.png]]' }
    expect(said('broken-link', texts, { hasFile: (target) => target === 'a.png' })).toEqual(['![[b.png]] shows a file that is not there.'])
    expect(said('broken-link', texts)).toEqual([])
  })

  it.each([
    ['a note still to be written', 'Quarterly report', 'Home'],
    ['another number', 'Week 51', 'Week 50'],
    ['another letter at the end', 'Plan B', 'Plan A'],
    ['another person', 'Andri', 'Andre'],
    ['another word of Indonesian', 'Penulisan', 'Menulisan'],
    ['another word that is in use', 'Contact form]] contact. Contact [[x', 'Contract form'],
  ])('says nothing about %s', (_what, written, name) => {
    expect(said('broken-link', { 'A.md': `[[${written}]]`, [`${name}.md`]: 'x' })).toEqual([])
  })

  it('says nothing about a name that is written twice, or a heading that is there', () => {
    expect(look({ 'A.md': '[[Greenhouses]]', 'B.md': '[[Greenhouses]]', 'Greenhouse.md': 'x' })).toEqual([])
    expect(look({ 'A.md': '[[B#a b]] [[B#C#A b]] [[#Own]]\n\n# Own', 'B.md': '# C\n\n## A B' })).toEqual([])
  })
})

describe('duplicates and conflict copies', () => {
  const long = 'Twenty years ago we started this choir with eight people and a piano that nobody could tune. '.repeat(3)

  it('finds the same text under two names, whatever the first heading and the spaces', () => {
    expect(said('duplicate', { 'A.md': `# A\n\n${long}`, 'B.md': `# B\n${long}\n\n` })).toEqual(['"A" and "B" have the same text.'])
  })

  it('says nothing about short notes, forms, days, templates and many of a kind', () => {
    const form = 'What do you like most about the product?\n\nWhat would you change about it?\n\n'.repeat(5)
    expect(look({ 'A.md': 'Boil first.', 'B.md': 'Boil first.' })).toEqual([])
    expect(look({ 'A.md': form, 'B.md': form })).toEqual([])
    const list = '- [ ] Every test is green on the main branch\n- [ ] The notes of the release are written in two languages\n'.repeat(3)
    expect(look({ 'One/Release.md': list, 'Two/Release.md': list })).toEqual([])
    expect(look({ '2026-12-01.md': long, '2026-12-02.md': long })).toEqual([])
    expect(look({ 'Templates/A.md': long, 'B.md': long })).toEqual([])
    expect(look({ 'A.md': long, 'B.md': long, 'C.md': long, 'D.md': long })).toEqual([])
    expect(look({ 'A.md': long, 'B.md': long.replace('eight', 'seven') })).toEqual([])
  })

  it('finds a copy, with its note or without, and looks at nothing in it', () => {
    const copy = 'Home (conflict 2026-12-21 10-04-55 k3x9).md'
    const text = 'Due 1 December 2026'
    expect(look({ 'Home.md': 'x', [copy]: text }).map((one) => one.text)).toEqual([
      '"Home" has a copy from another device that was never merged.',
    ])
    expect(said('conflict-copy', { [copy]: text })[0]).toContain('is not there any more')
    expect(look({ 'Trip (conflict of plans).md': 'x', 'A conflict 2026-12-21.md': 'x' })).toEqual([])
  })
})

describe('stuck tasks', () => {
  const task = (name: string, properties: string, text = ''): Record<string, string> => ({
    [`Memory/Tasks/${name}.md`]: `---\ntype: task\n${properties}\n---\n# ${name}\n${text}`,
  })

  it('finds the four ways to get stuck', () => {
    const texts = {
      ...task('A', `status: doing\nclaimed_by: You\nclaimed_until: ${new Date(2026, 11, 20, 8).toISOString().slice(0, 19)}Z\nclaim: abc`),
      ...task('B', 'status: waiting', '\n## Log\n\n- 2026-12-14 10:00 (Claude): Question: Blue?'),
      ...task('C', 'status: todo\nneeds: ["[[D]]"]'),
      ...task('D', 'status: cancelled'),
      ...task('E', 'status: todo\nneeds: ["[[F]]"]'),
      ...task('F', 'status: todo\nneeds: ["[[E]]"]'),
    }
    expect(said('stuck-task', texts)).toEqual([
      'You (an AI) took "A", and its time ended on 20 Dec without a word.',
      '"B" has been waiting for your answer for 9 days.',
      '"C" waits for "D", which was cancelled.',
      expect.stringContaining('waits for itself'),
    ])
  })

  it('says nothing about tasks that only wait or are only late', () => {
    const texts = {
      ...task('A', 'status: doing\nclaimed_by: Codex\nclaimed_until: 2026-12-23T01:00:00Z\nclaim: abc'),
      ...task('B', 'status: waiting', '\n## Log\n\n- 2026-12-20 10:00 (Claude): Question: Blue?'),
      ...task('C', 'status: todo\nneeds: ["[[D]]", "[[Plan]]"]\ndue: 2026-12-01'),
      ...task('D', 'status: todo'),
      'Plan.md': 'x',
    }
    expect(look(texts)).toEqual([])
  })

  it('keeps its id from one day to the next', () => {
    const texts = task('B', 'status: waiting', '\n## Log\n\n- 2026-12-01 10:00 (Claude): Question: Blue?')
    const [today, later] = [NOW, NOW + 3 * 86_400_000].map((now) => look(texts, { now })[0]!)
    expect(later!.id).toBe(today!.id)
    expect(later!.text).not.toBe(today!.text)
  })
})

describe('what was settled', () => {
  const texts = { 'Memory/Site.md': memory('2026-10-02 (Claude): Port: 8080', '2026-11-20 (Codex): Port: 9090') }
  const { id } = look(texts)[0]!
  const withReview = (line: string) => inspectNow(inputOf({ ...texts, 'Memory/Review.md': `---\ntype: review\n---\n${line}` }))

  it('keeps what an AI app judged fine apart, where it can be seen', () => {
    const report = withReview(`- [x] 2026-12-22 (Claude) [[Memory/Site]] ^${id}`)
    expect(report.findings).toEqual([])
    expect(report.judgedFine).toMatchObject([{ id, by: 'Claude', finding: { rule: 'same-key' } }])
  })

  it('says nothing of what an AI app filed about a note this person has not', () => {
    const lines = [
      '- [ ] 2026-12-20 (Claude): contradiction: the raise of Budi is 10% here and 12% there. [[Shop]] [[Salaries]] ^p-aaaaaaaaaaaaaaaa',
      '- [ ] 2026-12-20 (Claude): outdated: the raise of Budi was given up. [[Salaries]] ^p-bbbbbbbbbbbbbbbb',
      '- [x] 2026-12-20 (Claude): fine, both raises of Budi are meant. [[Shop]] [[Salaries]] ^p-cccccccccccccccc',
    ]
    const texts = { 'Memory/Review.md': `---\ntype: review\n---\n${lines.join('\n')}\n`, 'Memory/Shop.md': '# Shop\n' }
    const hidden = inspectNow(inputOf(texts))
    expect(JSON.stringify([hidden.findings, hidden.judgedFine])).toBe('[[],[]]')
    const all = inspectNow(inputOf({ ...texts, 'Private/Salaries.md': '# Salaries\n' }))
    expect([all.findings.length, all.judgedFine.length]).toEqual([2, 1])
  })

  it('shows a pair once when an AI app found it too', () => {
    const { findings } = withReview(`- [ ] 2026-12-22 (Claude): outdated: The port was changed. [[Memory/Site]] ^${id}`)
    expect(findings).toMatchObject([{ id, rule: 'outdated', by: 'Claude', text: 'The port was changed.', places: [{ line: 1 }, { line: 2 }] }])
  })
})

it('sorts the findings into the groups of the panel and counts what is not shown', () => {
  const lines = Array.from({ length: 62 }, (_one, nth) => `- [ ] item ${nth} (due 2026-12-01)`)
  const groups = groupsOf(look({ 'A.md': lines.join('\n'), 'B.md': 'Due 1 December 2026' }))
  expect(groups).toMatchObject([{ title: 'Dates that have passed', count: 63, more: [{ rule: 'overdue-box', count: 12 }] }])
  expect(groups[0]!.findings).toHaveLength(51)
})

describe('many notes and hostile ones', () => {
  const run = (input: Input): { ms: number; steps: number } => {
    const start = performance.now()
    let steps = 0
    for (const work = inspect(input); !work.next().done; ) steps += 1
    return { ms: performance.now() - start, steps }
  }

  it('looks at 5,000 notes in about a second, and at a change in a part of that', () => {
    const all = Object.entries({ ...FIRST.notes, ...SECOND.notes, ...THIRD.notes })
    const texts = Array.from({ length: 5_000 }, (_one, nth): [string, string] => {
      const [path, text] = all[nth % all.length]!
      const round = Math.floor(nth / all.length)
      return [path.replace(/[^/]+$/, (name) => `${round} ${name}`), `${text}\nRound ${round}\n`]
    })
    const input = inputOf(Object.fromEntries(texts))
    const first = run(input)
    // The machine of a test may be slow and busy; on a quiet one this is well below a second.
    expect(first.ms).toBeLessThan(5_000)
    expect(first.steps).toBeGreaterThan(5_000)
    expect(run(input).ms).toBeLessThan(first.ms)
  })

  const many = 100_000
  it.each([
    ['list items', '- a: b\n'.repeat(many)],
    ['different keys', Array.from({ length: many }, (_one, nth) => `- key ${nth}: ${nth}`).join('\n')],
    ['one key', Array.from({ length: many }, (_one, nth) => `- key: ${nth}`).join('\n')],
    ['promises', '- Pay by 1 December 2026.\n'.repeat(many / 4)],
    ['promises on one line', 'Pay by 1 December 2026. '.repeat(many / 4)],
    ['dates on one line', '2026-12-01 '.repeat(many)],
    ['boxes', '- [ ] a (due 2026-12-01)\n'.repeat(many / 4)],
    ['a deep list', Array.from({ length: 2_000 }, (_one, nth) => `${' '.repeat(nth)}- a: ${nth}`).join('\n')],
    ['headings', '# a\n## b\n'.repeat(many / 2)],
    ['one line of #', '#'.repeat(many * 5)],
    ['a heading of # and spaces', `# ${' #'.repeat(many)}`],
    ['open brackets', '[['.repeat(many)],
    ['open links', `${'[[a'.repeat(many)}`],
    ['~~', '~~ a '.repeat(many)],
    ['backticks', '` `` '.repeat(many)],
    ['quotation marks', '" 2026 “ '.repeat(many)],
    ['unclosed comments', '<!-- %% '.repeat(many)],
    ['spaces', `Due${' '.repeat(many * 5)}1 December 2026`],
    ['capitals without a space', `${'A'.repeat(many * 5)}: b`],
    ['full stops', '. '.repeat(many)],
    ['a long line that ends no answer', `${'Twenty years ago we started this choir with eight people. '.repeat(5)}\n${'_'.repeat(many * 3)}a`],
    ['an open item of full stops', `Still open:\n- change it${'.'.repeat(many * 3)}b`],
    ['a value of full stops', `- key: a${'.'.repeat(many * 3)}b`],
    ['parts', '## 10:00, Claude\n\ntext\n\n'.repeat(many / 4)],
    ['open items', `Still open:\n${'- do this one thing\n'.repeat(many)}`],
    ['links to headings', '[[B#nothing]] '.repeat(many / 10)],
    ['links to nowhere', Array.from({ length: many / 4 }, (_one, nth) => `[[abcdefgh${nth.toString(36).replace(/\d/g, 'z')}]]`).join('\n')],
  ])('is not held up by a note of %s', (_name, text) => {
    const texts = { 'Memory/A.md': text, 'B.md': text, ...talk('2026-12-01', 'T', text) }
    const input = inputOf(texts)
    expect(run(input).ms).toBeLessThan(10_000)
  }, 60_000)

  it('is not held up by many notes that are nearly the same', () => {
    const texts: Record<string, string> = {}
    for (let nth = 0; nth < 2_000; nth += 1) {
      const letters = nth.toString(36).replace(/\d/g, (digit) => 'qwertyuiop'[Number(digit)]!)
      texts[`Memory/Reading ${letters}.md`] = `- Reading ${letters} port: ${nth}\n- Port: 1\n[[Readingx ${letters}]]`
      Object.assign(texts, talk('2026-12-01', `T${nth}`, `Still open: change the port of ${letters}`))
    }
    expect(run(inputOf(texts)).ms).toBeLessThan(10_000)
  }, 60_000)

  it('takes names every object has for what they are', () => {
    const line = 'constructor: 1\n__proto__: 2\nhasOwnProperty until 1 December 2026\n'
    expect(() => look({ 'Memory/constructor.md': line, '__proto__.md': `---\n__proto__: 2026-12-01\nconstructor: 2026-12-01\n---\n[[constructor]] [[toString#a]]` })).not.toThrow()
  })
})
