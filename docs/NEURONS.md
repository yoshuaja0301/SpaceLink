# Neurons

Your notes as a network of neurons, each with a small chip as its core. You can turn it, come
near, and take hold of it. When a note is changed, its neuron lights up in the colour of whoever
changed it.

[Bahasa Indonesia](#panduan-singkat-bahasa-indonesia)

## Open it

- Press **Neurons**, the cell with five arms in the bar on the left.
- Or press `Ctrl+Shift+P` (`Cmd+Shift+P` on a Mac) and choose *Open neurons*. Typing *brain*
  finds it as well.
- To go to one note, choose *Show in Neurons* in the menu of the note, or *Show this note in
  Neurons* in the command palette.

`[Neurons](spacelink:brain)` in a note is a link that opens it. In 0.6.0 this was called *Living
brain* and showed a picture of a brain. Its links, tabs and shortcuts go on working.

The first time, a few seconds after the neurons are there, a small card says what the lights
mean. It says only the first thing, and **More** has the rest.

On a tablet, or in a narrow window, the panels beside the neurons fold away while you look
at them, and are back when you go to another tab. If you open one of them yourself, it stays.

## What you see

| In the picture | What it is |
|---|---|
| A large neuron with a name | A folder, and how many notes are in it. When there are very many folders, the small ones share one: *Other folders*. Notes that lie in none have their own: *Not in a folder* |
| The small neurons at the ends of its arms | The notes in that folder. The more links one has, the larger it is |
| A bundle of lines in short pieces | Links between the notes of two folders. The more there are, the thicker it is |
| The pale, dense neuron in the middle | The folder *Memory*, where AI apps keep what they remember |

Every folder has a colour. With more than ten folders some share one, so go by the name. A note
keeps its place: you find it where it was when you come back, on another PC too. Only the
folders you [moved by hand](#move-them) stand elsewhere there.

With only a few notes the network is smaller, and each says its name. Without any there is the
outline of one neuron, and *There are no notes yet. The first one becomes the first neuron.*

## What a light means

**A coloured light is something that happened.** Nothing glows to look busy.

| What you see | What happened |
|---|---|
| A strong glow, a square that opens, and packets of light that run along its links | A note was changed |
| A neuron grows, with a square | A note was created |
| A new link is drawn, and stays lit for a moment | Two notes were linked |
| A neuron and its links fade | A note was deleted |
| A neuron glides to another place | A note was renamed or moved |
| Four corners, and a line to a name | Who was at that note last, and what they did. They go after about 40 seconds |
| **An amber square that stays** | An AI suggests a change, and waits for you. The square goes when you have decided |
| A square in the colour of an AI that stays | That AI took a task, and still has it |
| Such a square closes with one glow | The task is finished |
| A square with a number beside it, while all else is dim | An answer in [Ask](ASK.md) rests on this note. The number is that of the source |

The colour says who it was:

| Colour | Who |
|---|---|
| Orange | Claude |
| Green | ChatGPT |
| Blue | Gemini |
| Violet | You |
| Grey | Something outside SpaceLink: another editor, or a program that syncs the folder |
| Another colour | Another AI app or another person. Each keeps its own; there are eight of these, so two can have the same |

Point at a neuron or press it, and its name is there. You never have to go by the colour
alone.

**The slow, pale glow** that wanders along the arms means nothing. It is only there so that the
picture does not stand quite still.

When very much happens at once, such as an AI that changes two hundred notes, every note
still lights up, but without sparks. The list says it in one line, also when the AI
changes them one after another: *Claude Code changed 214 notes.*

**What do the lights mean?**, the **?** at the bottom right, shows this again whenever you
want it.

## Today

When you open the neurons they first play what really happened today, in a few seconds. The
line below says what you are looking at: *Earlier today, 14:02. Claude Code changed
"Plan".* Then it says *Now.*, and from there on everything you see is the present.

- **Stop** ends it. *Play today again*, in the menu **…**, plays it once more, with what
  happened since. By itself it plays at most once an hour.
- When nothing happened today, it is the last day on which something did, and the menu
  says *Play the last day again*.
- When something happens while it plays, that is shown at once.

At the top right are those who changed something today, each with the last thing they did.
On a phone it is only their names. When something waits for you, it says so there, and
pressing it takes you to it.

If you were in another tab, *While you were away: 12 changes* offers to play those: press
**Show them**, or the **×** for not now.

When your server cannot be reached, the neurons are still there, and say since when: *Not
connected since 14:02.* What happened meanwhile is in the list as soon as it is back.

## Move them

You can turn the network, throw it, shift it, and take hold of any neuron that is large enough.
**None of this changes your notes.**

| With the mouse | With a finger | |
|---|---|---|
| Drag beside the neurons | One finger | Turns them, all the way round. Let go with a swing and they turn on for a moment |
| The wheel | Two fingers apart or together | Nearer and farther |
| The right button, or `Shift` and drag | Two fingers in one direction | Shifts all of them |
| Take a small neuron and pull | Hold it for a moment, then pull | It comes along, its arms stretch, and it swings back when you let go |
| **Take the large neuron of a folder and pull** | Hold it for a moment, then pull | The folder comes along with all its notes, and **stays where you put it**. The others make room |
| Press a neuron | Tap it | Shows the note: its name, its folder, its links, and who last changed it. Press it again, or *Open*, and the note opens |
| Press the name of a folder | Tap it | Comes nearer to that folder |
| Press twice beside the neurons | Tap twice | Shows all of them again |

- Where the pointer becomes an open hand there is something to take hold of. From far away the
  small neurons are too small for that: come nearer, or you turn all of them.
- What the pointer passes leans a little towards it. It is nothing but play.
- **Put the folders back**, in the menu **…**, returns every folder to its own place. It is there
  only when you have moved one.
- Where you put a folder is remembered on this device, for these notes, for the last 40 folders you
  moved. Nobody else sees it, and it is not a file among your notes. In a browser that keeps nothing
  it is so until you close the page. A folder that gets another name goes back to a place of its own.

| With keys | |
|---|---|
| Arrow keys | Turn them, with `Shift` in larger steps |
| `+`, `-` and `0` | Nearer, farther, and all neurons again |
| `n` and `p` | The next note and the one before, those with the most links first |
| `Enter` | Opens the chosen note |
| `f` | The folder of the chosen note, and then the next folder |
| `Alt` and an arrow key | Moves the folder you chose, with `Shift` in larger steps, and the picture goes with it. When no folder is chosen, `Alt` and the left or right arrow go to the note before or after, as everywhere |
| `Alt+0` | Puts that folder back |
| `/` or `Ctrl+F` | Into the search field |
| `Space` | Stops *today*, or plays it again |
| `l` | Shows the list, and the neurons again |
| `Escape` | Lets go of what you are pulling, of the note or the folder, then of the search |

When you close a card or a message with a key, the keys are for the neurons again.

**From near:** what you point at stays about where it is while you come nearer, and the
last steps lead to a whole neuron, so there is always one to see. How near you can come depends on
how many notes there are: with many, nearer. The folders whose notes you see are named in the
lower corner; press a name to see more of its notes.

**Search:** type in the field at the top left. The notes whose name holds what you typed
light up while you type, and the picture turns to them. `Enter` opens the first one.

**Ask:** type a question in the same field and press **Ask**, or `Ctrl+Enter`. The answer comes
[beside the neurons](ASK.md), and while it is written the notes it rests on light up one after the
other, each with its number. They are named at the side too: press one and the picture turns to it.
The **×** there, or `Escape`, puts these lights out. They are a picture of the answer that is open
in *Ask*, on this device only: nobody else sees them.

## As a list

**Show as a list** has everything the picture shows, as ordinary text: what waits for you,
what happened and when, and the folders with their notes. It holds the last hundred lines
of what happened, and below them a way to the rest: *30 more in Changes*. It is made of
the very same facts, so the two cannot say different things. A screen reader reads it like any other
page, and the choice is remembered on this device.

In the picture a screen reader says how many notes, folders and links there are, and reads
each note you go to with `n` and `p`, and each folder with `f`. When others change something it
says so, at most once in 12 seconds. *Say what happens*, in the menu **…**, turns that off.

## Quieter, or lighter for the PC

The menu **…** at the bottom right has:

- **Sway a little when at rest.** Off: they only move when you move them.
- **Hold still.** No movement by itself at all. What happens is a steady light that goes out
  again. You can still turn and pull, and what you let go is back at once. It is on by itself when
  your system is set to show less motion.

Left alone, the picture is drawn less often, and in a tab you do not see it is not drawn at
all. A PC without a usable graphics card draws the same picture with its processor: the same
neurons, links and lights, with fewer movements a second.

## What is never shown

- **What you read.** Opening a note lights nothing, here or anywhere, and nobody is told.
- **What an AI only reads.** This version shows what was changed, and nothing lights up
  when an AI app reads a note.
- **A folder you may not see.** For somebody from whom a folder is
  [hidden](RULES.md), it is not in the picture at all: no neuron, no gap, no number, and no
  light when something happens in it. When it is hidden while the neurons are open, all that
  was said of it goes as well.
- **That somebody is typing or thinking.** An AI has a light when it has done something,
  not while it is about to.
- **Anything on another computer.** The picture is drawn in your own browser from the notes
  that are open there. Nothing about it is sent anywhere.

Neurons add nothing to your notes and change nothing in them.

## What to know

- What happened comes from the [history](SERVER.md#history-what-was-changed-by-whom-and-how-to-undo-it)
  that your server keeps. In the demo, or with notes in the browser or a folder of this
  PC, there is no such history: your own changes light up while the neurons are open, and
  *today* is not played.
- An AI's name is what its app says of itself. See
  [what is a wall and what is only a label](SERVER.md#what-is-a-wall-and-what-is-only-a-label).
- What one person types is one change until they pause for ten minutes, and so one light.
- With an older server that keeps no history, what others change lights up in grey, without
  a name: *"Plan" was changed.*

---

## Panduan singkat (Bahasa Indonesia)

Catatan Anda sebagai jaringan neuron (sel saraf), masing-masing dengan chip kecil sebagai
intinya. Jaringannya bisa diputar, didekati, dan ditarik dengan tangan. Saat sebuah catatan diubah,
neuronnya menyala dengan warna yang mengubahnya.

### Membuka

- Tekan **Neurons**, ikon sel dengan lima lengan di bilah kiri.
- Atau tekan `Ctrl+Shift+P` (di Mac `Cmd+Shift+P`), lalu pilih *Open neurons*. Kata *otak* juga menemukannya.
- Untuk langsung ke satu catatan, pilih *Show in Neurons* di menu catatan itu.

Di 0.6.0 namanya *Living brain* dan gambarnya otak. Tautan, tab, dan pintasan yang lama tetap
berfungsi.

Saat pertama kali dibuka, beberapa detik kemudian muncul kartu kecil tentang arti cahaya.
Kartu itu hanya memuat kalimat pertama, dan **More** membuka sisanya.

Di tablet atau jendela yang sempit, panel di sampingnya dilipat dulu dan kembali saat Anda pindah
ke tab lain. Panel yang Anda buka sendiri tetap terbuka.

### Yang terlihat

- **Neuron besar dengan nama**: satu folder, dengan jumlah catatannya. Kalau foldernya sangat
  banyak, yang kecil digabung menjadi *Other folders*. Catatan yang tidak di folder mana pun ada di
  *Not in a folder*.
- **Neuron kecil di ujung lengannya**: catatan di folder itu. Makin banyak tautannya, makin besar.
- **Berkas garis yang terputus-putus**: tautan antara catatan dari dua folder.
- **Neuron pucat dan rapat di tengah**: folder *Memory*, tempat aplikasi AI menyimpan ingatannya.

Setiap folder punya warna. Kalau foldernya lebih dari sepuluh, ada yang warnanya sama, jadi lihat
namanya. Letak setiap catatan tetap sama saat Anda kembali, juga di PC lain, kecuali folder yang Anda
pindahkan sendiri.

### Arti cahaya

**Kalau ada warna yang menyala, itu benar-benar terjadi.** Tidak ada yang menyala supaya
terlihat ramai.

| Yang terlihat | Yang terjadi |
|---|---|
| Cahaya kuat, kotak yang membuka, dan cahaya yang berjalan di tautannya | Catatan diubah |
| Neuron tumbuh dengan kotak | Catatan baru dibuat |
| Tautan baru yang menyala sebentar | Dua catatan ditautkan |
| Neuron dan tautannya memudar | Catatan dihapus |
| Neuron bergeser ke tempat lain | Catatan diganti nama atau dipindahkan |
| Empat sudut dan garis ke sebuah nama | Siapa yang terakhir di catatan itu, dan apa yang dilakukannya. Hilang setelah kira-kira 40 detik |
| **Kotak kuning tua yang tetap ada** | Sebuah AI mengusulkan perubahan dan menunggu keputusan Anda |
| Kotak sewarna AI yang tetap ada | AI itu sedang memegang sebuah tugas |
| Kotak itu menutup dengan satu cahaya | Tugasnya selesai |
| Kotak dengan nomor di sampingnya, dan yang lain meredup | Jawaban di [Ask](ASK.md) bersumber dari catatan ini |

**Warna:** oranye Claude, hijau ChatGPT, biru Gemini, ungu Anda, abu-abu perubahan dari
luar SpaceLink. AI dan orang lain punya warna sendiri, dan karena hanya ada delapan, dua di antaranya bisa
sama. Tekan sebuah neuron untuk melihat namanya.

Cahaya pucat yang berjalan pelan di lengan-lengannya tidak berarti apa-apa.

Tombol **?** di kanan bawah menjelaskan semua ini lagi kapan saja.

### Menggerakkan

Jaringannya bisa diputar, dilempar, digeser, dan ditarik. **Catatan Anda tidak berubah sama
sekali.**

| Dengan tetikus | Dengan jari | |
|---|---|---|
| Seret di samping neuron | Satu jari | Memutar semuanya, sampai sekeliling penuh. Lepas sambil mengayun, dan putarannya berlanjut sebentar |
| Roda | Dua jari dibuka atau dirapatkan | Mendekat dan menjauh |
| Tombol kanan, atau `Shift` sambil menyeret | Dua jari searah | Menggeser semuanya |
| Pegang neuron kecil, lalu tarik | Tahan sebentar, lalu tarik | Neuronnya ikut, lengannya meregang, dan kembali berayun saat dilepas |
| **Pegang neuron besar sebuah folder, lalu tarik** | Tahan sebentar, lalu tarik | Folder itu ikut dengan semua catatannya dan **tetap di tempat Anda meletakkannya**. Yang lain memberi ruang |
| Tekan sebuah neuron | Ketuk | Menampilkan catatannya. *Open* membukanya |
| Tekan dua kali di samping neuron | Ketuk dua kali | Semuanya terlihat lagi |

- Kalau penunjuknya menjadi tangan terbuka, neuron itu bisa dipegang. Dari jauh neuron kecil terlalu
  kecil untuk dipegang: dekati dulu.
- **Put the folders back** di menu **…** mengembalikan semua folder ke tempatnya. Pilihan itu hanya
  ada kalau Anda pernah memindahkannya.
- Letak folder diingat di perangkat ini saja, untuk catatan ini. Orang lain tidak melihatnya. Folder
  yang diganti namanya kembali ke tempatnya sendiri.
- Dengan tombol: panah memutar, `0` menampilkan semuanya, `n` dan `p` berpindah dari catatan ke
  catatan, `f` memilih foldernya, `Alt` dan panah memindahkan folder yang dipilih dan
  gambarnya ikut, `Alt+0` mengembalikannya, dan `l` membuka daftarnya. Tanpa folder yang dipilih,
  `Alt` dan panah kiri atau kanan tetap membuka catatan sebelum atau sesudahnya.

### Mencari dan bertanya

- Ketik di kotak kiri atas: catatan yang namanya cocok akan menyala. `Enter` membuka yang
  pertama.
- Ketik pertanyaan di kotak yang sama, lalu tekan **Ask** atau `Ctrl+Enter`. Jawabannya muncul
  di sampingnya, dan catatan sumbernya menyala satu per satu dengan nomornya. **×** atau
  `Escape` memadamkannya. Cahaya ini hanya terlihat di perangkat Anda.

### Hari ini

Saat dibuka, yang benar-benar terjadi hari ini diputar ulang, dengan jamnya di bawah: *Earlier
today, 14:02.* Setelah muncul *Now.*, semua yang terlihat adalah saat ini.
**Stop** menghentikannya, dan *Play today again* di menu **…** memutarnya sekali lagi, dengan
yang terjadi sesudahnya.
Kalau hari ini belum ada yang terjadi, yang diputar adalah hari terakhir yang ada
kejadiannya, dan menunya bertuliskan *Play the last day again*.

Kalau Anda tadi di tab lain, tombol **Show them** memutar yang terjadi selama itu. Kalau
server tidak terjangkau, neuronnya tetap terlihat dan tertulis sejak kapan: *Not connected since
14:02.*

### Terlalu ramai atau terlalu berat?

Tekan **…** di kanan bawah, lalu **Hold still**: tidak ada yang bergerak sendiri, dan kejadian
hanya terlihat sebagai cahaya diam. **Show as a list** menampilkan isi yang sama sebagai
daftar biasa. Perubahan yang sangat banyak, juga yang satu per satu, ditulis dalam satu
baris: *Claude Code changed 214 notes.* Di tab yang tidak terlihat, tidak ada yang digambar sama
sekali.

### Yang tidak pernah terlihat

- **Apa yang Anda baca.** Membuka catatan tidak menyalakan apa pun, dan tidak ada yang
  diberi tahu.
- **Apa yang hanya dibaca AI.** Versi ini menunjukkan apa yang diubah.
- **Folder yang disembunyikan dari Anda.** Tidak ada neuron, celah, angka, atau cahayanya.
  Kalau disembunyikan saat gambarnya sedang terbuka, yang sudah tertulis tentangnya ikut hilang.
- **Bahwa seseorang sedang mengetik atau berpikir.**
- Gambarnya dibuat di browser Anda sendiri. Tidak ada yang dikirim ke mana pun.
