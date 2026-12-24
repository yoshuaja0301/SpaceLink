# Comments

A comment is a remark on one paragraph, one line of a list or one card of a canvas.
You ask something there, and a person or an AI app answers in the same place. When it
is settled you take it away, and your text is as it was.

[Bahasa Indonesia](#panduan-singkat-bahasa-indonesia)

## Write one

1. Click in the paragraph it is about, in *Edit* or *Split*.
2. Choose **Comment on this**: in the command palette (`Ctrl+Shift+P`, `Cmd+Shift+P`
   on a Mac), in the menu of the tab, or behind **⋯** at the end of the tabs, which is
   the way on a phone.
3. Type, and press **Comment** or `Ctrl+Enter` (`Cmd+Enter`).

What you typed is kept if you cancel, for as long as this browser tab is open.

**On a canvas**, open the menu of a card and choose *Comment…*. A yellow card with your
words appears beside it.

## Read and answer

The comments of the note or canvas in front of you are in the right sidebar, under
**Comments**. *Show comments* in the command palette opens it too. Each one shows the
words it is about; click them to go there.

| It says | What that means |
|---|---|
| **Waits for you** | Somebody asked, and you have not answered |
| **Answered** | You asked, and there is an answer |
| Waits for an answer | You spoke last, or it is not known for whom it is |
| Waits for Rina | Rina is asked by name, or was answered |

At the top is how many wait for you. Type in **Answer…** and press **Answer** or
`Ctrl+Enter`. Nothing you type is lost when the note changes meanwhile or you look at
another one.

If the comment is taken away while you are answering it, your words are listed under
*Written and not sent*, where you can copy or delete them.

**Done** deletes a comment. **Undo** stands in its place until you open another note,
and after that the note's history still has it. If somebody answered in the moment you
pressed *Done*, the comment stays, so that you can read the answer first.

**Without a connection** you can go on in a note that is open. Leave the page open: what
you do is sent when the server is back, and is added to what others wrote meanwhile.

*Show all comments* lists every note and canvas with one, first those where one waits for
you.

If you may read a note but not change it, you see its comments and cannot answer.

## With an AI app

An AI app that is connected to your notes finds the comments that wait for it when it
looks at its tasks. Say "look at my comments", for example. It answers beside the
paragraph, and the panel shows the answer as soon as it is there.

- Begin with a name to ask one app: `@Claude is this still the price?` One word of its
  name is enough.
- Without a name, the first app that looks may answer. Then it waits for you, so that
  two apps do not go on answering each other.
- An app may also ask you something. Its comment then says **Waits for you**. It does so
  with `edit_note`, by naming a piece of your text in `old_text` and writing its words in
  `comment`; an answer goes the same way. In a terminal that is `memory edit --comment`.
- An app signs with its own name. If it puts another name on a comment, its own is added:
  `Rina (by Claude Code)`. No app can be called You.
- Where an app may only suggest changes, its answer waits under **Changes** until you
  accept it. See [RULES.md](RULES.md#ask-me-first).

## What to know first

- **A comment is part of the note.** Whoever may read the note can read it, and other
  programs show it as a quotation.
- **The name in it is only text.** Whoever may change the note can write any name
  there. Who really wrote something is in the note's **History**. Your own comments are
  shown as **You**; a stranger who signs as You is shown in quotes, as "You".
- **What is said in it stays in it.** Signs that would change the rest of your note, such
  as `<style>`, half of a `%%` or a line of `---`, get a `\` before them, so that they
  are shown as they were typed. That is so for you and for an AI app.
- **A website leaves them out.** Notes that you publish go without their comments. See
  [PUBLISHING.md](PUBLISHING.md).
- `%%like this%%` is something else: a remark for whoever edits the note, which
  nobody can answer.

## How it is written

```markdown
The hall costs 1,200 for two evenings.

> [!comment] Rina, 2026-12-24 14:05
> Is this still the price?
>
> **Budi, 2026-12-24 14:20:** Yes, until the end of January.
```

You can type one by hand. A comment stands under what it is about, with an empty line
before it. Under a line of a list it is indented as far as the text of that line. An
answer is a paragraph that begins with a name and a time in bold. The time is that of
the writer's device. A comment without a time or a name is read too, and one inside a
code block is not a comment.

On a canvas the same text is in a card of its own, joined by an arrow to the card it is
about.

---

## Panduan singkat (Bahasa Indonesia)

Komentar adalah tanggapan untuk satu paragraf, satu baris daftar, atau satu kartu
canvas. Anda bertanya di situ, lalu orang lain atau aplikasi AI menjawab di tempat yang
sama. Jika sudah selesai, komentarnya dihapus dan tulisan Anda kembali seperti semula.

### Menulis komentar

1. Klik paragraf yang ingin dikomentari, dalam mode *Edit* atau *Split*.
2. Pilih **Comment on this** di daftar perintah (`Ctrl+Shift+P`, di Mac `Cmd+Shift+P`),
   atau di tombol **⋯** di ujung deretan tab. Di HP, pakai tombol **⋯** itu.
3. Tulis, lalu tekan **Comment** atau `Ctrl+Enter`.

**Di canvas:** buka menu sebuah kartu, lalu pilih *Comment…*. Komentar muncul sebagai
kartu kuning di sebelahnya.

### Membaca dan menjawab

Buka panel **Comments** di sebelah kanan, atau pilih *Show comments* di daftar perintah.
**Waits for you** artinya komentar itu menunggu jawaban Anda, dan **Answered** artinya
pertanyaan Anda sudah dijawab. Ketik di **Answer…**, lalu tekan **Answer**.

**Done** menghapus komentar. Salah tekan? Pilih **Undo** di tempat yang sama. *Show all
comments* menampilkan semua catatan dan canvas yang berisi komentar.

Jika komentar dihapus orang lain saat Anda sedang menjawab, tulisan Anda ada di bawah
*Written and not sent*. **Tanpa koneksi**, Anda tetap bisa berkomentar di catatan yang
terbuka. Jangan tutup halamannya: semuanya dikirim saat server tersambung lagi.

### Dengan aplikasi AI

- Tulis nama di depan untuk bertanya kepada satu aplikasi, misalnya `@Claude apakah
  harganya masih sama?` Tanpa nama, aplikasi mana pun yang melihatnya boleh menjawab.
- Aplikasi AI mencari komentar yang menunggunya saat memeriksa tugas. Katakan saja,
  misalnya, "periksa komentar saya".
- Aplikasi AI juga bisa bertanya kepada Anda. Ia memakai `edit_note` dengan `comment`,
  atau `memory edit --comment` di terminal.
- Setiap aplikasi memakai namanya sendiri. Jika ia menulis nama lain, namanya ditambahkan:
  `Rina (by Claude Code)`.
- Jika aplikasi itu hanya boleh mengusulkan perubahan, jawabannya menunggu di
  **Changes** sampai Anda menyetujuinya.

### Yang perlu diketahui

- Komentar adalah bagian dari catatan. Siapa pun yang boleh membaca catatannya bisa
  membaca komentarnya.
- Nama di dalam komentar hanyalah teks, dan siapa pun yang boleh mengubah catatan bisa
  menulis nama apa saja. Penulis yang sebenarnya tercatat di **History**.
- Isi komentar tidak mengubah bagian lain dari catatan. Tanda seperti `<style>` atau `%%`
  yang tidak ditutup diberi `\` di depannya, supaya tampil persis seperti yang diketik.
- Komentar tidak ikut terbit di situs web.
- Jika Anda hanya boleh membaca catatan, komentarnya terlihat, tetapi tidak bisa dijawab.
