# Recording sound

SpaceLink records what your microphone hears and puts it into the note you are
in: a conversation, a lecture, a thought on the way. The recording is an ordinary
sound file in your vault. It is not written out as text, and it goes nowhere but
into your vault.

[Bahasa Indonesia](#panduan-singkat-bahasa-indonesia)

## Recording

1. Open the note the recording belongs to, and click where it should go.
2. Open the command palette (`Ctrl+Shift+P`, `Cmd+Shift+P` on a Mac) and choose
   **Record sound**. The first time, your browser asks whether SpaceLink may use
   the microphone.
3. A bar at the bottom of the window shows that it records, and for how long. Go
   on writing, in this note or in another one.
4. **Stop and keep** puts the file into your folder for attachments, called
   `Recording 2026-12-24 14.03.12` by the time it began, and a line
   `![[Recording …]]` into the note.

**Pause** leaves out what you do not need. **Throw away…** asks before it does.

If you record often: *Settings → Recording → Show a button for recording* puts a
microphone at the left edge of the window.

## Nothing is lost

What was recorded is written to this device every five seconds, and removed there
only when your vault has the file.

| What happened | What becomes of the recording |
|---|---|
| The page was reloaded, the browser crashed or the battery ran out | It says `A recording of 12 minutes was not finished.` Choose **Keep it** or **Throw away…**. At most the last five seconds are missing |
| The server is out of reach, or refused the file | It stays on this device. It is saved when the connection is back; **Try again** and **Download** are there as well |
| There is no more room on this device | The recording stops, and what there is is kept |
| You opened another vault | It goes on. The file waits for the vault it began in, and goes there when you open that again |
| You signed out, or somebody else signed in or connected with a key of their own | It stops, and waits until you are back. Nobody else who uses this browser is shown that it is there |
| The note was renamed | It goes into the note under its new name |
| The note was deleted, or you may not change it | You get the file, and a link to copy |

What still waits is also listed in *Settings → Recording*. Clearing the data of
the browser for this address deletes it, as it deletes a vault that is kept in the
browser.

Some phones stop the microphone when the screen is locked or another app is in
front. The bar then says `The microphone gives no sound now.` Leave SpaceLink open
while you record there.

Where a browser keeps nothing, as some do in a private window, the bar says so.
Then stop the recording before you close the window.

## How long

- One recording takes up to 4 hours. It is said five minutes before.
- Speech takes about half a MB a minute.
- A sync server takes files up to 32 MB, a little over an hour. A longer recording
  goes on in a second file by itself, without a gap you would notice, and both
  stand in the note, the second below the first. That is said five minutes before too.

## When it does not record

| It says | What to do |
|---|---|
| `SpaceLink may not use the microphone. Allow it in your browser and try again.` | Press the sign beside the address, and allow the microphone |
| `No microphone was found.` | Connect one, or choose one in the settings of your system |
| `Your browser gives the microphone only to https addresses.` | Browsers do not allow it at an address that begins with `http://`, except on the PC itself. [SERVER.md](SERVER.md#reaching-it-from-anywhere) says how to get an `https` address |
| `Recording does not work in this app on Linux. Use your browser.` | Open the same vault in a browser |
| `You are not allowed to make files in "attachments".` | Ask whoever gave you the key: [RULES.md](RULES.md) |

The kind of file depends on the browser: `.m4a` where it can make one, else `.ogg`
or `.webm`. Safari on an older iPhone or Mac may not play an `.ogg` or `.webm`
that was recorded somewhere else.

Tell the people around you that you record. In many countries you have to.

---

## Panduan singkat (Bahasa Indonesia)

SpaceLink merekam suara dari mikrofon dan menaruhnya di catatan yang sedang dibuka.
Hasilnya berkas suara biasa di vault Anda. Suaranya tidak diubah menjadi teks, dan
tidak dikirim ke mana pun selain ke vault Anda.

1. Buka catatannya, lalu klik di tempat rekaman itu seharusnya berada.
2. Buka palet perintah (`Ctrl+Shift+P`, di Mac `Cmd+Shift+P`) dan pilih **Record
   sound**. Pertama kali, browser bertanya apakah SpaceLink boleh memakai mikrofon.
3. Baris di bagian bawah jendela menunjukkan bahwa rekaman berjalan, dan sudah
   berapa lama. Anda bisa terus menulis, juga di catatan lain.
4. **Stop and keep** menyimpan berkasnya di folder lampiran dan menaruh baris
   `![[Recording …]]` di catatan. **Pause** menghentikan sementara. **Throw
   away…** membuang rekaman, setelah bertanya dulu.

Kalau sering merekam: *Settings → Recording → Show a button for recording*
menampilkan tombol mikrofon di tepi kiri jendela.

**Rekaman tidak hilang.** Setiap lima detik suaranya ditulis ke perangkat ini, dan
baru dihapus dari sini setelah berkasnya ada di vault.

- Halaman dimuat ulang atau browser macet: muncul `A recording of 12 minutes was
  not finished.` Pilih **Keep it** untuk menyimpannya. Paling banyak lima detik
  terakhir yang hilang.
- Server tidak bisa dihubungi: rekaman tetap di perangkat ini dan disimpan begitu
  sambungan kembali. **Try again** mencoba lagi, **Download** memberi Anda berkasnya.
- Membuka vault lain: rekaman terus berjalan, dan masuk ke vault asalnya saat vault
  itu dibuka lagi.
- Keluar dari akun, atau orang lain masuk di browser ini: rekaman berhenti dan menunggu
  sampai Anda masuk lagi. Orang lain itu tidak melihatnya.

**Batasnya.** Satu rekaman paling lama 4 jam. Server menerima berkas sampai 32 MB,
sedikit lebih dari satu jam; rekaman yang lebih panjang otomatis dilanjutkan di
berkas kedua. Keduanya diberitahukan lima menit sebelumnya.

**Kalau tidak bisa merekam.** `Your browser gives the microphone only to https
addresses.` berarti alamat server Anda diawali `http://`. Browser hanya mengizinkan
mikrofon di alamat `https`, atau di PC itu sendiri; lihat
[SERVER.md](SERVER.md#reaching-it-from-anywhere). `SpaceLink may not use the
microphone.` berarti izinnya ditolak: izinkan lewat tanda di samping alamat.

Beri tahu orang di sekitar Anda bahwa Anda merekam. Di banyak negara itu wajib.
