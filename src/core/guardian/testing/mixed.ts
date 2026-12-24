/**
 * Notes of a household, a shop and a team in Indonesian and English, with as
 * many near misses as real faults: two cats, two readings of a scale, a story
 * with a date in it, contracts that were followed by another, forms.
 */
import type { NoteSet } from './notes'

export const FOURTH: NoteSet = {
  files: ['foto atap.jpg'],
  notes: {
    'Memory/Website.md': `# Website

- 2025-11-03 (Claude): Annual budget: Rp 12 juta
- 2026-05-14 (Claude): Hosting: Niagahoster
- 2026-05-14 (Claude): CMS: WordPress
- 2026-10-19 (Codex): Hosting: Vercel
- 2026-10-19 (Codex): The old site stays online until 30 November 2026.
- 2026-10-20 (Codex): Repository: git@github.com:acme/site.git
- 2026-11-02 (Claude): Annual budget: Rp 18 juta
- 2026-12-01 (Claude): The user wants the blog in both languages.
`,
    'Memory/Database.md': `# Database

- 2026-06-02 (Claude): Engine: PostgreSQL 15
- 2026-06-02 (Claude): Port: 5432
- 2026-06-02 (Claude): Backup: every night, kept for 30 days
- 2026-11-28 (Gemini CLI): Engine: PostgreSQL 17
- 2026-11-28 (Gemini CLI): Extensions: pgvector, postgis

## Staging

- Port: 5433
- Engine: PostgreSQL 17
`,
    'Memory/Reading list.md': `# Reading list

- 2026-03-01 (Claude): Finished book: Laut Bercerita
- 2026-06-11 (Claude): Finished book: Pulang
- 2026-08-20 (Claude): Buku: Atomic Habits
- 2026-09-02 (Claude): Buku: Bumi Manusia
- 2026-09-10 (Claude): Movie: Dune
- 2026-10-10 (Claude): Movie: Siksa Kubur
`,
    'Memory/Pembelian.md': `# Pembelian

- 2026-09-01 (Claude): Invoice: INV-2291
- 2026-10-01 (Claude): Invoice: INV-2304
- 2026-09-04 (Claude): Supplier: PT Maju Jaya
- 2026-10-04 (Claude): Supplier: CV Abadi
- 2026-10-05 (Claude): Dibeli: printer Epson L3210
- 2026-11-05 (Claude): Dibeli: kursi kantor
- 2026-11-06 (Claude): Batas pembelian tanpa persetujuan: Rp 2.000.000
`,
    'Memory/Keluarga.md': `# Keluarga

## Rina

- Sekolah: SDN 3 Depok
- Kelas: 3
- Ulang tahun: 3 Mei

## Dodi

- Sekolah: SMPN 1 Depok
- Kelas: 7
- Ulang tahun: 19 Agustus

## Ibu

- Obat: Amlodipine
- Obat: Metformin
- Dokter: dr. Hartono
- Alergi: penisilin
`,
    'Memory/Preferences.md': `# Preferences

- The user prefers short answers.
- Answers: in Indonesian unless asked in English
- Tone: friendly
- Units: metric
- Editor: VS Code
- Editor: Zed
- Commit messages: imperative mood
- 2026-07-04 (Claude): Night mode: on
- 2026-07-04 (Claude): Never delete a branch without asking.
`,
    'Memory/Kos Depok.md': `# Kos Depok

- 2026-01-10 (Claude): Sewa: Rp 1.500.000 per bulan
- 2026-01-10 (Claude): Listrik: token
- 2026-07-01 (Claude): Sewa: Rp 1.650.000 per bulan
- 2026-07-01 (Claude): Kontrak berlaku sampai 30 Juni 2027.
- 2026-09-15 (Claude): Wifi: Biznet 50 Mbps
`,
    'Memory/Team.md': `# Team

- Designer: Maya
- Backend: Bagus
- Backend: Tono
- QA: Lestari
- Daily standup: 09.30
- Retro: every other Friday
- Payroll day: 25
- Payroll day: 28
`,
    'Memory/Servers.md': `# Servers

- web-01: 10.0.0.4
- web-02: 10.0.0.5
- Server: web-01 runs the shop
- Server: web-02 runs the blog
- SSH port: 2222
- SSH user: deploy

Firewall:

- Port: 22
- Port: 443
- Port: 80
`,
    'Memory/Deploy.md': `# Deploy

- 2026-08-01 (Claude): Website SSH port: 22
- 2026-08-01 (Claude): Release: v1.4
- 2026-08-29 (Claude): Release: v1.5
- 2026-09-01 (Codex): Staging URL: https://staging.acme.example
- 2026-11-01 (Codex): Staging URL: https://next.acme.example
- 2026-11-03 (Codex): Freeze: no deploys until 5 January 2027
`,
    'Memory/Kesehatan.md': `# Kesehatan

- 2026-02-10 (Claude): Tekanan darah: 130/85
- 2026-08-12 (Claude): Tekanan darah: 125/80
- 2026-03-01 (Claude): Berat badan: 71 kg
- 2026-09-01 (Claude): Berat badan: 68 kg
- 2026-09-01 (Claude): Kolesterol: 190
- 2026-12-01 (Claude): Kolesterol: 175
- 2026-10-02 (Claude): BPJS harus diperpanjang sebelum 1 November 2026.
`,
    'Memory/Kontak.md': `# Kontak

- Pak Harto: 0812-3456-7890
- Bu Sri: 0813-9999-1111
- Pak Harto: bengkel di Jalan Margonda
- Tukang ledeng: Pak Min
- Tukang ledeng: Pak Joko
`,
    'Memory/Trip Jepang.md': `# Trip Jepang

- 2026-10-02 (Claude): Hotel: Shinjuku Granbell
- 2026-10-02 (Claude): Hotel: Kyoto Tower Hotel
- 2026-10-03 (Claude): Flight: GA874 on 14 March 2027
- 2026-10-03 (Claude): Return flight: GA875 on 24 March 2027
- 2026-10-03 (Claude): Visa must be requested by 10 February 2027.
- 2026-10-08 (Claude): Budget: Rp 45 juta
- 2026-12-12 (Claude): Budget: Rp 52 juta
`,
    'Memory/Glosarium.md': `# Glosarium

- ARR: annual recurring revenue
- MRR: monthly recurring revenue
- Churn: pelanggan yang berhenti
- SLA: service level agreement
- SLA: 99,9 persen
`,
    'Memory/API.md': `# API

- 2026-04-01 (Claude): Rate limit: 60 per minute
- 2026-04-01 (Claude): Auth: bearer token
- 2026-04-02 (Claude): Base URL: \`https://api.acme.example/v1\`
- 2026-10-11 (Codex): Rate limit: 120 per minute
- 2026-10-11 (Codex): Base URL: \`https://api.acme.example/v2\`

\`\`\`
Port: 1
Port: 2
\`\`\`

| Key | Value |
| --- | --- |
| Port: | 8080 |
| Port: | 9090 |
`,
    'Memory/Log kerja.md': `# Log kerja

- 2026-12-01 (Claude): Ran the migration on staging, 214 rows changed.
- 2026-12-02 (Claude): Ran the migration on production, 214 rows changed.
- 2026-12-03 (Codex): Meeting: Bagus and Maya about the checkout
- 2026-12-09 (Codex): Meeting: Lestari about the test plan
- 2026-12-10 (Codex): Merged: PR 88
- 2026-12-11 (Codex): Merged: PR 91
`,
    'Memory/Lisensi.md': `# Lisensi

- 2026-03-03 (Claude): JetBrains license expires on 2026-11-20.
- 2026-03-03 (Claude): Figma: 3 seats, paid yearly
- 2026-05-05 (Claude): Domain acme.example is paid until 2027-05-05.
- 2026-06-06 (Claude): Sertifikat SSL berlaku sampai 6 September 2026.
- 2026-09-05 (Claude): Sertifikat SSL diperpanjang otomatis oleh Vercel.
`,
    'Memory/Rutinitas.md': `# Rutinitas

- Senin: gym
- Rabu: gym
- Kamis: les piano Rina
- Minggu: ke rumah Ibu
- Bangun: 05.00
- Bangun: 06.30 di akhir pekan
- Lunch: nasi Padang
- Lunch: soto ayam
`,
    'Memory/Kode warna.md': `# Kode warna

- Primary: #0F62FE
- Danger: #DA1E28
- Font: Inter
- Font: JetBrains Mono

## Dark

- Primary: #78A9FF
`,
    'Memory/Checkout.md': `# Checkout

- 2026-09-09 (Claude): Payment gateway: Midtrans
- 2026-09-09 (Claude): Decision: use QRIS for everything under Rp 500.000.
- 2026-09-30 (Claude): The user decided to keep cash on delivery.
- 2026-11-19 (Codex): Payment gateway: Xendit
- 2026-11-20 (Codex): Migrasi ke Xendit direncanakan pada 5 Desember 2026.
`,
    'Memory/Kucing.md': `# Kucing

- Nama kucing: Miko
- Nama kucing: Oyen
- Makanan: Royal Canin
- Vaksin berikutnya paling lambat 1 Desember 2026.
`,
    'Memory/Sekolah Rina.md': `# Sekolah Rina

- 2026-07-13 (Claude): Wali kelas: Bu Ani
- 2026-07-13 (Claude): SPP: Rp 350.000
- 2026-11-10 (Claude): SPP: Rp 375.000
- 2026-11-10 (Claude): Libur semester mulai 21 Desember 2026.
- 2026-11-12 (Claude): Study tour harus dibayar sebelum 25 November 2026.
- 2026-11-24 (Claude): Study tour sudah dibayar.
`,
    'Memory/Email.md': `# Email

- 2026-05-01 (Claude): Newsletter: goes out on Tuesdays
- 2026-05-02 (Claude): Subject line of last issue: Lebaran sale
- 2026-06-02 (Claude): Subject line of last issue: Back to school
- 2026-05-03 (Claude): Mailchimp list: 2.310 subscribers
- 2026-08-03 (Claude): Mailchimp list: 2.904 subscribers
`,
    'Memory/Mobil.md': `# Mobil

- 2026-02-02 (Claude): Plat: B 1234 XYZ
- 2026-02-02 (Claude): STNK berlaku sampai 14 Oktober 2026.
- 2026-02-02 (Claude): Ganti oli: 24.000 km
- 2026-08-02 (Claude): Ganti oli: 29.000 km
- 2026-08-02 (Claude): Bengkel: Pak Harto
`,
    'Memory/Aturan.md': `# Aturan

- Ask before sending any e-mail.
- Ask before spending money.
- Language of code comments: English
- Language of notes: Indonesian
- Timeout: 30 seconds for tests, 5 minutes for builds
- Max file size: 10 MB
- Max file size: 25 MB
`,
    'Memory/Conversations/2026-11-20 Migrasi Xendit.md': `---
date: 2026-11-20
tags: [conversation]
---
# Migrasi Xendit

## 14:05, Codex

Sandbox account is ready.

**Masih terbuka:**

- Pindahkan webhook pembayaran ke Xendit
- Uji refund di sandbox
- Beri tahu tim support

`,
    'Memory/Conversations/2026-11-27 Webhook.md': `---
date: 2026-11-27
tags: [conversation]
---
# Webhook

## 09:12, Codex

Webhook pembayaran dipindahkan ke Xendit and tested with three orders.

Next: nothing urgent.
`,
    'Memory/Conversations/2026-10-19 Hosting.md': `---
date: 2026-10-19
tags: [conversation]
---
# Hosting

## 20:40, Codex

Moved to Vercel.

Still open:
- [x] Point the DNS
- [ ] Cancel the Niagahoster subscription
- [ ] ~~Move the mail~~
`,
    'Memory/Conversations/2026-12-05 Ide logo.md': `---
date: 2026-12-05
tags: [conversation]
---
# Ide logo

## 11:00, Claude

Three sketches were made. Maya liked the second.

Masih terbuka: belum ada.
`,
    'Memory/Conversations/2026-12-08 Cuti Lebaran.md': `---
date: 2026-12-08
tags: [conversation]
---
# Cuti Lebaran

## 08:15, Claude

Next steps:

1. Tanya HR berapa sisa cuti tahun ini
2. Pesan tiket kereta sebelum 15 Januari 2027

`,
    'Memory/Conversations/2026-12-15 Laporan pajak.md': `---
date: 2026-12-15
tags: [conversation]
---
# Laporan pajak

## 19:00, Claude

- **Belum selesai:** kumpulkan bukti potong dari dua klien
- **Selesai:** unduh formulir 1770

`,
    'Memory/Conversations/2026-12-10 Bug login.md': `---
date: 2026-12-10
tags: [conversation]
---
# Bug login

## 10:00, Codex

The session cookie had no SameSite.

### Next

- Add a regression test for the cookie

## 16:30, Codex

Added the regression test for the cookie. All green.
`,
    'Memory/Conversations/2026-12-22 Dapur.md': `---
date: 2026-12-22
tags: [conversation]
---
# Dapur

## 21:00, Claude

Still open: choose the tiles
`,
    'Memory/Conversations/2026-02-11 Lomba.md': `---
date: 2026-02-11
tags: [conversation]
---
# Lomba

## 21:00, Claude

Still open: write the abstract
`,
    'Memory/Conversations/2026-12-12 Trip Jepang.md': `---
date: 2026-12-12
tags: [conversation]
---
# Trip Jepang

## 13:00, Claude

The budget goes up to Rp 52 juta because of the ryokan.

Open questions:

- Which day do we go to Nara?
- Do the children need their own Suica?

Next: see you tomorrow!
`,
    'Memory/Conversations/2026-12-14 Resume chat.md': `---
date: 2026-12-14
tags: [conversation]
---
# Resume chat

## 13:00, Claude

Open: the door to the archive, as the user joked.

Selanjutnya: tidak ada lagi untuk hari ini.
`,
    'Memory/Tasks/Pasang Xendit.md': `---
type: task
status: doing
claimed_by: Codex
claimed_until: 2026-12-18T10:00:00Z
---
# Pasang Xendit

## Log

- 2026-12-18 09:00 (Codex): Claimed.
`,
    'Memory/Tasks/Beri tahu tim support.md': `---
type: task
status: todo
---
# Beri tahu tim support soal Xendit
`,
    'Memory/Tasks/Pilih warna toko.md': `---
type: task
status: waiting
question: Biru atau hijau?
---
# Pilih warna toko

## Log

- 2026-12-09 09:00 (Claude): Asked.
`,
    'Memory/Tasks/Pilih font.md': `---
type: task
status: waiting
question: Inter?
---
# Pilih font

## Log

- 2026-12-20 09:00 (Claude): Asked.
`,
    'Home.md': `# Home

Mulai dari [[Proyek Toko]] dan [[Daftar Belanja]]. Ideas go to [[Inbox]].

- [[Rumah]] and [[Mobil Avanza]]
- [[Resep Rendang]]
- [[Buku yang mau dibaca]]
`,
    'Inbox.md': `# Inbox

- call the dentist
- https://example.com/article-about-tea
- ide: aplikasi untuk mencatat arisan
- rapat: tanya soal THR
`,
    'Proyek Toko.md': `---
status: active
deadline: 2026-11-30
---
# Proyek Toko

Toko daring untuk kopi Bu Sri. See [[Proyek Toko#Biaya]] and [[Rapat Toko 2026-10-07]].

## Biaya

- Domain: Rp 180.000
- Foto produk: Rp 750.000

## Jadwal

- Desain harus selesai sebelum 1 Oktober 2026.
- Launch planned for 5 December 2026.
`,
    'Proyek Blog.md': `---
status: done
deadline: 2026-08-01
---
# Proyek Blog

Must be online by 1 August 2026.
`,
    'Proyek Podcast.md': `---
status: published
deadline: 2026-09-01
---
# Proyek Podcast

Episode 1 is due 1 September 2026.
`,
    'Lamaran beasiswa.md': `# Lamaran beasiswa

Deadline LPDP: 15 Oktober 2026. Hasil: lolos administrasi.

Deadline Chevening: 7 October 2026 - rejected.

Deadline Erasmus: 15 January 2027.
`,
    'Lomba menulis.md': `# Lomba menulis

Batas waktu pengiriman naskah 20 November 2026. Naskah dikirim lewat pos tanggal 18.
`,
    'Kartu garansi.md': `# Kartu garansi

- Kulkas Sharp, garansi berlaku sampai 12 April 2026
- Mesin cuci LG, garansi sampai 3 Februari 2028
- Laptop: warranty valid until 2026-10-30
`,
    'Langganan.md': `# Langganan

| Layanan | Berlaku sampai |
| --- | --- |
| Netflix | berlaku sampai 1 Desember 2026 |
| Spotify | berlaku sampai 5 Desember 2026 |

Gym membership expires 30 November 2026.
`,
    'Tagihan.md': `# Tagihan

- [x] Listrik, jatuh tempo 20 November 2026
- [ ] PBB, jatuh tempo 30 September 2026
- [ ] Internet 📅 2026-12-10
- [ ] Asuransi mobil 📅 2027-02-01
- [x] Air 📅 2026-11-10
- Kartu kredit: jatuh tempo 17 November 2026, lunas
`,
    'Kontrak kerja.md': `# Kontrak kerja

Kontrak pertama berlaku sampai 31 Agustus 2026. Kontrak kedua berlaku sampai 31 Agustus 2028.
`,
    'Kontrak Toko Lama.md': `# Kontrak ruko lama

Sewa ruko berlaku sampai 30 Juni 2026, lalu kami pindah ke Margonda.
`,
    'Sejarah keluarga.md': `# Sejarah keluarga

Kakek harus kembali sebelum 17 Agustus 1945. Nenek tinggal di Solo sampai 3 Maret 1961.
`,
    'Cerpen Hujan.md': `# Hujan di Bulan Juni

Surat itu harus sampai sebelum 1 Juni 2026, kata Ayah. Ia berlari menembus hujan.
`,
    'Undang-undang PDP.md': `# UU PDP

Pasal 74 memberi masa transisi. "Semua pihak wajib menyesuaikan paling lambat 17 Oktober 2026."

> Pengendali data wajib patuh paling lambat 17 Oktober 2026.
`,
    'Kursus Rust.md': `# Kursus Rust

Exercises 1-4 must be handed in by 2 November 2026.

Exercises 5-8 must be handed in by 15 January 2027.

## Riwayat

- Exercise 0 must be handed in by 1 October 2026.
`,
    'Paspor.md': `---
expires: 2026-09-14
---
# Paspor

Nomor C1234567.
`,
    'SIM.md': `---
expires: 2029-03-03
---
# SIM A
`,
    'Evaluasi vendor.md': `---
review: 2026-10-01
---
# Evaluasi vendor

Vendor foto: cukup baik, agak lambat.
`,
    'Film/Dune.md': `---
type: review
review: 4/5
---
# Dune

Gambar bagus, cerita lambat.
`,
    'Buku/Bumi Manusia.md': `---
type: review
rating: 5
---
# Bumi Manusia

Harus dikembalikan ke perpustakaan sebelum 10 Oktober 2026.
`,
    'Resep Rendang.md': `# Resep Rendang

- Daging: 1 kg
- Santan: 1 liter
- Cabai: 200 g

1. Tumis bumbu.
2. Masukkan daging, masak sampai empuk.
3. Masukkan santan, aduk sampai kering.

Lihat juga [[Resep rendang]] dan [[Resep Opor]].
`,
    'Resep Opor.md': `# Resep Opor

Ayam, santan, kemiri. Mirip [[Resep Rendang#Bumbu]].
`,
    'Daftar Belanja.md': `# Daftar Belanja

- [ ] beras
- [ ] telur
- [ ] susu, use by 20 December 2026
`,
    'Rumah.md': `# Rumah

![[denah rumah.png]]

![[foto atap.jpg]]

Atap bocor di kamar belakang. Tukang: lihat [[Kontak tukang]].
`,
    'Mobil Avanza.md': `# Mobil Avanza

Servis berikutnya di [[Bengkel Pak Harto]]. Lihat [[Mobil Avansa]].
`,
    'Bengkel Pak Harto.md': `# Bengkel Pak Harto

## Jam buka

Senin sampai Sabtu.
`,
    'Kontak tukang.md': `# Kontak tukang

Pak Min, Pak Joko. Jam buka: [[Bengkel Pak Harto#Jam Buka]], alamat: [[Bengkel Pak Harto#Alamat]].
`,
    'Andi.md': `# Andi

Teman SMA. Kerja di Surabaya.
`,
    'Orang.md': `# Orang

- [[Andi]]
- [[Andy]]
- [[Andin]]
- [[Dewi Lestari]]
- [[Dewi Lestary]]
`,
    'Dewi Lestari.md': `# Dewi Lestari

Penulis Supernova.
`,
    'Kontrak.md': `# Kontrak

Lihat [[Kontak]] dan [[Kontrak kerja]].
`,
    'Catatan kuliah 1.md': `# Catatan kuliah 1

Lanjut di [[Catatan kuliah 2]] lalu [[Catatan kuliah 3]].
`,
    'Catatan kuliah 2.md': `# Catatan kuliah 2

Kembali ke [[Catatan kuliah 1#Ringkasan]].
`,
    'Go.md': `# Go

\`\`\`go
// must be removed by 2026-10-01
port := 8080
\`\`\`

Inline: \`expires 2026-10-01\`.

    due 2026-10-01
`,
    'Regex.md': `# Regex

\`[[:alpha:]]\` matches a letter, \`[[:digit:]]\` a digit. Not a link: \`[[Hom]]\`.
`,
    'Rapat Toko 2026-10-07.md': `# Rapat Toko 2026-10-07

Bu Sri: foto harus siap sebelum 1 November 2026.
Maya: bisa.

- Foto due 1 November 2026
- Budget: Rp 5 juta
- Budget: Rp 6 juta kalau dengan video
`,
    'Rapat/2026-11-04 Rapat bulanan.md': `# Rapat bulanan

Hadir: Maya, Bagus, Tono

- Bagus menyelesaikan checkout by 15 November 2026.
- [ ] Tono: kirim notulen 📅 2026-11-06
`,
    'Rapat/2026-12-02 Rapat bulanan.md': `# Rapat bulanan

Hadir: Maya, Bagus, Lestari

- Rilis dijadwalkan 10 Desember 2026.
`,
    'Harian/2026-11-30.md': `# 30 November 2026

- bangun kesiangan
- beli tiket konser, valid until 1 December 2026
- [ ] balas email Pak Rektor
`,
    'Harian/2026-12-01.md': `# 1 Desember 2026

Hujan seharian. Kirim naskah sebelum 5 Desember 2026.
`,
    'Harian/2026-12-02.md': `# 2 Desember 2026

- olahraga
- [x] kirim naskah
`,
    'Harian/2026-12-03.md': `# 3 Desember 2026

- olahraga
`,
    'Harian/2026-12-04.md': `# 4 Desember 2026

- olahraga
`,
    'Templates/Rapat.md': `# Rapat {{date}}

Hadir:
Keputusan:
Deadline: 2026-01-01
[[Orang]] [[Oranq]]
`,
    'Templates/Proyek.md': `---
status: active
deadline: 2026-01-31
---
# {{title}}

- [ ] Rencana 📅 2026-01-15
`,
    'Proyek/A/Checklist rilis.md': `# Checklist rilis

- [ ] Semua tes hijau di cabang utama
- [ ] Nomor versi dinaikkan di package.json
- [ ] Catatan rilis ditulis dalam dua bahasa
- [ ] Cadangan basis data dibuat dan diuji
- [ ] Rilis diumumkan di kanal tim dan ke pelanggan
`,
    'Proyek/B/Checklist rilis.md': `# Checklist rilis

- [ ] Semua tes hijau di cabang utama
- [ ] Nomor versi dinaikkan di package.json
- [ ] Catatan rilis ditulis dalam dua bahasa
- [ ] Cadangan basis data dibuat dan diuji
- [ ] Rilis diumumkan di kanal tim dan ke pelanggan
`,
    'Artikel/Kopi Gayo.md': `# Kopi Gayo

Kopi Gayo tumbuh di dataran tinggi Aceh, pada ketinggian seribu sampai seribu enam ratus meter. Rasanya tebal, asamnya rendah, dan aromanya mengingatkan pada rempah. Petani di sana memetik ceri merah dengan tangan, lalu mengupas dan menjemurnya selama beberapa hari.
`,
    'Artikel/Kopi Gayo salinan.md': `# Kopi Gayo (salinan)

Kopi Gayo tumbuh di dataran tinggi Aceh, pada ketinggian seribu sampai seribu enam ratus meter. Rasanya tebal, asamnya rendah, dan aromanya mengingatkan pada rempah. Petani di sana memetik ceri merah dengan tangan, lalu mengupas dan menjemurnya selama beberapa hari.
`,
    'Artikel/Kopi Toraja.md': `# Kopi Toraja

Kopi Toraja tumbuh di dataran tinggi Sulawesi, pada ketinggian seribu sampai seribu lima ratus meter. Rasanya tebal, asamnya rendah, dan aromanya mengingatkan pada cokelat. Petani di sana memetik ceri merah dengan tangan, lalu mengupas dan menjemurnya selama beberapa hari.
`,
    'Lagu/Tanah Airku.md': `# Tanah Airku

Tanah airku tidak kulupakan, kan terkenang selama hidupku. Biarpun saya pergi jauh, tidak kan hilang dari kalbu. Tanahku yang kucintai, engkau kuhargai.
`,
    'Home (conflict 2026-12-20 08-00-01 a1b2).md': `# Home

Mulai dari [[Proyek Toko]].
`,
    'Conflict resolution (work).md': `# Conflict resolution

How to talk when two people disagree.
`,
    'Archive/Proyek lama.md': `---
deadline: 2026-02-01
---
# Proyek lama

- [ ] Selesaikan 📅 2026-02-01

See [[Hime]].
`,
    'Sewa alat.md': `# Sewa alat

Tenda dan kompor harus kembali ke toko paling lambat 8 Desember 2026.

Kamera: must be returned by 1 December 2026. Returned it on the 30th.
`,
    'Konferensi.md': `# Konferensi

- Call for papers closes, submit by 12 October 2026
- Early bird until 1 November 2026
- Conference: 3 to 5 February 2027
- Hotel discount available until 15 December 2026
`,
    'Vaksin anak.md': `# Vaksin anak

- Rina: campak, sudah
- Dodi: tetanus, harus sebelum 1 September 2026
- Jadwal ulang ditunda sampai 5 November 2026
`,
    'Tanaman.md': `# Tanaman

Pupuk sampai 1 November 2026, sesudah itu istirahat. Panen dari 1 Agustus 2026 sampai 30 September 2026.
`,
    'Sprint 41.md': `# Sprint 41

Sprint 41 runs until 28 November 2026. Demo is planned for 27 November 2026.

- [x] Checkout
- [ ] Search
`,
    'Riset pasar.md': `# Riset pasar

Survey was open until 1 October 2026. Report expected by 15 November 2026.
`,
    'Menunggu.md': `# Menunggu

- Paket dari Jepang, expected before 1 December 2026
- Refund Tokopedia, promised by 5 December 2026
- Surat dari notaris
`,
    'Undangan.md': `# Undangan

RSVP by 10 December 2026 to Nisa. Acara 9 Januari 2027.
`,
    'Hutang.md': `# Hutang

- Budi pinjam Rp 500.000, bayar sebelum 1 November 2026
- Siti pinjam Rp 200.000, sudah kembali
`,
    'Kebun/Jadwal siram.md': `# Jadwal siram

Tomat: tiap pagi. Cabai: tiap sore. Tomat: jangan kena daun.
`,
    'Wifi.md': `# Wifi

SSID: rumah
Password: ada di laci
SSID: tamu
Password: ada di pintu
`,
    'Perjalanan/Bandung.md': `# Bandung

Kereta 07.10, hotel di Braga. ![[bandung.jpg]] [[Jepang]]
`,
    'Perjalanan/Tokyo 2025.md': `# Tokyo 2025

JR Pass valid until 14 April 2025. Hotel: Shinjuku.
`,
    'Perjalanan/Lombok.md': `# Lombok

Tiket kapal berlaku hingga 3 Desember 2026. Penginapan lihat [[Lombok#Penginapan]].

## Penginapan

Gili Air.
`,
    'Panduan/Pengaturan.md': `# Pengaturan

## Langkah 1: Pasang

## Langkah 2: Buka

Lihat [[#Langkah 1]] dan [[Pengaturan#Langkah 2: Buka]] dan [[Pengaturan#Langkah 3]].
`,
    'Panduan/FAQ.md': `# FAQ

Q: Kapan garansi habis?
A: Sesudah satu tahun.
Q: Bagaimana menukar barang?
A: Bawa struk.
`,
    'Areas/Home/Boiler.md': `# Boiler

Serviced 2025-11-02 by Heatwell. Next service due 2 November 2026.
`,
    'Areas/Home/Insurance.md': `# Insurance

- Policy: HX-2291
- Renewal: valid until 30 November 2026, renews automatically
- Old policy with Axa expired 1 March 2026
`,
    'Areas/Home/Moving out.md': `# Moving out

- Keys must be returned by 31 October 2026
- We handed the keys back on 30 October 2026.
`,
    'Areas/Home/Garden plan.md': `# Garden plan

- [ ] Prune the apple tree by 28 November 2026
- [ ] Order seeds, due 2027-01-20
- [x] Compost, due 2026-10-01
- [-] Pond, due 2026-09-01
`,
    'Areas/Money/Tax 2025.md': `# Tax 2025

The return had to be filed by 31 March 2026. Filed on 12 March.
`,
    'Areas/Money/Tax 2026.md': `# Tax 2026

The return must be filed by 31 March 2027.
`,
    'Areas/Money/Subscriptions.md': `# Subscriptions

- NYT: trial until 14 November 2026
- iCloud: monthly
- Gym: cancelled, valid until 30 September 2026
`,
    'Areas/Money/Loan to Sam.md': `# Loan to Sam

Sam owes me $200, will pay by 1 December 2026.
`,
    'Work/Roadmap.md': `---
tags: [work]
---
# Roadmap

## Q3

- Search must ship by 30 September 2026.

## Q4

- Mobile app must ship by 15 December 2026.

## Q1 2027

- Billing must ship by 31 March 2027.
`,
    'Work/Decisions.md': `# Decisions

- 2026-03-01: We use Redis for the queue until 1 June 2026.
- 2026-06-02: We use Postgres for the queue.
`,
    'Work/Onboarding.md': `# Onboarding

New people get their laptop before their first day. For example, someone who starts on 1 October 2026 gets it by 28 September 2026.
`,
    'Work/Incident 2026-11-12.md': `# Incident 2026-11-12

Cache was full. Fix due by 14 November 2026.
`,
    'Work/Post-mortem template.md': `# Post-mortem

- What happened:
- Fix due by 2026-01-01
`,
    'Work/OKR.md': `# OKR

- Objective: grow
- KR1: 100 customers by 30 September 2026 (reached 84)
- KR2: churn below 3%
`,
    'Work/Hiring.md': `# Hiring

- Candidate: Joko
- Candidate: Ratna
- The offer to Ratna is open until 12 December 2026.
- Ratna signed on 10 December.
`,
    'Work/Customers.md': `# Customers

- Acme wants the export by 1 November 2026. Shipped.
- Globex needs SSO before 15 November 2026.
- Initech was promised a refund by 1 October 2026.
`,
    'Work/Style guide.md': `# Style guide

Write dates as 2026-12-23, never as "by 1/2/26". See [[Style Guide#Dates]].

## Numbers and dates

Use figures.
`,
    'Work/Style guide old.md': `# Style guide (old)

Replaced by [[Style guide]].
`,
    'Work/1-1 Bagus.md': `# 1-1 Bagus

## 2026-11-03

- Wants to learn Rust, course ends 1 December 2026
- Review of his goals due 20 November 2026

## 2026-12-01

- Goals done
`,
    'Work/Ticket export.md': `# Ticket export

SUP-1201 | open | due 2026-11-01
SUP-1202 | closed | due 2026-11-02
`,
    'Work/Migration.md': `# Migration

~~Must be done by 1 October 2026.~~

Must be done by 15 October 2026. **Done.**
`,
    'Work/Contract Globex.md': `---
valid_until: 2026-11-15
status: active
---
# Contract Globex

Signed by both.
`,
    'Work/Contract Initech.md': `---
valid_until: 2026-06-15
status: expired
---
# Contract Initech
`,
    'Reading/Quotes.md': `# Quotes

- "All debts must be paid by 1 May 2026." from a play
- “We leave before 1 June 2026”
- Seneca: we suffer more in imagination
`,
    'Reading/Library.md': `# Library

Library books, due back 28 November 2026.
`,
    'Reading/History of Java.md': `# History of Java

Public updates for Java 8 were free until 1 January 2019. Java 25 is supported until 1 September 2033.
`,
    'Reading/Clippings.md': `# Clippings

> The offer is valid until 1 October 2026.

[The offer ends](https://shop.example/until/2026-10-01) with the season.
`,
    'People/Nisa.md': `# Nisa

- Birthday: 9 January
- Lent her my tent, she will return it by 15 November 2026
`,
    'People/Joko.md': `# Joko

Met at the conference. Works at [[Globex]]. See [[Nissa]].
`,
    'Projects/Boat/Boat.md': `# Boat

[[Sails]], [[Engine]], [[Engines]].

![[engine.jpeg]]
`,
    'Projects/Boat/Engine.md': `# Engine

Yanmar. Oil every 100 hours. ![[boat/engine.jpeg]]
`,
    'Projects/Boat/Sails.md': `# Sails

Link to [[Boat#History]] and [[Boat#^x1]].
`,
    'Projects/Thesis/Thesis.md': `---
deadline: 2026-12-01
status: submitted
---
# Thesis

Submit by 1 December 2026.
`,
    'Projects/Thesis/Chapter 1.md': `# Chapter 1

Draft to supervisor before 1 October 2026 ✅
`,
    'Projects/Thesis/Chapter 2.md': `# Chapter 2

Draft to supervisor, please send before 1 November 2026
`,
    'Projects/Thesis/Chapter 3.md': `# Chapter 3

See [[Chapter 2]] and [[Chapter 4]] and [[Chapter 22]].
`,
    'Projects/Thesis/Outline.md': `# Outline

[[Chapter1]] [[chapter 2]] [[Bibliography]] [[Bibliograpy]]
`,
    'Projects/Thesis/Bibliography.md': `# Bibliography

Eco, How to write a thesis.
`,
    'Licenses/Font A.md': `# License

Permission is hereby granted, free of charge, to any person obtaining a copy of the font software, to use, study, copy, merge, embed, modify, redistribute, and sell modified and unmodified copies of the font software, subject to the conditions below.
`,
    'Licenses/Font B.md': `# License

Permission is hereby granted, free of charge, to any person obtaining a copy of the font software, to use, study, copy, merge, embed, modify, redistribute, and sell modified and unmodified copies of the font software, subject to the conditions below.
`,
    'Recipes/Yoghurt.md': `# Yoghurt

Heat the milk to 82 °C. Keep warm until morning. Batch 3: eat before 1 November 2026.
`,
    'Journal/2026-W48.md': `# Week 48

Good week. Rent paid. Must renew passport before 1 December 2026.
`,
    'Daily 23-11-2026.md': `# Daily

- dentist
- [ ] send tax papers by 30 November 2026
`,
    'Someday.md': `# Someday

- learn to sail
- [ ] visit the exhibition, open until 6 December 2026
`,
    'Tickets.md': `# Tickets

- Concert 14 November 2026, doors open until 21:00
- Museum pass valid till 31 October 2026
- Train ticket booked for 5 October 2026
`,
    'Kids/School.md': `# School

Forms have to be in by 9 October 2026 (sent 2 October).
Trip money: pay by 20 November 2026.
Trip money: pay by 20 November 2026, both children.
`,
    'Kids/Football.md': `# Football

Season runs from 1 September 2026 until 12 December 2026. Fees due 15 September 2026, paid.
`,
  },
  worth: [
    ['broken-link', 'Perjalanan/Bandung.md', '![[bandung.jpg]]'],
    ['broken-link', 'Projects/Boat/Engine.md', '![[boat/engine.jpeg]]'],
    ['broken-link', 'Rumah.md', '![[denah rumah.png]]'],
    ['broken-link', 'Projects/Boat/Boat.md', '![[engine.jpeg]]'],
    ['broken-link', 'Kontak tukang.md', '#Alamat'],
    ['broken-link', 'Projects/Boat/Sails.md', '#History'],
    ['broken-link', 'Catatan kuliah 2.md', '#Ringkasan'],
    ['broken-link', 'Panduan/Pengaturan.md', '#Langkah 1'],
    ['broken-link', 'Panduan/Pengaturan.md', '#Langkah 3'],
    ['broken-link', 'Resep Opor.md', '#Bumbu'],
    ['broken-link', 'Work/Style guide.md', '#Dates'],
    ['broken-link', 'Projects/Thesis/Outline.md', '[[Bibliograpy]]'],
    ['broken-link', 'Projects/Thesis/Outline.md', '[[Chapter1]]'],
    ['conflict-copy', 'Home.md', ''],
    ['duplicate', 'Artikel/Kopi Gayo salinan.md', ''],
    ['overdue-box', 'Tagihan.md', 'Internet 📅 2026-12-10'],
    ['overdue-box', 'Rapat/2026-11-04 Rapat bulanan.md', 'Tono: kirim notulen 📅 2026-11-06'],
    ['past-date', 'Kartu garansi.md', 'Kulkas Sharp, garansi berlaku sampai 12 '],
    ['past-date', 'Areas/Money/Subscriptions.md', 'NYT: trial until 14 November 2026'],
    ['past-date', 'Memory/Mobil.md', 'STNK berlaku sampai 14 Oktober 2026.'],
    ['past-date', 'Paspor.md', 'expires: 2026-09-14'],
    ['past-date', 'Konferensi.md', 'Hotel discount available until 15 Decemb'],
    ['past-date', 'Work/Contract Globex.md', 'valid_until: 2026-11-15'],
    ['past-date', 'Memory/Lisensi.md', 'JetBrains license expires on 2026-11-20.'],
    ['past-date', 'Perjalanan/Lombok.md', 'Tiket kapal berlaku hingga 3 Desember 20'],
    ['past-date', 'Langganan.md', 'Gym membership expires 30 November 2026.'],
    ['past-date', 'Kartu garansi.md', 'Laptop: warranty valid until 2026-10-30'],
    ['past-date', 'Tickets.md', 'Museum pass valid till 31 October 2026'],
    ['past-date', 'Someday.md', 'visit the exhibition, open until 6 Decem'],
    ['past-date', 'Journal/2026-W48.md', 'Must renew passport before 1 December 20'],
    ['past-date', 'Areas/Money/Loan to Sam.md', 'Sam owes me $200, will pay by 1 December'],
    ['past-date', 'Memory/Kucing.md', 'Vaksin berikutnya paling lambat 1 Desemb'],
    ['past-date', 'Memory/Kesehatan.md', 'BPJS harus diperpanjang sebelum 1 Novemb'],
    ['past-date', 'Recipes/Yoghurt.md', 'Batch 3: eat before 1 November 2026.'],
    ['past-date', 'Hutang.md', 'Budi pinjam Rp 500.000, bayar sebelum 1 '],
    ['past-date', 'Projects/Thesis/Chapter 2.md', 'Draft to supervisor, please send before '],
    ['past-date', 'Proyek Toko.md', 'Desain harus selesai sebelum 1 Oktober 2'],
    ['past-date', 'Vaksin anak.md', 'Dodi: tetanus, harus sebelum 1 September'],
    ['past-date', 'Buku/Bumi Manusia.md', 'Harus dikembalikan ke perpustakaan sebel'],
    ['past-date', 'Konferensi.md', 'Call for papers closes, submit by 12 Oct'],
    ['past-date', 'Work/Roadmap.md', 'Mobile app must ship by 15 December 2026'],
    ['past-date', 'Work/Customers.md', 'Globex needs SSO before 15 November 2026'],
    ['past-date', 'People/Nisa.md', 'Lent her my tent, she will return it by '],
    ['past-date', 'Areas/Home/Boiler.md', 'Next service due 2 November 2026.'],
    ['past-date', 'Daftar Belanja.md', 'susu, use by 20 December 2026'],
    ['past-date', 'Kids/School.md', 'Trip money: pay by 20 November 2026'],
    ['past-date', 'Kids/School.md', 'Trip money: pay by 20 November 2026, bot'],
    ['past-date', 'Reading/Library.md', 'Library books, due back 28 November 2026'],
    ['past-date', 'Areas/Home/Garden plan.md', 'Prune the apple tree by 28 November 2026'],
    ['past-date', 'Proyek Toko.md', 'deadline: 2026-11-30'],
    ['past-date', 'Daily 23-11-2026.md', 'send tax papers by 30 November 2026'],
    ['past-date', 'Tagihan.md', 'PBB, jatuh tempo 30 September 2026'],
    ['past-date', 'Work/Roadmap.md', 'Search must ship by 30 September 2026.'],
    ['past-date', 'Sewa alat.md', 'Tenda dan kompor harus kembali ke toko p'],
    ['past-date', 'Memory/Checkout.md', 'Migrasi ke Xendit direncanakan pada 5 De'],
    ['past-date', 'Evaluasi vendor.md', 'review: 2026-10-01'],
    ['same-key', 'Memory/Website.md', 'Annual budget: Rp 12 juta'],
    ['same-key', 'Memory/API.md', 'Base URL: `https://api.acme.example/v1`'],
    ['same-key', 'Memory/Trip Jepang.md', 'Budget: Rp 45 juta'],
    ['same-key', 'Memory/Database.md', 'Engine: PostgreSQL 15'],
    ['same-key', 'Memory/Website.md', 'Hosting: Niagahoster'],
    ['same-key', 'Memory/Email.md', 'Mailchimp list: 2.310 subscribers'],
    ['same-key', 'Memory/Aturan.md', 'Max file size: 10 MB'],
    ['same-key', 'Memory/Checkout.md', 'Payment gateway: Midtrans'],
    ['same-key', 'Memory/API.md', 'Rate limit: 60 per minute'],
    ['same-key', 'Memory/Deploy.md', 'Release: v1.4'],
    ['same-key', 'Memory/Sekolah Rina.md', 'SPP: Rp 350.000'],
    ['same-key', 'Memory/Kos Depok.md', 'Sewa: Rp 1.500.000 per bulan'],
    ['same-key', 'Memory/Deploy.md', 'Staging URL: https://staging.acme.exampl'],
    ['same-key', 'Memory/Email.md', 'Subject line of last issue: Lebaran sale'],
    ['still-open', 'Memory/Conversations/2026-12-12 Trip Jepang.md', 'Do the children need their own Suica?'],
    ['still-open', 'Memory/Conversations/2026-12-12 Trip Jepang.md', 'Which day do we go to Nara?'],
    ['still-open', 'Memory/Conversations/2026-12-15 Laporan pajak.md', 'kumpulkan bukti potong dari dua klien'],
    ['still-open', 'Memory/Conversations/2026-10-19 Hosting.md', 'Cancel the Niagahoster subscription'],
    ['still-open', 'Memory/Conversations/2026-11-20 Migrasi Xendit.md', 'Uji refund di sandbox'],
    ['still-open', 'Memory/Conversations/2026-12-08 Cuti Lebaran.md', 'Tanya HR berapa sisa cuti tahun ini'],
    ['stuck-task', 'Memory/Tasks/Pilih warna toko.md', ''],
    ['same-key', 'Memory/Preferences.md', 'Editor'],
    ['past-date', 'Work/Incident 2026-11-12.md', 'Fix due by 14 November'],
    ['past-date', 'Kursus Rust.md', 'Exercises 1-4'],
  ],
}
