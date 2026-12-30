# Running SpaceLink as a sync server

One machine holds your notes. Every device you own opens that machine's address,
installs the app, and reads and writes the same folder.

There is no cloud service. The machine that holds the folder is the whole of it
— and you make the accounts on it yourself, with a command, because a sign-up
page on a machine in your house is a door nobody asked for.

```
   iPhone ─┐
  iPad ────┼──▶  your Mac  ──▶  ~/Notes  (ordinary .md files)
  laptop ──┘      port 4899        ▲
                                   └── Time Machine, git, Dropbox — anything
                                       that backs up a folder still works
```

---

## Quick start

On the machine that will hold the notes:

```bash
npm install
npm run build                       # the server serves this build
npm run server -- --vault ~/Notes
```

It prints something like:

```
  SpaceLink sync server
  vault    /Users/you/Notes
  token    /Users/you/.spacelink/server.json

  this Mac       http://localhost:4899/
  (bound to loopback — pass --host 0.0.0.0 to reach it from other devices)

  Connect a device: open the address above, choose "Access token",
  and paste this:

    9f3c1a…
```

Open the address in a browser that has never been there and it asks at once for the way
in, with the address already filled in: choose **Access token**, paste the token and
press **Connect**. **Look at the demo** shows sample notes instead, and nothing you
write in them is kept. **Other ways to open notes** offers a folder of this computer or
notes that stay in this browser. After that the browser opens what was open last. To
connect one that has shown the demo or other notes, click the vault name in the
bottom-left corner and choose **Connect to a server**.

That token is one way in. An account — an email and a password that work from
every device you own — is the other, and is what
[Accounts](#accounts-one-login-every-device) below is for.

The vault folder is created if it is not there. Point it at a folder you already
have and it will pick up every `.md` file in it — nothing is converted, moved or
rewritten on the way in.

**It binds to loopback by default.** Until you pass `--host`, nothing outside the
machine can reach it. That is deliberate: exposing a folder of your writing to a
network should be a decision, not an accident.

### The same server without Node

The server also exists as a single Rust program, built from `crates/spacelink-server`:

```bash
cargo build --release -p spacelink-server
./target/release/spacelink-server --vault ~/Notes
```

It is a drop-in replacement: the same flags (its `--help` is word for word the
same), the same files in `~/.spacelink`, the same API, and it passes the same
black-box tests ([Testing another build of the server](#testing-another-build-of-the-server)).
Everything on this page applies to it — put `./target/release/spacelink-server`
wherever it says `npm run server --`. It serves the web app from the `dist/`
of the repository it was built in (or a `dist/` beside the program), so run
`npm run build` once, or point `--dist` at a build.

It is also what the [desktop app](DESKTOP.md) runs inside itself, so a PC with the
app installed needs neither of these commands.

### Try it on a copy first

Before pointing the server at notes you care about, spend five minutes proving
to yourself that it only touches what you touch.

```bash
cp -R ~/Notes ~/Notes-trial                       # work on a copy
cd ~/Notes && find . -type f -exec shasum -a 256 {} \; | sort -k2 > /tmp/before.txt

npm run server -- --vault ~/Notes-trial           # open it, edit a few notes, quit
```

Then check that the folder you care about never moved:

```bash
cd ~/Notes && find . -type f -exec shasum -a 256 {} \; | sort -k2 > /tmp/after.txt
diff /tmp/before.txt /tmp/after.txt && echo "untouched"
```

And see exactly what the trial run did change:

```bash
diff -rq ~/Notes ~/Notes-trial
```

You should see only the notes you actually edited, plus any you created.
Attachments, `.obsidian`, and anything else in the folder should be absent from
that list.

This was rehearsed against a deliberately awkward vault — folder names with
spaces and an em dash, four levels of nesting, an 800 KB note, CRLF line
endings, binary attachments, an existing `.obsidian` — and it is what turned up
the line-ending bug described below.

### Large vaults

A device opens a vault by fetching every note's text in a single streamed
response, so the number of notes costs bandwidth rather than round trips. Five
thousand notes — about 4 MB of Markdown — arrive in a few seconds over a local
network, and the app counts them onto the splash as they land rather than
freezing until the last one.

Reading them is not the slow part; parsing them is. That work is done in batches
with the main thread handed back between them, so the window stays responsive
throughout.

### Line endings

A vault written on Windows, or shared through git with CRLF, keeps its line
endings. The app normalises to `\n` internally, because that is what the
parser's offsets and the editor assume, and restores the file's own separator on
the way back to disk. Opening a CRLF note and typing one character does not
rewrite every line in the file.

### Other devices on the same Wi-Fi

```bash
npm run server -- --vault ~/Notes --host 0.0.0.0
```

Now the banner also lists the addresses your Mac answers on:

```
  same network   http://192.168.1.20:4899/
```

Open that on the other device. At the first visit it shows the form to connect, with
the address in it: either sign in with an account, or choose **Access token** and paste
the token. If the device was there before and shows other notes, click the vault name in
the bottom-left corner and choose **Connect to a server**. macOS may ask
you to allow incoming connections the first time — say yes.

---

## Accounts: one login, every device

Pasting a 43-character token into a phone once is tolerable. Doing it on every
device, and again whenever the token is rotated, is not. An account is an email
and a password that reach the same notes from anywhere:

```bash
npm run server -- --vault ~/Notes --add-account you@example.com
```

It asks for the password twice, without echoing it, and says:

```
  Made an account for you@example.com
    notes  /Users/you/Notes

  Sign in from any device with that email and password.
```

If the folder is not there yet, it is made, and that line says so: `(new
folder)`. If you did not mean a new one, look at the path again. A command that
is refused makes no folder.

Then start the server as usual — accounts need no flag to switch on:

```bash
npm run server -- --vault ~/Notes --host 0.0.0.0
```

On each device, open the server's address, leave the form on **Sign in**, and enter that
email and password. A device that was there before and shows other notes has the form
behind the vault name in the bottom-left corner, under **Connect to a server**. The Mac, the Windows
laptop and the iPhone end up looking at the same folder, live.

Each device gets its own session, good for 30 days. **Sign out** in the same
form, on a button that names the account, ends the session of the vault open in
that window — on the server, not merely in that browser, which is what a laptop
being handed back needs. Text that is not saved yet is saved first, and a picture,
a delete or an import of notes still on its way is waited for: for as long as the
server keeps answering, up to a minute. An import that takes longer stops there,
and the app says how many of its notes were saved. If saving the text does not work within that, or the
server has not answered for a few seconds, the app says so and offers it as a
download. If that browser holds another session of the same account, made in
another tab, the app says that it is still signed in, and the button then ends
that one.
`--set-password` on the host ends every session of an account at once.

Starred notes, recent searches and the folders open in the file list are kept in
each browser, separately for each account, so the next person to sign in there
does not see yours. Signing out clears your recent searches there and keeps your
stars.

### Accounts are made here and nowhere else

**There is no sign-up endpoint.** Not a hidden one, not one behind a flag — the
HTTP API has no way to create an account at all, and a test asserts that several
plausible spellings of one are refused and change nothing. The only way an
account comes to exist is somebody typing the command above on the machine that
holds the notes.

That is the point rather than an omission. This server is likely sitting on a
home network with your writing on it, and the smallest attack surface is no
surface.

### The commands

| | |
| --- | --- |
| `--add-account <email>` | make one; it gets `--vault` as its folder of notes, which is made if it is not there |
| `--set-password <email>` | change a password — every device signed in on that account is signed out |
| `--set-vault <email>` | point an account at another folder, the one named with `--vault` — the password and the signed-in devices stay |
| `--remove-account <email>` | remove an account and sign its devices out — the notes stay where they are |
| `--list-accounts` | who exists, where their notes are — and whether that folder is actually there — and which devices are signed in |
| `--password <value>` | give the password instead of being asked, for a script. It lands in your shell history — piping it in keeps it out: `printf 'pw\npw\n' \| … --add-account you@example.com`, one line per prompt. It has to arrive as UTF-8 text; anything else is refused before anything is written |
| `--accounts <file>` | where accounts live (default `~/.spacelink/accounts.json`) |

The listing also marks an account that cannot be signed in to at all. Neither
of the two ways that happens can be made by this server — `--add-account`
refuses a second account for one address, and ids are random — so they arrive
from a file edited by hand, or two backups merged. A second account on one
address can never be reached; two accounts sharing an id cannot be told apart,
and no device can sign in to either, because the id is the only thing linking a
session to an account.

`--add-account` insists on `--vault` rather than defaulting it: a default would
write whichever folder you happened to be standing in into the account record,
permanently. `--set-vault` insists on it too, and on a folder that is already
there: move the notes first. `--add-account` also refuses an address carrying
control characters, invisible characters or spaces —
this listing is what you read to see who has access, and an address holding a
newline prints a second `notes` line under its own entry, while one holding a
terminal escape rewrites the line it is on. The command that answers "who can
reach my notes?" must not be something an address can lie to. Device labels,
which the device itself chooses, are stripped the same way.

```
$ npm run server -- --list-accounts

  Accounts in /Users/you/.spacelink/accounts.json

    you@example.com
      notes  /Users/you/Notes
      signed in  a Mac — 2026-09-01
      signed in  an iPhone or iPad — 2026-09-02
```

A device in that list you no longer recognise is a reason to run
`--set-password`, which ends every session of that account at once.

### Moving the notes of an account

Move the folder first, then tell the account where it went:

```bash
npm run server -- --vault ~/Documents/Notes --set-vault you@example.com
```

The password is unchanged, and so are the signed-in devices: they stay signed in
and open the new folder. The server need not be restarted.

### Taking one person's access away

```bash
npm run server -- --remove-account them@example.com
```

It asks nothing further. The account is gone, every device that was signed in on
it is signed out, and the notes in its folder are not touched. The other
accounts are left as they were. The access token is a separate way in: if that
person had it as well, rotate it too ([Security, plainly](#security-plainly)).

### Several people, several vaults

Each account names its own folder, so one server can hold more than one person's
notes without them meeting:

```bash
npm run server -- --vault ~/Notes  --add-account you@example.com
npm run server -- --vault ~/Shared --add-account them@example.com
npm run server -- --vault ~/Notes --host 0.0.0.0
```

Somebody who has no notes yet needs no folder made for them: `--add-account`
makes the one it is given.

Two accounts may also name the *same* folder, which is how two people share one
set of notes. What each of them may do in it can differ, folder by folder: see
[Keys and rules](#keys-and-rules-let-somebody-in-with-less). A folder is opened once however many accounts reach it, so it is
watched once and a save is announced once, to everyone reading it — named with
who made it rather than noticed anonymously by the filesystem a moment later.

Signed in as accounts with *different* folders, the other's notes are not
listed, cannot be opened by name, and — the part that is easy to get wrong —
its live change feed never reaches you. The server keeps one change stream per folder rather than one for
the whole process, and a test signs two accounts in at once to prove that a
write by one is not announced to the other.

### What is stored, and what is not

`~/.spacelink/accounts.json` is written owner-only (`0600`) and holds:

- the email, and the folder that account's notes live in;
- the password as a salted **scrypt** hash — 32 MiB of memory per attempt, which
  is what makes a stolen file expensive to guess against rather than merely
  encoded. The cost is stored per record, so raising it later does not lock
  anyone out;
- each session as the **SHA-256 of the token the device holds**, never the token
  itself.

So that file in a backup, or over your shoulder in a screenshot, is not a way
in: neither the password nor any device's session appears in it, and a test
reads the file back after signing in to check.

The accounts file may be a link to a file somewhere else. The link stays a link,
and the file it leads to is the one that is changed.

Every change to it is made under a lock, and that is not belt-and-braces. A
change is a read, an edit and a write, and two of those overlapping keeps only
one — which is exactly what happens when several devices sign in at the same
moment, and when `--add-account` is run while the server is up. Measured before
it was fixed: six simultaneous sign-ins left three sessions, and one terminal
command signed every device out. The lock covers other processes too, since the
command is one.

Repeated wrong passwords are slowed down — five free attempts, then a doubling
wait up to fifteen minutes — because a password, unlike 256 bits of random data,
is guessable. A correct password clears the run at once, so mistyping yours is a
pause and not a lockout.

Two things about that counter are worth stating, because both were wrong once
and each was measured rather than reasoned about:

- **An attempt is counted when it starts, not when it fails.** Checking the
  count and *then* spending 90 ms on a hash before recording anything is a race:
  twenty sign-ins sent at the same moment all read the same count and all get
  through. Measured, that was exactly what happened — twenty guesses, nothing
  slowed. Counting first makes sending them at once count against the sender.
- **It counts the caller as well as the address being guessed at.** Every
  attempt names its own email, so a caller who never repeats one would never be
  counted — while each miss still costs that deliberate 90 ms and 32 MiB. Two
  hundred sign-ins for two hundred made-up addresses used to sail through; now
  the caller's own address is counted too, with a wider budget so a household
  behind one tunnel is not locked out by one person's typo.

The counter is bounded, for the same reason: the key is text from the request,
and a map that grew whenever an anonymous caller invented a new address would be
somewhere to put things. Runs nobody is still making are dropped.

A refusal takes the same ~90 ms whether or not the address has an account: the
miss is hashed against a decoy record rather than answered immediately. Wording
two refusals identically while one of them returns ninety times faster is an
oracle with extra steps, and a test times both to keep it closed.

### Keys and rules: let somebody in with less

An account, and the access token, open everything in a folder of notes. To let
somebody in with less, give them **rules**: for each folder, whether they may not
see it, only read it, or change it. An AI can also be let in to
[suggest changes](RULES.md#ask-me-first), which wait for you. An account can have rules, and there is a
third way in made for them, a **key**, for one person or one AI:

```bash
npm run server -- --vault ~/Notes --add-person "Rina" --access write --access Private=none
npm run server -- --vault ~/Notes --add-ai "Claude on the server"
```

The key is shown once, and is used in the place of the access token. The other
commands are `--set-access`, `--remove-key` and `--list-keys`. All of them work
while the server runs, and count within seconds.
[RULES.md](RULES.md) has the whole of it, the commands included, and what such a
rule does not protect.

### The token still works

Accounts were added beside the access token, not in front of it. A server
started without an account behaves exactly as it always did, the macOS app still
pairs itself with `--token` at launch, and a device already paired keeps working
across the upgrade.

The two fail differently, and the app says which: a token was rotated and has to
be copied again; a sign-in expired, or was ended from another device, and needs
the password.

---

## Installing it on a device

Once a device is connected, install the app so it opens like anything else on
the machine:

- **iPhone / iPad** — Safari, Share, *Add to Home Screen*.
- **Android** — Chrome, menu, *Install app*.
- **macOS / Windows / Linux** — Chrome or Edge, the install icon in the address
  bar, or menu → *Cast, save and share* → *Install page as app*.

The installed app remembers which server it is paired with — and, if you signed
in, which account — so it reconnects on its own without asking for the password
again. It still needs to reach the server: your notes live there, not on the
device.

### On the Mac that holds the notes, there is an app

`./macos/build.sh --install` builds `SpaceLink.app`, which starts a server like
this one against a folder you pick and shows it in its own window. It serves
loopback only, so it is for that machine alone — the server described here is
still what your other devices connect to. See [../macos/README.md](../macos/README.md).

### Installing needs `localhost` or HTTPS

Browsers only treat a page as an app — and only run a service worker for it — on
what they call a secure context: `https://`, or `http://localhost`. That is not
a SpaceLink rule, and there is no way around it.

What that means in practice, measured rather than assumed:

| Opened at | Installable | Works offline |
| --- | --- | --- |
| `http://localhost:4899` — the host machine itself | yes | yes |
| `http://192.168.1.20:4899` — another device on the Wi-Fi | **no** | **no** |
| `https://…ts.net` — through Tailscale, below | yes | yes |

The middle row still *works*: the app opens in the browser, reads and writes the
vault, and syncs live. It just stays a page rather than becoming an app, and it
needs the server every time it loads.

So: to install on the machine that holds the notes, use its `localhost` address.
To install on your phone or your laptop, put HTTPS in front of the server first
— which is what the next section is for, and is worth doing anyway.

---

## Reaching it from anywhere

Two ways, both of which give you HTTPS and neither of which requires opening a
port on your router.

> **Do not forward a port from your router to this server.** It would put a
> folder of your writing on the public internet behind nothing but a token, with
> no TLS unless you add it yourself. The two options below are safer and no
> harder.

### Tailscale (recommended)

A private network between your own devices. Nothing is exposed publicly.

```bash
brew install --cask tailscale        # then sign in on every device
npm run server -- --vault ~/Notes --host 0.0.0.0
tailscale serve --bg 4899            # HTTPS, on your tailnet only
tailscale serve status               # prints the https://…ts.net address
```

Connect each device to the `https://…ts.net` address it prints. Only devices
signed into your tailnet can reach it, so the token is a second lock rather than
the only one.

### Cloudflare Tunnel

Use this if a device cannot run Tailscale.

```bash
brew install cloudflared
npm run server -- --vault ~/Notes
cloudflared tunnel --url http://localhost:4899
```

It prints a public `https://…trycloudflare.com` address. **This one is genuinely
public** — anybody with the URL reaches the login-less API and only the token
stops them. Use a named tunnel with Cloudflare Access in front if the notes
matter, and treat the quick tunnel as a temporary measure.

---

## Keeping it running

To have it start with the Mac and come back after a crash, save this as
`~/Library/LaunchAgents/com.spacelink.server.plist` — adjusting both paths — and
run `launchctl load ~/Library/LaunchAgents/com.spacelink.server.plist`.

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
  "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.spacelink.server</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/local/bin/node</string>
    <string>/Users/you/SpaceLink/server/index.mjs</string>
    <string>--vault</string><string>/Users/you/Notes</string>
    <string>--host</string><string>0.0.0.0</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/tmp/spacelink.log</string>
  <key>StandardErrorPath</key><string>/tmp/spacelink.log</string>
</dict>
</plist>
```

`which node` gives you the right path for the first string. The Mac still has to
be awake for other devices to sync — check *Energy Saver* if it sleeps.

On a Linux host, a `systemd` user service with the same command line does the
same job. Linux has no folder watch that covers subfolders, so the server watches
each folder of the vault on its own; a vault with tens of thousands of folders
can run past the kernel's default allowance, in which case the server says so on
stderr and `sysctl fs.inotify.max_user_watches=524288` raises it. That watch
follows what happens to the folders themselves:

- a folder the server is not allowed to read (`lost+found` at the root of a
  drive, another user's or a container's folder) is left out, with one line on
  stderr naming it; the rest of the vault is still watched, and the server stays
  up when such a folder appears while it runs;
- a folder deleted and made again under the same name (`git checkout`,
  `rm -rf d && mkdir d`), or a new folder made under the name of one just moved
  away, is watched afresh, and the files in it are announced;
- a folder deleted, or moved out of the vault, has every file that was in it
  announced as gone, attachments as well as notes — once each, however many
  times the system reports it;
- a link inside the vault is not followed, any more than the listing follows
  one, so a link to a big tree cannot use up the watches the vault needs.

---

## When two devices edit the same note

Every save carries the version the device thought it was editing. If the note
changed in the meantime — you edited it on your phone on the train, then opened
the laptop that still had the morning's copy — the server refuses the save, and
the device writes its version alongside instead:

```
Ideas/Zettelkasten.md
Ideas/Zettelkasten (conflict 2026-08-30 14-05-11 3f9a).md
```

The four characters after the time belong to the window that made the copy, so
two devices refused in the same second never pick the same name; and a copy is only ever written
where no file is, so if a name is taken anyway the next one (`… 3f9a 2)`) is
used. Nothing is merged automatically and nothing is thrown away. You open both,
decide, and delete the copy. The app tells you when this happens; it does not
happen silently. Text typed while the save was being refused goes into the same
copy, and the note's tab moves to the copy, so you keep typing in your own
version while the note shows the other device's. The same happens if you type
in a note at the very moment another device's change to it arrives: what you
typed is kept as a copy, never replaced. Until the device has loaded the other
version, every save of its own is refused the same way, so nothing it sends can
land over the other device's version.

Deleting works the same way. A note changed on another device since this one
last loaded it is not deleted; the app says so and you see the new version
first. And a note deleted on another device is never written back over a new
note somebody has since made under the same name: that save becomes a conflict
copy too.

Adding, changing or removing an attachment (a pasted image, say) on one device
updates only that file's entry on the others: they do not download the vault
again, and nothing being typed on them is touched.

Notes edited on different devices, or the same note edited at different times,
never produce a conflict. That includes a device that was asleep or offline: as
soon as its connection comes back it catches up on everything that changed
meanwhile, without a reload — and keeps trying until that works, should the
server be up but its vault folder not yet there. It includes a device that was
in the middle of opening the vault, too: it catches up the moment its connection
opens. Each window or tab of the app counts as a device of its own, so a note
saved in one appears in the others. A conflict copy appears only when two devices both
changed the same note before either had seen the other's version — editing at
the same moment, or editing a note on a device that was offline while somebody
else changed it.

---

## History: what was changed, by whom, and how to undo it

The server writes down every change to a note before it makes it: what was done,
who did it, and the text from before. Nothing has to be switched on. The app
shows it in two places, on every device that is connected:

- **History**, a tab in the right sidebar: the changes to the note you have
  open, newest first, each with who made it and how much was added and taken
  away, and **Undo** beside it.
- **Changes**, a tab you open with the clock in the ribbon (under **More** when the
  window is low) or the command *Open changes*: the changes to all notes, deleted ones included. What one AI did in
  one session is one group, which can be undone as a whole, after you have seen
  what that will do.

Clicking a change shows it line by line, with **Undo this change** and **Put
this version back**. *Undo the last AI change to this note*, *Undo everything an
AI did…* and *Show deleted notes* are in the command palette.

A change can be undone long after it was made. **What was changed since is
kept**: the app takes the change out of the note as it is now, rather than
putting an old copy back over it. Where a later change touched the very same
lines, that cannot be worked out, and you are asked which of the two texts stays.
An undo is a change like any other: it is in the history, and can be undone.

The [living brain](BRAIN.md) shows the same changes as lights in a picture of your notes.

### Why it was changed

An AI app can say why it changes something, in a few words. The reason stands in quotation
marks with the change, and with a suggestion that waits for you. When the app holds exactly
one [task](TASKS.md) while it does so, SpaceLink adds which one, by itself.

A reason is what the app says, and nobody checks it. It is up to 300 characters long, and
always shown as plain words.

### Who a change is put down to

| In the history | Who that is |
| --- | --- |
| **You** | whoever this device is connected as, by any of the next two rows |
| **Owner** | anybody using the access token: the app on this PC, and every device connected with the token. The name of the device is beside it when the device gives one |
| an email address | somebody signed in as that account, with the name of the device |
| the name of a key | the person or the AI that uses [that key](RULES.md) |
| **Claude Code**, **Cursor**, … | an AI app connected through SpaceLink's own `mcp` or `memory` command, by the name the app gives of itself |
| **An AI app** | the same, where nothing says which: the `memory` command without `--as`, or a command from before there was a history |
| **Outside SpaceLink** | the file was changed by something else: another editor, `git`, a sync service, a script |

A person's saves are joined: typing in one note for half an hour is one entry,
"Edited, 38 saves", not thirty-eight. A pause of ten minutes, an hour of typing,
or a change by somebody else starts a new one. An AI's changes are never joined.

Changes made outside SpaceLink are noticed as they happen while the server runs.
What was changed while it was not running is found when it starts, and is marked
so, because only the time it was found is known.

### What is a wall and what is only a label

| Situation | Who keeps to it | Strength |
| --- | --- | --- |
| A person with an **account**, or a person or an AI with a **key** of its own, reaches the folder of notes it was made for and no other, and there only what its [rules](RULES.md) allow | the server | A wall |
| The rules for an **AI app on this PC** | the server, on the word of SpaceLink's own command about which app it is | A label. It stops an AI that uses SpaceLink normally. It does not stop a program that reads the settings file or opens the folder itself |
| The **name of an AI app** in the history | the server writes down what the app's command says of itself | A label. A program that uses the token without saying that it is an AI is put down as the owner |
| **An AI's change is kept in the history, or it is not made** | the server | A wall, for an AI that comes through SpaceLink's command. It says nothing about a program that opens the folder itself |
| Any program that **edits the notes folder directly** | nobody | Seen afterwards as "Outside SpaceLink", and can be undone where the text before is known |
| Anybody holding the **access token** | nobody | The access token is the owner. It may do everything, erasing history included |

The same holds for an AI that has to [ask first](RULES.md#ask-me-first): with its own
key it is a wall, and for an app on this PC a label.

An AI app on your PC runs as you. The history tells you what it did and lets you
take it back, and [rules](RULES.md) hold while it uses SpaceLink. Neither stops a
program from opening the folder itself. An AI on another PC with its own key
cannot get around its rules.

### An AI's change is kept, or refused

Your own saves always go through, whatever becomes of their history: on a full
disk, a folder that cannot be written to or a drive that does not answer, the
note is saved as usual and the entry is missing. An AI's change is the other way
round. If the text from before cannot be kept, the change is not made, and the
AI is told so:

- `The change was not saved, because its history could not be kept. (ENOSPC)`,
  with the reason in brackets (`503`);
- `The change was not saved, because its history is full. …` (`503`), when the
  old versions of the last seven days alone take all the room there is
  (below);
- `"film.mp4" is too big to keep a copy of, so an AI cannot change or delete it.`
  (`413`), for a file over 8 MiB. It may still be renamed: that loses nothing.

While the history cannot be kept the app shows *History is off* in the status bar, and the server
says why once on stderr. It starts again by itself when the cause is gone.

### An AI that has to ask first

Where the [rules](RULES.md#ask-me-first) of an AI say `propose`, its change is not made.
The server keeps it as a suggestion and answers `423`, `"Work/Plan.md" was not changed.
The change is waiting for the user's approval.` In the app it waits under **Changes →
Waiting**, on every device of whoever may change that note. Accepted, it is a change
like any other: in the history it is put down to the AI, with who approved it.

Suggestions are in `.spacelink/proposals/`, two small files each: what is suggested, and
later what became of it. Their texts are among those of the history, where a text that
a suggestion waits with is never dropped, however old it is or however little room there
is. Where the history cannot be written to, a suggestion cannot either, and the AI is told
that nothing was kept. Accepting one is held to what an AI's change is held to: while
the history is full or cannot be kept, it is refused, and the suggestion goes on waiting.
Those that were decided go after 30 days.

### How long, and how much room

| | |
| --- | --- |
| `--history-days <n>` | how long old versions are kept, 1 to 3650. The default is 90 |
| `--history-size <MB>` | how much space they may take, 10 to 100000. The default is 1000. A MB is 1,000,000 bytes, counted compressed |

**Update every PC before you keep more than 90 days**, when several keep one folder alike
through OneDrive, Syncthing or iCloud. A SpaceLink of 0.5 or older does not know how long the
others want to keep old versions, and drops the texts of all that are past its own limit.
While one has looked at the folder in the last 30 days, the server says so to the app
(`older`, in [the API](#the-api-briefly)). From this version on each PC writes down how long
it keeps them, and no PC takes away what another still wants: the changes made on a PC with
90 days stay for a PC that keeps three years. While the file that says so is missing or cannot be read, as
when it has not arrived yet, that PC counts as one that keeps them the longest there is. A PC that has not
been seen for its own limit and 30 days more no longer counts.

Once a day, whatever is past either limit is dropped, oldest first. When it is
the space that ran out, only the texts go: the entries stay, so you still see
who changed what, without **Undo**. The texts of the last seven days are never
dropped for space, and the text a note holds now is not counted. A clock that is suddenly
more than 30 days later drops nothing until it has said so for a day, also when the server is
stopped and started again meanwhile. History cannot be turned off, only shortened to a day.

In the desktop app both are in the settings, under *Old versions*.

### Erasing it

*Erase this note's history…* in the History tab, or `POST /api/history/forget`,
erases every old version of one note, under its earlier names too, and those
other PCs wrote. Suggestions that wait for that note are turned down, with `The history of
this note was erased.` as the reason. The note itself stays. This cannot be undone, and an AI is not
allowed to do it. Somebody with [rules](RULES.md) can do it where they may change
notes, and only for the names of the note they may change. What is hidden from them stays: where another note
once had that name and is in a hidden folder now, its past is not erased with it.
Use it for a password that was pasted into a note by mistake,
for instance: deleting it from the note leaves it in the history for 90 days.
The words of a reason are not part of a note's text and stay in the list of changes; the
name of an erased note goes out of those that name it as their task.

What it cannot reach is a copy somebody else made: a backup, a snapshot of the
disk, the old versions a sync service keeps, a `git` commit. A text that another
note holds as well, or held, stays for that one.

### Where it is

In `.spacelink/history/` inside the folder of notes, so it moves with them:

| | |
| --- | --- |
| `2026-12.1a2b3c4d.ndjson` | the changes of a month, one line each: when, who, which file, and the hashes of the texts. Never any text |
| `texts/ab/ab12….gz` | the texts, compressed, each under the hash of its content, so the same text is there once however often it comes back |
| `known.1a2b3c4d.json` | what each note held when it was last looked at, to find what was changed while the server was not running, and for how many days this PC keeps old versions. Also since when its clock is not gone by, while that is so |
| `since.1a2b3c4d.json` | from when on the changes this PC wrote down are all there |
| `watch.1a2b3c4d.lock` | which program is writing down the changes from outside |
| `.gitignore` | keeps the folder out of `git`, which has a history of its own |

`1a2b3c4d` stands for this PC, and is made up once and kept in
`~/.spacelink/device`. Each PC writes only its own files and reads everybody's,
so a folder that OneDrive, Syncthing or iCloud carries to another PC brings its
history along, without conflict copies of it. The folder and its files can be
read by you alone (`0700` and `0600`). Like everything whose name begins with a
dot they are never listed or served as files, and nothing is written there
through a link.

It is ordinary text in ordinary files. If SpaceLink is gone one day,
`gzip -dc .spacelink/history/texts/ab/ab12….gz` prints the version whose hash
the log names.

### What to know about it

- **The first time a folder is opened** every note in it (`.md`, `.base` and
  `.canvas`, up to 1 MiB each) is copied into the history once, in the
  background, so that the text before a change from outside is known. The
  desktop app's server took 6 to 8 seconds for 50,000 notes. Until it is done, a
  change from outside may say that the text before is not known.
- **Pictures and other attachments** get an entry like notes do. Their old
  content is kept when SpaceLink changed them; when something else did, it is
  not known, because they are not copied in advance.
- **Size.** Texts are compressed, and one that comes back is not kept twice. The
  room your notes take now, compressed, is about what the first copy takes.
- **A note that was moved to a hidden folder** takes its past along. Whoever may not see
  that folder no longer sees what happened to the note before the move either, under any of
  its names, nor what was suggested for it. This is so for a move SpaceLink can recognise. A note that was
  copied and deleted, or changed while another program moved it, is a new note, and its past stays to be seen
  under the old name until it is erased with *Erase this note's history…*.
  See [RULES.md](RULES.md#what-to-know-first).
- **What a crash can lose** is the entry of what was typed in the last minute.
  The note itself was saved with every save.
- **Run one server on one folder.** Two at a time, on one PC or through a shared
  drive, do not know of each other's saves, and never have. The same goes for two
  copies of a folder that a sync service keeps alike: AI apps on both sides can
  then take [the same task](TASKS.md#where-the-promise-ends).

### An older app, or an older server

- **An older app, connected to this server**, works as it did. Its changes are
  in the history; it has no place to show them. An AI command from before is
  called "An AI app", and `spacelink-mcp.mjs` from before passes for the owner,
  because it says nothing of itself. Replacing it with the new one gives it its
  name.
- **This app, connected to an older server**, has no History and no Changes, and
  saves as it did.
- **An older app** does not show suggestions, and one made by an AI waits until somebody
  looks at it in this one.
- **An older server does not know rules.** It turns [keys](RULES.md) away, but
  opens everything to an account that has rules. Do not run one on such accounts.
- **An older server on a folder that has a history** leaves it alone. What was
  changed meanwhile is found by the next start of this one, as changes from
  outside SpaceLink.

---

## Search by meaning: finding a note that uses other words

The ordinary search finds the words you type. Search by meaning also finds a note
that says it in other words, or in another language: `mobil mogok` finds the note
that says "the car will not start". It is **off until you turn it on**, and your
own server does all of it.

Turn it on in the app, under **Settings → Search by meaning**, or on the machine
that holds the notes:

```bash
npm run server -- --get-meaning       # fetch the language model, and stop
npm run server -- --remove-meaning    # delete it again
```

A server that is running notices either with the next request. Only the access
token may turn it on or off in the app: not an account, not a key, and not an AI
that uses your token.

What it gives you, once it is on:

- **In the search**, a list under the notes with your words, **Close in meaning**.
  The list above it stays as it is. Only plain words are asked: a
  search with an operator, such as `tag:` or `"…"`, means exactly what it says.
  **Bookmark this search by meaning**, beside that heading, keeps such a search. It is
  written `meaning:"broken car"`, which you can type too: then there is one list, by
  meaning only, and other parts such as `path:Work` or `-draft` narrow it.
- **Beside a note**, under *Backlinks*, **Related notes**: those that are about
  the same and that no link leads to yet. **Link** copies one for you to paste.
- **Your AI apps** find what they remembered in other words
  ([DESKTOP.md](DESKTOP.md#finding-by-meaning)).

### What is fetched, and what is not sent

Turning it on fetches one language model, once, from huggingface.co:
**[blink-multilingual-64M-int8](https://huggingface.co/minishlab/blink-multilingual-64M-int8)**
by minishlab, **76 MB**, under the **MIT licence** by what its page there says. It is
always the same version, and what arrives is compared with a checksum that is
part of SpaceLink; anything else is thrown away.

**No note, no search and no name is ever sent**, then or later. Fetching two files is
the only time that this goes online. huggingface.co sees what every download shows: the
address of your network, and which files were asked for. After it, everything
works without internet.

The model is in `~/.spacelink/meaning/blink-multilingual-64M-int8/`, 76 MB on disk.
Turning it off deletes it. What the server knows of your notes is kept in memory
only and made anew at every start, so nothing derived from them is left behind.

**Without internet, or behind a proxy** (a proxy setting is not used for this
download): fetch `model.safetensors` and `tokenizer.json` on another machine and
put both into that folder. They must be of the version SpaceLink knows, whose
addresses are at the top of `server/meaning.mjs`. The next request finds and checks them.

### What to know about it

- **How good it is.** Indonesian and English were tried, also a question in one that is
  answered in the other: 118 questions about 160 short notes that we wrote for it. The
  right note was the first in about 6 of 10 and among the first five in about 8 or 9 of 10.
  That is a small test, and not on real notes; `server/testing/meaning-quality/` has it. Indonesian words that
  mean the same were the weakest part. The model knows other languages, which were
  not tried.
- **It compares, it does not understand.** "We use Postgres" and "we no longer use
  Postgres" are nearly the same to it. It always finds something close, so what is
  too far off is not shown.
- **Headings and names help much.** A paragraph counts together with the heading above
  it and the name of its note. With eight facts in a note called `2026-12-24`, the right
  note came first in 4 of 10 questions; with each of them under a heading of its own, in 7
  of 10.
- **Speed and memory.** The first search after a start waits until the notes have been
  read. On the machine it was measured on, 5,000 notes took about a second, and 120 MB of memory with Node or 40 MB with the
  Rust program; for 50,000 notes 11 or 5 seconds, and 340 or 190 MB. A search answers after two
  seconds at the latest, with what it has by then, and the app says
  *Still reading your notes, so some may be missing.*
- **Limits.** Markdown notes only: no canvas, no base, no picture, no PDF. The first
  1 MB of a note. A vault with more than 400,000 paragraphs and list items leaves out
  the notes that have been unchanged the longest.
- **What somebody may not see is not found**, not counted and not named. How long an
  answer takes may tell how big the whole vault is, as with the listing of files.
- **The question is part of the address** (`/api/meaning/search?q=…`). SpaceLink writes
  it down nowhere. A reverse proxy in front of it that logs addresses does, as it does the
  names of notes.

### An older app, or an older server

- **An older server** does not have it, and the app then shows no sign of it. An
  older app never asks.
- **The Node server and the Rust program** share the model, and give the same
  answers in the same order.

---

## AI models: answers from your notes

With a model connected, *Ask your notes* answers a question in sentences, each with the
line of the note it rests on. [ASK.md](ASK.md) is about asking, and
[AI-MODELS.md](AI-MODELS.md) about connecting one, what is sent, and what it costs. **Off
until you connect one**, in the app under **Settings → AI models**. This part is what the
server does with it.

- **The server asks the model, not the app.** The app says which passages of which notes
  fit a question, by path, line and hash. The server reads them itself, with the rights
  of whoever asks, and leaves out what they may not see, what has changed since, and what
  [never leaves](AI-MODELS.md#folders-that-are-never-sent). So no key ever reaches a device.
- **Every quote is looked up** in the passages that were sent before a sentence goes to
  the app. A sentence without a quote that is there is told apart: the app says how many there
  were, and shows them only when asked. So it is with one whose quote leaves out a "not" or is
  crossed out in the note, and with what a model puts behind a sentence without a quote of its own.
- **Each question is looked at again before it goes out**, also when a service was busy and it is sent a
  second time: whether this person may still ask and read those notes, and whether the connection is still
  there. A key you take away is not used once more.
- **Only the access token** may connect a model or change anything about it: not an account,
  not a key, and not an AI that uses your token. An AI may not ask one either.
- **An own program is only reached in your own network**: this computer, `10.…`,
  `172.16.…` to `172.31.…`, `192.168.…`, Tailscale (`100.64.…` to `100.127.…`) and `fc00::/7`.
  The name is looked up before every connection, and the connection goes to the very address that was
  judged. Redirects are not followed, and proxy settings are not used.
- **A program at home is told to answer without thinking first.** What a model thinks counts into the
  room for its answer, and at home that was used up before a word of the answer came. A program that does not know
  that wish is asked once more without it, and its thoughts are never shown.
- **Where a program at home is, only you are told.** A connection you gave no name is called after its
  address, such as *Program at 192.168.1.20*. Everybody else reads *Program at home*.
- **Two answers at a time for one person, four for all.** Closing the app, or **Stop**, ends the request
  to the model at once. What was sent until then is paid for, so it counts, also when no word of an
  answer came.
- **What a service writes about an error is not passed on**, because it can repeat a part of a key or
  of a note. The log gets one line, such as `models: Claude answered 429 (busy)`: no key, no
  question, no note, no address.
- **The Rust program trusts the certificates of your system.** A very small Linux, in a container for example,
  has none, and then no service can be reached. The log says so; installing `ca-certificates` helps.
  A program at home with an `http://` address needs none.

```bash
npm run server -- --models           # what is connected and for what; never a key
npm run server -- --remove-models    # disconnect everything and delete the keys
```

There is no command to connect one: a key typed into a command stays in the history of the shell.

### The two files

Both are beside the accounts file, readable by you alone (`0600`), and never sent to a device.

- **`models.json`** has the connections with their keys, what each is used for, who may ask, the
  folders that are kept back, and the limits. A server that is running notices a change to
  it with the next request, and ends the answers that rested on what is gone. Fields it does not know
  stay in it. When it cannot be read, no model is used, nothing is written over it, and you are
  told where it is.
  **It may not lie in a folder of notes**, where everybody who opens those notes could read the keys. The server
  does not start then, and `--add-account`, `--set-vault`, `--add-ai` and `--add-person` refuse such a folder. If one
  gets into the accounts file by hand while the server runs, its notes are not given out until you change it.
  The file may be a link to another place: `--remove-models` then deletes what it leads to, and the link.
- **`models-use.json`** counts for 62 days: per day, service and person how many questions, and how
  much was read and written. Never what was asked, and no note. A day is one in UTC, so a new one begins at 07:00 in
  Jakarta. When it cannot be read, it is put aside as `models-use.broken.json` and counting begins again.

**Every program that runs under your user can read the keys**, as with most programs that keep one. Make a key
for SpaceLink alone, with a spending limit at the company.

### An older app, or an older server

An older server has no models. The app then finds the passages and says that nothing is sent. An older app
never asks. The Node server and the Rust program use the same files and give the same answers.

---

## Security, plainly

- **Three credentials open the API, and nothing else does.** The access token is
  256 bits of random data, generated on first run and kept in
  `~/.spacelink/server.json` with owner-only permissions. An account's password
  is checked against a salted scrypt hash and exchanged for a per-device session
  that expires after 30 days. A [key](RULES.md) is 256 bits of random data as well,
  made for one person or one AI, and does not expire. Treat all three like
  passwords.
- **The access token may do everything**, and no rule holds for it. Give people
  and AIs on other machines a key or an account, and keep the token for yourself.
- **Whichever it is, it is stored on the device**, in the browser's local
  storage, so the device can reconnect by itself. The password itself is never
  stored — only the session it was exchanged for. A shared or borrowed device
  should be signed out (**Connect to a server → Sign out**), which ends the
  session on the server rather than only forgetting it locally.
- **An account or a key reaches its own folder and no other**, and in it only what
  its rules allow. What it may not see is not in the listing, not in the history,
  not in the change feed, not in what is sent to a model, and a request for it by name is answered like one for a
  note that never was. What is a wall here and what is only a label is
  [in a table](#what-is-a-wall-and-what-is-only-a-label).
- **Only `/api/health` and `/api/auth/login` are open**, and health answers
  nothing but "yes, this is a SpaceLink server" — no vault name, no file list.
  A refused login says the same thing whether or not the address has an account,
  and takes the same time to say it: an address nobody has still pays for a full
  hash, so the delay cannot be read as an answer either.
- **There is no way to create an account or a key over HTTP**, or to change a
  rule. Accounts come from `--add-account` on the host, keys from `--add-person`
  and `--add-ai`, and nothing else. They are changed and removed there too.
- **The page runs no scripts but its own.** Every page the server sends carries this
  header, so that a note holding a script could not run it even if a fault in the app let
  it through:

  ```
  Content-Security-Policy: frame-ancestors 'self'; script-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'none'
  ```

  No other website can show the app inside itself, either. It does not limit where
  pictures come from, nor styles, which the editor and a [look of your own](OWN-LOOK.md)
  need. A proxy that adds a script of its own to the page, for statistics say, finds it
  blocked. When a note holds HTML with something like `onerror=`, the console of the
  browser says that it was stopped: that is the header at work.
- **Plain HTTP on a local network is readable by anything else on that network.**
  For a home Wi-Fi that is usually acceptable; on a café or office network it is
  not. Both tunnel options above give you HTTPS.
- **The token file is readable by you alone** (`0600`), written whole or not
  at all, and tightened on the next start if something left it wider.
- **So are the accounts file**, which holds every password hash and every session
  id, **and the keys file**, which holds the SHA-256 of every key and never a key — same `0600`, same tightening, on every command and every server start.
  It matters most for a file that arrived some other way: restored from a
  backup, unpacked from an archive that did not carry modes, copied under a
  different umask. Such a file used to keep the mode it arrived with until
  somebody happened to sign in, and a server nobody signs in to never writes it.
  `~/.spacelink` itself is `0700` when this server creates it; a folder that was
  already there keeps the mode you gave it.
- **The keys of AI models** are the exception: a service wants the key itself, so
  `~/.spacelink/models.json` holds them as they are. The same `0600`, the same tightening, and never in an
  answer of the server, in its log, or in what a command prints. See [AI models](#ai-models-answers-from-your-notes).
- **Rotate the token** by deleting `~/.spacelink/server.json` and restarting;
  **change a password** with `--set-password`; **take a key away** with
  `--remove-key`. The first signs out every device that uses the token, the second
  every device on that account, the third whoever used that key, which is exactly what you want if one has been lost — including a device that
  is connected right now: an open change stream is asked again every few seconds
  whether its credential still holds, and is closed within seconds of the answer
  becoming no, rather than staying open until the reader happens to close the
  app. The same goes for a request already under way when a session ends, by
  `--set-password`, `--remove-account` or **Sign out**: a save or a rename that
  is still being sent is refused, a download of all the notes is broken off, and
  a sign-in with the old password that was still being checked is refused like
  any wrong one. A device signed out this way is told which of the two things happened —
  "that sign-in is no longer valid, sign in again" rather than "could not reach
  your sync server" — and keeps its address and email, so signing in again is
  one field. That includes a device that is only showing notes and never saves:
  when its change stream is closed it asks the server once whether its sign-in
  still holds, and on a no it says so and stops reconnecting.
- **Old versions of your notes are kept in the folder of notes**, in
  `.spacelink/history/`, readable by you alone. Something deleted from a note is
  still there until it is too old or [erased](#erasing-it). Whoever may read a note
  may read its history too, and nobody else's rules let them see more there. In
  the folder itself nothing is hidden: whoever can open it reads everything. The name an AI goes by there is what
  it says of itself: see
  [What is a wall and what is only a label](#what-is-a-wall-and-what-is-only-a-label).
- **Hidden files and folders, `node_modules`, and anything behind a symlink are
  never listed, served, announced or written to.** A `.obsidian` folder in the
  same vault is left alone, and a link inside the vault is not followed — not
  even one that points back into it — so the listing and the file API always
  agree on what the vault holds, and a link cannot lead a request outside it.
  Exactly what is skipped, so a vault can point at a whole home folder or disk
  without the server walking into the system's own files:
  - anything whose name starts with a dot, at any depth (`.git`, `.obsidian`,
    `.trash`, `.spacelink`, and the old `.spacefore`, among them);
  - `node_modules`, at any depth;
  - folders whose names end in a media library's package extension, at any
    depth: `.photoslibrary`, `.photolibrary`, `.aplibrary`,
    `.migratedaplibrary`, `.musiclibrary`, `.tvlibrary`, `.imovielibrary`,
    `.theater`, `.fcpbundle`, `.logicx`, `.band`;
  - `Library` and `Applications`, **only directly inside the vault**, where a
    home folder keeps them. Anywhere deeper they are ordinary folders of notes:
    `Reading/Library/Dune.md` and `Work/Applications/Offer.md` sync like any
    other note.

---

## Backups

The vault is a folder of Markdown files. Time Machine already covers it. So does
`git init` inside it, or any sync service you already use — the server reads the
folder fresh, so a file restored or changed by something else shows up on every
device within moments.

The history of the notes is in the same folder, so a backup of it has the old
versions too, and one restored brings them back. It is no backup itself: it is on
the same disk as the notes. If you erase the history of a note, the backups made
before still hold it.

The server itself holds no state worth backing up beyond `~/.spacelink` — the
token, the accounts and the keys file if you made any, and `device`, eight characters
that name this PC in the history. A new one is made when it is lost. With AI models connected there is
`models.json` too: it holds their keys, so a backup of it is worth guarding, or leave it out and connect them
again. The language
model in `~/.spacelink/meaning/`, if there is one, can be left out of a backup: it can
be fetched again. If you ran this server when
it was called SpaceFore, `~/.spacefore` is still read when it is the only one
there, so the token and the accounts survive the rename; back up whichever of
the two you have. Losing that file loses the
passwords, not the notes: the folders are still there, and `--add-account`
against the same folder puts the account back. Without the keys file every key
stops working, and each has to be made anew.

---

## If something is wrong

**Every device is suddenly turned away after the rename to SpaceLink.** It
should not happen — `~/.spacefore` is read when `~/.spacelink` does not exist —
but if both are there, the new one wins and holds a different token. Move the
old files across (`mv ~/.spacefore/*.json ~/.spacelink/`) and restart.

**"The path this vault points at is not a folder."** The account's path leads to
a file. Waiting will not help: point the account at a folder with `--set-vault`
([Moving the notes of an account](#moving-the-notes-of-an-account)).
`--add-account` and `--set-vault` both refuse a file at the moment they are run.

**"The folder this vault lives in is not there."** Exactly what it says: that
account's folder has been moved, renamed, or is on a drive that is not mounted.
The server answers `503` rather than reporting an empty vault, because "I cannot
see your notes" and "you have no notes" are not the same sentence. Put the folder
back, or point the account at where it went with `--set-vault`
([Moving the notes of an account](#moving-the-notes-of-an-account)), and it
starts working again by itself — no restart, and no signing in again. A device asked to pair with such
an account is refused in those same words rather than paired and then broken,
and the session that sign-in created is ended again rather than left in
`--list-accounts` as a device that never got in. Its live change feed comes back
too: a folder that is not there when the server tries to watch it is checked
for again, at once and then every few seconds, and so is a folder that goes, or
is replaced by another, while the server runs — a drive unplugged and plugged
back in, a restore from a copy — so the watch is taken again on whatever folder
is at that path now. Changes made while it was away were seen by nothing, so
once the folder is watched again the server ends every device's change stream:
each reconnects within a second or so, lists the vault, and has them.

**"could not watch the vault" or "stopped watching the vault" on stderr.** The
reason is in brackets: a folder the server may not read, or no watches left
(raise `fs.inotify.max_user_watches`, above). Whatever the server can still read
and write it goes on serving, and a change made on one device still reaches the
others; edits made outside the app go unannounced meanwhile. The line is written
once, but the server keeps trying, at least once a minute, and makes every device
catch up when it succeeds. No restart is needed after putting the cause right.

**The app says *History is off*.** The history could not be written, and the
server's stderr says why once: `history cannot be kept for … (EROFS)`. In the
brackets is what the system answered: `ENOSPC` a full disk, `EACCES` or `EROFS` a
folder that may not be written to, `ENOTDIR` something else in the place of
`.spacelink/history` (a link, too: nothing is written through one), `ETIMEDOUT` a
drive that does not answer. Notes are saved as usual meanwhile, and an AI's
changes are refused. No restart is needed after putting it right.

**An AI says that a change was not saved because the history is full.** The old
versions of the last seven days take more than `--history-size` allows, and those
are not dropped. Give it more room and start the server again. What usually fills
it is a program that keeps writing the same big files.

**An AI says that its change waits for approval, and you see nothing waiting.** Look in
the app at **Changes → Waiting**. You see there what is suggested for notes that you
may read, in the folder of notes you are connected to. An older app has no such place:
reload the page, or update the app.

**A change says that the text before is not known.** It was made outside
SpaceLink before the file had been looked at once: in the first moments after a
folder was opened, or to an attachment, or to a file over 1 MiB. It cannot be
undone; the next one can.

**A device says it cannot reach the server.** Check the server is running, that
it was started with `--host 0.0.0.0` if the device is not the same machine, and
that macOS is not blocking incoming connections (*System Settings → Network →
Firewall*).

**"That token was not accepted."** Copy it again from the server's output. If it is
a key, beginning with `slk_`, look with `--list-keys` whether it was taken away;
it cannot be shown again, so make a new one. If you
have deleted `~/.spacelink/server.json` at some point, the token changed and
every device needs pairing again. A newline or a space picked up with the paste
is not the problem: both ends trim what they are given.

**The server started, but on a token nobody handed out.** `--token "$MY_TOKEN"`
with the variable unset is an empty string, not a missing option. That used to
be ignored, and the stored token in `~/.spacelink/server.json` was used and
announced instead, while every device was configured with the one that was meant
to be passed. It is now refused, with the reason.

**"That sign-in is no longer valid."** The session expired, or somebody ran
`--set-password` on that account, which ends every session. Sign in again. If
that is refused with the right password, `--list-accounts` on the host says
whether the account is still there.

**"That email and password do not match an account."** The same answer covers a
wrong password and an address with no account, on purpose. `--list-accounts` on
the host says which addresses exist; `--set-password` sets a new one.

**"Too many attempts. Try again in 60s."** A run of wrong passwords is slowed
down. Wait the seconds it names — a correct password clears the run, and nothing
is locked. It counts the address being signed in to *and* where the attempt came
from, so behind a tunnel — where every device shares one address — a housemate
guessing at their own password can use up part of the same budget.

**"This server does not use accounts."** It was started without any, so the
access token is the way in. Make one with `--add-account` and restart if you
would rather sign in.

**`--list-accounts` says entries had to be left out.** The file holds
something that is not an account or a session — `null` where a record was
deleted, a bare address where a record was meant. Nothing this server writes
produces those; a hand edit, or two backups merged, does. They could never have
matched anything, so they are left out and the rest is listed; the next command
that writes the file will not write them back. Before this they were read as
records, and the reader was whatever touched one first: the listing stopped on
`Cannot read properties of null` and printed no accounts at all, or every
signed-in device got a 500 on every request.

**"You are not allowed to change …"** Whoever says so has [rules](RULES.md) that
leave this folder to be read only, or to nobody. `--list-keys` shows them, for an
account `--list-accounts`, and `--set-access` changes them. The answer is the same
for a note that is not there. Somebody was typing when the rule changed? What they
typed is still in their window, with *Copy* and *Save as another note…*.

**Everybody with a key gets an error, and AI apps too, but the token works.** The
keys file cannot be read or is not valid JSON, after an edit by hand for
instance. Which rules there are is not known then, so nobody who might have some is
let in. The server names the file and the reason on stderr. It is read again as
soon as it is put right, without a restart.

**The server refuses to start, naming the accounts file.** The path it was
given exists and cannot be read — a mistyped `--accounts`, a folder in the path
that turned into a file, a file that is not valid JSON or whose accounts or
sessions are not a list. It is said here rather
than to every device, which used to hear it as "that email and password do not
match an account" while every signed-in device was told its session had ended.
A file that is simply *not there* is not an error: that is a server with no
accounts, which is how most of them run.

**Changes are not appearing on the other device.** Each device holds an open
connection for changes. Phones and sleeping laptops drop it and reconnect on
wake, then catch up on whatever changed while they were away — give it a few
seconds after unlocking (the retry waits up to 30 seconds after a long outage).
If it persists, reload the page.

A connection can also die without either end being told: a laptop that slept,
Wi-Fi that roamed to another access point, a router or NAT that forgot the
connection, a Tailscale path that changed. Nothing reports an error, so the
server sends a heartbeat on every stream — as it opens and every 25 seconds —
and the app treats a stream it has not heard from for 62.5 seconds (two and a
half beats) as dead: it closes it, reconnects, and catches up. When the page is
shown again or the network comes back, a stream already past that is replaced
at once, and a reconnect waiting out its back-off goes straight away. An older
server without the heartbeat is left alone: its streams behave as they always
did.

**"The model could not be fetched from huggingface.co."** The server, not your
device, fetches it, so it is the server's machine that needs the internet. What
has arrived is kept, and *Try again* goes on from there. Where that address is
blocked, [put the two files there by hand](#what-is-fetched-and-what-is-not-sent).

**"The model's files are damaged."** They are not the ones SpaceLink knows, or the
disk no longer reads them. Turn search by meaning off and on again, and they are fetched
anew. The ordinary search is not touched by any of this.

**"The model is in use by another program."** On Windows a file that is open
cannot be deleted, and an AI app that works while SpaceLink is closed opens it too. Close
the AI app and turn it off again.

**"The file models.json cannot be read, so no AI model is used."** Somebody changed it by
hand, or a newer SpaceLink wrote it. It is left as it is. Put it right, or run
`--remove-models` and connect the model again. What a model itself has to say is in
[AI-MODELS.md](AI-MODELS.md#if-something-is-wrong).

**"This model does not run in your network any more, but at Ollama."** The name in Ollama
leads to a model of its cloud now. Nothing was sent. Choose another one, or choose it again if you
agree to that.

**A first visit shows sample notes and not the form.** The app asks the server whether it
is one and waits a second and a half for the answer; after that it shows the demo. Click
the vault name in the bottom-left corner and choose **Connect to a server**. The form also
stays away in a browser that has opened something at this address before.

**"Open in new window" does nothing.** The browser held the window back. Allow pop-up
windows for the address of the server, and try again.

**The app will not load at all.** The server serves the build in `dist/`. Run
`npm run build` and start it again.

---

## Working on the server

The server is plain JavaScript with JSDoc types, and `npm run build` typechecks
it — `tsconfig.server.json` covers `server/` and `scripts/` beside the app's own
project, at the same `strict` the app uses. It was not always so: every file
here opened with `// @ts-check` while nothing ever ran a checker over the folder,
and `parseArgs` had a hand-written `@returns` listing nine fields for a function
that returned fourteen. The five it had fallen behind on were the account
options, so every use of `--accounts`, `--add-account`, `--set-password`,
`--list-accounts` and `--password` was a type error nobody could see.

The tests are not in that project. They are checked by being run.

### Testing another build of the server

The tests that reach the server over HTTP, or run its command line, get it
from `server/testing/serverUnderTest.mjs`. Normally that builds the server in
the test process, as it always has. With `SPACELINK_SERVER_CMD` set to a
command line — `/path/to/spacelink-server`, or `node server/index.mjs` — every
one of them starts that program instead and reads where it is from its
`--print-ready` line, so a port of the server can be held to the same tests as
the original:

```
SPACELINK_SERVER_CMD=/path/to/spacelink-server npm run test:server-black-box
```

Left unset, `npm run test:server-black-box` runs this repository's own server as
a program, which is what any other build has to match. A JSON array of strings
is taken in place of a command line, for a path a shell would need quoting for.
The few tests that can only work in the test process — they call the store or
the argument parser directly, or reach into the server's own objects — are
skipped, each with the reason in its name. `e2e/08-sync-server.mjs`,
and every later one that has a server, take the same variable.

Two more variables are for the tests of
[search by meaning](#search-by-meaning-finding-a-note-that-uses-other-words).
`SPACELINK_MEANING_MANIFEST` names a file that describes another model, which may then
come from this machine; the tests make a tiny one, so none of them needs the internet. Do
not set it on a server you use. `SPACELINK_MEANING_HOST` names a program around the
engine of the other build, to hold the two against each other:
[rust-port/meaning.md](rust-port/meaning.md#8-testing).

No test asks a real AI model. `SPACELINK_MODELS_AT`, an address `http://127.0.0.1:<port>`, is where
the server finds a made-up one instead of the three services: Claude under `/claude`, OpenAI
under `/openai`, Gemini under `/gemini` (`server/testing/modelUnderTest.mjs`). With any other
value, also an empty one, no service is asked at all. Do not set it on a server you use.

Every server the harness starts gets a home folder of its own, so a test run
never writes `~/.spacelink/runtime.json` or creates `~/.spacelink` on the
machine running it. Two flags exist for it, and are ordinary flags besides:

| | |
| --- | --- |
| `--dist <dir>` | the built web app to serve. The default is the `dist` folder beside `server/`, where `npm run build` puts it; the tests point it at a folder that is not there |
| `--accounts ""` | an empty value turns accounts off: sign-in answers `404` and the server is reached with the access token alone, as one started before accounts existed |

---

## The API, briefly

For anything you might want to script against. Every endpoint but `/api/health`
and `/api/auth/login` needs `Authorization: Bearer <token>` — either the
server's access token, a session from signing in, or a [key](RULES.md). Which one it
is decides which vault the request reaches, and which rules hold for it: whatever
follows, the answer leaves out what the caller may not see. `403`, `You are not
allowed to change "Private/x.md".`, is the answer to a change of what they may not
change, whether or not there is such a file.

| | |
| --- | --- |
| `GET /api/health` | `{ ok, service }` — open, and says nothing else |
| `POST /api/auth/login` | `{ email, password }` → `{ token, email, vault }`. The token is this device's session. `401` for a wrong password *and* for an address with no account — identical byte for byte, and deliberately identical in how long it takes, so neither the message nor the delay says which addresses exist. `429` after a run of wrong guesses, with `Retry-After`. `404` on a server that has no accounts |
| `POST /api/auth/logout` | end the session in the `Authorization` header — that device only, not the account's others. Always `200`, whether or not there was one |
| `GET /api/auth/me` | `{ signedIn, email, vault }` for whatever credential was presented |
| `GET /api/vault` | the vault's name, and an `id` for its folder that is the same at every address and for every sign-in (a hash of the folder's inode and the time it was made; left out where the disk keeps no such time). A device with text it could not save compares it before saving that text into the vault it opened next. Checks the folder as well as naming it, so a device deciding whether to keep a pairing is not told yes about a vault the server cannot read — `503` when it is missing. Also `features` (`["history", "proposals", "access", "meaning", "models"]`: ask for each by its name; `meaning` and `models` say that the server knows them, not that they are on), `you` (who the credential is: `{ kind, id, name, via }`), `access` (what the caller may do, `[{ folder, access }]`, without the folders they may not see: [RULES.md](RULES.md#exactly-how-a-rule-is-read)) and `history` (`{ working, days, problem?, older? }`; `older` is `true` while another PC with SpaceLink 0.5 or older keeps the same folder, and only a person without rules is told); an older server has none of them |
| `GET /api/files` | every file with size, mtime and a SHA-256 of its contents |
| `GET /api/bundle` | every note's text in one streamed response, as newline-delimited JSON. This is what a device uses to open the vault — one request rather than one per note. Each note's hash is the hash of the text on the same line, read at the same moment, so a note saved by another device while the bundle is on its way arrives with its new text *and* its new hash. A session that ends meanwhile breaks the response off |
| `GET /api/file?path=…` | the file; `ETag` is its hash |
| `PUT /api/file?path=…` | write it → `{ path, hash, mtime, changed }`. `If-Match: "<hash>"` makes it conditional; `If-Match: *` means create-only. A mismatch is `409` with the current hash. Writes to one file run one at a time, so two devices saving against the same hash at the same moment get one `200` and one `409`, never two `200`s. A body identical to what the file already holds is a `200` whatever `If-Match` says — that is a retried save whose first answer was lost, and nothing can be lost by accepting it — and, having changed nothing, it is not announced to other devices. The credential is checked again once the body has arrived: `401`, and nothing written, when the session has ended meanwhile. A rename does the same |
| `DELETE /api/file?path=…` | remove it. `If-Match: "<hash>"` makes it conditional exactly as for `PUT`: a file that no longer has that hash is left alone and the answer is `409` with the current hash. Without the header (or with `If-Match: *`) it removes whatever is there |
| `POST /api/rename` | `{ from, to }`. `If-Match: "<hash>"` makes it conditional on what `from` holds, exactly as for `DELETE`; a file that cannot be read has no hash and is left alone. A name that is taken is a `409` first, with an empty `currentHash`. What is [never sent](AI-MODELS.md#folders-that-are-never-sent) to a service stays so under its new name: that goes on the list before the file moves, and when the list cannot be written, the answer is `500` and nothing has moved |
| `GET /api/history` | `{ entries, next }`, the changes to the vault, newest first. All of these may be left out: `path` (one file, under its earlier names too), `actor` (an `id`), `kind` (`person`, `ai` or `outside`), `session`, `since` and `until` (milliseconds), `limit` (1 to 500, default 100) and `before` (the `next` of the page before). An entry has `id`, `time`, `action` (`create`, `edit`, `remove` or `rename`), `path`, `from` for a rename, `actor`, `why` (the reason given with it) and `task` (the note of the task it was made for) where there are any, the hashes `before` and `after`, `textKept` (whether the text before is still there) and `undone`. `task` is left out for somebody who may not read that note. A question it cannot read is a `400`, a history that cannot be read a `503` |
| `GET /api/history/text?id=…&side=before` | the text before that change, or `after` it, byte for byte. `404` when there is no such change, `410` when the text is no longer kept |
| `POST /api/history/forget` | `{ path }` → `{ path, forgotten }`, the number of entries erased. `403` for an AI |
| `GET /api/proposals` | `{ proposals, next, waiting }`, what AIs [suggested](RULES.md#ask-me-first), newest first, and how many wait. May be left out: `state` (`waiting` or `settled`), `path`, `limit` and `before`, as for the history. A suggestion has `id`, `time`, `action`, `path`, `from` for a rename, `actor`, `session`, `why` and `task` as in the history, `state`, and the hashes `base` (the text it was made on; for a rename what the file held, whatever its size) and `after`. One that was decided also has `result` (`accepted`, `rejected` or `withdrawn`), `settledAt`, `by`, `reason` and `entry`, the change in the history. An AI gets its own and no others |
| `GET /api/proposals/text?id=…&side=base` | the text the suggestion was made on, or `after` it, byte for byte. `404`, `There is no such suggestion.`, also for one the caller may not see |
| `POST /api/proposals/settle` | `{ id, result, reason? }`. A person who may change the note sends `rejected`, with up to 500 characters of `reason` for the AI. The AI itself sends `withdrawn`. `409` when it was decided already. Accepting has no request of its own: see `X-SpaceLink-Proposal` below |
| `GET /api/meaning` | [search by meaning](#search-by-meaning-finding-a-note-that-uses-other-words): `{ state, model, licence, from, bytes, mayChange }`. `state` is `off`, `downloading` (with `received`, in bytes), `building` or `ready` (with `indexed` and `total`, the notes read and all of them, but not for a caller from whom a folder is hidden), or `failed` (with `error`, a sentence). With the model there, asking starts the reading of the notes |
| `POST /api/meaning` | `{ "on": true }` or `{ "on": false }` → the same answer. `202` when a download begins, otherwise `200`. `403` for everybody but the access token itself |
| `GET /api/meaning/search?q=…` | `{ complete, hits }`, the notes closest in meaning, the closest first. A hit has `path`, `line` (the place in it, counted from 1), `score` (1 is the same) and `hash`, the text that line belongs to. `limit` is 1 to 200, 20 when left out; of `q` the first 1,000 characters count. There is always a closest note: the app shows those from 0.25 up. `complete` is `false` while notes are still being read. `409` when it is off, `503` with a sentence when it does not work |
| `GET /api/meaning/related?path=…` | the same for a whole note: `{ complete, hits }`, a hit being `path` and `score`. `404` for a note that is not there, and in the same words for one the caller may not see |
| `GET /api/models` | [AI models](#ai-models-answers-from-your-notes): `{ mayChange, mayUse, limitReached, uses }`. A use, `answer`, `look` or `listen`, is `{ on: false }` or `{ on, service, company, model, outside }`, for the owner also with the `connection` it runs over. The owner also gets `connections` (with `hasKey`, never a key), `who`, `keep`, `keepHidden`, `hidden`, `limit`, `used`, `hours`, `heard` and `a`, about what one question takes. `mayChange` is `true` for the access token alone, and every request below but `ask` is a `403` for everybody else |
| `POST /api/models` | `{ uses?, who?, keep?, keepAdd?, keepRemove?, keepHidden?, knowsHidden?, limit?, hours? }`, each as above → the same answer. All of it is kept or none. `keepAdd` and `keepRemove` are folders to put on `keep` and to take off it. Use them instead of the whole list, which would undo what another window did meanwhile. Before a use that sends notes outside is turned on, `knowsHidden` has to be the list of `hidden` as it is now, else `409` with that list |
| `POST /api/models/connections` | `{ kind, name?, key?, address?, window? }`, `kind` being `claude`, `openai`, `gemini` or `own` → `201` with `{ connection, models, usual }`. It is kept only when the list of models came; `502` with `why` and `error` when it did not. Eight at most |
| `POST /api/models/connections/<id>` | `{ name?, key?, address?, window?, keptTo? }` → as `GET /api/models`. Another address forgets the key, unless the same request brings one. `409` when it was changed or removed by another request while this one was tried: look at it again |
| `DELETE /api/models/connections/<id>` | removes it with its key, and turns off what ran over it |
| `GET /api/models/connections/<id>/models` | `{ models, usual }` |
| `POST /api/models/try` | `{ connection, model, use }` → `{ ok, ms, read, written, window? }`, or `502` with `why` and `error`. It sends a line of its own and no note |
| `POST /api/models/ask` | `{ question, earlier?, passages, replaced?, disagree?, company? }`. `passages` is 1 to 24 times `{ path, hash, from, to }`, lines counted from 1. `company` is the one whoever asks was told of, empty for none: it is not sent to another one. The answer is a stream of events: `start` (which passages were `sent`, `kept` back, `gone` or `cut`, and who is asked), `sentence` (`{ text, sources, numbers }`, a source being `{ passage, line, to, quote }`), `left` for a sentence that was held back, `again` when another model began anew, and at the end one `end` or one `failed`. `end` has `found` (`yes`, `partly` or `no`), `missing`, `read`, `written`, `counted`, and where it is so `model` (another one wrote it), `short` (it ran out of room) or `unmatched` (sentences came, and none had a quote that is in the notes). `: wait` every 15 seconds. `403` for an AI, `409` when there is no model or nothing to send, or it would go to another company than was said, `429` when too much is asked at once or the limit for the day is reached |
| `GET /api/models/use?days=…` | `{ today, limit, used, running, rows }`, what was used, 1 to 62 days, 31 when left out |
| `GET /api/events` | server-sent events as the vault changes. Takes `?token=` because `EventSource` cannot send headers — the same credential the header door takes, surrounding whitespace and all, so a token pasted with a newline is not accepted everywhere else and refused here. The credential is re-checked every five seconds while the stream is open, so revoking it closes the stream rather than only refusing the next request. The stream opens with the comment `: connected`, then carries one `data: <json>` message per change and a heartbeat, `event: ping` / `data: {}`, as it opens and every 25 seconds — a named event, so a client listening with `onmessage` never sees it, while one listening for `ping` can tell a quiet stream from a dead one (see "Changes are not appearing on the other device" above). After the message of a change comes a second named event, `event: history`, with the `id`, `action`, `path` and `actor` of its entry in the history. `event: proposal` tells of a suggestion that was made or decided: its `id`, `path` and `state` |

What a script changes is put down in the history to whoever's credential it
uses. These headers, sent with a change, say more:

| | |
| --- | --- |
| `X-SpaceLink-Actor` | the id of an AI app, such as `claude-code` (small letters, digits and `-`, up to 40). It makes the change an AI's, with what that costs: an AI may not erase history, and its change is refused when it cannot be kept. It can only take rights away, never give any: the [rules](RULES.md) of that app hold on top of those of the credential. Send it with every request, reading included, since what a request does not say it is, it is not held to. With an AI's own key it is ignored: the key's name stands |
| `X-SpaceLink-Actor-Name` | the name to show for it, percent-encoded |
| `X-SpaceLink-Session` | anything an AI groups its changes by (letters, digits, `_` and `-`, up to 64), so that they can be undone together |
| `X-SpaceLink-Why` | the reason, percent-encoded, up to 300 characters; more is cut, and a line break becomes a space. It is kept with the change, or with the suggestion and then with the change that comes of it. A person's too |
| `X-SpaceLink-Task` | the path of the task it is made for, percent-encoded. Whether there is such a note is not looked at |
| `X-SpaceLink-Device` | the name of the device, for a person's change made with the access token |
| `X-SpaceLink-Undo`, `X-SpaceLink-Restore` | the `id` of the change this one takes back (up to 100, with commas between), or of the one whose text it puts back. The server does not undo anything itself: the app works out the new text and saves it with an ordinary `PUT`. Only a person's are heeded |
| `X-SpaceLink-Proposal` | the `id` of the suggestion this change accepts. Send it with the change itself: a `PUT` whose body is the text you agree to, which may be another than was suggested, a `DELETE`, or a `POST /api/rename`, with `If-Match` as always. For a rename too: an AI that may write where the file is can change it while the suggestion waits, so send the hash of the text you looked at. The change is then the AI's, `approvedBy` you, and `edited` when what you saved is not word for word what was suggested. `400` when the suggestion is about another note, `409` when it was decided already; a `409` with `currentHash` is about the note, and leaves the suggestion waiting. Only a person's is heeded |

Writes are atomic: the file is written beside the target and moved into place, so
an interrupted save leaves the previous version whole rather than a truncated
file.

A path may be spelled with backslashes, doubled slashes or `./`; the server
resolves it, and the answer, and the event every device receives, name the file
the way `/api/files` does — once, tagged with the `X-SpaceLink-Client` of the
device that made the change. The app makes up a new one each time it opens a
vault, so two windows on one computer are two clients and hear each other's
saves. A name too long for the disk (255 bytes, which is
about 85 CJK characters), and a file and a folder of the same name created at the
same moment, are a `400` with a sentence, not a `500`.

Stopping the server (`Ctrl-C`, `SIGTERM`) ends every open change stream first, so
it exits at once rather than waiting on connected devices; they reconnect, and
catch up, when it is back.

Content hashes are remembered against each file's size and mtime, so listing a
vault does not re-read every byte of it. A file whose size and mtime both match
what was seen last time keeps its hash; anything else is read again. The bytes behind
a hash, and the size and mtime it is filed under, are always read through one
open file, so a save landing in the middle of a read cannot leave one version's
hash filed under the next version's size and mtime.
