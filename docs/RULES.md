# Keys and rules: who may see and change which notes

You can let an AI app, an AI on another PC, or another person into your notes
and still keep a folder to yourself. You say, folder by folder, what each of them
may do. An AI can also be made to ask first: what it wants to change waits until
you have looked at it. Whoever keeps the notes makes these rules. Nobody can change them over
the network.

If you set nothing up, nothing changes: everything works as it did, and everybody
you gave the access token to can see and change everything.

This page is [also in Bahasa Indonesia](#panduan-singkat-bahasa-indonesia), for
people who are not technical.

---

## The four levels

| Level | They can | They cannot |
| --- | --- | --- |
| **No access** (`none`) | nothing. The folder is not there for them: not in the list, not in search, not in the history, not in the graph | find out that it exists |
| **Read** (`read`) | open and search the notes, see who changed them | change, rename, move or delete them, or make new ones there |
| **Ask me first** (`propose`), for AIs only | read, and suggest changes. A suggestion changes nothing until you [accept it](#ask-me-first) | change anything by themselves |
| **Change** (`write`) | everything they could do before | |

A rule is for a folder and everything in it. A folder inside it may have a rule
of its own, and the deepest one counts:

| Folder | May |
| --- | --- |
| everything else | read |
| `Memory` | change |
| `Work` | change |
| `Work/Salaries` | not see |

Here `Work/Plan.md` can be changed, `Work/Salaries/2026.md` is not there, and
`Recipes/Soup.md` can be read. A rule for `Private` is also for the note
`Private.md` beside that folder. Capital letters do not matter. `Private` does not
cover `Privateer`.

---

## What is a wall and what is only a label

Some of these rules cannot be got round. Others hold only for a program that
keeps to them. It is important to know which is which:

| Situation | Who keeps the rule | Strength |
| --- | --- | --- |
| An AI or person on another PC, with **its own key** | the server | **A wall** |
| A person with an **account** | the server | **A wall** |
| An AI app on **this** PC, through SpaceLink's `mcp` or `memory` command | the server, but on the word of SpaceLink's own command about which app it is | **A label.** It stops an AI that uses SpaceLink normally. It does not stop a program that reads the settings file or opens the folder itself |
| Any program that edits the notes folder directly | nobody | Seen afterwards as "Outside SpaceLink", and can be undone |
| Anybody holding the **access token** of the PC | nobody | The access token is the owner. It may do everything |

**AI apps on this PC run as you**, so these rules hold only while they use
SpaceLink. An AI on another PC with its own key cannot get around them.

In practice:

- **What an AI must not see on any account** does not belong in a folder on the
  PC the AI runs on. Many AI apps can open files by themselves.
- **Give a person a key or an account, never the access token.** While somebody
  has the token, no rule holds for them. If they had it before, give them a key
  and then make a new token.
- **Asking first is such a rule too.** Against an AI on another PC with its own key
  it is a wall. An AI app on this PC that goes round SpaceLink does not ask.
- **Only who could have made a change can mark it as undone.** A person who may
  only read a folder cannot tell you that an AI's change there is taken back.
- **A rule holds from now on.** What somebody has already read, copied or
  exported they still have.

---

## Ask me first

An AI that has to ask reads the notes as they are, and works as it always does. When
it changes, makes, renames or deletes a note, SpaceLink does not do it. It keeps the
change as a **suggestion** and tells the AI that you have to approve it first. The note
stays as it was, on every device, until you decide.

You see that something waits in the status bar (*3 waiting*) and in a short message.
Click it, or choose *Review waiting changes* in the command palette
(`Ctrl+Shift+P`, `Cmd+Shift+P` on a Mac). In **Changes**, under **Waiting**, each
suggestion shows what would go and what would come, line by line:

| | |
| --- | --- |
| **Accept** | The change is made |
| **Use this part** | Take the tick off a part you do not want, and accept the rest |
| **Edit first** | Change the text, then accept it as you wrote it |
| **Reject…** | Nothing is changed. You can say why, and **the AI is told**: it reads your reason the next time it asks SpaceLink what it remembers, as it does at the start of a conversation |
| **Accept all**, **Reject all…** | The same for all that one AI suggested in one session |

- **What you wrote meanwhile stays.** A suggestion is a change, not a copy of the
  whole note, so it is worked into the note as it is when you accept it. Where you
  changed the very same lines, you are asked which of the two texts to keep.
- **For a new name you also see what the note holds now.** An AI that may write where the
  note is can change it while its suggestion waits. So the text is shown beside the two
  names, you are told when it is not what it was, and only the text you saw is renamed.
  *Accept all* leaves such a note waiting for you to look at.
- **Decide before you rename.** A suggestion is about the note under the name it had.
  When you rename or move that note first, it cannot be accepted any more; the app then
  offers its text to copy.
- **An accepted change is in the history** under the name of the AI, with who approved
  it, and can be undone like any other.
- **Suggestions do not run out.** They wait for as long as you leave them, also while
  SpaceLink is closed. One AI can have 200 waiting; after that it is told to ask you
  to look at them first. What you accepted or turned down is forgotten as a suggestion
  after 30 days.
- **An AI does not see its suggestion in the note.** When it reads a note it is told
  how many of its suggestions wait there, and that the text is without them. It sees
  its own suggestions and nobody else's.
- **Who may decide**: whoever may change that note. A person who may only read it can
  look at the suggestion, and one from whom the folder is hidden does not learn of it.
- **Leave the memory folder on *Change notes, I can undo*.** That is how both the
  settings window and the command start. An AI that has to ask there cannot take a
  [task](TASKS.md), because a promise that waits for you is no promise to the other
  AIs, and what it learned is not remembered before you accept it.
- **It is for AIs only.** A person reads or changes.
- **An AI app that already ran when you updated SpaceLink from 0.4.0 does not ask yet.**
  While SpaceLink is closed it changes your notes itself. Quit that AI app and
  open it again; closing its window may not be enough.

---

## In the desktop app

Rules are made on the PC that keeps the notes: **File → Settings…**

### AI apps on this PC

Under *AI memory*, after *Connect an AI app*, is **What each AI app may do**: a row
for each app, and a first row, *Any other AI app*, for all that have none of their
own. Choose for each:

| Choice | What it means |
| --- | --- |
| *Change notes, I can undo* | it reads and changes notes. Every change is in the [history](SERVER.md#history-what-was-changed-by-whom-and-how-to-undo-it) under its name |
| *Ask me first* | it reads, and [suggests changes](#ask-me-first). It still changes the memory folder by itself |
| *Only read* | it reads |
| *No access* | it sees nothing |
| *Same as any other AI app* | what the first row says |

**Folders…** sets one folder apart from the rest, for instance everything *Ask me
first* and `Journal` *Only read*.

No app has to ask before you say so here: each goes on as it did.

- These rules come **on top of** the switches above them (*Read all notes, change
  only the memory folder*, and the folders AI apps must never see). The stricter
  one counts.
- **An app with a choice of its own no longer follows the first row.** It starts
  with the folders that row has at that moment. A folder you hide in the first row
  later has to be hidden for that app too.
- An app that asks can only suggest what the switches let it change. With *Read all
  notes, change only the memory folder*, which is how they start, it is refused
  elsewhere, as before. For suggestions to your other notes, first choose *Ask me first*
  for *Any other AI app* as well, or that switch would let every app without a choice of
  its own change them. Then choose *Read and change all notes* above.
- An app with *Only read* everywhere cannot save what it learned, nor take a
  [task](TASKS.md). Leave the memory folder on *Change notes, I can undo* for an
  app that should do either.
- **An AI app that already ran when you updated SpaceLink from 0.4.0 has to be started
  anew.** Quit it and open it again; closing its window may not be enough. Until then
  the old version is still at work in it:
  - While SpaceLink is **closed**, it writes to the notes folder itself and asks
    nobody. *Ask me first* and *Only read* do not hold it back; only the switches
    above do.
  - While SpaceLink is **open**, only the row *Any other AI app* holds back its
    changes, not a choice for that app alone.
  - It passes for you when it reads, so *No access* hides nothing from it.

### People and AIs on other PCs

This section is there while the PC shares its notes, or while there are keys.
**Add an AI…** and **Add a person…** ask for a name and for what they may do:
*Everything*, and under *In these folders* what differs, with **Add a folder**. A new
AI starts with *Ask me first* for everything and *Change notes, I can undo* for the
memory folder. Nothing of it counts before you press **Make the key**. That shows a **key**: a
line that begins with `slk_`.

1. Copy the key at once. **It is shown only now.** SpaceLink keeps nothing it
   could be read back from; a lost one is replaced by making another.
2. Give it to that person or that AI, and to nobody else.
3. They connect as with the access token, and paste the key in its place:
   **Connect to a server** → the address → **Access token** → the key.

The AI's own PC has switches as well, in the settings of the SpaceLink there. For an AI
that is to suggest changes to all notes, choose *Read and change all notes* under *What
AI apps may do* on that PC: the key still holds it to what you chose here.

**Change…** gives a key other rules, **Remove** takes it away. Either counts within
seconds, also for somebody who has the notes open. A key that was removed cannot
be brought back.

> PCs connected with the access token can see and change everything. Give each
> person a key, then make a new token.

A key opens the folder of notes it was made for. When you choose another folder in
settings, it goes on opening the old one, and the list says so.

A rule for a folder that is not there does nothing, and the list warns of it. Check
how the folder is written.

---

## With the command line

The server started from a terminal has the same keys and rules, as commands. They
are given on the machine that keeps the notes, also while the server runs, and
count within seconds.

```bash
spacelink-server --vault ~/Notes --add-person "Rina" --access write --access Private=none
spacelink-server --vault ~/Notes --add-ai "Claude on the server"
```

(`npm run server --` in place of `spacelink-server` for the
[server on Node](SERVER.md#quick-start).)

| | |
| --- | --- |
| `--add-ai <name>` | make a key for an AI. It opens the folder named with `--vault`. Without `--access` it may read everything, change `Memory`, and [suggest changes](#ask-me-first) to the rest: the same as `--access propose --access Memory=write` |
| `--add-person <name>` | make a key for a person. Without `--access` they may change everything |
| `--access <folder>=<what>` | what may be done in a folder: `none`, `read`, `propose` (AIs only) or `write`. Without `<folder>=` it is for everything not named. Give it as often as you need |
| `--set-access <who>` | replace **all** rules of a key, an account (by its email) or an AI app with those given by `--access`. An app is named by its id, such as `claude-code`, `codex` or `cursor`; `'*'` is every app without rules of its own |
| `--remove-key <name>` | take a key away, or the rules of an app. Without rules of its own, an app may do what `'*'` may |
| `--list-keys` | show the keys, the apps and what each may do |
| `--keys <file>` | where keys are kept. The default is `keys.json` beside the accounts file. An empty value turns keys off |

An [account](SERVER.md#accounts-one-login-every-device) can have rules too:

```bash
spacelink-server --set-access them@example.com --access write --access Private=none
```

The commands tell you when a folder in a rule is not there yet: `There is no "Privat"
in these notes yet. Check how it is written.`

To have an AI app on this PC ask first, name it by its id. Name the memory folder as
well, or it cannot take tasks:

```bash
spacelink-server --set-access claude-code --access propose --access Memory=write
```

A key made for an AI before there were suggestions keeps the rules it was made with.
`propose` for a person is refused, `Only an AI can suggest changes. Give Rina read or
write.`, and in a file it counts as `read`.

---

## What somebody with fewer rights sees

- **A folder they may not see is not there.** A note in it gives the answer a note
  gives that never existed, and nothing tells them of changes to it.
- **A note they may only read** opens for reading, with *You can read this note
  but not change it.* above it. *Rename*, *Delete* and *New note here* are greyed
  out.
- **When a right is taken away while they type**, what they typed stays on their
  screen, marked as not saved, with **Copy** and **Save as another note…**. It is
  not written into the note.
- **When their key is removed**, they are signed out within seconds. Text that was
  not saved yet stays in that window.
- **An AI** is told which folders it may change. A change it may not make is
  refused in plain words, and so is a task it may not write to: it is told not to
  start on it. Where it may only suggest, it is told that its change waits for you,
  and not to send it again.

---

## What to know first

- **Rules hide notes, not words.** `[[Salaries]]` written in a note they can read
  still shows that name, as a link to a note that does not exist. The same goes
  for a summary, a task or a conversation an AI saved: whoever may read `Memory`
  may read what is quoted there from a hidden folder. That holds for `Memory/Review.md`
  and the notes about each week too, which [the review](TASKS.md#what-to-know-about-the-review)
  writes, and for a task made of a finding: they name notes and quote them.
- **A rule for one note is a rule for its name.** Renamed, it is under the rules of
  its new name. So is the second note that is made when two people change it at the
  same moment, `Salaries (conflict …).md`. What nobody may see is safest in a folder
  that nobody may see.
- **A note moved to a hidden folder is hidden with its past.** Whoever may not see the
  new place no longer sees what happened to the note before the move, neither in the history
  nor by asking for an old version, nor what an AI suggested for it. Move it out again, and
  they see what happens from then on, and not what was before. Somebody who read it earlier has read it, of course:
  for a password that was in a note, *Erase this note's history…* and a new password are
  what helps. This is so for a move SpaceLink can recognise. A note that was copied and
  deleted, or changed while another program moved it, is a new note, and its past stays to
  be seen under the old name until it is erased with *Erase this note's history…*.
- **What an AI reads goes to the company that runs it.** *Only read* does not keep
  a note private. *No access* does.
- **Whoever can open the notes folder itself reads all of it**, its history
  included: `.spacelink/history` holds the old text of hidden folders too. A sync
  service that copies the folder to their PC is such a way in.
- **A suggestion is kept like an old version**: in the notes folder, under
  `.spacelink/proposals`, with its text in the history. Erasing the history of a note
  erases what waits for it as well.
- **Two different people need two keys.** The history names the key, not who holds
  it.
- **On Windows**, somebody from whom a folder is hidden cannot open a note whose name
  has a `~` before a digit, or a `:`, such as `Budget~2.md`, and somebody who may not
  change everything cannot change one. Windows gives files second names of that kind,
  and one could lead to a note kept from them.
- **[Search by meaning](SERVER.md#search-by-meaning-finding-a-note-that-uses-other-words)
  keeps to the rules.** What somebody may not see is not found, not counted and not named to
  them. Only you can turn it on or off, with the access token.
- **[An answer from your notes](ASK.md) keeps to them too.** Whoever asks gets it from the notes
  they may read, and a hidden one is answered like one that is not there. Only you, with the
  access token, connect a model and say who may ask it; an AI never may.
- **A folder hidden from an AI app is not sent to an AI model either**, also when you ask
  yourself. That is so until you say otherwise, in the list you see before a model is turned on:
  [what is never sent](AI-MODELS.md#folders-that-are-never-sent). A model on the PC that keeps
  the notes gets it, because nothing leaves that PC.
- **A saved answer quotes its notes.** In a folder that others may read, they read those quotes,
  also out of a folder hidden from them. SpaceLink says so before it saves one.
- **An older server does not know these rules.** It turns keys away, but to it an
  account with rules may do everything. Do not run one on these accounts. One that
  knows rules but no suggestions yet treats `propose` as `read`.

---

## Panduan singkat (Bahasa Indonesia)

Anda bisa mengizinkan orang lain atau AI memakai catatan Anda, dan tetap
menyimpan satu folder hanya untuk diri sendiri. Untuk setiap folder, Anda yang
menentukan siapa boleh apa. AI juga bisa diminta bertanya dulu sebelum mengubah
catatan. Kalau Anda tidak mengatur apa-apa, tidak ada yang berubah.

### Empat pilihan

| Di layar | Artinya |
| --- | --- |
| *No access* | Tidak boleh melihat. Bagi orang atau AI itu, foldernya seperti tidak ada |
| *Only read* | Boleh membaca, tidak boleh mengubah |
| *Ask me first* | Khusus AI. Boleh membaca dan mengusulkan perubahan. Catatan Anda baru berubah setelah Anda setujui |
| *Change notes, I can undo* | Boleh membaca dan mengubah. Setiap perubahan tercatat dan bisa Anda batalkan |

Aturan untuk sebuah folder berlaku juga untuk semua isinya.

### Menyetujui usulan AI

Kalau sebuah AI diatur ke *Ask me first*, catatan Anda tidak langsung berubah.
Perubahan yang diminta AI disimpan dulu sebagai **usulan**, dan AI diberi tahu bahwa
Anda harus menyetujuinya.

1. Kalau ada usulan, di baris paling bawah muncul misalnya *3 waiting*. Klik
   tulisan itu. Bisa juga lewat daftar perintah (`Ctrl+Shift+P`, di Mac
   `Cmd+Shift+P`): pilih *Review waiting changes*.
2. Klik salah satu usulan. Baris yang akan hilang dan baris yang akan ditambahkan
   ditampilkan satu per satu. Kalau AI ingin mengganti nama atau memindahkan catatan,
   isi catatan itu sekarang juga ditampilkan. Kalau isinya sudah berubah sejak
   diusulkan, SpaceLink memberi tahu Anda.
3. Pilih:
   - **Accept:** setuju, catatannya diubah.
   - **Use this part:** hilangkan centang pada bagian yang tidak Anda inginkan,
     lalu setujui sisanya.
   - **Edit first:** perbaiki dulu teksnya, lalu **Accept**.
   - **Reject…:** tolak. Anda boleh menulis alasannya, dan **AI akan membacanya**.

Yang Anda tulis sementara usulan itu menunggu tidak akan hilang. Kalau baris yang sama
ternyata sudah Anda ubah, SpaceLink bertanya teks mana yang dipakai. Usulan yang sudah
disetujui tercatat di riwayat dan tetap bisa dibatalkan. Usulan yang belum Anda
putuskan akan terus menunggu, juga kalau SpaceLink ditutup.

### Memberi orang lain kunci

Lakukan di PC yang menyimpan catatan.

1. Buka **File → Settings…**, lalu cari bagian **People and AIs on other PCs**.
   Bagian ini muncul setelah **Share with other PCs** dinyalakan, atau kalau sudah
   ada kunci.
2. Klik **Add a person…** dan tulis namanya, misalnya *Rina*.
3. Di **Everything**, pilih apa yang boleh ia lakukan di semua catatan.
4. Klik **Add a folder** untuk folder yang berbeda, misalnya `Private`, lalu pilih
   *No access*. Tulis nama foldernya persis seperti di catatan Anda. Pilihan
   **Everything** tadi sekarang bernama **Everything else**: semua yang lain.
5. Klik **Make the key**. Muncul sebuah kunci, yaitu satu baris yang diawali
   `slk_`. Klik **Copy** sekarang juga, karena **kunci itu hanya ditampilkan
   sekali**. Kalau hilang, hapus dan buat yang baru.
6. Kirimkan kunci itu hanya kepada orangnya.

Di PC-nya, orang itu memilih **Connect to a server**, mengisi alamat PC Anda,
memilih **Access token**, lalu menempelkan kunci tadi di sana.

**Beri setiap orang kunci sendiri, dan jangan bagikan *access token*.** Siapa pun
yang memegang *access token* boleh melihat dan mengubah semuanya; tidak ada aturan
yang berlaku untuknya. Kalau dulu Anda sudah membagikannya, beri setiap orang
kunci, lalu klik **Make a new token**.

### Mengubah aturan atau mencabut kunci

Di daftar yang sama, klik **Change…** untuk mengubah aturannya, atau **Remove**
untuk mencabut kuncinya. Dalam beberapa detik orang itu sudah tidak bisa masuk,
walaupun SpaceLink sedang terbuka di PC-nya. Yang sudah terlanjur ia baca atau
salin tentu tidak bisa ditarik kembali.

Kalau ia sedang mengetik saat haknya dicabut, tulisannya tidak hilang. Tulisan itu
tetap di layarnya, bisa disalin atau disimpan sebagai catatan lain, tetapi tidak
masuk ke catatan Anda.

### Mengatur aplikasi AI di PC ini

Di **Settings → AI memory**, di bawah *Connect an AI app*, ada **What each AI app
may do**. Pilih satu dari empat pilihan di atas untuk setiap aplikasi. Baris *Any
other AI app* berlaku untuk aplikasi yang tidak punya aturan sendiri. Klik
**Folders…** kalau ada folder yang aturannya berbeda, lalu **Save**.

- Biarkan folder `Memory` pada *Change notes, I can undo*. Tanpa itu, AI tidak
  bisa mencatat apa pun dan tidak bisa mengambil tugas. Kalau Anda memilih *Ask me
  first*, folder itu sudah diatur begitu.
- Usulan hanya bisa datang untuk catatan yang boleh diubah AI. Supaya AI bisa
  mengusulkan perubahan di semua catatan, pilih *Read and change all notes* di
  bagian atas. Sebelum itu, pilih *Ask me first* untuk aplikasinya **dan** untuk baris
  *Any other AI app*, supaya tidak ada aplikasi lain yang langsung bisa mengubah semuanya.
- Aplikasi yang sudah punya pilihan sendiri tidak lagi mengikuti baris pertama.
  Kalau nanti Anda menyembunyikan folder lain di baris pertama, sembunyikan juga
  untuk aplikasi itu.
- Kalau sebuah aplikasi AI sudah berjalan saat Anda memperbarui SpaceLink dari versi
  0.4.0, keluar dari aplikasi AI itu, lalu buka lagi. Menutup jendelanya saja mungkin
  tidak cukup. Sebelum itu, selama SpaceLink ditutup, ia mengubah catatan tanpa
  bertanya, apa pun pilihan Anda, dan *No access* belum menyembunyikan catatan darinya.

### Mana yang benar-benar terkunci

- **Terkunci sungguhan:** orang atau AI di **PC lain** yang masuk dengan kuncinya
  sendiri atau dengan akun. Mereka tidak bisa melewati aturan ini.
- **Hanya kesepakatan:** aplikasi AI di **PC ini**. Aplikasi itu berjalan atas nama
  Anda. Aturan berlaku selama ia memakai SpaceLink, tetapi banyak aplikasi AI juga
  bisa membuka berkas di PC secara langsung, dan SpaceLink tidak bisa mencegahnya.
  Perubahan seperti itu tercatat sebagai *Outside SpaceLink*.
- **Tidak terkunci sama sekali:** siapa pun yang memegang *access token*, atau yang
  bisa membuka folder catatannya langsung.

Catatan yang benar-benar rahasia, misalnya kata sandi, sebaiknya tidak disimpan di
PC tempat AI bekerja.

### Yang perlu diketahui

- **Yang disembunyikan adalah catatannya, bukan kata-katanya.** Kalau catatan lain
  menyebut `[[Gaji]]`, nama itu tetap terbaca. Begitu juga ringkasan yang ditulis AI
  di folder `Memory`: siapa pun yang boleh membaca `Memory` bisa membacanya. Hal yang sama
  berlaku untuk `Memory/Review.md`, catatan mingguan, dan tugas yang dibuat dari sebuah
  temuan: semuanya menyebut dan mengutip catatan lain.
- **Pencarian berdasarkan makna mengikuti aturan ini.** Catatan yang tidak boleh dilihat
  seseorang tidak ditemukan, tidak dihitung, dan tidak disebut. Hanya Anda, dengan *access
  token*, yang bisa menyalakan atau mematikannya.
- **[Jawaban dari catatan Anda](ASK.md) juga mengikuti aturan ini.** Folder yang disembunyikan
  dari sebuah aplikasi AI juga tidak dikirim ke model AI, kecuali Anda mengizinkannya sendiri.
  Jawaban yang disimpan mengutip catatannya: siapa pun yang boleh membaca folder tempat
  jawaban itu disimpan bisa membaca kutipan itu.
- **Catatan yang dipindahkan ke folder tersembunyi ikut tersembunyi bersama masa lalunya.**
  Orang yang tidak boleh melihat tempat barunya juga tidak lagi melihat apa yang terjadi
  pada catatan itu sebelum dipindahkan, dan apa yang disarankan AI untuk catatan itu. Ini
  berlaku kalau SpaceLink mengenali perpindahannya. Catatan yang disalin lalu dihapus, atau
  diubah saat program lain memindahkannya, dianggap catatan baru: masa lalunya tetap terlihat
  di nama lama sampai dihapus dengan *Erase this note's history…*.
- **Yang dibaca AI dikirim ke perusahaan pembuatnya.** *Only read* tidak membuat
  catatan tetap pribadi. Untuk itu, pilih *No access*.

---

## Exactly how a rule is read

For those who write the file or a script. The keys are in `keys.json`, readable by
you alone (`0600`): beside the accounts file, or beside `settings.json` for the
desktop app.

```json
{
  "version": 1,
  "keys": [
    { "id": "rina", "kind": "person", "name": "Rina", "hash": "…", "vault": "/home/you/Notes",
      "access": [{ "folder": "", "access": "write" }, { "folder": "Private", "access": "none" }],
      "createdAt": 1782200000000 },
    { "id": "claude-code", "kind": "app", "name": "Claude Code",
      "access": [{ "folder": "", "access": "propose" }, { "folder": "Memory", "access": "write" }] }
  ]
}
```

- **`kind`** is `person`, `ai` or `app`. An `app` is an AI app on this PC. It has
  no key and cannot sign in: its rules count for what says that it is that app.
  The id `*` stands for every AI app without an entry. With neither, an app may do
  what the switches of the AI memory allow.
- **`hash`** is the SHA-256 of the key. The key itself is written nowhere.
- **`opened`** may stand beside `access`, here and in the accounts file: since when somebody
  may read a folder that was hidden from them before, as `{ "Private": 1782200000000 }`.
  SpaceLink writes it when the rules change. Nothing goes by it yet: whoever may read a
  note may read its whole history.
- **`folder`** is named from the folder of notes, `""` is everything not named.
  There are no wildcards. The deepest rule that fits counts, and of two for the same
  folder the lower. It may name one file.
- **Names are compared** without regard to capital letters, to how an accent is
  written, and to dots and spaces at the end: `private/`, `PRIVATE` and `Private.`
  are one folder.
- **No list at all** is everything for a person, and nothing for an AI or an app. A
  list without `""` leaves everything not named open to a person, and closed to an AI.
- **From low to high** the words are `none`, `read`, `propose` and `write`. `propose` in
  the rules of a person counts as `read`.
- **A word that is not known**, from a newer version for instance, counts as
  `none`.
- **Where two lists meet**, as when an app says its name while it uses a key, the
  lower of the two counts. Saying a name never adds a right.
- **A file that cannot be read** lets no key in, and no request that names an AI
  app: `500`, `The keys and rules of this server could not be read. Whoever looks
  after it can see why with --list-keys.` The access token goes on working, so that
  the owner is not locked out. Once the file is mended it is read again, without a
  restart. No file at all means no keys and no rules.

What the server answers:

| | |
| --- | --- |
| reading what is `none` | `404`, `"Private/x.md" is not in the vault.`, as for any missing file |
| changing what is `none` or `read` | `403`, `You are not allowed to change "Private/x.md".`, whether the file is there or not |
| changing what is `propose` | `423`, `"Work/Plan.md" was not changed. The change is waiting for the user's approval.`, with the `id` of the suggestion. A rename that touches a folder that is `none` or `read` is a `403` all the same. [SERVER.md](SERVER.md#the-api-briefly) has the requests for looking at suggestions and deciding on them |
| `GET /api/vault` | has `"access"` in `features`, and the caller's own rules in `access`. A folder that is `none` is not named there |

A stream of changes ends when the rules of whoever listens to it change. The app
then connects again and lists the vault anew. A change that is on its way is
judged by the rules at the moment it lands.
