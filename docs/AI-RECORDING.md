# Recording the work of AI apps

SpaceLink can write down by itself what you ask the AI apps on this PC, and what they
answer. You need not ask an AI to save anything, and nothing is changed in those apps:
each of them keeps its sessions in files on the PC, and SpaceLink reads them.

[Bahasa Indonesia](#panduan-singkat-bahasa-indonesia)

## Turning it on

On **each PC where you use AI apps**:

1. Open the settings: **File → Settings…** (`Ctrl+,`, on a Mac `Cmd+,`).
2. Turn on **AI memory**, if it is off. On a PC that uses another PC's notes, enter that
   PC's address and the key for this one there.
3. Under **Record AI work**, turn on *Write down what I ask AI apps on this PC, and what
   they answer*.
4. Under **Starting**, turn on *Start when I sign in*.

It records while SpaceLink runs. Closing the window leaves it in the tray then. What was
done while SpaceLink was closed is not lost: it comes when you open it again, as long as the
AI app still has the session. Claude Code, for one, deletes sessions after 30 days unless you
set it otherwise.

## Which apps

| | |
|---|---|
| Claude Code, in a terminal, an editor, or the *Code* tab of Claude's desktop app on this PC | By itself |
| Codex, in the ChatGPT desktop app, a terminal or an editor | By itself |
| Gemini CLI | By itself |
| Antigravity: the app, the editor and the terminal | By itself |
| Claude Cowork on this PC | By itself |
| Ordinary chats in the desktop apps of Claude and ChatGPT | [From an export](#chats-in-a-browser-or-on-a-phone) |
| claude.ai, chatgpt.com and gemini.google.com, in a browser or on a phone | [From an export](#chats-in-a-browser-or-on-a-phone) |
| Claude Code and Codex in the cloud, Cowork in the cloud | Not at all: no file of it is on your PC. Ask the AI for a summary, and keep that |

None of these companies promises that its files stay as they are. When SpaceLink finds files
of an app that it cannot read any more, the settings say so.

## What is written down

Each session has a note for each day, in `Memory/Conversations/Recorded`: what you asked,
the last answer to it, and the names of the files that were changed. So an AI app that starts
with *What was done last?* finds the work of all the others.

- **Not written down**: what the AI thought, the steps on the way, and what its tools gave, such as
  the text of a file it read or the output of a command.
- Long questions and answers are shortened, and say so.
- **You can write in such a note.** What comes later is added at its end. Delete a note, or move
  it, and that session is not recorded again.
- In the history these changes are those of *SpaceLink recorder*. What it may do is that of
  *Any other AI app*, and it needs to change the memory folder without asking.

## What to know first

- **All connected AI apps can read these notes**, and what they read goes to their companies. So
  Google's AI may read what you asked Claude.
- **Passwords and keys that SpaceLink recognizes are left out**, and `[secret left out]` stands in
  their place: keys by their look, what stands behind words such as *password*, *token*, *kata sandi* or
  *PIN*, and numbers of cards and identity cards. It cannot recognize a password that stands in a sentence like any
  other word. Better not give one to an AI at all.
- **Leave out work folders** that are nobody's business, one on each line: a name such as
  `Salaries` counts for every folder of that name. A session in such a folder, or that changed a file in one,
  is not recorded. Only for sessions of Antigravity the folder is not always known.
- *From when I turned it on* is the start. Choose *Also the 30 days before* or *Also everything the apps
  still have* to bring in older sessions.

## Chats in a browser or on a phone

They are on the servers of each company, and not on your PC. All three give you a copy of your data:

| | |
|---|---|
| Claude | In the browser or the desktop app: **Settings → Privacy → Export data**. The link in the mail works for 24 hours |
| ChatGPT | **Settings → Data controls → Export**. It can take days, and the link works for 24 hours |
| Gemini | takeout.google.com: deselect all, choose **My Activity**, in it only **Gemini Apps**, and **JSON** as the format |

Then, in SpaceLink: **Settings → Record AI work → Bring in an export…**, and choose the `.zip`. Bring in
a newer one whenever you like: only what is new is added.

## By command

`spacelink-desktop record` looks through the files once, and says what it wrote down.
`spacelink-desktop record --bring export.zip` brings in an export.

---

## Panduan singkat (Bahasa Indonesia)

SpaceLink bisa mencatat sendiri apa yang Anda minta ke aplikasi AI di PC ini dan apa jawabannya.
AI tidak perlu disuruh menyimpan, dan pengaturan aplikasi AI tidak diubah. Tiap aplikasi AI
menyimpan sesinya sebagai berkas di PC, dan SpaceLink hanya membaca berkas itu.

**Menyalakan**, di tiap PC tempat Anda memakai AI:

1. Buka **Settings**, lalu nyalakan **AI memory** kalau belum menyala. Di PC yang memakai catatan dari PC
   lain, isi alamat PC itu dan kuncinya.
2. Di bagian **Record AI work**, nyalakan *Write down what I ask AI apps on this PC, and what they answer*.
3. Di bagian **Starting**, nyalakan *Start when I sign in*.

**Yang tercatat sendiri:** Claude Code, Codex (di aplikasi ChatGPT, terminal, atau editor), Gemini CLI,
Antigravity, dan Claude Cowork yang berjalan di PC ini. SpaceLink harus menyala. Kalau jendelanya ditutup, ia tetap
jalan di dekat jam. Sesi yang terjadi saat SpaceLink mati dicatat begitu dibuka lagi.

**Yang tidak bisa otomatis:** chat biasa di claude.ai, ChatGPT, dan Gemini, baik di browser, HP, maupun
aplikasi desktopnya. Chat itu ada di server mereka. Minta ekspor data, lalu pilih berkas `.zip`-nya lewat
**Bring in an export…**:

- **Claude:** Settings → Privacy → Export data.
- **ChatGPT:** Settings → Data controls → Export.
- **Gemini:** takeout.google.com, pilih hanya *My Activity → Gemini Apps*, dengan format JSON.

Ekspor berikutnya hanya menambah yang baru. Sesi yang berjalan di cloud (Claude Code, Codex, atau Cowork cloud) tidak
punya berkas di PC, jadi tidak tercatat.

**Hasilnya** ada di `Memory/Conversations/Recorded`, satu catatan per sesi per hari: permintaan Anda, jawaban
terakhir AI, dan nama berkas yang diubah. Isi berkas yang dibaca AI dan keluaran perintah tidak ikut. Catatan itu boleh Anda
tambahi. Kalau Anda hapus, sesi itu tidak dicatat lagi.

**Perhatikan:**

- Semua AI yang tersambung bisa membaca catatan ini, dan yang dibaca terkirim ke perusahaannya.
- Kata sandi dan kunci yang dikenali diganti `[secret left out]`. Tidak semuanya bisa dikenali.
- Folder kerja yang tidak boleh dicatat ditulis di *Work folders that are not recorded*, satu per baris.
