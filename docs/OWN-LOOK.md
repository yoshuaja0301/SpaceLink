# A look and keys of your own

You can change how SpaceLink looks with a CSS file from your vault, and you can
give the commands other keys. Both are for the device you do it on. Nobody else
sees them, and nothing in your notes changes.

This page is [also in Bahasa Indonesia](#panduan-singkat-bahasa-indonesia).

- [Your own look](#your-own-look)
- [When the app cannot be used any more](#when-the-app-cannot-be-used-any-more)
- [What a file may hold](#what-a-file-may-hold)
- [Names you can rely on](#names-you-can-rely-on)
- [Your own keys](#your-own-keys)

---

## Your own look

1. Put a file that ends in `.css` into the folder of your vault, with any text editor, or
   drop it on the file list. This one makes the app green:

   ```css
   /* In the light and in the dark theme */
   :root:root {
     --accent: #0f7a4f;
     --accent-hover: #0b6340;
     --accent-soft: rgba(15, 122, 79, 0.16);
     --radius-md: 4px;
     --radius-lg: 6px;
   }

   /* A quieter bar at the bottom */
   .statusbar {
     opacity: 0.7;
   }
   ```

2. Open **Settings**, *Your own look*, and choose the file. **Look at it** shows what is in it.
3. Press **Use it**. The look is there at once, and SpaceLink asks `Keep this look?` Press **Keep**.
   If you do nothing for 15 seconds, or press **Go back** or Esc, everything is as it was.

The look belongs to this vault on this device. In another vault, or on your phone, you choose
again. It is not printed, and a website you make of a folder does not have it.

**Where you decide about something, the app has its plain look** for that moment: where you sign in or choose
a vault, on the page of changes, when a link brings a text, when you make a website, and at a question
such as `Delete this note?` A file of CSS could otherwise write `Accept` on the button that says `Reject`.
Everywhere else it can hide or rewrite what is on your screen, the bar of a running recording too.
So look at a file from somebody else before you use it.

**Turn it off** in the same place, or run `Turn my own look off` in the command palette.

### When the file changes

What you agreed to is the text of the file as it was then, and SpaceLink keeps that text on
your device. When the file is changed, by you, by somebody else or by an AI, **your look stays as it
was**, and SpaceLink says so: `"look.css" was changed. Your look stays as it was.`

- **Look at it** shows what is different. **Use the new one** asks again whether to keep it.
- **Close**: it is not said again about this change. The settings still show it.

When the file is deleted, or you may not see it any more, the look stays too. It also works
without a connection.

## When the app cannot be used any more

One line of CSS can hide the whole app. There is always a way back:

- **Within 15 seconds:** wait. The question `Keep this look?` cannot be hidden by any file.
- **In a browser:** put `#/safe` at the end of the address of SpaceLink, and press Enter:
  `https://notes.example.com/#/safe`
- **In the desktop app:** open the link `spacelink://safe`, for example from the address bar of your browser.
  Its settings window never has your look.

The window then opens with the plain look, and asks what to do: **Turn it off for good**, or
**Use it again**, which asks once more whether to keep it. Other windows that are open are not
changed until you turn it off for good.

An app on the home screen of an iPhone or iPad has no address bar, and it keeps its settings apart from
Safari. If you hid the app there, remove it from the home screen and add it again. Notes you
keep on a server are not touched by that. If you keep your notes **in this browser** only, make a backup before you try
a look there.

## What a file may hold

A file can ask a website for something, for a picture say, and tell it with that what is on your screen.
SpaceLink uses no such file. **One thing that is not allowed, and the whole file is refused**,
with the line it stands in:

| It says | What to do |
| --- | --- |
| `Line 12: "url(" can ask a website for something. SpaceLink does not use CSS that does.` | Take the line out. `image(`, `image-set(`, `src(` and `attr(` are the same |
| `Line 3: "@font-face" is not used here.` | Only `@media`, `@supports`, `@container`, `@layer` and `@keyframes` are used. For a font, name one that is on your device |
| `Line 8: "\" is not used here.` | Write the sign itself: `content: "→"` and not `content: "\2192"` |
| `This is not CSS that can be read.` | A bracket or a quotation mark is missing, most likely |
| `This file is longer than 200,000 characters.` | Make it shorter |
| `This browser is too old for your own look.` | Update the browser |

Colours, gradients, `calc()`, `var()`, turning, moving, filters and movements are all fine.
Themes made for other apps mostly do not work: they use other names.

## Names you can rely on

**Everything that is not on this page may change in any version**, so a rule for another
name can stop working after an update. What is here stays.

### Colours and sizes

Set them in `:root:root`. Written twice it is stronger than the dark theme, which would win otherwise.

| | |
| --- | --- |
| Surfaces | `--bg-primary` (the note), `--bg-secondary` (sidebars and the bar at the bottom), `--bg-tertiary` (tabs), `--bg-hover`, `--bg-active`, `--bg-modal`, `--bg-overlay` |
| Text | `--text-normal`, `--text-muted`, `--text-faint`, `--text-on-accent`, `--text-error`, `--text-success` |
| Accent and lines | `--accent`, `--accent-hover`, `--accent-text`, `--accent-soft`, `--border`, `--border-strong`, `--divider` |
| In a note | `--link`, `--link-unresolved`, `--tag-bg`, `--tag-text`, `--callout-info`, `--callout-warning`, `--code-bg`, `--code-text`, `--highlight`, `--selection` |
| In code | `--code-comment`, `--code-keyword`, `--code-string`, `--code-number`, `--code-function`, `--code-type`, `--code-property`, `--code-tag`, `--code-operator`, `--code-meta` |
| Shadows and corners | `--shadow-sm`, `--shadow-md`, `--shadow-lg`, `--radius-sm`, `--radius-md`, `--radius-lg` |
| Letters | `--font-ui`, `--font-editor`, `--font-mono`, `--font-size-ui`, `--line-height-normal` |
| Room | `--space-1` to `--space-8`, `--header-height`, `--ribbon-width`, `--tab-height`, `--statusbar-height` |

For the dark theme only, write the rule twice: once for a device that is dark, and once for
*Dark* in the settings.

```css
@media (prefers-color-scheme: dark) {
  :root:root:not([data-theme='light']) { --bg-primary: #101014; }
}
:root:root[data-theme='dark'] { --bg-primary: #101014; }
```

The size of the text in a note, and the width of its lines, are in the settings under *Editor*.

### Parts of the window

| | |
| --- | --- |
| `.ribbon` | The strip of buttons at the far left |
| `.sidebar-header`, `.sidebar-body` | The top and the content of a sidebar |
| `.right-sidebar-body` | The content of the right one only |
| `.workspace` | Everything between the sidebars |
| `.tab-bar` | The row of tabs |
| `.markdown-preview` | A note as it is read. In it, use the names of HTML: `.markdown-preview h1`, `.markdown-preview blockquote` |
| `.statusbar` | The bar at the bottom |

## Your own keys

**Settings**, *Keyboard shortcuts*, shows every command with its keys. The field above the list finds a
command by its name or by its keys.

1. Press **Change** beside a command. SpaceLink waits for the keys.
2. Press them, `Ctrl+Shift+J` say. **Esc** leaves everything as it is, and **Backspace** takes the keys away.

**Reset** gives a command back the keys it came with. On a Mac, Ctrl is `⌘` and Alt is `⌥` everywhere here.

| It says | What it means |
| --- | --- |
| `"Ctrl+E" is used by "Toggle edit / preview".` | **Use it here instead** gives them to this command. The other one has none then |
| `SpaceLink always uses "Ctrl+P" itself.` | `Ctrl+P`, `Ctrl+O`, `Ctrl+Shift+P` and Esc stay as they are, so that you always reach every command |
| `Use Ctrl, Alt or a function key with it.` | A letter alone would run the command while you write |
| `Every field for text uses "Ctrl+C" itself.` | Copy, cut, paste, undo and select all stay as they are |
| `Your browser keeps "Ctrl+T" for itself.` | A page never hears of these keys. In the desktop app you can use them |
| `Your computer keeps "Alt+F4" for itself.` | Your system uses them |
| `Your browser keeps "Ctrl+1" for itself.`, and you pressed `Ctrl+&` | On a French or Czech keyboard the browser goes by the key of the digit |
| `AltGr types a character with this key.` | On many keyboards AltGr is needed for `@` or `ć`, so it runs nothing |

- **Ctrl+N and Ctrl+W** come with SpaceLink, but most browsers keep them for themselves. They work in the
  desktop app. In a browser, give *New note* and *Close tab* other keys.
- On a Mac, `⌥` with a letter also types a character. If you give it to a command, you cannot type that
  character in SpaceLink any more.
- Keys you choose win over those of the text editor. `Ctrl+F` for a command means that it does not
  open the search inside a note any more.
- The keys are kept on this device, for all vaults, and stay when you sign out.

---

## Panduan singkat (Bahasa Indonesia)

Tampilan dan tombol pintasan SpaceLink bisa Anda ubah sendiri. Keduanya hanya berlaku di perangkat ini, dan
catatan Anda tidak berubah.

### Tampilan buatan sendiri

1. Simpan sebuah berkas `.css` di folder catatan Anda. Contohnya ada di [Your own look](#your-own-look).
2. Buka **Settings**, bagian *Your own look*, lalu pilih berkasnya. **Look at it** menampilkan isinya.
3. Tekan **Use it**. Tampilan baru langsung terlihat, dan muncul pertanyaan `Keep this look?`
   Tekan **Keep** untuk memakainya. Kalau Anda diam selama 15 detik, tampilan lama kembali sendiri.

- **Kalau berkasnya berubah**, oleh Anda, orang lain, atau AI, tampilan Anda tetap seperti semula. SpaceLink memberi
  tahu, dan tampilan baru baru dipakai setelah Anda melihatnya dan menekan **Use the new one**, lalu **Keep**.
- **Saat Anda harus memutuskan sesuatu**, SpaceLink sebentar memakai tampilan bawaannya: saat masuk atau memilih
  vault, di halaman perubahan, saat tautan membawa teks, saat membuat situs, dan pada pertanyaan seperti
  menghapus catatan. Dengan begitu, sebuah berkas CSS tidak bisa menukar tulisan `Accept` dan `Reject`.
- **Kalau aplikasi tidak terlihat lagi**, tambahkan `#/safe` di akhir alamat SpaceLink di peramban, lalu
  tekan Enter. Di aplikasi desktop, buka tautan `spacelink://safe`. Setelah itu tekan **Turn it off for good**.
- **Berkas yang bisa menghubungi situs lain ditolak**, misalnya yang berisi `url(`. SpaceLink menyebutkan
  barisnya. Hapus baris itu, lalu coba lagi.
- Nama warna dan bagian jendela yang tidak akan berubah ada di [Names you can rely on](#names-you-can-rely-on).

### Tombol pintasan sendiri

1. Buka **Settings**, bagian *Keyboard shortcuts*, lalu cari perintahnya.
2. Tekan **Change**, lalu tekan tombol yang Anda inginkan, misalnya `Ctrl+Shift+J`.
   **Esc** membatalkan, **Backspace** menghapus pintasannya.

- Kalau tombol itu sudah dipakai perintah lain, SpaceLink menyebutkan namanya. **Use it here instead**
  memindahkannya ke perintah ini.
- **Reset** mengembalikan pintasan bawaan.
- `Ctrl+P`, `Ctrl+O`, dan `Ctrl+Shift+P` tidak bisa diubah, supaya semua perintah selalu bisa ditemukan.
- Beberapa tombol dipegang peramban, misalnya `Ctrl+T` dan `Ctrl+N`. Di aplikasi desktop tombol itu bisa dipakai.
