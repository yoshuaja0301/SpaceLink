# Bringing in notes from Obsidian

You have notes in Obsidian and some in SpaceLink already, and want them side by side?
The SpaceLink app for Windows, macOS and Linux copies an Obsidian folder into a new
folder in your notes, and keeps the links between them right.

**You may not need this.** Obsidian keeps its notes as plain Markdown files in a folder,
and so does SpaceLink. To use the Obsidian folder as it is, choose it as your notes
folder: *Settings*, **Notes folder**, **Choose…**. Nothing is copied then, and both apps
can open the same notes. Bring a folder in only to put it beside notes you have.

Only Obsidian folders can be brought in for now.

The first part of this page is for whoever uses it, [also in Bahasa
Indonesia](#panduan-singkat-bahasa-indonesia). [What is done with each
thing](#what-is-done-with-each-thing) has the details.

---

## How to do it

Do this on the PC that keeps the notes. The other PCs, phones and tablets get the new
notes from there.

1. Open the settings: **File → Settings…** (`Ctrl+,`, on a Mac `Cmd+,`).
2. Under **Bring in notes from another app**, click **Choose a folder…** and pick the
   folder you open in Obsidian, the one with all notes in it.
3. SpaceLink looks through it and copies nothing yet. It says how many notes and files
   it found, where they will go, and what cannot come.
4. **Think of AI apps and other people now.** Whoever may read all your notes can read
   the new ones too. To keep them from AI apps on this PC, write the new folder's name
   under *Folders AI apps never see* before you go on. SpaceLink shows the name, such as
   `Imported/Obsidian 2026-12-24`. What people and AIs with a key may see is set beside
   their key.
5. Click **Bring them in**. You can go on writing, and close the settings window. Keep
   SpaceLink itself open until it is done.
6. Click **Open the report**.

**Your Obsidian folder is only read.** Nothing in it is changed, not even a date. The
notes you have in SpaceLink are not changed either: all that comes goes into a new
folder, and a name that is taken is never written over.

**Stop** ends it after the file it is at. What was copied until then stays. If you do
not want it, delete the new folder.

If SpaceLink or the PC goes off on the way, the report says `Not finished.` Delete the
new folder and begin again.

## The report

`Import report.md` is in the new folder. It names

- links that need a look, because they lead to something else now;
- links to files that did not come;
- names that are there twice now, in the new notes and in those you had;
- what did not come, and why;
- files whose links were written anew, and files with another name;
- notes with something in them that only Obsidian or a plugin shows.

Of each kind it names up to 200 and counts the rest. Of the Obsidian folder it says only
the name, not where it is on your PC. When you have read it you can delete it.

---

## What is done with each thing

| | |
|---|---|
| Notes | Copied as they are, to the last sign, unless a link in them has to change |
| Links, `[[Note]]` and `[words](Note.md)` | They lead to the same note as in Obsidian. Where the name alone would find another one now, the whole path is written. One that starts at the folder of its note (`../Work/Plan.md`) stays so. What you read stays the same |
| Pictures, PDFs and other files | Copied as they are |
| Canvases | Copied. The cards show the new files |
| Bases | Copied. Folders and links in the filters are written anew. A base looks through **all** your notes, so it may show more than before: the report says how to keep one to the new notes. Where a new name does not fit into a filter, the filter stays and the report names the base |
| Properties, tags, tasks, comments, callouts | Stay as they are |
| Blocks of plugins, such as `dataview` | Stay as text. SpaceLink does not run them |
| Links that open Obsidian (`obsidian://`) | Stay, and open Obsidian |
| `.obsidian` | Not opened: settings, themes, plugins and bookmarks do not come |
| `.trash` and other names with a dot in front | Not opened |
| Files over 32 MB | Do not come |
| Files that are only in iCloud | Do not come when an older Mac has only a stand-in for them (`.Plan.md.icloud`). The report names them: let them download, then bring the notes in again |
| A file or folder that is only a link to another place | Is not followed |
| Names Windows does not allow, such as `Why?.md` | Get a `-` for the sign: `Why-.md`. Links to them follow |

**Names that are there twice.** You have a note `Ideas`, and one comes. The links that
are there lead where they led: those in your notes to yours, those in the new notes to
the new one. When you write a new `[[Ideas]]`, look where it leads. Now and then the new
note must have a number, `Ideas 2`, so that a link in your notes still finds yours. A
link in your notes that led nowhere may find a new note now. Both are in the report.

**At most** 100,000 files and folders, and 20 GB.

**The history** has each file that came as made by you, on the day it came. The dates
the files had in Obsidian are not kept.

**Not compared with Obsidian itself.** How Obsidian follows a link when a name is there
twice is written down nowhere officially. We go by what its users have found out:
the whole path first, then what is nearest to the note, then the shortest path. Links
to a name that is there only once are not touched by this.

## Without the window

```
spacelink-desktop import "/home/me/My vault"
```

It says what it found and asks once before it copies. In a script nobody can answer, so
there it goes on by itself.

| | |
|---|---|
| `--dry-run` | Only looks, and copies nothing |
| `--into "From Obsidian"` | The new folder. It must not be there yet, or be empty |

It works while SpaceLink is open and while it is closed. Ctrl+C stops it after the file
it is at. The answer to the shell is 0 when it came to its end and 1 when not. Even with 0
the report may name files that did not come.

## If something is wrong

| It says | |
|---|---|
| `This folder holds your SpaceLink notes or is in them. Choose another.` | You chose the notes folder itself, a folder in it, or one around it |
| `There are no notes in this folder.` | No file in it ends in `.md`. Choose the folder with the notes |
| `This is only a part of the Obsidian folder …` | You can go on, but links to notes outside the part lead nowhere then |
| `Notes can be brought in on the PC that keeps them.` | This PC uses another PC's notes. Do it there |
| `SpaceLink cannot save any more. …` | The disk is full, or the notes folder cannot be written |
| `The Obsidian folder is not there any more.` | Its disk was unplugged, or it was moved. Delete the new folder and begin again |
| `The notes folder was changed meanwhile.` | Another notes folder was chosen while the copy ran. The rest did not come |

---

## Panduan singkat (Bahasa Indonesia)

Aplikasi SpaceLink di PC bisa menyalin folder Obsidian ke folder baru di dalam catatan
Anda. Tautan antarcatatan tetap menuju catatan yang sama. Untuk saat ini hanya folder
Obsidian yang bisa.

**Mungkin Anda tidak memerlukannya.** Folder Obsidian bisa langsung dipakai: pilih folder
itu di **Notes folder** → **Choose…**. Salin hanya jika Anda ingin menaruhnya di samping
catatan yang sudah ada.

Lakukan di PC yang menyimpan catatan:

1. Buka **File → Settings…** (`Ctrl+,`, di Mac `Cmd+,`).
2. Di **Bring in notes from another app**, klik **Choose a folder…** lalu pilih folder
   yang biasa Anda buka di Obsidian.
3. SpaceLink memeriksa dulu dan belum menyalin apa pun. Ia menampilkan jumlah catatan,
   folder tujuannya, dan apa yang tidak bisa ikut.
4. **Ingat aplikasi AI dan orang lain.** Siapa pun yang boleh membaca semua catatan juga
   bisa membaca yang baru. Agar aplikasi AI di PC ini tidak melihatnya, tulis nama folder
   baru itu di *Folders AI apps never see* sebelum melanjutkan.
5. Klik **Bring them in**. Biarkan SpaceLink terbuka sampai selesai.
6. Klik **Open the report** untuk membaca laporannya.

Hal yang perlu diketahui:

- Folder Obsidian hanya dibaca, tidak diubah. Catatan Anda yang lama juga tidak diubah
  dan tidak pernah ditimpa.
- **Stop** menghentikan penyalinan. Yang sudah tersalin tetap ada; hapus folder barunya
  jika tidak diinginkan.
- Jika laporan bertuliskan `Not finished.`, hapus folder baru itu lalu ulangi.
- Tidak ikut: file di atas 32 MB, `.obsidian` (pengaturan, tema, plugin), `.trash`, dan
  *link* di sistem file, dan file yang hanya ada di iCloud. Laporan menyebut semuanya.
- Jika folder Obsidian hilang di tengah jalan, misalnya karena disknya dicabut, penyalinan
  berhenti. Hapus folder barunya lalu ulangi.
- Blok plugin seperti `dataview` tetap ada sebagai teks biasa.
- Jika ada dua catatan bernama sama, tautan lama tetap benar, juga yang memakai `../`. Saat menulis tautan baru,
  periksa ke mana tujuannya.

Tanpa jendela: `spacelink-desktop import "/home/saya/Vault"`. Tambahkan `--dry-run` untuk
hanya memeriksa, atau `--into "Dari Obsidian"` untuk memilih nama folder barunya.
