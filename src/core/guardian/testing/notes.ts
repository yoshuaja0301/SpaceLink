/**
 * Notes as people and AI apps write them, in English and Indonesian, to measure
 * the rules by. It is 23 December 2026 in them.
 *
 * `WORTH` lists what is worth a look in each set, put down by hand from reading
 * the notes: the rule, the note and a part of the line. Everything else a rule
 * says is a false alarm. The rules were made with `FIRST` at hand. `SECOND` was
 * written after them, and says how they do on notes they were not made for.
 */
import type { Note, NotePath } from '../../../types'
import { parseNote } from '../../markdown/parse'
import { displayName } from '../../vault/paths'
import type { Rule } from '../types'

export const NOW = new Date(2026, 11, 23, 10, 0).getTime()

export type Worth = readonly [rule: Rule, path: NotePath, part: string]

export interface NoteSet {
  notes: Readonly<Record<NotePath, string>>
  /** Files that are no notes. */
  files: readonly string[]
  worth: readonly Worth[]
}

/** The notes as the store holds them. */
export function notesOf(texts: Readonly<Record<NotePath, string>>): Map<NotePath, Note> {
  return new Map(
    Object.entries(texts).map(([path, content]) => [
      path,
      { path, name: displayName(path), content, lineEnding: '\n', mtime: NOW - 86_400_000, parsed: parseNote(content, path) },
    ]),
  )
}

export const FIRST: NoteSet = {
  files: ['attachments/floor plan.png', 'attachments/kuitansi.pdf'],
  notes: {
    /* The memory of the AI apps. */
    'Memory/Website.md': `# Website

- 2026-09-14 (Claude): The site is built with Astro and lives in the repository \`acme/site\`.
- 2026-10-02 (Claude): Port: 8080
- 2026-10-02 (Claude): Hosting: Hetzner
- 2026-11-20 (ChatGPT Codex): Port: 9090
- 2026-11-20 (ChatGPT Codex): The certificate expires on 2026-12-15.
- 2026-12-01 (Claude): Deploy command: \`npm run deploy\`
`,
    'Memory/Servers.md': `# Servers

- 2026-12-10 (Claude): Website hosting: Netlify

## web-01

- Port: 22
- Owner: Budi
- System: Debian 12

## web-02

- Port: 2222
- Owner: Siti
- System: Ubuntu 24.04
`,
    'Memory/Mobile app.md': `# Mobile app

- 2026-08-03 (Claude): Project lead: Siti
- 2026-08-03 (Claude): Tech stack: Flutter
- 2026-08-10 (Gemini CLI): Status: design
- 2026-11-10 (Gemini CLI): Status: beta
- 2026-11-12 (Claude): The user prefers short commit messages.
`,
    'Memory/Toko online.md': `# Toko online

- 2026-07-01 (Claude): Project lead: Budi
- 2026-07-01 (Claude): Tech stack: Laravel
- 2026-07-01 (Claude): Ongkos kirim: Rp 15.000
- 2026-09-22 (Claude): Ongkos kirim: Rp 20.000
- 2026-09-22 (Claude): Gudang: Bekasi
- 2026-09-30 (Claude): Gudang: Bekasi, dekat tol
- 2026-10-05 (Claude): Diputuskan: pembayaran lewat transfer bank.
- 2026-11-02 (Claude): Promo gratis ongkir berlaku sampai 30 November 2026.
`,
    'Memory/About me.md': `# About me

- Time zone: Asia/Jakarta
- Language: Indonesian
- Language: English
- Phone: 0812-1111-2222
- Phone: 0813-3333-4444
- Working hours: 9 to 17
- Working hours: 8 to 16
`,
    'Memory/General.md': `# General

- 2026-10-11 (Claude): Backup: every night at 2, to the NAS
- 2026-10-11 (Claude): The user said: never push on a Friday.
- 2026-10-12 (Claude): The user said: ask before deleting files.
`,
    'Memory/Wawancara.md': `# Wawancara

Budi: kita mulai Senin.
Siti: Senin saya libur.
Budi: Selasa kalau begitu.
Siti: Selasa bisa.
`,
    'Memory/Conversations/2026-11-02 Website move.md': `---
date: 2026-11-02
tags: [conversation]
---
# Website move

## 10:12, Claude

Decided to move the site away from Hetzner.

**Still open:**

- Choose a provider
- Change the DNS
`,
    'Memory/Conversations/2026-12-10 Website move.md': `---
date: 2026-12-10
tags: [conversation]
---
# Website move

## 09:30, Claude

The files are copied.

### Still open

- Change the DNS

## 16:45, Claude

The DNS points to the new server.

### Still open

- Cancel the old server
- [x] Tell the customers
- Announce it on 5 January 2027
`,
    'Memory/Conversations/2026-10-20 Tax return.md': `---
date: 2026-10-20
tags: [conversation]
---
# Tax return

## 20:01, ChatGPT

Collected the forms.

Still open: nothing.
`,
    'Memory/Conversations/2026-11-15 Laporan keuangan.md': `---
date: 2026-11-15
tags: [conversation]
---
# Laporan keuangan

## 13:20, Claude

Sudah merekap pengeluaran Oktober.

Masih terbuka: cocokkan saldo rekening dengan catatan kas.
`,
    'Memory/Conversations/2026-11-18 Logo.md': `---
date: 2026-11-18
tags: [conversation]
---
# Logo

## 08:00, Claude

Tiga rancangan dibuat.

**Belum selesai:**
1. Pilih warna akhir logo
2. Kirim berkas ke percetakan
`,
    'Memory/Conversations/2026-12-01 Percetakan.md': `---
date: 2026-12-01
tags: [conversation]
---
# Percetakan

## 11:00, Claude

- Berkas logo sudah dikirim ke percetakan.

Belum selesai: tidak ada.
`,
    'Memory/Conversations/2026-12-22 New phone.md': `---
date: 2026-12-22
tags: [conversation]
---
# New phone

Still open: compare the prices
`,
    'Memory/Conversations/2025-10-01 Old idea.md': `---
date: 2025-10-01
tags: [conversation]
---
# Old idea

Still open: write a book
`,
    'Memory/Tasks/Buy the domain.md': `---
type: task
status: cancelled
---
# Buy the domain

## Log

- 2026-11-01 09:00 (User): Cancelled.
`,
    'Memory/Tasks/Launch the site.md': `---
type: task
status: todo
due: 2026-12-01
needs: ["[[Buy the domain]]"]
---
# Launch the site

It must be online before 2026-12-01.
`,
    'Memory/Tasks/Choose a logo.md': `---
type: task
status: waiting
---
# Choose a logo

## Log

- 2026-12-09 14:05 (Claude): Question: Blue or green?
`,
    'Memory/Tasks/Write the texts.md': `---
type: task
status: doing
claimed_by: Claude Code
claimed_until: 2026-12-23T12:00:00Z
claim: c3fa21b9e
---
# Write the texts
`,

    /* A person's own notes. */
    'Home.md': `# Home

- [[Projects/Kitchen]]
- [[Reading list]]
- [[Trip to Bandung]]
- [[A note I still want to write]]
- [[Kitchen#Costs]]
- [[Kitchen#Budget]]
- [[ReadingList]]
`,
    'Projects/Kitchen.md': `---
status: active
review: 2026-11-15
---
# Kitchen

![[floor plan.png]]
![[oven.jpg]]

The offer of Meyer is valid until 2026-11-30. We paid the deposit on 2026-10-04.

## Budget

- Cupboards: 4,000
- Oven: 800

## To do

- [ ] Order the tiles (due 2026-12-10)
- [ ] Ask about the sink (due 2027-01-15)
- [x] Measure the wall (due 2026-10-01)
- [ ] Paint the ceiling
- Confirm the date with the plumber by 5 December 2026

## History

- The old kitchen was used until 2026-09-01.
- Planned for 2026-08-01, but the builder was ill.
`,
    'Projects/Move to Leeds.md': `---
status: done
---
# Move to Leeds

- Give notice by 2026-08-31
- [ ] Forward the post (due 2026-09-30)
`,
    'Projects/Garden.md': `# Garden

We lived with the old fence until 2026-06-01. Before 2026-04-10 there was no shed.
The hedge was planted by 12 March 2026, and the beds were ready before 1 May 2026.

Apples picked 2026-10-03. Next year earlier.

> The offer is valid until 2026-10-01.

~~Return the ladder by 2026-10-15~~
`,
    'Reading list.md': `# Reading list

- [ ] Middlemarch
- [x] Emma, finished 2026-05-02
- The library card expires on 1 October 2026.
- Return "Dune" before 2026-11-12, please.
- Published by Penguin on 2026-02-03.
`,
    'Trip to Bandung.md': `# Trip ke Bandung

- Berangkat 14 Agustus 2026, pulang 17 Agustus 2026.
- Hotel sudah dibayar sebelum 1 Agustus 2026.
- Libur dari 14 Agustus 2026 sampai 17 Agustus 2026.
- Oleh-oleh: bolu kukus
`,
    'Keuangan/Pajak.md': `# Pajak

- Paling lambat 31 Maret 2026 lapor SPT (sudah).
- Bayar pajak kendaraan sebelum 10 Desember 2026.
- Perpanjang STNK paling lambat tanggal 12 Desember 2026
- Lapor SPT berikutnya paling lambat 31 Maret 2027.
- [ ] Kirim bukti potong ke Rina 📅 2026-12-18
`,
    'Keuangan/Asuransi.md': `# Asuransi

Polis mobil berlaku sampai 20 Oktober 2026.
Polis rumah berlaku hingga 1 Februari 2027.
Polis lama berlaku sampai 5 Mei 2026, lalu diganti.

## Riwayat

Tenggat klaim 1 Juli 2026.
`,
    'Kantor/Rapat 2 Oktober 2026.md': `# Rapat

- Kirim notulen paling lambat 5 Oktober 2026.
- Tenggat proposal: 9 Oktober 2026
`,
    'Kantor/Kontrak vendor.md': `# Kontrak vendor

| Vendor | Berlaku sampai |
| --- | --- |
| Sinar | 1 Oktober 2026 |

- Kontrak Sinar 2025: berlaku sampai 1 Oktober 2026
- Kontrak Sinar 2026: berlaku sampai 1 Oktober 2027
- Tenggat tanda tangan addendum adalah 30 November 2026.
- Karena mati listrik 3 November 2026, laporan terlambat.
`,
    'Kantor/Cuti.md': `# Cuti

Rina cuti sampai 11 Desember 2026.
Andi masuk lagi setelah cuti sampai 2 Mei 2026.
`,
    'Daily/2026-11-03.md': `# 2026-11-03

- [ ] Call the dentist
- Send the forms by 2026-11-05.
- Slept badly.
- Feeling: tired
`,
    'Daily/2026-11-04.md': `# 2026-11-04

- Port: 8080
- [[2026-11-05]]
`,
    'Recipes/Bread.md': `# Bread

- Flour: 500 g
- Water: 350 g

Bake until golden. Best before 2026-12-01 when frozen.

See [[Sourdough Startr]] and [[Bagels]], and [[Week 51]].
`,
    'Recipes/Sourdough Starter.md': `# Sourdough Starter

Feed it on [[Week 50]]. See [[Bread#Flour]].
`,
    'Recipes/Bagel.md': '# Bagel\n\nBoil first.\n',
    'Week 50.md': '# Week 50\n\nNothing much.\n',
    'Docs/Date syntax.md': `# Date syntax

Write \`(due 2026-12-01)\` behind a box. For example, due 2026-12-01.

\`\`\`md
- [ ] Buy milk (due 2026-01-01)
The offer is valid until 2026-10-01.
\`\`\`
`,
    'Templates/Offer.md': `# Offer

Valid until 2026-01-01.
`,
    'Archive/Old lease.md': `# Old lease

The lease is valid until 2026-06-30.
`,
    'Home (conflict 2026-12-21 10-04-55 k3x9).md': `# Home

- [[Projects/Kitchen]]
- [[Kitchen#Costs]]
`,
    'Notes/Speech.md': `# Speech

Dear all, thank you for coming tonight. Twenty years ago we started this choir with eight people and a piano that
nobody could tune. Today we are sixty, the piano is still out of tune, and I would not change a thing about either.
`,
    'Notes/Speech for the choir.md': `# Speech for the choir

Dear all, thank you for coming tonight. Twenty years ago we started this choir with eight people and a piano that
nobody could tune. Today we are sixty, the piano is still out of tune, and I would not change a thing about either.
`,
    'Notes/Interview A.md': `# Interview A

- Name:
- Role:
- How did you hear of us?
- What do you like most about the product?
- What would you change about it, if you could change one thing?
- Would you recommend it to a friend, and why or why not?
- May we contact you again?
`,
    'Notes/Interview B.md': `# Interview B

- Name:
- Role:
- How did you hear of us?
- What do you like most about the product?
- What would you change about it, if you could change one thing?
- Would you recommend it to a friend, and why or why not?
- May we contact you again?
`,
  },
  worth: [
    ['same-key', 'Memory/Website.md', 'Port: 8080'],
    ['same-key', 'Memory/Website.md', 'Hosting: Hetzner'],
    ['same-key', 'Memory/Toko online.md', 'Ongkos kirim: Rp 15.000'],
    ['same-key', 'Memory/About me.md', 'Working hours: 9 to 17'],
    ['past-date', 'Memory/Website.md', 'certificate expires'],
    ['past-date', 'Memory/Toko online.md', 'Promo gratis ongkir'],
    ['still-open', 'Memory/Conversations/2026-12-10 Website move.md', 'Cancel the old server'],
    ['still-open', 'Memory/Conversations/2026-11-15 Laporan keuangan.md', 'cocokkan saldo'],
    ['still-open', 'Memory/Conversations/2026-11-18 Logo.md', 'Pilih warna akhir'],
    ['stuck-task', 'Memory/Tasks/Launch the site.md', ''],
    ['stuck-task', 'Memory/Tasks/Choose a logo.md', ''],
    ['broken-link', 'Home.md', '[[Kitchen#Costs]]'],
    ['broken-link', 'Home.md', '[[ReadingList]]'],
    ['past-date', 'Projects/Kitchen.md', 'review: 2026-11-15'],
    ['past-date', 'Projects/Kitchen.md', 'The offer of Meyer'],
    ['past-date', 'Projects/Kitchen.md', 'Confirm the date'],
    ['overdue-box', 'Projects/Kitchen.md', 'Order the tiles'],
    ['broken-link', 'Projects/Kitchen.md', 'oven.jpg'],
    ['past-date', 'Reading list.md', 'library card'],
    ['past-date', 'Reading list.md', 'Return "Dune"'],
    ['past-date', 'Keuangan/Pajak.md', 'pajak kendaraan'],
    ['past-date', 'Keuangan/Pajak.md', 'STNK'],
    ['overdue-box', 'Keuangan/Pajak.md', 'bukti potong'],
    ['past-date', 'Keuangan/Asuransi.md', 'Polis mobil'],
    ['past-date', 'Kantor/Kontrak vendor.md', 'addendum'],
    ['past-date', 'Kantor/Cuti.md', 'Rina cuti'],
    ['broken-link', 'Recipes/Bread.md', '[[Sourdough Startr]]'],
    ['broken-link', 'Recipes/Bread.md', '[[Bagels]]'],
    ['broken-link', 'Recipes/Sourdough Starter.md', '[[Bread#Flour]]'],
    ['conflict-copy', 'Home.md', ''],
    ['duplicate', 'Notes/Speech for the choir.md', ''],
  ],
}

export const SECOND: NoteSet = {
  files: ['Lampiran/denah.png', 'Lampiran/Invoice 118.pdf'],
  notes: {
    /* A student in Yogyakarta. */
    'Kuliah/Skripsi.md': `---
status: berjalan
deadline: 2026-12-15
---
# Skripsi

Pembimbing: Dr. Hartono
Penguji: Dr. Lestari

- Bab 1 disetujui 3 September 2026.
- Kirim revisi bab 3 sebelum 18 Desember 2026.
- Seminar hasil dijadwalkan 20 Januari 2027.
- [ ] Olah data responden (due 2026-12-20)
- [x] Sebar kuesioner (due 2026-10-10)
- [ ] Rapikan daftar pustaka

## Catatan bimbingan

- 3 September 2026: bab 1 disetujui, bab 2 perlu ditambah teori.
- 1 Oktober 2026: revisi harus selesai sebelum 15 Oktober 2026.
- 22 Oktober 2026: metode diganti menjadi kualitatif.
`,
    'Kuliah/Jadwal.md': `# Jadwal semester ganjil

| Hari | Kuliah | Ruang |
| --- | --- | --- |
| Senin | Statistik | A.201 |

Kuliah berakhir 18 Desember 2026. UAS dari 4 Januari 2027 sampai 15 Januari 2027.
Batas akhir pengisian KRS adalah 21 Agustus 2026.
`,
    'Kuliah/Beasiswa.md': `# Beasiswa

- LPDP: pendaftaran dibuka sampai 30 November 2026.
- Bank Daerah: pendaftaran ditutup 12 Oktober 2026, sudah daftar.
- Yayasan Bina: berkas paling lambat 5 Desember 2026
- Surat rekomendasi berlaku sampai 30 Juni 2027.
`,
    'Kuliah/Statistik dasar.md': `# Statistik dasar

Rata-rata: jumlah dibagi banyaknya data
Median: nilai tengah
Modus: nilai yang paling sering muncul

Contoh: data 4, 5, 5, 6. Rata-rata: 5. Lihat [[Statistk dasar#Median]] dan [[Uji t]].

## Median

Urutkan dulu.
`,
    'Kuliah/Uji T.md': '# Uji T\n\nMembandingkan dua rata-rata. Kembali ke [[Statistik dasar#Median]].\n',
    'Kos.md': `# Kos

- Sewa: Rp 900.000 per bulan
- Ibu kos: Bu Yanti
- Wifi: kos-atas / sandi di dompet
- Kontrak kos sampai 31 Agustus 2027.
- Bayar listrik paling lambat tanggal 20 setiap bulan.
- Garansi kipas berlaku hingga 14 November 2026.
`,

    /* A shop. */
    'Usaha/Kedai Senja.md': `# Kedai Senja

- Modal awal: Rp 25.000.000
- Buka: 07.00 sampai 21.00
- Izin PIRT berlaku sampai 9 Desember 2026.
- Sewa kios dibayar sampai 31 Maret 2027.
- Promo kopi susu berlaku 1 November 2026 sampai 30 November 2026.

![[denah.png]]
![[menu natal.png]]

## Pemasok

### Susu

- Pemasok: Susu Murni Boyolali
- Harga: Rp 14.000

### Kopi

- Pemasok: Tani Jaya
- Harga: Rp 120.000
`,
    'Usaha/Resep es kopi.md': `# Resep es kopi

- Espresso: 30 ml
- Susu: 120 ml
- Gula aren: 20 ml

Versi manis:

- Espresso: 30 ml
- Susu: 100 ml
- Gula aren: 30 ml
`,
    'Usaha/Rapat tim.md': `# Rapat tim

## 5 Oktober 2026

- Dina: stok gelas menipis
- Raka: mesin perlu servis sebelum 12 Oktober 2026
- Dina: cari pemasok gelas

## 2 November 2026

- Dina: gelas sudah datang
- Raka: servis mesin selesai 11 Oktober 2026
`,
    'Usaha/Karyawan.md': `# Karyawan

## Dina

- Mulai: 1 Februari 2025
- Gaji: Rp 2.400.000
- Kontrak berlaku sampai 31 Januari 2027

## Raka

- Mulai: 1 Juli 2025
- Gaji: Rp 2.200.000
- Kontrak berlaku sampai 30 November 2026
`,
    'Memory/Kedai Senja.md': `# Kedai Senja

- 2026-05-12 (Claude): Harga es kopi: Rp 18.000
- 2026-05-12 (Claude): Kasir: Moka
- 2026-08-19 (Codex): Harga es kopi: Rp 20.000
- 2026-08-19 (Codex): Pemasok gelas: Plastindo
- 2026-10-28 (Claude): Kasir: Moka (paket gratis)
- 2026-10-28 (Claude): Libur Natal: 25 Desember
- 2026-11-03 (Claude): Izin PIRT harus diperpanjang sebelum 2026-12-09.
- 2026-11-03 (Claude): Keputusan: tidak buka cabang tahun ini.
- 2026-12-02 (Codex): Keputusan: menu natal hanya tiga.
`,
    'Memory/Keluarga.md': `# Keluarga

- 2026-04-02 (Claude): Anak: Bima, lahir 2019
- 2026-04-02 (Claude): Anak: Sekar, lahir 2022
- 2026-04-02 (Claude): Dokter anak: dr. Fitri
- 2026-09-15 (Claude): Sekolah Bima: SD Melati
- 2026-09-15 (Claude): Alergi: udang
- 2026-09-20 (Claude): Alergi: kacang
`,

    /* A developer. */
    'Memory/Ledger.md': `# Ledger

- 2026-03-04 (Claude): Database: PostgreSQL 15
- 2026-03-04 (Claude): API base URL: https://api.ledger.test/v1
- 2026-06-21 (Claude): Database: PostgreSQL 16
- 2026-06-21 (Claude): The tests run with \`npm test\`.
- 2026-07-08 (Codex): API base URL: https://api.ledger.test/v1/
- 2026-07-08 (Codex): Release day: Tuesday
- 2026-10-14 (Claude): Release day: Thursday
- 2026-10-14 (Claude): Fixed: rounding of negative amounts
- 2026-10-15 (Claude): Fixed: the date in the export
- 2026-11-02 (Codex): The free trial of the monitoring ends; it is free until 2026-12-01.
- 2026-11-20 (Claude): Freeze: no releases from 2026-12-18 until 2027-01-04.
`,
    'Memory/Ledger infrastructure.md': `# Ledger infrastructure

- 2026-02-01 (Claude): Region: eu-west-1

## Staging

- Database: SQLite
- Replicas: 1

## Production

- Database: PostgreSQL 16
- Replicas: 3
- Domain registered until 2026-12-05
`,
    'Memory/Writing style.md': `# Writing style

- Tone: plain, friendly
- Spelling: British
- Spelling: American in code
- Do: short sentences
- Do: active voice
- Don't: exclamation marks
- Don't: emojis
`,
    'Memory/Conversations/2026-11-02 Ledger export.md': `---
date: 2026-11-02
tags: [conversation]
---
# Ledger export

## 15:02, Codex

The export writes CSV and JSON now.

Open questions:

- Which separator does the accountant need?
- Write the docs for the JSON export

## 17:40, Codex

Docs for the JSON export are written.
`,
    'Memory/Conversations/2026-11-24 Ledger import.md': `---
date: 2026-11-24
tags: [conversation]
---
# Ledger import

## 09:12, Claude

Started on the import of bank files.

Next steps:
- [ ] Handle files with two currencies
- [x] Read the header
- Ask the bank for a sample file

Not open: the export.
`,
    'Memory/Conversations/2026-12-08 Bank sample.md': `---
date: 2026-12-08
tags: [conversation]
---
# Bank sample

## 10:00, Claude

- The bank sent a sample file, asked for on 24 November.
- Still open: none
`,
    'Memory/Conversations/2026-10-06 Liburan akhir tahun.md': `---
date: 2026-10-06
tags: [conversation]
---
# Liburan akhir tahun

## 19:30, Claude

Pilihan: Batu atau Dieng. Condong ke Dieng.

Masih terbuka:
- Pesan penginapan di Dieng
- Cek kondisi mobil
`,
    'Memory/Conversations/2026-10-30 Penginapan.md': `---
date: 2026-10-30
tags: [conversation]
---
# Penginapan

## 20:11, Claude

Penginapan di Dieng sudah dipesan untuk 28 Desember 2026.
`,
    'Memory/Tasks/Migrate the invoices.md': `---
type: task
status: doing
claimed_by: Codex
claimed_until: 2026-12-19T08:00:00Z
claim: 9ab1c2d3e
---
# Migrate the invoices

## Parts

- [x] Read the old ones
- [ ] Write the new ones
`,
    'Memory/Tasks/Print the menu.md': `---
type: task
status: done
---
# Print the menu

- [x] Design
- [ ] Order the paper
`,
    'Memory/Tasks/Choose a photographer.md': `---
type: task
status: waiting
---
# Choose a photographer

## Log

- 2026-12-20 10:00 (Claude): Question: Anton or Mira?
`,
    'Memory/Tasks/Update the price list.md': `---
type: task
status: todo
needs: ["[[Migrate the invoices]]"]
due: 2027-01-10
---
# Update the price list
`,

    /* A household and everything else. */
    'House/Boiler.md': `# Boiler

- Make: Vaillant
- Serial number: 21-18-0044
- Guarantee valid until 14 October 2026
- Serviced on 3 October 2025. Next service due by 3 October 2026.
- Engineer: Colin, 07700 900111
`,
    'House/Car.md': `---
expires: 2027-02-01
---
# Car

- MOT expires 30 November 2026.
- Insurance: Aviva, renewed on 12 March 2026
- Tax is paid until 1 July 2027.
- Tyres were due before 2026-08-01 and are done.
- The recall offer was valid until 2026-05-01.
`,
    'House/Paint colours.md': `# Paint colours

Hall: Skimming Stone
Kitchen: Wimborne White
Hall ceiling: All White

See [[Boiler]], [[Kitchen floor]] and [[Paint colors]].
`,
    'House/Sale of the flat.md': `# Sale of the flat

Contracts were to be exchanged by 1 September 2026, and they were.
The buyers had until 15 September 2026 to find the money.
The estate agent wanted the keys before 30 September 2026.
Completed 30 September 2026.
`,
    'Health/Appointments.md': `# Appointments

- Dentist: scheduled for 9 November 2026, went well
- Eye test: book before 1 December 2026
- Flu jab: free until 31 March 2027
- Blood test 14 October 2026: fine
- Prescription is valid until 20 December 2026
`,
    'Health/Weight.md': `# Weight

- 2026-11-01: 81
- 2026-11-08: 80.4
- Goal: 78 by 1 December 2026
`,
    'Books/Dune.md': `# Dune

- Author: Frank Herbert
- Published: 1965
- Pages: 612
- Rating: 5

> "I must not fear."

Borrowed from Sam. Read again before the film on 18 December 2026.
`,
    'Books/Middlemarch.md': `# Middlemarch

- Author: George Eliot
- Published: 1871
- Pages: 880
- Rating: 4
`,
    'Travel/Japan 2025.md': `# Japan 2025

- Rail pass valid until 21 April 2025
- Return the pocket wifi by 22 April 2025
- [ ] Sort the photos
`,
    'Travel/Passport.md': `# Passport

- Number: in the safe
- Expires: 8 May 2031
- Hana's passport expires on 2 December 2026
- Visa for Vietnam expired on 1 August 2026
`,
    'Clubs/Choir.md': `# Choir

- Subscription due 1 October 2026 - paid
- Send the programme to the printer by 27 November 2026
- Concert: 12 December 2026
- Rehearsals until 11 December 2026, every Friday
- Tickets available until 10 December 2026
`,
    'Clubs/Minutes.md': `# Minutes

## 12 October 2026

- Ann: the hall is booked until 20:00
- Action: Peter to write to the council by 1 November 2026
- Ann: we need chairs

## 9 November 2026

- Ann: chairs found
- Action: Peter to ask for a grant
`,
    'Work/Hiring.md': `# Hiring

The advert closes on 4 December 2026. Applications received by 4 December 2026 will be read.
We agreed that offers go out before 24 December 2026.

- [ ] Write the rejections (due 2026-12-22)
- [ ] Plan the interviews (due 2026-12-23)
- [-] Ask HR for a room (due 2026-12-01)
`,
    'Work/Decisions.md': `# Decisions

- 2026-03-01: we use the blue logo until 2026-09-01.
- 2026-09-02: we use the green logo.
- Suppliers must be paid within 30 days.
`,
    'Work/Client Ophelia.md': `# Client Ophelia

- Contact: Ines
- Contact: Rob
- Rate: 85 per hour
- The quote of 4 October 2026 is valid until 4 November 2026.
- Invoice 118 is due 2 December 2026.

![[Invoice 118.pdf]] [[Client Ophelia#Rates]] [[Client Ofelia]]
`,
    'Work/Client Orlando.md': `# Client Orlando

- Contact: Ines
- Rate: 95 per hour

[[Client Ophelia]] pays less. See [[Work/Decisions#2026-09-02]].
`,
    'Work/Handbook.md': `# Handbook

Holiday must be asked for before 1 December of the year before.
Laptops are replaced after four years. The policy of 1 January 2026 replaces the one of 2023.
The old VPN worked until 1 July 2026; since then use the new one.
Expenses for the summer party had to be sent in by 31 August 2026.
`,
    'Work/Release notes.md': `# Release notes

## 2.1

- Export: faster
- Import: two currencies
- Support for the old format ends; it is available until 1 December 2026.

## 2.0

- Export: new
- Import: new
`,
    'Work/OKR.md': `---
review: 2026-12-01
tags: [okr]
---
# OKR

- [ ] Ten new clients (due 2026-12-31)
- [ ] Publish the case study (due 2026-11-30)
`,
    'Inbox.md': `# Inbox

- kartu perpus habis masa berlakunya 2 Desember 2026
- jangan lupa balas email Pak Joko sebelum 1 Desember 2026
- tenggat lapor pajak diundur dari 30 November 2026 ke 31 Desember 2026
- film bagus: Laskar Pelangi
- film bagus: Petualangan Sherina
- [ ] beli kado Sekar (due 2026-12-19)
- diskon toko buku sampai 12 Desember 2026
- paket dari Rina sudah sampai 12 Desember 2026
`,
    'Ideas/Greenhouse.md': `# Greenhouse

Grandad kept tomatoes under glass until the first frost, and the wooden frame lasted from 1962 until the storm. I would
like to build a smaller one behind the shed, with old windows from the house, a gutter that fills the water butt, and
enough room for a chair. Budget first, though. [[Greenhouses]] and [[Boiler]].
`,
    'Ideas/Greenhouse draft.md': `# Greenhouse draft

Grandad kept tomatoes under glass until the first frost, and the wooden frame lasted from 1962 until the storm. I would
like to build a smaller one behind the shed, with old windows from the house, a gutter that fills the water butt, and
enough room for a chair. Budget first, though. [[Greenhouses]] and [[Boiler]].
`,
    'Clubs/Choir (conflict 2026-12-11 19-20-31 p2m4).md': '# Choir\n\n- Subscription due 1 October 2026\n',
  },
  worth: [
    ['past-date', 'Kuliah/Skripsi.md', 'deadline'],
    ['past-date', 'Kuliah/Skripsi.md', 'revisi bab 3'],
    ['overdue-box', 'Kuliah/Skripsi.md', 'Olah data'],
    ['past-date', 'Kuliah/Jadwal.md', 'pengisian KRS'],
    ['past-date', 'Kuliah/Beasiswa.md', 'LPDP'],
    ['past-date', 'Kuliah/Beasiswa.md', 'Yayasan Bina'],
    ['broken-link', 'Kuliah/Statistik dasar.md', 'Statistk'],
    ['past-date', 'Kos.md', 'Garansi kipas'],
    ['past-date', 'Usaha/Kedai Senja.md', 'Izin PIRT'],
    ['past-date', 'Usaha/Kedai Senja.md', 'Promo kopi susu'],
    ['broken-link', 'Usaha/Kedai Senja.md', 'menu natal.png'],
    ['past-date', 'Usaha/Karyawan.md', '30 November 2026'],
    ['same-key', 'Memory/Kedai Senja.md', 'Harga es kopi: Rp 18.000'],
    ['past-date', 'Memory/Kedai Senja.md', 'Izin PIRT'],
    ['same-key', 'Memory/Ledger.md', 'Database: PostgreSQL 15'],
    ['same-key', 'Memory/Ledger.md', 'Release day: Tuesday'],
    ['past-date', 'Memory/Ledger.md', 'free until'],
    ['past-date', 'Memory/Ledger infrastructure.md', 'Domain registered'],
    ['still-open', 'Memory/Conversations/2026-11-02 Ledger export.md', 'Which separator'],
    ['still-open', 'Memory/Conversations/2026-11-24 Ledger import.md', 'two currencies'],
    ['still-open', 'Memory/Conversations/2026-10-06 Liburan akhir tahun.md', 'Cek kondisi mobil'],
    ['stuck-task', 'Memory/Tasks/Migrate the invoices.md', ''],
    ['past-date', 'House/Boiler.md', 'Guarantee'],
    ['past-date', 'House/Boiler.md', 'Next service'],
    ['past-date', 'House/Car.md', 'MOT'],
    ['broken-link', 'House/Paint colours.md', '[[Paint colors]]'],
    ['past-date', 'Health/Appointments.md', 'Eye test'],
    ['past-date', 'Health/Appointments.md', 'Prescription'],
    ['past-date', 'Travel/Passport.md', 'Hana'],
    ['past-date', 'Clubs/Choir.md', 'programme'],
    ['past-date', 'Clubs/Choir.md', 'Tickets'],
    ['overdue-box', 'Work/Hiring.md', 'rejections'],
    ['past-date', 'Work/Client Ophelia.md', 'The quote'],
    ['past-date', 'Work/Client Ophelia.md', 'Invoice 118 is due'],
    ['broken-link', 'Work/Client Ophelia.md', '#Rates'],
    ['broken-link', 'Work/Client Ophelia.md', 'Ofelia'],
    ['broken-link', 'Work/Client Orlando.md', '#2026-09-02'],
    ['past-date', 'Work/Release notes.md', 'old format'],
    ['past-date', 'Work/OKR.md', 'review'],
    ['overdue-box', 'Work/OKR.md', 'case study'],
    ['past-date', 'Inbox.md', 'kartu perpus'],
    ['past-date', 'Inbox.md', 'Pak Joko'],
    ['overdue-box', 'Inbox.md', 'kado Sekar'],
    ['past-date', 'Inbox.md', 'diskon toko buku'],
    ['duplicate', 'Ideas/Greenhouse.md', ''],
    ['conflict-copy', 'Clubs/Choir.md', ''],
  ],
}

export const THIRD: NoteSet = {
  files: ['img/peta.jpg'],
  notes: {
    'Masjid/Kepanitiaan Qurban.md': `# Kepanitiaan Qurban

- Ketua: Pak Slamet
- Bendahara: Bu Ratna
- Pendaftaran peserta ditutup sebelum 20 Mei 2026.
- Laporan keuangan harus masuk paling lambat 30 Juni 2026.
- Kupon sisa sudah dikembalikan sebelum 1 Juni 2026.
- Izin keramaian berlaku sampai 28 Mei 2026.
`,
    'Masjid/Kas.md': `# Kas

- 1 November 2026: saldo Rp 4.100.000
- 1 Desember 2026: saldo Rp 3.750.000
- Iuran listrik jatuh tempo 5 Desember 2026.
- Iuran sampah: Rp 30.000
- Iuran sampah: Rp 35.000
`,
    'Kesehatan/Ibu.md': `# Ibu

- Kontrol berikutnya: 14 Desember 2026
- Rujukan BPJS berlaku sampai 3 Desember 2026.
- Obat darah tinggi: amlodipin 5 mg
- Obat darah tinggi: amlodipin 10 mg
- Obat habis sebelum 10 November 2026, sudah dibelikan lagi.
- Dokter: dr. Wulan
`,
    'Kesehatan/Lari.md': `# Lari

Target 10 km sebelum 1 Desember 2026, tercapai 23 November.
Lomba dijadwalkan 13 Desember 2026.
Sepatu lama dipakai sampai 12 Agustus 2026.
Diskon sepatu 30% hanya sampai 15 Desember 2026!
`,
    'Rumah/Renovasi dapur.md': `---
status: selesai
tenggat: 2026-09-30
---
# Renovasi dapur

- Tukang: Pak Darmo
- Cat harus dibeli sebelum 1 September 2026
- [ ] Bayar sisa (due 2026-10-05)
`,
    'Rumah/Dokumen.md': `# Dokumen

| Dokumen | Berlaku sampai |
| --- | --- |
| SIM Andi | 4 November 2026 |

- SIM Andi berlaku sampai 4 November 2026
- SIM Tuti berlaku sampai 9 Maret 2028
- PBB 2026: paling lambat 30 September 2026, lunas 12 Agustus
- Asuransi rumah diperpanjang sampai 1 Mei 2027
- KTP berlaku seumur hidup
`,
    'Rumah/Tamu.md': `# Tamu

Paman menginap sampai 9 November 2026.
Sejak 2 Oktober 2026 pintu samping rusak. Sebelum 2 Oktober 2026 tidak ada masalah.
Kunci cadangan harap dikembalikan sebelum 12 November 2026.
`,
    'Belajar/Kosakata.md': `# Kosakata

- until: sampai
- due: jatuh tempo
- before: sebelum
- "Submit it by 1 October 2026" artinya kirim sebelum tanggal itu.
`,
    'Belajar/Kursus.md': `# Kursus

- Akses kursus gratis sampai 30 November 2026.
- Ujian akhir: 12 Desember 2026
- Sertifikat dikirim paling lambat 14 hari setelah ujian.
- Pengajar: Mira
- Pengajar: Mira Lestari
`,
    'Projects/Newsletter.md': `# Newsletter

- Editor: Paula
- Copy deadline: 4 December 2026
- Issue 12 went out on 7 December 2026.
- Printer needs the files by 2 December 2026.
- The deadline for issue 13 is 8 January 2027.
- The deadline of 6 November 2026 was moved to 9 November 2026.
- Ad space is reserved until 18 December 2026.
`,
    'Projects/Website relaunch.md': `# Website relaunch

## Plan

- Design approved by 1 October 2026
- Content ready by 1 November 2026
- Launch planned for 1 December 2026

## Status

- Design approved on 28 September 2026.
- Launch moved to 15 January 2027.
`,
    'Projects/Thesis Paula.md': `# Thesis Paula

The first draft is due on 15 November 2026. The second is due on 15 February 2027.
She has until 30 November 2026 to register the title.
Hand in the form no later than 10 December 2026.
`,
    'Projects/Grant.md': `# Grant

Applications must be received before 1 October 2026. We sent ours on 24 September 2026.
The committee will decide by 15 December 2026.
Money has to be spent by 30 June 2027.
`,
    'People/Tom.md': `# Tom

- Birthday: 4 May
- Works at: Harlow
- Phone: 07700 900222
- Phone: 07700 900333
- Away until 5 December 2026
- Lent him the drill, he will return it before 1 November 2026
- Lived in Leeds until 1 March 2026
`,
    'People/Andrea.md': '# Andrea\n\nSister of [[Andreas]]. Works with [[Toms]] and [[Tomm]].\n',
    'Recipes/Kimchi.md': `# Kimchi

Made 1 November 2026, eat before 1 December 2026.
Best before 12 March 2026 on the fish sauce.
- Salt: 2%
- Salt: 3% in summer
`,
    'Memory/Rumah.md': `# Rumah

- 2026-07-10 (Claude): Tukang ledeng: Pak Joni, 0812-0000-1111
- 2026-07-10 (Claude): Token listrik: 1300 VA
- 2026-09-01 (Claude): Daya listrik: 1300 VA
- 2026-11-05 (Codex): Daya listrik: 2200 VA
- 2026-11-05 (Codex): Internet: IndiHome
- 2026-11-28 (Claude): Internet: Biznet
- 2026-11-28 (Claude): Langganan lama berhenti 30 November 2026.
- 2026-11-28 (Claude): Modem lama harus dikembalikan sebelum 10 Desember 2026.
`,
    'Memory/Newsletter.md': `# Newsletter

- 2026-08-01 (Claude): Newsletter printer: Hobbs
- 2026-08-01 (Claude): Tone: warm
- 2026-11-01 (Codex): Tone: warm, a little dry
- 2026-11-01 (Codex): Number of copies: 400
- 2026-12-05 (Codex): Number of copies: 450
- 2026-12-05 (Codex): Subject line of 12: Winter light
`,
    'Memory/Print shops.md': `# Print shops

- 2026-10-10 (Codex): Newsletter printer: Inkwell
- 2026-10-10 (Codex): Opening hours: 9 to 17
`,
    'Memory/Preferences.md': `# Preferences

- Units: metric
- Coffee: black
- Answers: short
- Answers: in Indonesian
- Editor: Vim at work
- Editor: Zed at home
- Meeting day: Monday
- Meeting day: Wednesday
`,
    'Memory/Conversations/2026-11-12 Thesis Paula.md': `---
date: 2026-11-12
tags: [conversation]
---
# Thesis Paula

## 11:00, Claude

Outline agreed.

## Still open

- Find two more sources on tides
- Paula sends the draft on Friday
`,
    'Memory/Conversations/2026-12-14 Renovasi kamar.md': `---
date: 2026-12-14
tags: [conversation]
---
# Renovasi kamar

## 21:00, Codex

Anggaran dihitung: Rp 6 juta.

Langkah berikutnya:

1. Minta penawaran dari dua tukang
2. Pilih warna cat (sudah)
`,
    'Memory/Conversations/2026-09-09 Garden plan.md': `---
date: 2026-09-09
tags: [conversation]
---
# Garden plan

## 08:15, Claude

We measured the beds. Open: whether the pear tree stays

## 08:40, Claude

The pear tree stays.
`,
    'Memory/Tasks/Order seeds.md': `---
type: task
status: todo
needs: ["[[Make a seed list]]"]
---
# Order seeds
`,
    'Memory/Tasks/Repair the bike.md': `---
type: task
status: waiting
---
# Repair the bike

## Log

- 2026-12-18 08:00 (Codex): Question: New chain or new wheel?
`,
    'Travel/Dieng.md': `# Dieng

![[peta.jpg]]

- Berangkat 27 Desember 2026
- Uang muka penginapan dibayar sebelum 15 Desember 2026
- [ ] Servis mobil (due 2026-12-21)
- [ ] Beli jaket 📅 2026-12-26
- Tiket masuk online berlaku 1 hari
- Lihat [[Rumah/Dokumen#SIM]] dan [[Renovasi dapur]]
`,
    'Reading/Quotes.md': `# Quotes

"Pay the piper by 1 November 2026," he said, and nobody did.

> Rent is due on 1 December 2026.
`,
  },
  worth: [
    ['past-date', 'Masjid/Kepanitiaan Qurban.md', 'Laporan keuangan'],
    ['past-date', 'Masjid/Kas.md', 'Iuran listrik'],
    ['past-date', 'Kesehatan/Ibu.md', 'Rujukan'],
    ['past-date', 'Kesehatan/Lari.md', 'Diskon'],
    ['past-date', 'Rumah/Dokumen.md', 'SIM Andi'],
    ['past-date', 'Rumah/Tamu.md', 'Kunci cadangan'],
    ['past-date', 'Belajar/Kursus.md', 'Akses kursus'],
    ['past-date', 'Projects/Newsletter.md', 'Printer needs'],
    ['past-date', 'Projects/Thesis Paula.md', 'first draft'],
    ['past-date', 'Projects/Thesis Paula.md', 'register the title'],
    ['past-date', 'Projects/Thesis Paula.md', 'Hand in'],
    ['past-date', 'Projects/Grant.md', 'committee'],
    ['past-date', 'People/Tom.md', 'Away'],
    ['past-date', 'People/Tom.md', 'drill'],
    ['past-date', 'Recipes/Kimchi.md', 'eat before'],
    ['same-key', 'Memory/Rumah.md', '1300 VA'],
    ['same-key', 'Memory/Rumah.md', 'IndiHome'],
    ['past-date', 'Memory/Rumah.md', 'Modem lama'],
    ['same-key', 'Memory/Newsletter.md', 'printer: Hobbs'],
    ['same-key', 'Memory/Newsletter.md', '400'],
    ['same-key', 'Memory/Preferences.md', 'Monday'],
    ['still-open', 'Memory/Conversations/2026-11-12 Thesis Paula.md', 'sources'],
    ['still-open', 'Memory/Conversations/2026-11-12 Thesis Paula.md', 'Friday'],
    ['still-open', 'Memory/Conversations/2026-12-14 Renovasi kamar.md', 'penawaran'],
    ['stuck-task', 'Memory/Tasks/Order seeds.md', ''],
    ['past-date', 'Travel/Dieng.md', 'Uang muka'],
    ['overdue-box', 'Travel/Dieng.md', 'Servis mobil'],
    ['broken-link', 'Travel/Dieng.md', '#SIM'],
  ],
}
