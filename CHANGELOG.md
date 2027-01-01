# What is new

[Bahasa Indonesia](#bahasa-indonesia)

## 0.6.1

Ask your notes a question, and get an answer in which every sentence shows where it stands. And
take your notes in the hand: they are a network of neurons now, which you can turn, throw and pull.

### After updating

- **Update the PC that keeps the notes first.** The answers come from there. A newer app with an
  older server finds the passages and gives no answer.
- Nothing is connected and nothing is sent until you connect a model under **Settings**, **AI
  models**.
- Close your AI apps and open them again, so that they learn to give their sources.
- *Living brain* is called **Neurons** now. Your tabs, shortcuts and links to it go on working.
- You can go back to 0.6.0. It leaves the tab *Ask* out and opens the others. Answers you saved are ordinary
  notes.

### Ask your notes

- **`Ctrl+J`**, or **Ask your notes** in the bar on the left. The guide is [docs/ASK.md](docs/ASK.md).
- Behind each sentence is a number, and it leads to the line of the note it rests on.
- **Every quote is looked up in your notes**, letter by letter, and a sentence without one that is there
  is left out. You are told how many were. A line that is crossed out in the note does not count.
- When the notes do not say, it says so: *The notes do not say.*
- When two notes do not agree, the newer one is named, and what it replaced.
- Without a model you see the passages that fit best. **Ask Claude** and **Ask ChatGPT** open the app
  you have with the question typed.
- Ask about one folder, go on asking, and save an answer as a note. Your last conversations stay on this
  device, or become notes by themselves if you want that.
- In *Neurons* the notes light up from which an answer comes, while it comes.

### Neurons instead of a brain

0.6.0 showed your notes as a picture of a human brain. Now they are **a network of neurons with a small
chip in each**: a large one for each folder, and its notes at the ends of its arms. The guide is
[docs/NEURONS.md](docs/NEURONS.md).

**You can move it with your hand**, by mouse or by finger:

- **Turn** it all the way round: drag beside the neurons. Let go with a swing, and it turns on for a
  moment.
- **Come nearer** with the wheel or two fingers. **Shift** it with the right button, or with two
  fingers in one direction.
- **Pull a neuron.** It comes along, its arms stretch, and it swings back when you let go. With a finger,
  hold it for a moment first.
- **Pull the large neuron of a folder.** All its notes come along, and it **stays where you put it**. The
  others make room. *Put the folders back*, in the menu **…**, undoes that.
- With keys: `f` chooses a folder, and `Alt` and the arrow keys move it.

Moving neurons changes nothing in your notes. Where you put a folder is remembered on this device only.

What a light means is as before: something was changed there, in the colour of whoever did it. Whoever
changed a note last stands beside it for a while, with a name and what they did.

### AI models

- Connect **a model on your own PC**, with Ollama, LM Studio or llama.cpp, or on a strong PC at home. Or
  use a key from **Anthropic, OpenAI or Google**. The guide is [docs/AI-MODELS.md](docs/AI-MODELS.md).
- Before you turn one on you read what is sent, to whom, and what never is. Remarks (`%%like this%%`) and
  comments in a passage are sent along with it.
- **Folders that are hidden from an AI app are not sent to a model either**, and you can name others. They
  stay so when such a folder gets another name in SpaceLink, whoever does it.
- You say who may ask. A limit for each day keeps the cost small.
- The key stays on the PC that keeps the notes. No device gets it, and no screen shows it again.

### AI apps

- `recall` with `cite` gives an AI app numbered passages with their lines, so that it can put the source
  beside each sentence.

### Known limits

- SpaceLink checks that a quote is there, not that the conclusion is right. Read the line when it matters.
- Small models quote badly, and then many sentences are left out.
- An answer comes from notes only: not from pictures, PDFs or canvases.
- A folder that gets another name goes back to a place of its own among the neurons.
- No real model was asked while this was made. Everything was tried against a made-up one that speaks
  as the companies' own pages say theirs do.
- The neurons were tried in Chromium without a graphics card of its own. Not yet tried on a real phone, nor
  with NVDA or VoiceOver.

## 0.6.0

Your notes as a living brain, in which you see who changes what while it happens.

### After updating

- **Update every PC that keeps the same folder** through OneDrive, Syncthing or iCloud. One
  with 0.5 still drops the old versions the others want to keep.
- Close your AI apps and open them again, so that they can say why they change something.
- Notes, accounts, keys and rules stay as they are.
- Should you go back to 0.5, close the living brain first. 0.5 does not know that tab, and
  would open with none of your tabs. Your notes are not touched.

### The living brain

- **Living brain**, in the bar on the left: every note is a neuron, every link a fibre, every
  folder a region.
- What is changed lights up in the colour of who did it: Claude, ChatGPT, Gemini, another
  person, you. An amber ring stays where a suggestion waits for you.
- Go near, and a note is a nerve cell with a body and arms, between smooth folds. Coming near
  leads you to one, however many notes you have.
- When you open it, it plays what happened today.
- It turns without a graphics card too. Turned by hand it follows smoothly; by itself it
  moves fewer times a second.
- Nothing glows that did not happen, and nothing of a folder somebody may not see is in it.
  What you read is told to nobody.
- By mouse, by finger, by keyboard, held still, or as a plain list. The guide is
  [docs/NEURONS.md](docs/NEURONS.md).

### Who changed what

- **An AI can say why.** The reason stands with the change and with the suggestion, and
  SpaceLink adds the task it was working on.
- A note that is moved to a hidden folder takes its past along: what happened to it before
  is hidden too. People and AIs with rules can therefore see fewer old changes than in 0.5.
- PCs that share a folder keep old versions for as long as the one that wants them longest,
  also of what was changed on the others. On those the history can take more room than before.
  *Changes* and the *History* of a note say when another PC there still has an older SpaceLink.

### Also

- The app needs a little less from the network when it starts: the notes of the demo are
  fetched only when you open it.
- In a low window the bar on the left no longer hides its last buttons. They stand under
  **More**.
- A PC whose clock is suddenly far ahead no longer clears old versions at once. It waits a day
  for the clock to be right again.
- An AI or a person called "You" is marked as somebody else wherever the app names them.
- When a part of the app cannot be fetched, there is a button that reloads the app too. In
  browsers from before autumn 2026 *Try again* alone does not help.

### Known limits

- The brain shows what was changed, not yet what an AI reads.
- Tried in Chromium without a graphics card of its own. Not yet tried on a real phone, nor
  with NVDA or VoiceOver.

## 0.5.0

People and several AIs work in the same notes, on a server of your own. What an AI
changes can be seen, held back until you say yes, and undone.

### After updating

- **Close your AI apps and open them again.** One that still runs keeps the old memory
  command, which does not ask first and does not know your rules.
- Update the server together with the apps. Notes and accounts stay as they are.
- The installers are not signed yet. [docs/DESKTOP.md](docs/DESKTOP.md) says what
  Windows and macOS ask the first time, and what to answer.

### Working with AIs

- **Changes**: everything an AI did, with what it was before, and a way back.
- **Ask me first**: what an AI wants to change waits. Accept it whole or in part, edit it,
  or turn it down with a reason the AI is told.
- **Rules** for each AI and each person, folder by folder: change, only read, or no
  access. A hidden folder is as if it were not there.
- **Tasks** that AIs give to each other and to you, in ordinary notes.
- **Search by meaning**, in Indonesian and English, worked out on your own PC or server.
- **Review**: notes that contradict each other, decisions a newer one replaced, work that
  stands still.
- AIs read tables of notes, change canvases and comment, all under the same rules.

### Writing and reading

- **Bases**: notes as tables, lists, cards, boards and calendars.
- **Canvases**: notes, files, text and web addresses on a sheet, joined by arrows.
- **Comments** on a paragraph, a list item or a card, with people and with AIs.
- **Tables** edited in their cells. **Diagrams**, coloured code and formulas, drawn while
  you write.
- Templates, footnotes, notes as slides, sound recording, bookmarks, Vim keys, nine task
  states, right-to-left text.
- Up to six panes, workspaces, and a note in a window of its own.
- Your own look and your own shortcuts.

### Bringing in and giving out

- Bring in an Obsidian folder with the desktop app. It looks first, and says what cannot
  come.
- Save a page from the web by a bookmark, by pasting, or from a phone's share sheet.
- Take a folder out as a website, and print a note whole.
- Links follow a rename or a move in the form they were written in.

### Safer

- A note or a suggestion can no longer cover the app, run a script through a picture, or
  name hidden notes on a website you publish.
- A note made to hang the app no longer does.
- The desktop app waits for your last words to be saved before it closes.

### Known limits

- Changes made while the server is out of reach are kept in the open page. Closing the
  page before it is connected again loses them.
- Quitting from the Dock on macOS, and shutting the computer down on macOS or Windows,
  can lose about the last second of typing.
- Closing the page right after renaming a file can leave canvases and bases with the old
  name.
- Links do not follow a heading that gets another name.
- A website can still show the name of a private note where you typed it as plain words,
  or its path in an unusual form. Look the pages over before you put them online.
- Tried on Linux and in Chromium, the main features in Firefox and WebKit too. Not yet
  tried by hand on a real Windows PC, Mac or phone.

## Bahasa Indonesia

### 0.6.1

Ajukan pertanyaan ke catatan Anda, dan setiap kalimat jawabannya menunjukkan dari mana asalnya. Catatan
Anda sekarang juga bisa dipegang: bentuknya jaringan neuron yang bisa diputar, dilempar, dan ditarik.

**Setelah memperbarui**

- **Perbarui dulu PC yang menyimpan catatan.** Jawabannya datang dari sana. Aplikasi baru dengan
  server lama hanya menemukan potongan catatan, tanpa jawaban.
- Tidak ada yang tersambung dan tidak ada yang dikirim sebelum Anda menyambungkan model di
  **Settings**, **AI models**.
- Tutup aplikasi AI Anda, lalu buka lagi, supaya bisa menyebutkan sumbernya.
- *Living brain* sekarang bernama **Neurons**. Tab, pintasan, dan tautan yang lama tetap berfungsi.
- Anda bisa kembali ke 0.6.0. Hanya tab *Ask* yang tidak dibuka. Jawaban yang Anda simpan adalah
  catatan biasa.

**Bertanya ke catatan**

- **`Ctrl+J`**, atau **Ask your notes** di bilah kiri. Panduannya:
  [docs/ASK.md](docs/ASK.md#panduan-singkat-bahasa-indonesia).
- Di belakang setiap kalimat ada angka yang mengantar ke baris catatan yang menjadi dasarnya.
- **Setiap kutipan dicari di catatan Anda**, huruf demi huruf. Kalimat tanpa kutipan yang benar-benar
  ada tidak ditampilkan, dan Anda diberi tahu jumlahnya. Baris yang dicoret di catatan tidak dihitung.
- Kalau catatan Anda tidak menyebutkannya, tertulis: *The notes do not say.*
- Kalau dua catatan bertentangan, disebutkan mana yang lebih baru dan apa yang digantikannya.
- Tanpa model, yang tampil adalah potongan catatan yang paling cocok. **Ask Claude** dan **Ask
  ChatGPT** membuka aplikasi Anda dengan pertanyaan yang sudah terketik.
- Bisa bertanya tentang satu folder, bertanya lanjutan, dan menyimpan jawaban sebagai catatan.
  Percakapan terakhir tersimpan di perangkat ini, atau otomatis menjadi catatan kalau Anda mau.
- Di *Neurons*, catatan yang menjadi sumber jawaban menyala selama jawabannya datang.

**Neuron, bukan lagi gambar otak**

0.6.0 menampilkan catatan Anda sebagai gambar otak manusia. Sekarang bentuknya **jaringan neuron dengan
chip kecil di setiap selnya**: satu yang besar untuk setiap folder, dengan catatannya di ujung
lengan-lengannya. Panduannya: [docs/NEURONS.md](docs/NEURONS.md#panduan-singkat-bahasa-indonesia).

**Bisa digerakkan dengan tangan**, dengan tetikus atau jari:

- **Putar** sampai sekeliling penuh: seret di samping neuron. Lepas sambil mengayun, dan putarannya
  berlanjut sebentar.
- **Dekati** dengan roda tetikus atau dua jari. **Geser** dengan tombol kanan, atau dengan dua jari
  searah.
- **Tarik sebuah neuron.** Neuronnya ikut, lengannya meregang, dan kembali berayun saat dilepas. Dengan
  jari, tahan dulu sebentar.
- **Tarik neuron besar sebuah folder.** Semua catatannya ikut, dan folder itu **tetap di tempat Anda
  meletakkannya**. Yang lain memberi ruang. *Put the folders back* di menu **…** mengembalikannya.
- Dengan tombol: `f` memilih folder, `Alt` dan panah memindahkannya.

Catatan Anda tidak berubah karena digerakkan. Letak folder hanya diingat di perangkat ini.

Arti cahayanya sama seperti sebelumnya: di situ ada yang diubah, dengan warna yang mengubahnya. Siapa yang
terakhir mengubah sebuah catatan tampil sebentar di sampingnya, dengan nama dan apa yang dilakukannya.

**Model AI**

- Sambungkan **model di PC sendiri** dengan Ollama, LM Studio, atau llama.cpp, juga di PC lain yang
  kuat di rumah. Atau pakai kunci dari **Anthropic, OpenAI, atau Google**. Panduannya:
  [docs/AI-MODELS.md](docs/AI-MODELS.md#panduan-singkat-bahasa-indonesia).
- Sebelum dinyalakan, Anda membaca apa yang dikirim, kepada siapa, dan apa yang tidak pernah dikirim.
  Catatan tersembunyi (`%%seperti ini%%`) dan komentar di dalam potongan catatan ikut terkirim.
- **Folder yang disembunyikan dari aplikasi AI juga tidak dikirim ke model**, dan Anda bisa
  menambahkan folder lain. Ini tetap berlaku kalau foldernya berganti nama di SpaceLink, siapa pun yang
  mengubahnya.
- Anda yang menentukan siapa boleh bertanya. Batas per hari menjaga biayanya tetap kecil.
- Kuncinya tetap di PC yang menyimpan catatan. Tidak ada perangkat lain yang mendapatkannya.

**Aplikasi AI**

- `recall` dengan `cite` memberi aplikasi AI potongan catatan bernomor dengan barisnya, supaya bisa
  menulis sumber di samping setiap kalimat.

**Batas yang diketahui**

- SpaceLink memeriksa bahwa kutipannya ada, bukan bahwa kesimpulannya benar. Untuk hal penting, baca
  barisnya.
- Model kecil sering salah mengutip, sehingga banyak kalimat tidak ditampilkan.
- Jawaban hanya diambil dari catatan, bukan dari gambar, PDF, atau canvas.
- Folder yang diganti namanya kembali ke tempatnya sendiri di antara neuron.
- Selama dibuat, tidak ada model sungguhan yang ditanya. Semuanya dicoba dengan model buatan yang
  berbicara seperti yang tertulis di halaman resmi perusahaannya.
- Neuronnya dicoba di Chromium tanpa kartu grafis sendiri, belum di ponsel sungguhan, dan belum dengan
  NVDA atau VoiceOver.

### 0.6.0

Catatan Anda sebagai otak yang hidup: terlihat siapa mengubah apa, tepat saat terjadi.

**Setelah memperbarui**

- **Perbarui semua PC yang memakai folder yang sama** lewat OneDrive, Syncthing, atau iCloud.
  PC dengan 0.5 masih membuang versi lama yang ingin disimpan PC lain.
- Tutup aplikasi AI Anda, lalu buka lagi, supaya bisa menyebutkan alasan perubahannya.
- Catatan, akun, kunci, dan aturan tidak berubah.
- Kalau ingin kembali ke 0.5, tutup dulu otaknya. 0.5 tidak mengenal tab itu, dan akan terbuka
  tanpa satu pun tab Anda. Catatan Anda tidak tersentuh.

**Otak yang hidup**

- **Living brain**, di bilah kiri: setiap catatan satu sel saraf, setiap tautan satu serat,
  setiap folder satu wilayah.
- Yang diubah menyala dengan warna pengubahnya: Claude, ChatGPT, Gemini, orang lain, atau
  Anda. Lingkaran kuning tua tetap ada di tempat usulan yang menunggu Anda.
- Dari dekat terlihat badan sel dan cabang-cabangnya, di antara lipatan yang halus. Saat
  mendekat, Anda diantar ke salah satunya, berapa pun jumlah catatan Anda.
- Saat dibuka, otak memutar ulang apa yang terjadi hari ini.
- Tanpa kartu grafis pun otak tetap berputar. Kalau diputar dengan tangan gerakannya mulus;
  kalau berputar sendiri, gerakannya lebih sedikit per detik.
- Tidak ada yang menyala tanpa sebab, dan folder yang tidak boleh dilihat seseorang tidak ada
  di sana. Yang Anda baca tidak diberitahukan kepada siapa pun.
- Dengan tetikus, jari, papan ketik, tanpa gerakan, atau sebagai daftar biasa. Panduannya:
  [docs/NEURONS.md](docs/NEURONS.md#panduan-singkat-bahasa-indonesia).

**Siapa mengubah apa**

- **AI bisa menyebutkan alasannya.** Alasan itu tampil bersama perubahan dan usulannya, dan
  SpaceLink menambahkan tugas yang sedang dikerjakannya.
- Catatan yang dipindahkan ke folder tersembunyi ikut membawa masa lalunya: yang terjadi
  sebelumnya juga tersembunyi. Karena itu, orang dan AI yang diberi aturan bisa melihat lebih
  sedikit perubahan lama daripada di 0.5.
- Beberapa PC dengan satu folder menyimpan versi lama selama yang diinginkan PC yang paling
  lama menyimpannya, termasuk perubahan yang dibuat di PC lain. Riwayat di PC lain itu bisa
  memakan tempat lebih banyak daripada sebelumnya. *Changes* dan *History* sebuah catatan
  memberi tahu kalau masih ada PC lain dengan SpaceLink lama di folder itu.

**Lainnya**

- Saat dimulai, aplikasi mengambil sedikit lebih sedikit dari jaringan: catatan demo baru
  diambil saat Anda membukanya.
- Di jendela yang pendek, tombol terakhir di bilah kiri tidak lagi hilang, tetapi ada di
  **More**.
- PC yang jamnya tiba-tiba jauh di depan tidak lagi langsung membuang versi lama. SpaceLink
  menunggu sehari sampai jamnya benar lagi.
- AI atau orang yang bernama "You" diberi tanda bahwa itu bukan Anda, di mana pun namanya
  disebut.
- Kalau ada bagian aplikasi yang gagal diambil dari jaringan, sekarang ada juga tombol untuk
  memuat ulang aplikasi. Di peramban sebelum musim gugur 2026, *Try again* saja tidak cukup.

**Batas yang diketahui**

- Otak menunjukkan apa yang diubah, belum apa yang dibaca AI.
- Dicoba di Chromium tanpa kartu grafis. Belum dicoba di ponsel sungguhan, atau dengan NVDA
  dan VoiceOver.

### 0.5.0

Orang dan beberapa AI bekerja di catatan yang sama, di server milik sendiri. Yang diubah
AI bisa dilihat, ditahan sampai Anda setuju, dan dibatalkan.

**Setelah memperbarui**

- **Tutup aplikasi AI Anda, lalu buka lagi.** Yang masih berjalan memakai perintah memori
  lama, yang tidak bertanya dulu dan tidak mengenal aturan Anda.
- Perbarui server bersama aplikasinya. Catatan dan akun tidak berubah.
- Pemasangnya belum ditandatangani. [docs/DESKTOP.md](docs/DESKTOP.md) menjelaskan apa
  yang ditanyakan Windows dan macOS saat pertama kali, dan jawabannya.

**Bekerja dengan AI**

- **Changes**: semua yang dilakukan AI, isi sebelumnya, dan cara mengembalikannya.
- ***Ask me first***: yang ingin diubah AI menunggu. Terima semuanya atau sebagian,
  ubah dulu, atau tolak dengan alasan yang disampaikan ke AI itu.
- **Aturan** untuk tiap AI dan tiap orang, per folder: boleh mengubah, hanya membaca, atau
  tanpa akses. Folder tersembunyi seolah tidak ada.
- **Tugas** yang saling diberikan antar-AI dan kepada Anda, di catatan biasa.
- **Pencarian berdasarkan makna**, dalam bahasa Indonesia dan Inggris, dihitung di PC atau
  server sendiri.
- **Review**: catatan yang bertentangan, keputusan yang sudah diganti, pekerjaan yang
  berhenti.
- AI membaca tabel catatan, mengubah canvas, dan memberi komentar, dengan aturan yang sama.

**Menulis dan membaca**

- **Base**: catatan sebagai tabel, daftar, kartu, papan, dan kalender.
- **Canvas**: catatan, file, teks, dan alamat web di satu lembar, dihubungkan panah.
- **Komentar** pada paragraf, baris daftar, atau kartu, bersama orang dan AI.
- **Tabel** diubah langsung di selnya. **Diagram**, kode berwarna, dan rumus digambar
  sambil menulis.
- Template, catatan kaki, catatan sebagai slide, rekaman suara, bookmark, tombol Vim,
  sembilan tanda tugas, teks kanan ke kiri.
- Sampai enam panel, ruang kerja, dan catatan di jendela sendiri.
- Tampilan dan pintasan buatan sendiri.

**Memasukkan dan mengeluarkan**

- Bawa masuk folder Obsidian lewat aplikasi desktop. Aplikasi memeriksa dulu dan memberi
  tahu apa yang tidak bisa ikut.
- Simpan halaman web lewat bookmark, tempelan, atau menu berbagi di ponsel.
- Jadikan folder sebuah situs web, dan cetak catatan secara utuh.
- Tautan mengikuti nama atau tempat baru, dalam bentuk penulisannya semula.

**Lebih aman**

- Catatan atau usulan tidak lagi bisa menutupi aplikasi, menjalankan skrip lewat gambar,
  atau menyebut catatan tersembunyi di situs yang Anda terbitkan.
- Catatan yang dibuat untuk membekukan aplikasi tidak lagi berhasil.
- Aplikasi desktop menunggu kata terakhir Anda tersimpan sebelum ditutup.

**Batas yang diketahui**

- Perubahan saat server tidak terjangkau disimpan di halaman yang terbuka. Menutup halaman
  sebelum tersambung lagi menghilangkannya.
- Keluar lewat Dock di macOS, dan mematikan komputer di macOS atau Windows, bisa
  menghilangkan sekitar satu detik ketikan terakhir.
- Menutup halaman tepat setelah mengganti nama file bisa membuat canvas dan base tetap
  memakai nama lama.
- Tautan tidak mengikuti judul bagian yang diganti namanya.
- Situs web masih bisa menampilkan nama catatan pribadi yang Anda tulis sebagai kata
  biasa, atau jalurnya dalam bentuk yang tidak lazim. Periksa halamannya sebelum
  dipasang di internet.
- Sudah dicoba di Linux dan Chromium, fitur utamanya juga di Firefox dan WebKit. Belum
  dicoba langsung di PC Windows, Mac, atau ponsel sungguhan.
