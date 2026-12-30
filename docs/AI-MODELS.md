# Connecting an AI model

With a model, [Ask your notes](ASK.md) answers in sentences. Without one it shows you the passages
that fit. **Nothing is connected until you do it**, and nothing leaves your computer before that.

[Bahasa Indonesia](#panduan-singkat-bahasa-indonesia)

Only whoever keeps the notes can connect a model: in the desktop app that is you, on the PC that
has the notes. All of it is under **Settings**, **AI models**.

## Which one

| | On your own PC | Claude, OpenAI or Gemini |
|---|---|---|
| Where your notes go | Nowhere. They stay in your network | Pieces of them go to that company |
| What it costs | Nothing | A little for each question, billed to your key |
| How good | Depends on the PC. Small models quote badly | Very good |
| What you need | A PC with a good graphics card, or patience | A key, and a card at that company |

**A plan is not a key.** What you pay for Claude, ChatGPT or Gemini each month does not pay for
this: a key is billed apart. If you have such a plan and want nothing more, **Ask Claude** and **Ask
ChatGPT** under the passages use it.

## A model on your own PC

With [Ollama](https://ollama.com), which is free:

1. Install Ollama and open it.
2. Download a model in it. `gemma4:e2b`, about 7 GB, is a good one to begin with: quick with 8 GB of
   memory on the graphics card, and slow without. Larger ones answer better, if your PC can hold them.
3. In Ollama's settings, move **Context length** to 16k or more. It is how much a model reads at
   once. **On most PCs it is 4k, which is too little, and Ollama does not say when it leaves something
   out.**
4. In SpaceLink open **Settings**, **AI models**, press **Connect a model…** and choose *On my own
   PC*. The address is `http://127.0.0.1:11434`.
5. Set *How much it reads at once* to the same number as in Ollama, or a smaller one, and press
   **Connect**.
6. Choose the model, and press **Turn on**. Then press **Try it**.

*Try it* also finds out whether the program really reads all it is sent. When it says *This
program reads only the end of what it is sent*, go back to step 3.

The first answer can take a minute, because the model has to be loaded.

LM Studio and llama.cpp work too. In LM Studio start the server; its address is usually
`http://127.0.0.1:1234`.

### The model is on another PC at home

For five PCs with one strong one among them:

1. On the strong PC, let Ollama accept other computers. For that it needs the setting `OLLAMA_HOST`
   with the value `0.0.0.0`; [Ollama's own page](https://docs.ollama.com/faq) says where it goes on
   Windows, macOS and Linux. In LM Studio it is a switch of the server, *Serve on Local Network*.
   Restart the program afterwards.
2. If Windows asks whether the program may use private networks, allow it.
3. In SpaceLink, on the PC that keeps the notes, give the address of the strong PC, such as
   `http://192.168.1.20:11434`. Over Tailscale it is the address that begins with `100.`.

Anybody in the same network can use that model then, so do this at home and not in a café.

SpaceLink takes only addresses inside your own network. It looks where a name leads before every
question, so "stays in your network" stays true. A folder that never leaves
([below](#folders-that-are-never-sent)) does not go to another PC either, unless you allow it for that
PC and that model.

### Some models of Ollama run elsewhere

Models whose name ends in `cloud`, such as `gemma4:cloud`, look as if they were on your PC, and your
notes are sent to Ollama all the same. SpaceLink sees that and says *Ollama Cloud*, and treats them
like any other company. If a model you have chosen becomes one of these later, SpaceLink turns it off
and tells you.

## A key from Anthropic, OpenAI or Google

1. **Settings**, **AI models**, **Connect a model…**, and choose the company. A button there opens the
   page where one gets a key.
2. On that page, make a **new key only for SpaceLink**, and set a **spending limit** there. If the key
   ever falls into wrong hands, you delete that one, and nobody can spend more than the limit. At
   Anthropic, choose one workspace under **Scope**, not *Organization*.
3. Copy the key into SpaceLink, and press **Connect**. It is tried at once, and kept only when it works.
4. Choose the model. Below it you read what will be sent, and what will not. Then press **Turn on**, and
   **Try it**.

Put the key in on the PC that keeps the notes. When you do it from another PC over an address that
begins with `http://`, SpaceLink warns you, because the key could be read on the way.

### What it costs

A question with its passages is about 6,000 *tokens*, which is roughly 4,500 words, and an answer is
short. That is about **5 US cents a question with Claude Opus 5.6**, about half of that with Claude
Sonnet 5.6, and about a tenth of a cent with Claude Haiku 5.5. The companies change their prices, so
look at theirs. A question that is stopped is paid for once it was sent, and it counts here too.

**Limit for a day** ends it before it gets expensive: 300,000 tokens at first, about 46 questions.
After that only the passages are shown, until the next day. Beside it is what was used today. The
limit counts all who ask, not each of them. A model on your own PC is not counted in it.

## What is sent, and where to

For each question, when somebody presses Enter: the question, up to four questions before it in the same
conversation, and up to 12 passages, with the names, folders, headings and dates of those notes. They
are the passages that fit the question, and with one that goes on from another, up to four of them are
those the answer before rested on. Remarks (`%%like this%%`, `<!-- like this -->`) and comments in a
passage go along. Not your name, not who asks, and never a whole folder.

| | How long it is kept there | Used for training |
|---|---|---|
| Your own program | Not at all | No |
| Anthropic (Claude) | Usually up to 30 days. Up to 2 years if its safety checks flag it, and longer where the law asks for it | No, unless you allowed it there |
| OpenAI | Usually up to 30 days, to look for abuse. Longer if that needs it, or the law asks for it | No, unless you allowed it there |
| Google (Gemini), a key with billing | For a limited time, to look for abuse | No |
| **Google (Gemini), a key without billing** | Longer | **Yes, and people at Google may read it** |
| Ollama Cloud | See their terms | See their terms |

This is what the companies said in December 2026. What was sent cannot be taken back.

**For private notes, do not use a free Gemini key.**

## Folders that are never sent

Two kinds of folder never go to a company, also when you ask yourself:

- **Folders you name** under *Folders that are never sent to a service*, such as `Health`.
- **Folders that are hidden from an AI app.** If you once hid `Private` from an AI app, no model gets it
  either. You see the list before you turn a model on, and it holds unless you take the tick away.

Such a folder counts with all in it, and with a note of the same name beside it: `Health` is also
`Health.md`. When something was held back, the answer says how many passages were not sent.

**The list holds names, and it follows.** When such a folder gets another name or place in SpaceLink,
the new one is put on the list before the first file moves. It does not matter who does it: you, somebody
else, or an AI app. The old name stays on the list.

- **You can take a note out of such a folder**: move it into a folder that has other notes, and it may be
  sent from then on. A folder that was empty until then is taken for the new name of the old one, and
  comes on the list. Take it off if you did not mean that.
- When somebody else or an AI app moves a note out, that note goes on the list by its own name.
- **Outside SpaceLink nothing follows**: for a folder you rename in Explorer or Finder, or with a sync
  program, add the new name yourself. The same when a note is copied, or its text is put into another one.

Under the list you are told of a name for which there is no folder or note: nothing is held back for that
one. It may be a typing error, or the old name of a folder.

SpaceLink cannot know what you have hidden in an AI app on *another* PC. Add those folders yourself.

A model on the very PC that keeps the notes gets these folders too, because nothing leaves it.

## Who may ask

At first only you. Under **Who may ask** you can choose *Everybody with an account*. Each of them gets
answers only from notes they may read. **You pay for their questions**, and *Limit for a day* is for
all of you together.

AI apps cannot use your models, and cannot change any of this. They have [their own way to your
notes](DESKTOP.md#ai-memory).

## Where the key is

In the file `models.json`, in the folder `.spacelink` of your user on the PC that keeps the notes. It is
never in your notes, never in a backup SpaceLink makes, and never sent to another PC. No screen shows
it again, not even to you.

**Every program that runs on that PC under your user can read that file.** So it is with most programs
that keep a key. That is why the key should be one for SpaceLink alone, with a spending limit.

**Remove…** deletes the key from your PC. To make it worthless, delete it at the company too.

## If something is wrong

| It says | What to do |
|---|---|
| *… does not accept the key.* | Copy the key once more, whole. If it is old, make a new one |
| *The credit or the spending limit at … is used up.* | Look at the bill there, and at the limit you set. A new account often needs some money put in first |
| *What this key may ask … in a day is used up.* | A key without billing may ask little. Wait until tomorrow, or turn on billing there |
| *This key belongs to a whole organization …* | Make a new key at Anthropic, and under **Scope** choose a workspace |
| *… does not let this key do that.* | The key may be limited to some models, or the service is not offered in your country |
| *… does not have the model …* | Choose another one. In Ollama: is it still downloaded? |
| *… did not accept the request.* | Try another model. If your organisation has agreed with Anthropic that no data is kept, Claude Opus 5.6 refuses everything: take Claude Opus 5.5 or Sonnet 5.6 |
| *… is busy, or was asked too often.* | Wait a minute. New accounts may ask only a few times a minute |
| *… could not be reached.* | Is the PC that keeps the notes connected to the internet? |
| *… does not answer. Is it running, and does it accept other computers?* | Start the program. On another PC: see [above](#the-model-is-on-another-pc-at-home) |
| *… took too long to answer.* | The model is too large for the PC. Take a smaller one |
| *The model's answer could not be read.* | Mostly small models. Take a larger one |
| *The model ran out of room before it answered.* | It thought too long, or reads too little at once. Choose another model, or a higher number for *How much it reads at once*, in its program and in SpaceLink |
| *The model declined to answer this.* | Ask in other words. The passages are there all the same |
| *Only an address on this computer or in your own network can be used here …* | The address leads out of your network. For Claude, OpenAI and Gemini choose the company instead |
| There is no *AI models* in the settings | Your notes are in the browser or in a folder without a server, or the server is older. In the desktop app also when your whole user folder is the notes folder: the keys would lie among your notes, for everybody who may read them. Put the notes in a folder of their own |
| *The file models.json cannot be read* | Somebody changed it by hand. Put it right, or delete it and connect again |

Behind the scenes, `spacelink-server --models` lists what is connected, without the keys, and
`--remove-models` disconnects everything. See [SERVER.md](SERVER.md#ai-models-answers-from-your-notes).

---

## Panduan singkat (Bahasa Indonesia)

Dengan model AI, [Ask your notes](ASK.md) menjawab dengan kalimat. **Tidak ada yang tersambung
sebelum Anda menyambungkannya.** Semua pengaturannya di **Settings**, **AI models**, di PC yang
menyimpan catatan.

### Menyambungkan model AI

**Di PC sendiri, gratis, tidak ada yang keluar dari rumah** (kecuali model yang namanya berakhiran
`cloud`):

1. Pasang [Ollama](https://ollama.com), buka, lalu unduh sebuah model.
2. Di pengaturan Ollama, geser **Context length** ke 16k atau lebih. Kalau dibiarkan 4k, sebagian
   catatan tidak terbaca, dan Ollama tidak memberi tahu.
3. Di SpaceLink: **Connect a model…**, *On my own PC*, alamat `http://127.0.0.1:11434`.
4. Samakan *How much it reads at once* dengan angka di Ollama, lalu tekan **Connect**.
5. Pilih modelnya, tekan **Turn on**, lalu **Try it**.

**Modelnya di PC lain di rumah:** di PC yang kuat itu, atur `OLLAMA_HOST` menjadi `0.0.0.0`
([caranya](https://docs.ollama.com/faq)), nyalakan ulang Ollama, lalu isi alamat PC itu di SpaceLink,
misalnya `http://192.168.1.20:11434`.

**Dengan kunci dari Anthropic, OpenAI, atau Google:** buat kunci baru khusus untuk SpaceLink, dan
pasang batas biaya di sana. Di Anthropic, pilih satu *workspace* di bagian **Scope**, bukan
*Organization*. Salin kuncinya ke SpaceLink, tekan **Connect**, pilih model, lalu
**Turn on**. Langganan Claude, ChatGPT, atau Gemini tidak termasuk; kunci ditagih sendiri.

### Apa yang dikirim, ke mana

Setiap kali ada yang bertanya: pertanyaannya, paling banyak empat pertanyaan sebelumnya dalam
percakapan yang sama, dan paling banyak 12 potongan catatan yang cocok, dengan nama, folder, judul
bagian, dan tanggalnya. Catatan tersembunyi (`%%seperti ini%%`) dan komentar di dalam potongan itu ikut
terkirim. Nama Anda tidak ikut.

Model di PC sendiri tidak mengirim apa pun ke luar. Kecuali model yang namanya berakhiran `cloud`: model
itu berjalan di server Ollama, bukan di PC Anda.

Anthropic dan OpenAI biasanya menyimpan sampai 30 hari, dan lebih lama kalau pemeriksaan keamanan mereka
menandainya atau hukum mewajibkannya (Anthropic: sampai 2 tahun). Mereka tidak memakainya untuk melatih
AI, kecuali Anda mengizinkannya di sana. **Kunci Gemini gratis berbeda: Google memakai isinya, dan orang di sana boleh
membacanya. Jangan dipakai untuk catatan pribadi.**

### Folder yang tidak pernah dikirim

Tulis namanya di *Folders that are never sent to a service*. Folder yang pernah Anda sembunyikan dari
aplikasi AI juga tidak dikirim. Folder yang disembunyikan di PC lain harus Anda tambahkan sendiri.

Daftar ini berisi nama. Kalau foldernya berganti nama atau dipindahkan di SpaceLink, nama barunya ikut
ditambahkan, siapa pun yang melakukannya: Anda, orang lain, atau aplikasi AI. Kalau Anda sendiri
memindahkan sebuah catatan ke folder lain yang sudah berisi catatan, catatan itu boleh dikirim sejak saat
itu. Kalau foldernya diganti namanya di luar SpaceLink, tambahkan nama barunya sendiri. Di bawah daftar
tertulis kalau sebuah nama tidak ada foldernya, misalnya karena salah ketik.

### Biaya

Kira-kira 5 sen dolar per pertanyaan dengan Claude Opus 5.6, dan jauh lebih murah dengan Claude Haiku
5.5. **Limit for a day** membatasi pemakaian per hari untuk semua orang bersama-sama. Kalau orang lain
boleh bertanya, Anda yang membayar.

### Kuncinya disimpan di mana

Di berkas `models.json` di PC yang menyimpan catatan, tidak pernah di dalam catatan. Program lain yang
berjalan dengan nama pengguna Anda di PC itu bisa membacanya, jadi pakailah kunci khusus dengan batas
biaya. **Remove…** menghapusnya dari PC; hapus juga di situs perusahaannya.
