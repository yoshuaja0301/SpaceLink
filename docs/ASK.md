# Ask your notes

Ask a question in your own words, and get an answer out of your own notes. Behind every
sentence is a small number, and it leads to the line of the note the sentence rests on. When
your notes do not say, you are told so.

[Bahasa Indonesia](#panduan-singkat-bahasa-indonesia)

It works without an AI model too: then it shows the passages that fit your question best, and
you read the answer yourself. How to connect a model is in [AI-MODELS.md](AI-MODELS.md).

## Ask something

1. Press **Ctrl+J** (**Cmd+J** on a Mac), or **Ask your notes** in the bar on the left.
2. Type a question, as you would ask a person: *Why did we choose Rust back then?*
3. Press **Enter**.

`Shift+Enter` makes a new line. The arrow key up, in an empty field, brings your last question
back. The next question may go on from the one before: *And who decided that?*

Other ways to it:

- **Ask this**, the sign that comes beside the search field while something is typed there, asks
  that.
- **Ask about this folder…**, in the menu of a folder, looks only there. Press the **×** at the
  name of the folder to ask about all notes again.

The line under the field always says where your question goes:

| It says | What happens |
|---|---|
| *Goes to Anthropic: your question and up to 12 passages.* | The question and the passages that fit it are sent to that company, and in a conversation the last questions before it |
| *Stays in your network: Ollama on the big PC.* | They go to a program on this computer, or on another one in your network |
| *Nothing is sent. Only your notes are searched.* | No model is asked |

If questions go to a company by the time you press Enter, and the line did not say so yet, nothing is
sent. You read where it would go, and send it with a button.

## Read the answer

> Rust was chosen on 12 March 2025. `1` The reason was the size of the program. `1` `2`
>
> **The notes do not say:** who decided it.

- **A number** is a source. Press it, and you see the note, its date, and its line with the
  words that count marked. The same number is always the same place.
- **Press the name of the note** to open it at that line, or on a phone **Open the note**. Ask
  stays open as it is.
- **The notes do not say** names what the passages it read do not answer. These are the model's own
  words, and no line stands behind them. Another note may still
  say it: the model reads at most 12 passages, not all your notes. Without *search by meaning* the
  right one is missing more often. Look at the passages below, or ask in other words.
- ***An answer came, but nothing it says could be found in your notes*** means that every sentence
  was left out, as in the next line.
- ***1 sentence was left out*** means that the model said something it could not show a line
  for. **Show it** opens it, greyed, under *Not from your notes*. Do not rely on it.
- ***Some of this is crossed out in the note***, *This is not done yet in the note* and *This stands in a
  remark of the note* tell you what the words of a source do not: that they may not hold any more,
  are only planned, or were meant for whoever edits the note. A line that is crossed out whole is no
  source: a sentence that has no other is left out.
- ***The sources do not hold this number: 840*** warns you of a number that is in the sentence
  and in none of its sources. It may have been worked out, be only in your question, or be wrong.
- **Replaced by 2** and **Says something else than 2** stand at notes that do not agree. The
  newer one is usually right.
- Below you can open the other passages that were read, and see how many were not sent and why.

**Stop**, or `Esc`, ends an answer. What came until then stays.

### How sure can you be?

SpaceLink looks up every quote in your note, letter by letter, before it shows you the
sentence, and one quote carries one sentence, not two. So a source is always really there, in that
line. What no program can check is
whether the sentence draws the right conclusion from it. **Read the line when it matters.** That
is what the number is for.

## When there is no model

You see *What your notes hold about this*: the five passages that fit best, and **Show more**
for up to twelve. **Ask Claude** and **Ask ChatGPT** open that app on your PC with your question
already typed. You send it yourself. None of your notes goes along: the app reads them through
[AI memory](DESKTOP.md#ai-memory), so it has to be connected to SpaceLink, and it uses the plan
you already have. SpaceLink does not check those answers. **Copy the question** is for any other
app, and for a phone.

A question of a word or two, like *And when?*, is looked for together with the one before it, and
a line says so. Press **New** first when you ask about something else.

When *nothing in your notes comes close*, no model is asked, as each question costs. **Ask … all the
same** asks it nevertheless, with the passages that come nearest.

With a model you can have the same: **Passages only**, in the menu **…** at the top.

*Search by meaning* finds much more, because a question rarely has the very words of the note.
[How to turn it on](DESKTOP.md#finding-by-meaning).

## Keep an answer

Your last conversations, up to twenty, stay **on this device**, under *Asked before*. The **×** forgets
one, and *Forget all conversations…* in the menu **…** forgets all. When you sign out of an
account, they are deleted.

**Save as a note…** writes one answer into the folder `Answers`, with links to its sources. It is
an ordinary note: you can change it, and undo it in the history. Four things to know:

- **Everybody who can read that folder can read the answer**, with the quotes in it, AI apps
  too. When a note was read for it that is not for everybody, SpaceLink says so and asks a second
  time, also when no number leads to that note.
- A quote out of a remark (`%%like this%%`) stays a remark there, which a reader or a website does not
  show. **The sentence above it may still say what is in it**: read it before you put that folder on a
  website.
- A saved answer is never a source for the next one. A model would else end up quoting itself.
- What was left out is not saved.

*Keep conversations as notes…*, in the menu **…**, does it by itself from then on. An answer stays on
this device all the same when a note was read for it that is not for everybody.

## What is sent, and what is not

Nothing is sent until you press **Enter**. Then a model gets:

- your question, and up to four questions you asked before it in the same conversation. A question
  that stayed at home is not sent to a company later;
- up to 12 passages, each with the name of its note, its folder, its headings and its date: those
  that fit your question, and when you go on asking up to four that the answer before rested on.

Passages are sent as they stand in the note, **with remarks (`%%like this%%`, `<!-- like this -->`) and
comments** in them, though a reader or a website does not see those. The properties at the top are not
sent.

It does not get your name, the rest of your notes, or the answers it gave before. Folders that
never leave, and how long a company keeps what it got, are in
[AI-MODELS.md](AI-MODELS.md#what-is-sent-and-where-to).

A note may hold words that somebody else wrote, such as a page you clipped, and such words can
try to give a model orders. The model here has nothing it could do with them: it cannot open
other notes, change anything, or visit an address. It can only write sentences, and each needs a
line out of your notes.

## If something is wrong

| It says | What to do |
|---|---|
| *Nothing in your notes comes close to this.* | Use other words, or the words of the note. Turn on search by meaning |
| *A question can have up to 1,000 characters* | Nothing was sent, and your text is still there. Make it shorter |
| *Nothing was sent: questions go to … now* | Somebody chose another model since you saw where it goes. If you agree, press the button |
| *There is no note in "…" any more.* | The folder you asked about was deleted or renamed elsewhere. Press **Ask about all notes** |
| *The notes do not say*, and you know that they do | Look at the passages below it. If the right one is missing, put a word of that note into the question |
| *… is busy, or was asked too often.* | Wait a minute, then **Try again** |
| *The limit for today is reached.* | Whoever keeps the notes can raise it. It begins again at the time it names. The passages are there all the same |
| *… does not answer. Is it running?* | The program on your PC is closed. Start it |
| *The answer was stopped, because something was changed on this server.* | Ask again |
| Many sentences are left out | Small models quote badly. Choose a larger one |

More about models that do not work: [AI-MODELS.md](AI-MODELS.md#if-something-is-wrong).

---

## Panduan singkat (Bahasa Indonesia)

Ajukan pertanyaan dengan kata-kata Anda sendiri, dan jawabannya diambil dari catatan Anda.

### Bertanya ke catatan

1. Tekan **Ctrl+J** (di Mac **Cmd+J**), atau **Ask your notes** di bilah kiri.
2. Ketik pertanyaannya, misalnya *Kenapa dulu kita memilih Rust?*
3. Tekan **Enter**. Tombol `Esc` menghentikan jawaban.

- **Angka kecil di belakang kalimat adalah sumbernya.** Tekan angka itu untuk melihat baris di
  catatan yang menjadi dasarnya. Tekan nama catatannya untuk membukanya di baris itu.
- ***The notes do not say*** artinya potongan catatan yang dibaca tidak menyebutkannya. Mungkin ada di
  catatan lain: coba kata lain, atau nyalakan pencarian menurut arti (*search by meaning*). Tanpa itu,
  hal ini lebih sering terjadi.
- *Some of this is crossed out in the note* artinya sebagian kata itu dicoret di catatan, jadi mungkin
  tidak berlaku lagi. Kalimat yang dasarnya hanya kata-kata yang dicoret tidak ditampilkan. *This is
  not done yet in the note* artinya tugasnya belum selesai.
- ***1 sentence was left out*** artinya ada kalimat yang tidak bisa ditunjukkan sumbernya, jadi
  tidak ditampilkan. **Show it** memperlihatkannya, tetapi jangan dijadikan pegangan.
- SpaceLink memeriksa bahwa setiap kutipan benar-benar ada di catatan. Apakah kesimpulannya
  benar, tidak bisa diperiksa program. **Untuk hal penting, baca barisnya.**

Untuk bertanya tentang satu folder saja, klik kanan folder itu, lalu *Ask about this folder…*

### Tanpa model AI

Tetap bisa dipakai: yang muncul adalah potongan catatan yang paling cocok. **Ask Claude** atau
**Ask ChatGPT** membuka aplikasi itu dengan pertanyaan yang sudah terketik. Cara menyambungkan
model ada di [AI-MODELS.md](AI-MODELS.md#panduan-singkat-bahasa-indonesia).

Pertanyaan yang sangat pendek, seperti *Lalu kapan?*, dicari bersama pertanyaan sebelumnya.
Untuk hal lain, tekan **New** dulu. Kalau tidak ada catatan yang mendekati, model tidak ditanya. **Ask
… all the same** tetap menanyakannya.

### Menyimpan jawaban

Dua puluh percakapan terakhir tersimpan di perangkat ini saja. **Save as a note…** menyimpan satu
jawaban sebagai catatan di folder `Answers`. Ingat: semua orang dan aplikasi AI yang boleh membaca
folder itu bisa membaca jawabannya.

### Apa yang dikirim

Tidak ada yang dikirim sebelum Anda menekan Enter. Setelah itu yang dikirim adalah pertanyaan
Anda, paling banyak empat pertanyaan sebelumnya dalam percakapan yang sama, dan paling banyak 12
potongan catatan yang cocok, **termasuk catatan tersembunyi (`%%seperti ini%%`) dan komentar di
dalamnya**. Baris di bawah kotak pertanyaan selalu menyebutkan ke mana.
