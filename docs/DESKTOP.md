# The SpaceLink desktop app

One app to install on each PC — Windows, macOS or Linux. It has the sync server
built in, so there is no Node, no terminal and no second program to keep
running: open it, choose a folder, and your notes are there.

When you want the same notes on several PCs, one PC keeps them and shares them,
and every other PC connects to it. That is the whole design, and it is the same
one [SERVER.md](SERVER.md) describes for the command-line server; the app just
puts a window, a tray icon and a settings page around it.

```
   PC 2 ─┐
   PC 3 ─┼──▶  PC 1 (keeps the notes, shares them)  ──▶  Documents/SpaceLink
   PC 4 ─┤        port 4899                                (ordinary .md files)
   PC 5 ─┘
```

The notes stay ordinary Markdown files in a folder on PC 1. Nothing is sent to
a cloud service, and nothing leaves your network unless you add Tailscale, below.

---

## Installing it

The installers are built by the *Desktop installers* workflow in GitHub
Actions (`.github/workflows/desktop.yml`), or by you from source
([Building it yourself](#building-it-yourself)). Start the workflow from the
repository's Actions tab with **Run workflow** and download the installers from
the finished run's artifacts; a pushed `v*` tag builds the same installers into
a draft release.

They are not signed with a paid certificate yet, so each system asks you once
whether you trust the download. That is expected; here is what to click.

### Windows

There are two installers. Either one works; pick one and use it on every PC.

| File | What it does | Use it when |
| --- | --- | --- |
| `SpaceLink_…_x64-setup.exe` (NSIS) | Installs for your Windows user | You are setting up your own PCs |
| `SpaceLink_…_x64_en-US.msi` (MSI) | A Windows Installer package | You deploy software with Intune, Group Policy or another management tool |

Windows 10 and 11 normally have WebView2, the part of Windows that draws the
app, already. On a PC that does not, the installer fetches it, so that PC needs
an internet connection while SpaceLink is installed. This keeps each installer
to a few megabytes instead of about 290 MB.

**SmartScreen.** Windows says *Windows protected your PC*. Click **More info**,
check that the app is SpaceLink, and click **Run anyway**. You are asked once
per download.

On Windows 11 with **Smart App Control** turned on, an unsigned app is blocked
outright and there is no *Run anyway*. The only way past it is to turn Smart
App Control off (Windows Security → App & browser control). If that is not a
trade you want, wait for a signed build.

### macOS

Open the `.dmg` and drag SpaceLink into Applications. It needs macOS 11 or
later. A universal build (`--target universal-apple-darwin`, see
[Building it yourself](#building-it-yourself)) runs on both Apple silicon and
Intel Macs; any other build is for one chip only, named in the file name
(`aarch64` for Apple silicon, `x64` for Intel).

The app is ad-hoc signed, not signed by an Apple developer account, so the first
open is refused. Either:

- **right-click** (or Control-click) SpaceLink in Applications, choose **Open**,
  then **Open** again in the dialog; or
- try to open it once, then go to **System Settings → Privacy & Security**,
  scroll down to the message about SpaceLink, and click **Open Anyway**.

macOS remembers the answer. Ad-hoc signing is what stops macOS calling a
download from the internet "damaged"; it does not stop it asking.

**Local Network.** On macOS 15 and later, the first time SpaceLink reaches
another PC on your network, macOS asks whether SpaceLink may *find and connect
to devices on your local network*. Click **Allow**. If you said no, turn it on
in **System Settings → Privacy & Security → Local Network**. Talking to its own
built-in server never triggers this; connecting to the PC that shares does.

### Linux

| File | Install with |
| --- | --- |
| `SpaceLink_…_amd64.deb` (Debian, Ubuntu, Mint) | `sudo apt install ./SpaceLink_*_amd64.deb` |
| `SpaceLink-…x86_64.rpm` (Fedora, openSUSE) | `sudo dnf install ./SpaceLink-*.x86_64.rpm` |
| `SpaceLink_…_amd64.AppImage` (any distribution) | `chmod +x SpaceLink_*.AppImage`, then run it |

The `.deb` and `.rpm` pull in WebKitGTK and the other libraries they need. The
AppImage carries most of them.

**The tray needs AppIndicator support.** KDE, Xfce, Cinnamon and Ubuntu's own
GNOME show it. Stock GNOME (Fedora Workstation, Debian's GNOME) shows **no tray
icon at all** until you install the *AppIndicator and KStatusNotifierItem
Support* extension. The app works without it, but read
[No tray icon on GNOME](#no-tray-icon-on-gnome) before you turn sharing on.

---

## The first run

The first window is the welcome window.

1. **Notes folder.** It suggests `Documents/SpaceLink` in your home folder and
   makes it if it is not there. **Choose…** picks another one — a folder of
   Markdown notes you already have is fine: every `.md` file in it is read, and
   nothing is converted, moved or rewritten.
2. **This PC.** Choose what this PC does (next section).
3. Click **Start SpaceLink**.

Everything here can be changed later in settings: **File → Settings…**
(`Ctrl+,`) on Windows and Linux, **SpaceLink → Settings…** (`Cmd+,`) on macOS,
or **Settings…** in the tray menu.

### Notes you have in Obsidian

An Obsidian folder can be your notes folder as it is: pick it with **Choose…**.
If you have notes in SpaceLink already and want both side by side, the settings
have **Bring in notes from another app** under *Notes folder*: it copies the
Obsidian folder into a new one in your notes, with its links kept right, and
changes nothing you have. [IMPORT.md](IMPORT.md) says how, and what cannot come.

## The two roles

**This PC keeps the notes.** The notes live in the folder on this PC, and the
SpaceLink window opens them straight away. This is the right choice for a
single PC, and for the one PC in a group that shares. Only this role can turn on
**Share with other PCs**.

**This PC uses another PC's notes.** Another PC keeps the notes and shares
them; this one connects to it over the network. The settings window shows the
three steps under *Connecting to the PC that keeps the notes*. SpaceLink still
asks for a folder on this PC, but the notes you read and write in this role are
the sharing PC's.

---

## Connecting five or more PCs

The same steps work for two PCs or twenty. Do them in this order.

### On the PC that keeps the notes

1. Install SpaceLink and start it.
2. Choose the notes folder and **This PC keeps the notes**.
3. Open settings and turn on **Share with other PCs**. The port is 4899 unless
   you change it.
4. On Windows, a firewall dialog appears now —
   [allow Private networks only](#firewall-prompts).
5. Settings now shows **Addresses other PCs can use** — one `http://<ip>:4899`
   for each network this PC is on — and the **Access token**, each with a
   **Copy** button.

Pick the address for the network the other PCs are on: at home that is usually
the one starting `192.168.` or `10.`. An address marked *Tailscale, works away
from home* is for [outside the home](#outside-the-home-tailscale).

### On each of the other PCs

1. Install SpaceLink and start it.
2. Choose **This PC uses another PC's notes**, and click **Start SpaceLink**.
3. In the SpaceLink window, click the vault name in the bottom-left corner of
   the status bar. The vault picker opens (on a fresh PC it may already be
   open).
4. Choose **Connect to a server**.
5. Under **Server address**, paste the address from the sharing PC — for
   example `http://192.168.1.20:4899`.
6. Choose **Access token**, paste the token, and click **Connect**.

SpaceLink remembers the connection, so this is needed once per PC. From then on
each PC opens straight into the shared notes, and a change made on one appears
on the others within moments.

A PC set to **This PC uses another PC's notes** does not share its own folder:
choosing that role turns **Share with other PCs** off. To share from it again,
switch back to **This PC keeps the notes** and turn sharing on.

Carry the address and the token from PC to PC however suits you — a password
manager, or typed in from the sharing PC's screen. Treat the token like a
password: anyone who has it, and can reach the sharing PC, can read and change
every note.

**That is right for your own PCs. Give another person, or an AI on another PC, a key
of their own**: *People and AIs on other PCs* in the same settings. It is used in
the place of the token, you say folder by folder what it opens, and you can take
it away without disturbing anybody else.
[RULES.md](RULES.md#people-and-ais-on-other-pcs) shows how, also [in Bahasa
Indonesia](RULES.md#panduan-singkat-bahasa-indonesia).

The desktop app shares with the access token and with keys. Email-and-password accounts
belong to the command-line server; if you want those, run that instead
([SERVER.md](SERVER.md#accounts-one-login-every-device)) and connect the desktop
apps to it with the same **Connect to a server** steps.

### Firewall prompts

Turning on sharing makes SpaceLink listen for other PCs, and each system asks
about that once.

- **Windows.** *Windows Defender Firewall has blocked some features of this
  app.* Tick **Private networks** only, leave **Public networks** unticked, and
  click **Allow access**. Private means your home or office network; Public
  means cafés, hotels and airports, where nobody else should reach your notes.
  Check that Windows calls your home network Private: **Settings → Network &
  internet → Wi-Fi** (or **Ethernet**) → your network → **Network profile type
  → Private network**. If you clicked Cancel, fix it in **Windows Security →
  Firewall & network protection → Allow an app through firewall → Change
  settings**, and tick **Private** for SpaceLink.
- **macOS.** *Do you want the application "SpaceLink" to accept incoming network
  connections?* Click **Allow**. Because the app is ad-hoc signed, macOS may ask
  again after an update.
- **Linux.** Most desktops let the connection through. If you run `ufw` or
  `firewalld`, open the share port to your home network only, for example
  `sudo ufw allow from 192.168.1.0/24 to any port 4899 proto tcp`.

Only the sharing PC is asked. The PCs that connect to it make outgoing
connections, which no firewall asks about (macOS's
[Local Network](#macos) question is a different thing).

### Outside the home: Tailscale

The addresses above work on the same network. To reach the notes from anywhere
else — a laptop at work, a PC at a relative's — use
[Tailscale](https://tailscale.com), a private network between your own devices.

1. Install Tailscale on **every** PC, the sharing one included, and sign in to
   the same account on each.
2. On the sharing PC, open SpaceLink settings. With Tailscale running, the list
   of addresses gains one starting `http://100.`, marked *Tailscale, works away
   from home*.
3. On the other PCs, connect to that address (**Connect to a server**, as
   above). It works at home and away, so it can be the only address they use.

The address says `http://`, but traffic between devices on your tailnet is
encrypted by Tailscale end to end, and only devices signed in to your tailnet
can reach it — so the token is a second lock rather than the only one.

**Or give it an HTTPS name.** As [SERVER.md](SERVER.md#tailscale-recommended)
does for the command-line server, `tailscale serve` puts a
`https://<machine>.<tailnet>.ts.net` address in front of the share port, on your
tailnet only. On the sharing PC, with sharing on:

```bash
tailscale serve --bg 4899            # the share port from SpaceLink settings
tailscale serve status               # prints the https://….ts.net address
```

Connect the other PCs to that address. It needs MagicDNS and HTTPS certificates
turned on for your tailnet in the Tailscale admin console. It keeps working only
while sharing is on, because it forwards to the share port.

### Never forward the port to the internet

**Do not forward port 4899, or any port, from your router to SpaceLink, and do
not put it on the internet any other way.** The settings window says the same.

- **It is plain HTTP.** Every request carries the token and the notes in the
  clear. Anyone on the path — the Wi-Fi of the café you connect from, any network
  in between — can read both, and with the token they can change or delete every
  note.
- **The token is the only lock.** On a forwarded port, there is nothing in
  front of it: no network that only your devices are on.
- **Open ports are found within minutes.** Machines scan the whole internet all
  day. A forwarded port puts SpaceLink in front of all of them, so any bug
  anywhere in it becomes everybody's to find.

Tailscale gives you the same reach — every PC, from anywhere — with none of
that, and it is no harder to set up.

---

## What happens when…

### A note was changed, and you want the old text back

Every change is kept for 90 days, with who made it: you, another PC, an AI app,
or a program that is not SpaceLink. Open the note and click **History** in the
right sidebar, then **Undo** beside the change. What was written since stays: the
change is taken out of the note as it is now. If a later change touched the same
lines, SpaceLink asks which of the two texts to keep.

*Open changes* in the command palette (`Ctrl+Shift+P`, `Cmd+Shift+P` on a Mac)
lists the changes to all notes, and *Show deleted notes* only what was deleted.
A deleted note comes back with **Undo**. *Undo everything an AI did…* takes back
all of it in one go, after showing you what that will change.

The history is kept by the PC that keeps the notes, in the folder
`.spacelink/history` inside the notes folder, and every connected PC sees the
same one. It takes 1000 MB at most. Both numbers can be changed there in the
settings, under *Old versions*. [SERVER.md](SERVER.md#history-what-was-changed-by-whom-and-how-to-undo-it)
has the details, and how to erase the old versions of one note.

### Two PCs edit the same note

Nothing is merged and nothing is thrown away. Every save carries the version the
PC was editing; if the note changed on another PC in the meantime, the sharing
PC refuses the save, and the PC that was refused writes its version beside the
note instead:

```
Ideas/Plan.md
Ideas/Plan (conflict 2026-08-30 14-05-11 3f9a).md
```

The date and time are that PC's clock when the copy was made, and the four
characters after them belong to the window that made it, so two PCs refused in
the same second never pick the same name. SpaceLink says when this happens. If
you kept typing while the save was being refused, that text goes into the copy
too, and the tab moves to the copy, so you carry on in your own version. Open
both, decide, and delete the copy. [SERVER.md](SERVER.md#when-two-devices-edit-the-same-note)
has the details.

Different notes edited on different PCs never conflict, and neither does the
same note edited at different times.

### A PC is offline

A PC that loses the network — asleep, on a train, Wi-Fi down — catches up by
itself when it is back: everything that changed meanwhile arrives without a
reload. That includes a connection that dies without anything saying so (a
laptop lid closed, Wi-Fi moving to another access point, a router forgetting
the connection): the sharing PC sends a heartbeat every 25 seconds, and a PC
that has heard nothing for about a minute reconnects and catches up. When the
window is shown again or the network returns, it checks at once.

A save it tries while it cannot reach the sharing PC fails with a message, and
the note stays marked **Unsaved changes** in the status bar with your text
still in the editor. Once it is back on the network, press `Ctrl+S`
(`Cmd+S`) to save it. Do not close or reload SpaceLink while a note says
*Unsaved changes*.

If another PC changed the same note while this one was offline, that save
becomes a conflict copy, as above.

### The sharing PC is off

The notes are on the sharing PC, so while it is off, asleep or not sharing, the
other PCs cannot open or save them. A PC that starts SpaceLink then says *Could
not reach your sync server. Your pairing is kept — reload once it is back.* When
the sharing PC is back, click the vault name in the status bar and choose
**Reconnect to …**, or quit SpaceLink and start it again. Nothing has to be set
up again.

So keep the sharing PC awake while the others need it:

- **Windows:** Settings → System → Power & battery → set the sleep time, when
  plugged in, to **Never**.
- **macOS:** System Settings → Energy (on a laptop: Battery → Options) → turn on
  **Prevent automatic sleeping when the display is off** (on power adapter).
- **Linux (GNOME):** Settings → Power → turn off **Automatic Suspend** (when
  plugged in).

The screen may still turn off; only sleep stops the sharing.

Two settings help a PC that is always the one sharing:

- **Start when I sign in** (settings → *Starting*). With sharing on, SpaceLink
  then starts in the tray with no window, and the other PCs can connect as soon
  as you have signed in.
- **Closing the window.** While sharing is on and there is a tray, closing the
  SpaceLink window keeps the app running in the tray, so the other PCs stay
  connected. Quit from the tray menu (or **File → Quit**, `Ctrl+Q`; on macOS
  **SpaceLink → Quit SpaceLink**, `Cmd+Q`). Without sharing, or without a tray,
  closing the window quits. If a file is still open in a window of its own, the
  app goes on until you close that one too.

Quitting stops sharing first; the other PCs then see the sharing PC as off.

**What you typed last is saved.** Before a window closes, SpaceLink saves what is
still unsaved in it, and in every other window when it quits. When that does not
work within three seconds, it says so and asks: *Try again*, *Quit anyway* or
*Keep it open*. Two ways to end it cannot wait for that: *Quit* in the menu of the icon in
the Dock of macOS, and shutting down or signing out on macOS and Windows. The app
saves about a second after your last key, so only what you typed in that second is
at risk there.

---

## Files on this PC

**Show in file manager.** Click a file or a folder in the list with the right mouse
button and choose *Show in file manager*. Explorer, Finder or the file manager of
your Linux desktop opens with it selected. The file itself is not opened, so nothing
in it can run. The command *Show this file in the file manager* does it for the note
in front of you. It is there on the PC that keeps the notes. A PC that uses another
PC's notes has no such files, so it has no such item; nor has a browser.

**Open in new window.** The menu of a tab puts its file in a window of its own, for
example on a second screen. Both windows show the same notes. The new one is only for
SpaceLink's own page: a link to a website opens in your browser, as it does from the
first window.

---

## Links that open SpaceLink

A link that starts with `spacelink://` opens SpaceLink on this PC, from a web
page, a mail, a calendar or another program. If SpaceLink is closed it starts;
if it is in the tray its window comes back.

| Link | What it does |
| --- | --- |
| `spacelink://open?path=Work%2FPlan.md` | Opens the note `Work/Plan.md` |
| `spacelink://new?name=Call%20with%20Mia&text=…` | A new note with that name and text |
| `spacelink://add?path=Work%2FPlan.md&text=…` | Puts the text at the end of a note |
| `spacelink://add?daily=1&text=…` | Puts it at the end of today's note |
| `spacelink://daily` | Opens today's note |
| `spacelink://search?q=tag%3Awork` | Fills in the search field |
| `spacelink://safe` | Shows the app without your own look, if that made it unusable |

Spaces and signs such as `/`, `&` and `#` have to be written as `%20`, `%2F`,
`%26` and `%23`. **Copy link to this note** does that for you.

**A link cannot do anything behind your back.** One that brings text shows you
the text first, and nothing is saved until you say so. A link can name no server
and no token, so nobody can send you one that connects you to their notes. One
that SpaceLink does not understand only brings its window to the front.

What has to be there first:

- **Windows:** nothing. Both installers register the links.
- **macOS:** SpaceLink has to be in **Applications**. Opened from the disk image
  or from Downloads, it may not be found.
- **Linux:** install the `.deb` or the `.rpm`. An **AppImage registers nothing**,
  so links do nothing with it, unless a tool for AppImages adds the app to your
  menu and registers its links as well.
- **A notes folder.** On a PC where SpaceLink was never set up, the welcome window
  comes first. The link waits until you are done, and is forgotten if you close
  the app before that.

Your browser may ask whether the page may open SpaceLink. Keep the text in a link
short: how much of it is passed on depends on the system and the browser.

## Recording sound

SpaceLink asks for the microphone only when you choose **Record
sound**. [RECORDING.md](RECORDING.md) says how it works.

- **Windows:** if it does not record, look in **Settings → Privacy & security →
  Microphone** whether *Let desktop apps access your microphone* is on.
- **macOS:** the first time, macOS asks whether SpaceLink may use the microphone.
  If you said no, turn it on in **System Settings → Privacy & Security →
  Microphone**, then start SpaceLink again. Since the app is ad-hoc signed, macOS
  may ask again after an update.
- **Linux:** it depends on what your system's WebKitGTK can do. Where it cannot
  record, **Record sound** says so. Open SpaceLink in your browser instead
  ([SERVER.md](SERVER.md)).

## Printing

*Print current note, or save it as a PDF* in the command palette opens the print
window of your system. SpaceLink first waits until all in the note is there, for 5
seconds at most, and says so when something is still missing then. Afterwards the
note is shown again the way it was.

On **macOS** this is the only thing the notes window may ask of the app itself. If
the print window cannot be opened, SpaceLink says so, and nothing was printed. Then
open SpaceLink in your browser ([SERVER.md](SERVER.md)) and print there.

---

## How many PCs

There is no fixed limit. Each connected PC holds one open connection for live
changes, which costs the sharing PC very little; tens of PCs are fine.

What does take time is *opening* the vault: every PC that opens SpaceLink
downloads every note once, and the sharing PC does that work for each of them.
Measured on one machine with a 2,000-note vault, all PCs opening at the same
moment:

| PCs opening at once | Time until every PC is open (warm) | (cold) |
| --- | --- | --- |
| 5 | about 1.9 s | about 2.8 s |
| 50 | about 18 s | about 28 s |
| 100 | about 36 s | about 55 s |

*Warm* and *cold* are with the sharing PC's caches already full and still
empty. The time grows in step with the number of PCs because opening is limited by
the sharing PC's processor, not by the network. Once open, a PC only exchanges
the notes that change.

These numbers were measured on the Node server (`npm run server`). The desktop
app runs the Rust port of that server, which passes the same test suite and is
expected to be no slower, but it has not been measured the same way.

In practice: five PCs opening together wait about two seconds, and a hundred
all starting SpaceLink in the same minute wait up to about a minute. Spread over
a morning, nobody waits.

---

## Backups

The notes are plain Markdown files in the notes folder on the sharing PC.
**Back up that folder** — with File History on Windows, Time Machine on a Mac,
Déjà Dup or `rsync` on Linux, `git`, or any sync service you already use.
Conflict copies and pasted images are files in the same folder, so they are
backed up with it, and so is the [history](#a-note-was-changed-and-you-want-the-old-text-back).
The history is no backup by itself: it is on the same disk as the notes. The
other PCs hold no notes of their own and need no backup.

The app's own settings live in `settings.json` in its config folder:

| System | Folder |
| --- | --- |
| Windows | `%APPDATA%\md.spacelink.desktop\` |
| macOS | `~/Library/Application Support/md.spacelink.desktop/` |
| Linux | `~/.config/md.spacelink.desktop/` |

It holds the notes folder's path, the role, the ports, whether sharing and
start-at-sign-in are on, and the access token. Losing it loses no notes: the app
starts with the welcome window and a new token, and the other PCs need that new
token once. Beside it are `keys.json`, with the keys you gave to others and the
rules for AI apps (not the keys themselves: lose it, and each has to be made
anew), and `device`, the eight characters this PC goes by in the history.

---

## AI memory

AI apps on your PC can use your notes as their memory: Claude, ChatGPT (Codex),
Gemini, OpenClaw, Cursor, and any other app that can start a local
[MCP](https://modelcontextprotocol.io) server or run a command. They look things
up in your notes, and write down what the next conversation should know. All of
them share one memory, so one can go on where another stopped. What is remembered is
ordinary Markdown in a `Memory` folder in your vault, so you can read it, correct
it or delete it, and it syncs to your other PCs like every other note.

SpaceLink does not make the AI's context window larger. It keeps the memory
outside it, and hands over only the passages that fit the question.

### Turning it on

1. Open SpaceLink settings and turn on **AI memory**. It is off until you do.
2. Choose what AI apps may do:
   - *See and change only the memory folder*;
   - *Read all notes, change only the memory folder* (what you start with);
   - *Read and change all notes*.
3. List any folders they must never see, one on each line, as your notes name
   them (`Private`, `Work/Salaries`). A hidden folder does not show up in
   searches, lists or links. On the PC that keeps the notes, the settings
   window tells you when a line hides nothing, for example because it is
   misspelled. A PC that uses another PC's notes cannot check this.
4. Connect each AI app. Choose it under *Connect an AI app* in the settings
   window, which shows the text to copy and where it goes:

   | App | How |
   |---|---|
   | Claude Code | `claude mcp add …`, once in a terminal |
   | Claude Desktop | Settings → Developer → *Edit Config*, add the JSON, quit Claude completely and open it again |
   | ChatGPT desktop app, Codex in a terminal or editor | `codex mcp add …`, or in the app Settings → MCP servers → Add server → STDIO. Used in Codex chats |
   | Gemini in Antigravity | `agy mcp add …` |
   | Gemini CLI | `gemini mcp add …`, then trust the folder you work in |
   | OpenClaw | `openclaw mcp add …` |
   | Cursor | the JSON in `.cursor/mcp.json` in your home folder |
   | GitHub Copilot CLI | `copilot mcp add …` |
   | Cline, Windsurf, LM Studio and others | the JSON in their MCP settings |
   | OpenBot, scripts, anything without MCP | [commands](#without-mcp) |

Then ask it: "What was done last?", "What do you remember about me?" or "Remember
that I prefer short answers".

On a PC that uses another PC's notes, also enter that PC's address and access
token in the same section. The connection you made in the SpaceLink window is
separate. Better than the token is a key made there for this AI: then the PC that
keeps the notes holds it to its rules, and not only the AI's own good behaviour.

Changes to these settings count at the next thing the AI app asks for. SpaceLink
itself may be closed: the AI app then opens the notes folder on its own, for as
long as the AI app runs.

### One app more, another less

The switches above are for all AI apps together. Below *Connect an AI app* is **What
each AI app may do**, where you can hold one back further: *Change notes, I can
undo*, *Ask me first*, *Only read* or *No access*, and with **Folders…** another choice for a
single folder. The first row, *Any other AI app*, is for all without a choice of
their own. The stricter of the two counts. An app you do not choose anything for goes on as it did.

Did an AI app already run when you updated SpaceLink from 0.4.0? Quit it and open it
again. Until then it changes your notes without asking while SpaceLink is closed,
whatever you choose here, and *No access* hides nothing from it.
[RULES.md](RULES.md#ai-apps-on-this-pc) has more.

### Having an AI ask first

With *Ask me first*, what an AI app wants to change in your notes waits until you have
looked at it. The AI is told so, and goes on working. In the SpaceLink window the status bar says
how many changes wait; click it, look at one, and **Accept** it, in part if you like, or
**Reject…** it and say why. The memory folder is left out: there the app goes on writing
by itself, or it could not take [tasks](#sharing-work-between-ai-apps).

The switches above still count: an app can only suggest what they let it change. To have
suggestions for all your notes, choose *Ask me first* for this app and for *Any other AI
app*, so that no app changes them without asking, and then *Read and change all notes*
above. [RULES.md](RULES.md#ask-me-first) has the whole of it.

### Going on where another AI stopped

At the end of a piece of work, ask the AI to save it: "Save what we did to
SpaceLink". It writes what was done, what was decided and what is still open to
`Memory/Conversations/`, under the time and its own name. In any other AI app,
"Go on with the shop project" then finds it: `memory_overview` begins with who
you are and the latest work, and `recall` understands "yesterday", "today" and
"last session".

You need not ask each time: **Record AI work** in the settings writes down by itself
what you ask Claude Code, Codex, Gemini and Antigravity, and what they answer.
[AI-RECORDING.md](AI-RECORDING.md) says how. Without it, a conversation that was never
saved is not there: an AI app sees the notes, not the chats of another app.

### Sharing work between AI apps

What is still to be done can wait in a list that you and all your AI apps share:
the **Tasks** board in SpaceLink. You, or an AI app, write a task down; ask any
connected app to "do the next task in SpaceLink", and it takes one, reports in it,
and puts it to you when there is something to decide. An app that takes a task
holds it, for four hours unless it asks for more, and no other app gets it
meanwhile. [TASKS.md](TASKS.md) has the board, and how a task is written.

**No task goes to two AI apps, as long as all of them use the same SpaceLink**:
those on this PC, with SpaceLink open or closed, and those on the PCs that connect
to it. It cannot be promised for a notes folder that OneDrive, Syncthing, Dropbox
or another program copies between PCs, each with a SpaceLink of its own that keeps
the notes. There is nobody there to say who was first, so two AI apps can both take
the same task. Let one PC keep the notes and [connect the
others](#connecting-five-or-more-pcs).

### Finding by meaning

An AI app finds what it remembered by the words in it. *Search by meaning* lets it find
the same thing said in other words too, and in the other language: "mobil mogok" finds
the note that says "the car will not start". It serves you as well: the search in SpaceLink shows
such notes under **Close in meaning**, and the panel beside a note shows **Related notes**.

It is off until you turn it on, in the SpaceLink window under **Settings → Search by
meaning** (not in the settings of the tray icon). The PC that keeps the notes then
fetches a language model, once: 76 MB from huggingface.co, under the MIT licence by what
its page there says. No note and no question is ever sent, and after that it works without
internet. *Turn off* deletes the model again.

It works for your AI apps with SpaceLink closed too, and for the PCs that connect to
this one, which need no model of their own. Those with a key or an account can use it,
and not turn it on or off. A fact is found best when it stands under a heading that
names it. [SERVER.md](SERVER.md#search-by-meaning-finding-a-note-that-uses-other-words) has the
limits, how well it does, and what to do without internet.

Something is always a little close, also when no note answers the question. So an AI app is
shown at most five passages from notes that have none of its words, and the names of up to 15 more,
which it can open. What `Review.md` and the notes of the weeks say comes last, since they repeat
other notes.

### Having your notes checked

Say to an AI app: **"Check my notes for contradictions."** It is given lines from your
notes, or only from the memory folder, that seem to be about the same thing, says of each two whether both can be
true now, and files what it found. You see that in SpaceLink under **Review**, with the
name of the app and its reason, beside what SpaceLink finds by itself: dates that have
passed, links that lead nowhere, notes that are there twice. Nothing in your notes is
changed by it. [TASKS.md](TASKS.md#the-review) has the rest.

### What it can do

| Tool | What it does |
|---|---|
| `memory_overview` | Who you are, the latest work by any AI app, and the topics, for the start of a conversation |
| `recall` | Searches the notes and returns the best passages within a size limit, and the notes linked to them. It can keep to notes with a property (`[status:open]`), a tag or a folder, and run a search you bookmarked. With `cite` it gives what a question is answered with: numbered passages, each with its lines, and what replaced or contradicts them |
| `table` | Notes as rows by their properties: those of a [base](BASES.md#for-ai-apps), of a filter such as `status == "open"`, or both |
| `remember` | Adds one dated line to a topic, such as *About me* |
| `save_conversation` | Saves a summary in `Memory/Conversations/` |
| `read_note`, `list_notes`, `links` | Read a note, list notes, follow `[[links]]` both ways |
| `edit_note`, `write_note` | Change a piece of a note, or put a [comment](COMMENTS.md) on it or an answer to one; create a note, or replace one. A base too. With either it can [say why](SERVER.md#why-it-was-changed) |
| `edit_canvas` | Puts cards, arrows and comments on a [canvas](CANVAS.md), changes them, or takes them away. `read_note` reads one |
| `tasks` | Lists the [tasks](TASKS.md) that are open, taken, waiting for you or done, the open checkboxes in the notes, and the [comments](COMMENTS.md) that wait for an answer |
| `create_task` | Leaves a task for another AI app, for you or for anyone |
| `claim_task` | Takes a task before starting on it, or the next one that is free |
| `update_task` | Reports on a task: progress, the result, a question to you, or hands it back |
| `review` | Gives pairs of lines from the memory, or from all notes, that may [contradict each other](TASKS.md#contradictions-ask-an-ai-app), when you ask for it |
| `file_review` | Files what it concluded about them, for you to see under **Review** |

It has no tool for deleting a note. It replaces a note only when it has read all
of the version that is there: when you, or another PC, changed the note
meanwhile, it has to read it again first. Changing a piece of a note, or adding
to it, leaves the rest as it is. Whose a task is, and whether it is done, it can
change with the tools for tasks only, and what was concluded about your notes with
`file_review` only.

On a canvas it says which card a new one goes beside or in which group, and SpaceLink
finds a free place: nothing of yours is moved to make room. It can change or remove a
card only as it has read it: did you change that card meanwhile, it has to read the canvas
again. All changes it sends together are one entry in the history, and are undone together.

You can ask for all this in your own words: "Which invoices are open, by date?", "Put the
three risks on the canvas Plan, beside the budget", "Answer the comments that wait for you".

Apps that offer the prompts of an MCP server in a menu have four of them there:
*Start with what SpaceLink remembers*, *Save this conversation in SpaceLink*,
*Do the next task* and *Check my notes for contradictions*.

### Seeing and undoing what an AI did

Whatever an AI app writes through SpaceLink is in the history under its own
name, such as *Claude Code* or *Cursor*:

- **History** in the right sidebar shows it for the note that is open, with
  **Undo** beside each change. What you typed since stays.
- *Open changes* in the command palette shows what each AI did, one group for
  each session, with **Undo all of this…**.

SpaceLink keeps the text from before **first**. If it cannot, because the disk is
full or may not be written to, the AI's change is refused and the AI is told
why. Your own saves always go through.

The apps you connected before this version go on working, and most say themselves
who they are. If one is listed as *An AI app*, or under a name you do not know,
copy its text from settings again: it now ends in `--app` and the name.

**This is a label, not a lock.** AI apps on this PC run as you. The name is what
SpaceLink's command says of the app that started it, and an app that opens the
notes folder itself, without SpaceLink, goes round it. Such a change is listed
as *Outside SpaceLink*, and can be undone too. The switches and hidden folders
above, and what each app may do, are kept in the same way: they hold for an AI
that uses SpaceLink. An AI on another PC with its own key cannot get around them.
[SERVER.md](SERVER.md#what-is-a-wall-and-what-is-only-a-label) has the whole
table.

### Without MCP

An AI app that can run commands on your PC reaches the same memory with
`spacelink-desktop memory`. The settings window writes the instructions for it,
with the right path (*An app without MCP*):

```
spacelink-desktop memory overview --as "OpenBot"
spacelink-desktop memory recall "shop login" --as "OpenBot"
spacelink-desktop memory recall "Why did we choose the hall?" --cite --as "OpenBot"
spacelink-desktop memory table "Work/Invoices.base#Open" --as "OpenBot"
spacelink-desktop memory table --filter "status == 'open'" --columns "status, due" --sort "due desc" --as "OpenBot"
spacelink-desktop memory read "Work/Plan.canvas" --as "OpenBot"
spacelink-desktop memory edit "Work/Plan.md" --old "12 euro" --new "14 euro" --why "The price rose" --as "OpenBot"
spacelink-desktop memory write "Work/Prices.md" "The whole note." --why "Asked for" --as "OpenBot"
echo '[{"do": "add", "text": "Call the hall"}]' | spacelink-desktop memory canvas "Work/Plan.canvas" - --as "OpenBot"
spacelink-desktop memory remember "Pays by card" --topic "About me" --as "OpenBot"
spacelink-desktop memory save "Shop" "Login works. Open: payment." --as "OpenBot"
spacelink-desktop memory tasks --show mine --as "OpenBot"
spacelink-desktop memory tasks --show comments --as "OpenBot"
spacelink-desktop memory task-add "Test the payment" "With a real card." --owner "Codex" --due 2026-12-30 --as "OpenBot"
spacelink-desktop memory task-claim "Test the payment" --as "OpenBot"
spacelink-desktop memory task-update "Test the payment" "Works." --status done --claim c3fa21b9e --as "OpenBot"
spacelink-desktop memory review --folder "/" --limit 5 --as "OpenBot"
echo '[{"id": "p-3f9a1c2b7d4e5061", "verdict": "fine"}]' | spacelink-desktop memory file-review - --as "OpenBot"
spacelink-desktop memory help
```

`--as` is the name the app goes by in what it saves and in the history. Each
command is a program of its own and remembers nothing of the one before it, so
`task-update` needs the claim that `task-claim` gave, and `canvas` needs `--version`, which
`read` gave, to change or remove a card that is there. `canvas` and `file-review` take their list from
standard input, as above: PowerShell on Windows takes the quotation marks out of a list
that is written behind the command.

`write` makes a new note. To replace one that is there it needs `--version`, which `read`
gave. `--why` is the reason, for you: it stands beside the change in the history, and beside
the suggestion when the app may only suggest. A light in [Neurons](NEURONS.md) shows
where the change was made.

The switches, the hidden folders and what each app may do count here too. Answers go to
standard output; errors go to standard error, with exit code 1. In PowerShell on
Windows, add `| Out-String`, or nothing is shown.

### What to know first

- **What an AI app reads goes to the company that runs its AI.** Hide the folders
  that should not, or choose *only the memory folder*.
- AI in a browser tab or on a phone (claude.ai, chatgpt.com, gemini.google.com)
  cannot start a program on your PC, so this does not reach it. Such a site can
  only call a server that is open to the internet, which SpaceLink does not offer
  for your notes.
- Every connected AI app can read what the others wrote, passwords included if
  you let one write them down. The apps are told not to.
- **What it files about your notes quotes them**, in `Memory/Review.md`, where every connected AI app
  and everybody who may see the memory folder reads it:
  [what to know](TASKS.md#what-to-know-about-the-review).
- An AI app decides by itself when to remember and when to look something up. If
  it does not, ask it to; adding "use SpaceLink as your memory" to its own
  instructions helps.
- Moving the app to another folder breaks the connection, and so does a new
  AppImage, whose file has another name. Copy the text from settings again. Claude
  Code, Copilot and OpenClaw first want the old one removed: settings shows the
  command for each.
- On a Mac, the AI app may have to be allowed to read your notes folder: *System
  Settings → Privacy & Security → Files and Folders*. While SpaceLink is open it
  need not be.

---

## Building it yourself

You need:

- **Node.js** 20 or newer, and **Rust** 1.94 or newer (through
  [rustup](https://rustup.rs)).
- **Windows:** the Microsoft C++ Build Tools with *Desktop development with
  C++*, and WebView2 (already on Windows 10 and 11). The MSI needs the VBSCRIPT
  optional feature, which most Windows installations have; if the build fails
  with `failed to run light.exe`, turn it on under Settings → Apps → Optional
  features → More Windows features.
- **macOS:** Xcode, or just its command line tools (`xcode-select --install`).
- **Debian / Ubuntu:**
  ```bash
  sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
    libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf
  ```
- **Fedora:**
  ```bash
  sudo dnf install webkit2gtk4.1-devel openssl-devel curl wget file \
    libappindicator-gtk3-devel librsvg2-devel libxdo-devel patchelf
  sudo dnf group install "c-development"
  ```
  (`patchelf` is for the AppImage; Tauri also downloads its AppImage tools the
  first time it builds one.)

Then, from the repository:

```bash
npm ci
npm run desktop:build
```

That builds the web app (`npm run build`), then the app, then every installer
for the system you are on, into `target/release/bundle/`:

| On | You get |
| --- | --- |
| Windows | `nsis/…-setup.exe`, `msi/….msi` |
| macOS | `macos/SpaceLink.app`, `dmg/….dmg` |
| Linux | `deb/….deb`, `rpm/….rpm`, `appimage/….AppImage` |

The source maps, which only help to find a fault in the web app, are left out of the
installers. The build says how large the web app in them is:

```
The web app in the installer: 331 files, 5.9 MB. Left out: 254 source maps, 17.8 MB.
```

One kind only: `npx tauri build --bundles deb`. A universal Mac build:
`rustup target add aarch64-apple-darwin x86_64-apple-darwin`, then
`npx tauri build --target universal-apple-darwin`; it lands in
`target/universal-apple-darwin/release/bundle/`.

`npm run desktop:dev` runs a debug build without making installers, and
`cargo test -p spacelink-desktop` runs the app's tests.
[src-tauri/README.md](../src-tauri/README.md) explains how the app is put
together and why its settings are what they are.

---

## If something is wrong

### "Port 4899 is already in use by another program on this PC"

Settings says this when sharing cannot start because something else listens on
the share port — often a SpaceLink server started from the command line, or a
second copy of the app under another user. Close that program, or type another
port in **Port** next to *Share with other PCs* (any number from 1024 to 49151
that nothing else uses), and give the other PCs the new address.

SpaceLink also has a port of its own inside the PC (4898 at first). If that one
is taken when it starts, it quietly picks another and keeps it. A PC that uses
another PC's notes then asks you to **Connect to a server** once more, because
what the window remembers belongs to the old port. Paste the address and token
again.

### "That token was not accepted"

The token pasted on this PC is not the sharing PC's. Copy it again with the
**Copy** button in the sharing PC's settings — a space or a line break picked
up with the paste does not matter. If somebody clicked **Make a new token**, the
old token stopped working on every PC, and each needs the new one.

A line that begins with `slk_` is a key. It stops working when it is removed on the
sharing PC, and cannot be shown again: ask for a new one.

### "You are not allowed to change …"

You connected with a key, and whoever keeps the notes lets you read this one and not
change it. What you had typed when that changed is still in the window: **Copy** it,
or use **Save as another note…** in a folder you may change.

### An AI app says it may not change anything

Look at three places on the PC that keeps the notes: *What AI apps may do* under
**AI memory**, the row of that app under *What each AI app may do*, and, for an AI
on another PC, its key under *People and AIs on other PCs*. The strictest counts.
It needs *Change notes, I can undo* for the memory folder to remember anything or
to take a task.

### An AI app says that its change waits for you

It has to [ask first](#having-an-ai-ask-first). Click *… waiting* in the status bar of
SpaceLink, or choose *Review waiting changes* in the command palette. To let the app change
notes by itself from now on, choose *Change notes, I can undo* for it. What waits already
still waits for you.

### A PC cannot reach the sharing PC

- Is SpaceLink running on the sharing PC, with sharing on? Settings says *On.
  Other PCs can connect to this one on port 4899.*
- Are both PCs on the same network? Use an address from the sharing PC's list
  that matches the other PC's network, or the Tailscale one.
- Did the firewall dialog get a Cancel? See [Firewall prompts](#firewall-prompts).
  On Windows, a network marked Public blocks it even when Private is allowed.
- Is the sharing PC asleep? See [The sharing PC is off](#the-sharing-pc-is-off).
- On a Mac that connects: is SpaceLink allowed under **Privacy & Security →
  Local Network**?

### No tray icon on GNOME

Stock GNOME shows no tray icons. Install the *AppIndicator and KStatusNotifierItem
Support* extension (on Fedora: `sudo dnf install gnome-shell-extension-appindicator`,
then turn it on in the Extensions app, and sign out and back in). On some
distributions the library behind it also has to be installed:
`libayatana-appindicator3-1` on Debian and Ubuntu.

Until then, mind one thing: **with sharing on, closing the window hides
SpaceLink rather than quitting it**, even when GNOME shows no tray to bring it
back from. It is still running and the other PCs are still connected. Start
SpaceLink again (from the app grid, or run the AppImage again): a second launch
brings the running window back. To quit, use **File → Quit** (`Ctrl+Q`) in that
window.

### A `spacelink://` link does nothing

- Is SpaceLink installed, and not run as an AppImage or from the disk image?
  See [Links that open SpaceLink](#links-that-open-spacelink).
- Was it installed before it knew these links? Install the new version over it.
- On Linux, `xdg-mime query default x-scheme-handler/spacelink` names the app that
  gets the links. If it names nothing, sign out and in again.

### Settings say the settings file could not be read

The file was damaged or written by something else. SpaceLink renamed it to
`settings.json.broken-1` (or `-2`, …) beside the new one, started fresh, and
says so in the welcome window. Choose the notes folder again. The token is new,
so the other PCs need it once.

### "Make a new token"

Use it when a PC with SpaceLink on it is lost, sold or given away, or the token
was sent somewhere it should not have gone. In the sharing PC's settings, click
**Make a new token**, then click again on *Sign out every other PC and make a
new token* within six seconds. (The button is there only while sharing is on.)
The sharing PC restarts its server with the new token on the same port, its own
window reloads with the new token, and every other PC is signed out at once. Give the new token to each PC you still use (**Connect to a
server**, paste the new token).

Keys are not touched by this. If a PC that used a key was lost, remove that key
instead, and nobody else has to do anything.

---

## Panduan singkat (Bahasa Indonesia)

SpaceLink adalah aplikasi catatan Markdown untuk Windows, macOS dan Linux.
Server sinkronisasinya sudah ada di dalam aplikasi, jadi tidak perlu Node atau
terminal. Satu PC menyimpan catatan dan membagikannya; PC lain menyambung ke PC
itu. Catatan tetap berupa file `.md` biasa di satu folder.

### Memasang

- **Windows:** jalankan `…-setup.exe` (untuk PC sendiri) atau `….msi` (untuk
  pemasangan lewat alat manajemen). Jika muncul *Windows protected your PC*,
  klik **More info** lalu **Run anyway**.
- **macOS:** buka `.dmg`, seret SpaceLink ke Applications. Pertama kali,
  klik kanan SpaceLink → **Open**, atau buka **System Settings → Privacy &
  Security** → **Open Anyway**. Jika macOS bertanya soal *Local Network*, pilih
  **Allow**.
- **Linux:** `sudo apt install ./SpaceLink_*_amd64.deb`,
  `sudo dnf install ./SpaceLink-*.x86_64.rpm`, atau jalankan `.AppImage`
  setelah `chmod +x`. Di GNOME, ikon tray baru muncul setelah ekstensi
  *AppIndicator* dipasang.

Saat pertama dibuka, pilih folder catatan (usulannya `Documents/SpaceLink`) dan
peran PC ini, lalu klik **Start SpaceLink**. Pengaturan bisa dibuka lagi lewat
**File → Settings…** (`Ctrl+,`, di Mac `Cmd+,`) atau menu tray.

Folder Obsidian bisa langsung dipilih sebagai folder catatan. Jika Anda sudah
punya catatan di SpaceLink dan ingin menaruh keduanya berdampingan, pakai **Bring
in notes from another app** di pengaturan. Caranya ada di
[IMPORT.md](IMPORT.md#panduan-singkat-bahasa-indonesia).

### Satu PC berbagi

1. Pilih **This PC keeps the notes**.
2. Di pengaturan, nyalakan **Share with other PCs** (port 4899).
3. Di Windows akan muncul dialog firewall: centang **Private networks** saja,
   lalu **Allow access**.
4. Pengaturan menampilkan alamat (`http://192.168.x.x:4899`) dan **Access
   token**, masing-masing dengan tombol **Copy**.

Jaga PC ini tetap menyala dan tidak tidur (*sleep*) selama PC lain memakainya.
Selama berbagi, menutup jendela tidak menghentikan SpaceLink; ia tetap jalan di
tray. Keluar lewat menu tray → **Quit**.

### PC lain menyambung

1. Pilih **This PC uses another PC's notes**, lalu **Start SpaceLink**.
2. Di jendela SpaceLink, klik nama vault di pojok kiri bawah, lalu pilih
   **Connect to a server**.
3. Tempel alamat dari PC yang berbagi di **Server address**, pilih **Access
   token**, tempel token-nya, lalu klik **Connect**.

Cukup sekali per PC; SpaceLink mengingat sambungannya. Cara ini sama untuk dua
PC atau dua puluh PC. *Access token* membuka semua catatan, jadi pakai itu untuk
PC Anda sendiri. Untuk orang lain, buatkan kunci dengan aturannya sendiri:
[panduannya di sini](RULES.md#panduan-singkat-bahasa-indonesia). Jika dua PC mengubah catatan yang sama pada saat yang
sama, tidak ada yang hilang: versi kedua disimpan sebagai salinan bernama
`<catatan> (conflict YYYY-MM-DD HH-MM-SS xxxx).md`.

### Dari luar rumah: Tailscale

Pasang [Tailscale](https://tailscale.com) di **semua** PC dan masuk dengan akun
yang sama. Di pengaturan PC yang berbagi akan muncul alamat `http://100.…`
bertanda *Tailscale, works away from home*. Pakai alamat itu di PC lain; ia
berfungsi di rumah maupun di luar. Untuk alamat HTTPS, jalankan
`tailscale serve --bg 4899` di PC yang berbagi, lalu `tailscale serve status`
untuk melihat alamat `https://….ts.net`.

### Mengembalikan catatan yang berubah

Setiap perubahan disimpan selama 90 hari, lengkap dengan siapa yang mengubahnya:
Anda, PC lain, aplikasi AI, atau program di luar SpaceLink. Buka catatannya, klik
**History** di panel kanan, lalu **Undo** di samping perubahan itu. Yang ditulis
sesudahnya tetap ada. Jika baris yang sama sudah diubah lagi, SpaceLink bertanya
teks mana yang dipakai.

Untuk melihat perubahan di semua catatan, termasuk yang dihapus, buka daftar
perintah (`Ctrl+Shift+P`, di Mac `Cmd+Shift+P`) dan pilih *Open changes*. Semua yang dilakukan
satu AI dalam satu sesi bisa dibatalkan sekaligus dengan **Undo all of this…**.

Berapa lama versi lama disimpan, dan berapa besar tempatnya, bisa diubah di
pengaturan PC yang menyimpan catatan, di bagian *Old versions*.

Riwayat disimpan di `.spacelink/history` di dalam folder catatan. Kata sandi yang
terlanjur ditempel lalu dihapus dari catatan masih ada di sana; hapus lewat
*Erase this note's history…* di tab **History**.

### Tautan yang membuka SpaceLink

Tautan yang diawali `spacelink://` membuka SpaceLink di PC ini, misalnya dari
halaman web, email atau kalender. Contoh:

- `spacelink://open?path=Work%2FPlan.md` membuka catatan `Work/Plan.md`.
- `spacelink://new?name=Rapat&text=…` membuat catatan baru.
- `spacelink://add?daily=1&text=…` menambahkan teks di akhir catatan hari ini.
- `spacelink://daily` membuka catatan hari ini.
- `spacelink://safe` membuka aplikasi tanpa tampilan buatan Anda sendiri, kalau
  tampilan itu membuatnya tidak bisa dipakai.

Spasi ditulis `%20` dan garis miring `%2F`. Teks dari tautan selalu ditunjukkan
dulu; tidak ada yang disimpan sebelum Anda setuju. Tautan tidak bisa menyebut
server atau token.

Di **Windows** tautan langsung bisa dipakai setelah pemasangan. Di **macOS**,
SpaceLink harus ada di folder Applications. Di **Linux**, pasang lewat `.deb` atau
`.rpm`; AppImage tidak mendaftarkan tautan ini.

### Berkas di PC ini

Klik kanan sebuah berkas atau folder di daftar, lalu pilih **Show in file manager**.
Explorer, Finder, atau pengelola berkas di Linux terbuka dengan berkas itu terpilih;
berkasnya sendiri tidak dibuka. Pilihan ini hanya ada di PC yang menyimpan catatan.

Menu sebuah tab punya **Open in new window**, yang membuka berkasnya di jendela
sendiri, misalnya di layar kedua.

### Merekam suara

SpaceLink baru meminta mikrofon saat Anda menekan **Record**. Di macOS, pilih
**Allow** saat ditanya. Kalau sudah terlanjur menolak, nyalakan di **System
Settings → Privacy & Security → Microphone**, lalu buka lagi SpaceLink. Di Windows
tempatnya di **Settings → Privacy & security → Microphone**. Di sebagian PC Linux
perekaman tidak bisa dipakai di aplikasi ini; pakai SpaceLink lewat browser.

### Mencetak

Pilih *Print current note, or save it as a PDF* di palet perintah. SpaceLink
menunggu sampai semua isi catatan termuat, paling lama 5 detik, dan memberi tahu
kalau masih ada yang belum termuat. Setelah itu catatan tampil lagi seperti semula.
Kalau jendela cetak tidak bisa dibuka, SpaceLink memberi tahu; cetaklah lewat browser.

### Jangan buka port ke internet

**Jangan pernah meneruskan (*port forward*) port 4899 di router, dan jangan
membuka SpaceLink ke internet dengan cara lain.** Sambungannya HTTP biasa tanpa
enkripsi: token dan isi catatan bisa dibaca siapa pun di jalur itu, dan dengan
token orang bisa mengubah atau menghapus semua catatan. Tailscale memberi akses
dari mana saja tanpa risiko itu.

### Cadangan

Catatan ada di folder catatan di PC yang berbagi. Cadangkan folder itu (File
History, Time Machine, `rsync`, `git`, atau layanan sinkronisasi apa pun).

### Memori AI

Aplikasi AI di PC (Claude, ChatGPT/Codex, Gemini, OpenClaw, Cursor, dan lainnya
yang mendukung MCP atau bisa menjalankan perintah) bisa memakai catatan Anda
sebagai ingatannya. Semuanya berbagi satu ingatan, jadi AI yang satu bisa
melanjutkan pekerjaan AI yang lain.

1. Di pengaturan, nyalakan **AI memory**.
2. Pilih seberapa jauh aksesnya. Awalnya AI boleh membaca semua catatan, tetapi
   hanya menulis di folder `Memory`.
3. Tulis folder yang tidak boleh dilihat AI, satu per baris, sesuai namanya di
   catatan (`Private`, `Work/Salaries`). Di PC yang menyimpan catatan, pengaturan
   memberi tahu jika ada nama yang salah. PC yang memakai catatan dari PC lain
   tidak bisa memeriksanya, jadi tulis dengan teliti.
4. Kalau satu aplikasi harus dibatasi lebih ketat daripada yang lain, atur di
   *What each AI app may do*. Di sana Anda juga bisa memilih *Ask me first*: AI
   hanya mengusulkan perubahan, dan catatan baru berubah setelah
   [Anda setujui](RULES.md#menyetujui-usulan-ai). Lihat
   [panduan aturan](RULES.md#mengatur-aplikasi-ai-di-pc-ini).
5. Sambungkan tiap aplikasi AI: pilih namanya di bagian *Connect an AI app*, lalu
   salin teks yang muncul.
   - **Claude Code, ChatGPT/Codex, Gemini, OpenClaw, Copilot CLI:** jalankan
     perintahnya sekali di terminal.
   - **ChatGPT desktop tanpa perintah `codex`:** Settings → MCP servers → Add
     server → STDIO. Yang memakainya adalah chat Codex.
   - **Claude Desktop:** Settings → Developer → *Edit Config*, tempel JSON-nya,
     tutup Claude sepenuhnya, lalu buka lagi.
   - **Cursor, Cline, Windsurf, LM Studio:** tempel JSON-nya di pengaturan MCP.
   - **OpenBot atau aplikasi tanpa MCP:** pilih *An app without MCP*, lalu tempel
     teksnya ke instruksi aplikasi itu.

**Melanjutkan pekerjaan AI lain.** Setelah selesai bekerja, minta AI-nya: "Simpan
apa yang sudah kita kerjakan ke SpaceLink". Ia mencatat apa yang selesai, apa yang
diputuskan, dan apa yang belum, lengkap dengan jam dan nama AI-nya. Di aplikasi AI
lain, tanyakan "Apa yang sudah dikerjakan?" atau "Apa yang dikerjakan kemarin?".
Percakapan yang tidak disimpan tidak bisa dibaca AI lain, kecuali **Record AI work**
dinyalakan: SpaceLink lalu [mencatatnya sendiri](AI-RECORDING.md#panduan-singkat-bahasa-indonesia).

**Membagi pekerjaan antar-AI.** Pekerjaan yang belum selesai bisa ditaruh di papan
**Tasks** di SpaceLink. Tulis tugasnya, lalu minta AI mana pun yang tersambung:
"Kerjakan tugas berikutnya di SpaceLink". AI itu mengambil satu tugas, bertanya
lewat papan jika ada yang harus Anda putuskan, dan menulis hasilnya di sana. Tugas
yang sudah diambil tidak diberikan ke AI lain. Ini hanya berlaku jika semuanya
memakai SpaceLink yang sama. Jika folder catatan disalin antar-PC oleh OneDrive,
Syncthing atau Dropbox, dan tiap PC menyimpan catatannya sendiri, dua AI bisa
mengambil tugas yang sama. Panduan lengkapnya ada di
[TASKS.md](TASKS.md#panduan-singkat-bahasa-indonesia).

**Mencari berdasarkan makna.** Dengan fitur ini, AI (dan kotak pencarian Anda sendiri)
juga menemukan catatan yang memakai kata lain atau bahasa lain: "mobil mogok" menemukan
catatan "the car will not start". Awalnya mati. Nyalakan di jendela SpaceLink, **Settings →
Search by meaning → Turn on**. PC yang menyimpan catatan mengunduh sebuah model bahasa
satu kali, 76 MB dari huggingface.co, dengan lisensi MIT menurut halamannya di sana. Catatan dan
pencarian Anda **tidak pernah dikirim**, dan sesudahnya fitur ini berjalan tanpa internet.
**Turn off** menghapus modelnya lagi. PC lain yang menyambung tidak perlu mengunduh apa-apa.
Hasilnya paling baik jika tiap fakta ditulis di bawah judul yang menyebut pokoknya. Yang
sudah dicoba hanya bahasa Indonesia dan Inggris. Dari catatan yang tidak memuat satu pun
kata yang dicari, AI diberi paling banyak lima kutipan dan nama 15 catatan lain, supaya
jawabannya tetap pendek.

**Memeriksa catatan.** Minta AI: "Periksa semua catatan saya, bukan hanya folder memori, apakah ada yang bertentangan."
Hasilnya muncul di SpaceLink pada tombol **Review**, tanpa mengubah catatan Anda. Penjelasannya
ada di [TASKS.md](TASKS.md#memeriksa-catatan-review).

**Tabel, canvas, dan komentar.** AI juga bisa menampilkan catatan sebagai tabel menurut
propertinya, dari sebuah [base](BASES.md) atau dari saringan: "Faktur mana yang belum
dibayar, urut tanggal?". Ia bisa membaca canvas, lalu menambah, mengubah, atau menghapus
kartu dan panah di sana. Kartu baru ditaruh di tempat yang kosong, jadi kartu Anda tidak
digeser. Kartu yang Anda ubah sesudah AI membacanya tidak ditimpa: AI harus membaca
canvas itu lagi. Minta juga "Jawab komentar yang menunggu", dan AI menjawab
[komentar](COMMENTS.md) di catatan dan canvas. Aplikasi tanpa MCP memakai perintah
`memory table`, `memory canvas`, dan `memory tasks --show comments`.

**Mengubah catatan tanpa MCP.** Perintahnya `memory edit` dan `memory write`:

```
spacelink-desktop memory edit "Kerja/Rencana.md" --old "12 euro" --new "14 euro" --why "Harganya naik" --as "OpenBot"
spacelink-desktop memory write "Kerja/Harga.md" "Seluruh isi catatan." --why "Diminta" --as "OpenBot"
```

`write` membuat catatan baru. Untuk mengganti catatan yang sudah ada, perlu `--version`, yang
diberikan oleh `read`. `--why` adalah alasannya, dan tampil di samping perubahan itu di
riwayat. Di [Neurons](NEURONS.md#panduan-singkat-bahasa-indonesia) terlihat catatan
mana yang diubah.

Di PC yang memakai catatan PC lain, isi juga alamat dan token PC itu di bagian
yang sama. Ingatannya berupa file Markdown biasa di folder `Memory`, bisa Anda
baca dan ubah, dan ikut tersinkron. SpaceLink boleh dalam keadaan tertutup.

Jika SpaceLink dipindah atau AppImage diganti versi baru, salin lagi teksnya dari
pengaturan. Untuk Claude Code, Copilot, dan OpenClaw, hapus dulu sambungan yang
lama; perintahnya ada di pengaturan.

Setiap perubahan oleh AI tercatat dengan nama aplikasinya dan bisa dibatalkan (lihat
*Mengembalikan catatan yang berubah*). Jika teks lamanya tidak bisa disimpan,
misalnya karena disk penuh, perubahan AI ditolak; simpanan Anda sendiri tetap
jalan. Nama itu hanya label, bukan kunci: program yang membuka folder catatan
sendiri, tanpa SpaceLink, tercatat sebagai *Outside SpaceLink*. Aturan untuk
aplikasi AI di PC ini juga begitu; yang benar-benar terkunci adalah AI di PC lain
dengan kuncinya sendiri.

Isi catatan yang dibaca AI dikirim ke perusahaan penyedia AI tersebut, jadi
sembunyikan folder yang bersifat pribadi. AI di browser atau HP (chatgpt.com,
claude.ai, gemini.google.com) tidak bisa memakainya, karena tidak dapat menjalankan
program di PC Anda.
