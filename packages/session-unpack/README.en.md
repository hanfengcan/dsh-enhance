# dsh-enhance-session-unpack (Session unpack)

A model-facing `unpack_session` tool that unpacks one dsh Session into a readable directory:
`transcript.md` + `session.jsonl` + `meta.json` — **reading only the part you ask for**, instead of pushing
a whole conversation into the context.

It is the second component of the [dsh-enhance](../../README.en.md) bundle, independent of *Automation
task* and *Reply alerts*: turning it off leaves the other two working.

[中文](./README.md) | English

---

## What it is for

A dsh Session lives on disk as an append-only log: `session.v4.jsonl.zstd`, a container of concatenated
Zstandard frames, one frame per durable append, one JSON event per line. Node's own
`zstdDecompressSync` decodes only the *first* frame of such a file (a 249-byte header), so a plain
unpacker gets nothing. The session may also not be in front of you: it may live in another installation,
be an exported ZIP, or be the tail of a long conversation the current session cannot see.

`unpack_session` takes either a dsh installation/home directory plus a session id, or one artifact file
(a `session.vN.jsonl.zstd` log, a `session.vN.jsonl` log, or an exported `.zip`), and writes:

| File | Content |
| --- | --- |
| `transcript.md` | The conversation as Markdown, in the shipped renderer's shape (user messages quoted, tool calls and results folded into `<details>`, each turn's closing reply laid out flat). |
| `session.jsonl` | The event stream. **Only the exported turns by default** (`fullEvents` asks for the whole session). |
| `meta.json` | Session id, title, source path, turn and event counts, the exported range, the anchor, export time. |

## Three concepts first

Otherwise the parameters read like jargon:

- **Turn**: one question plus the answer to it is **one turn**. You can see them one by one in dsh's
  **trail view**: turn 1 is the round in which you said your first sentence. Turn numbers count from one, and a
  turn that said nothing takes no number but keeps its own — so turn 12 on screen may sit right next to turn 14.
- **Event**: one JSON line of the log. A turn is made of several of them (the question, the answer, the tool
  calls, the tool results…).
- **Anchor (`from`)**: a **fragment** of a sentence. The tool finds the first user message that contains the
  fragment, and **that turn** becomes the first exported turn. A **turn number** works as well — as a number or
  as a text.

## How to use it

### Unpack a session

**Leave `source` out** — it defaults to the home of the **dsh that is running right now**:

```
unpack_session(session="98c50cd6-…")
```

The session id works with or without the `session-` prefix: `session-98c50cd6-…` and `98c50cd6-…` are the
same session.

To read another installation, name its home (an installation directory works too — the plugin looks for the
`sessions` folder under it):

```
unpack_session(source="C:/Users/me/.dsh", session="session-98c50cd6-…")
```

Without the id, a title picks the session (**only when exactly one matches**; several matches are reported
with their candidates):

```
unpack_session(title="看下拉结构")
```

An exported zip works as well:

```
unpack_session(source="D:/exports/session.zip")
```

### Read only the part you need

This is where the context is saved. The parameters, one real example each:

| Parameter | What it does | Example |
| --- | --- | --- |
| `source` | **Optional**: defaults to the home of the dsh that is running. Otherwise a dsh installation directory, a dsh home directory, **one session directory**, or one session artifact file (`session.vN.jsonl.zstd` / `session.vN.jsonl` / an exported `.zip`) | `source="E:/dsh-desktop-portable"` |
| `session` | The session id, required when the source is a home directory. The **`session-` prefix is optional** | `session="98c50cd6-…"` |
| `title` | Pick the session by its title instead of its id (unique match only) | `title="看下拉结构"` |
| `from` | The start: a piece of **user message text**, or a **turn number** (as a number or as a text). The turn that holds it is the first exported turn | `from="你关闭弹窗，然后使用探照灯"` / `from=12` |
| `to` | The end: a **turn number**, included. Without one the export runs to the end of the session | `to=15` |
| `lastTurns` | Only the **last few turns** | `lastTurns=3` |
| `since` | Only the turns **at or after** a moment. Write it the way the outline writes it — the **local time** (`YYYY-MM-DD HH:mm`) — or as epoch milliseconds | `since="2026-10-09 11:35"` / `since=1793533395000` |
| `maxTurns` | Only this many turns, counted from the start | `maxTurns=5` |
| `outline` | Write a **table of contents** first — one line per turn (number / time / what was asked) — and decide afterwards. The time is the **local time**, ready to be handed back to `since` | `outline=true` |
| `skipTools` | Leave the tool calls and their results out, keep the conversation only. Tool output is often long and useless | `skipTools=true` |
| `maxChars` | Keep at most this many characters per message, cut the rest | `maxChars=2000` |
| `fullEvents` | Write the **whole** event stream into `session.jsonl` (by default only the exported turns) | `fullEvents=true` |
| `out` | The output directory. Defaults to `%TMP%\dsh-session-unpack\<session-id>` | `out="D:/tmp/his"` |

Common combinations:

```
# only the last 3 turns, without the tool calls
unpack_session(session="98c50cd6-…", lastTurns=3, skipTools=true)

# a table of contents first, then turns 12 to 15
unpack_session(session="98c50cd6-…", outline=true)
unpack_session(session="98c50cd6-…", from=12, to=15)

# from one sentence on, five turns at most
unpack_session(session="98c50cd6-…", from="名称 这个下拉", maxTurns=5)
```

How the range is worked out: the start is the **latest** of `from` / `lastTurns` / `since`, the end is the
**earliest** of `to` / `maxTurns`. Turn numbers are always the **real numbers of the log** — the ones on
screen, not "the n-th turn that said something". The `range` in `meta.json` says which turns this export
covered:

```json
"range": { "startTurn": 12, "endTurn": 15, "turns": 4, "totalTurns": 48 }
```

The source may be `<dir>/sessions` or `<dir>/home/sessions`; the log lives at
`<home>/sessions/<workspace-slug>/<session-id>/session.vN.jsonl.zstd`, and the newest generation wins. A
**session directory** works as a source on its own (`<home>/sessions/<slug>/session-<id>`) — that directory
*is* the session.

A ZIP works as well: the archive the shipped "export session log" produces holds a **plain**
`session.vN.jsonl`, while a ZIP of the session folder **assembled by hand** holds the **compressed**
`session.vN.jsonl.zstd` — both are read. When the archive holds several generations, the newest one
wins.

## Where the home comes from

When `source` is left out, the plugin finds the home in **dsh's own order of precedence**:

1. the `dshHome` field of this plugin's configuration;
2. the home of the **dsh that is running right now** (the `dshHomePath` on the root context, which is
   `$DSH_HOME` > `~/.dsh`);
3. `$DSH_HOME`;
4. `~/.dsh`.

With several dsh installations side by side, point this plugin at one of them — in the profile's
`cordis.patch.yml`:

```yaml
- id: dsh-enhance-session-unpack
  name: 'dsh-enhance-session-unpack'
  config:
    dshHome: 'E:/dsh-desktop-portable/home'
```

The configured `dshHome` only changes the **default** home; a `source` given explicitly still wins.

## Reading outside the workspace asks first

The tool resolves the artifact path, asks the user through `ctx.approval.request`, and only then reads
a byte. No question is asked when the deployment runs with full access, when the artifact is inside the
session's workspace, or when the artifact is inside a directory the deployment granted on purpose
(`--add-dir` / `additionalWritableRoots`). A session whose approval policy is `never` cannot use the tool
— it says so instead of reading quietly.

## What it is made of

| Part | Responsibility |
| --- | --- |
| `src/session-unpack/frames.js` | Zstandard frame boundary scan and per-frame decoding |
| `src/session-unpack/zip.js` | ZIP central directory parsing and entry reading |
| `src/session-unpack/paths.js` | Locating the home directory and the session log |
| `src/session-unpack/catalog.js` | The session catalog: listing sessions, picking one by title, reading a log's summary |
| `src/session-unpack/log.js` | Artifact reading and event parsing |
| `src/session-unpack/transcript.js` | Event stream → turns, range resolution, transcript and outline rendering |
| `src/session-unpack/artifacts.js` | Writing the three artifacts |
| `src/index.js` | Host entry: registers `unpack_session` through `ctx.tools.register`, and the approval for reading outside the workspace |

Decisions worth naming:

- **The Zstandard frame boundaries are walked in the byte stream** (the frame header states its layout and
  each block header states its size) and each frame is then decompressed on its own. The shipped
  `session-persistence-jsonl` does the same kind of pure byte scan.
- **Unpacking never keeps the Host busy**: the per-frame decompression runs on `node:zlib`'s async
  interface (in the libuv thread pool), and event parsing and transcript rendering hand the event loop
  back every 200 events / 50 turns.
- **The call is cancellable**: the signal is checked between two frames and between two batches of
  events; an aborted call throws `AbortError` and **leaves no half-written directory behind** (the
  directory is created once all artifacts are ready).
- **The ZIP reader is its own**: end-of-central-directory record, central directory and local headers,
  with async `inflateRaw` for deflate entries; **ZIP64 archives are reported as unsupported** rather
  than guessed at. The log entry inside may be plain text or a compressed `.jsonl.zstd` — the latter
  goes through the same frame decoding as a log on disk.
- **The Host half imports no Harness package at all** (`ctx.tools.register` takes a plain object, and
  every format is read with Node's own zlib).
- **Only the wanted part is read**: `session.jsonl` holds the exported turns (the whole session only with
  `fullEvents`), and `transcript.md` is cut to the same range. The model reads exactly as much as it asked
  for — the context is saved in the artifacts, not in the prompt.
- **A turn knows its event range**: each turn says which slice of the event stream belongs to it, so a range
  trims the transcript and the raw events alike.
- **Listing the sessions does not decode every log**: a compressed log is decoded frame by frame and the
  walk stops at the frame that carries the title; when the title does not match, the candidates are listed
  and the caller picks.
- **Artifacts land in a temporary directory by default**: the user's repository stays clean; `out` can
  override that.
- **The source may be left out**: it defaults to the home of the dsh that is running, so the model has no
  path to guess; the `session-` prefix of a session id is optional and a session directory works as a
  source on its own — the three places a reader is most likely to guess wrong are all covered.
- **Reading outside the workspace always asks first**, even when the target path looks harmless (it has
  to be an artifact that yields a session).

## Host contracts it depends on

- `ctx.tools.register`, to register the tool;
- `ctx.approval`, for reading outside the workspace;
- `ctx.dshHomePath`, for the home of the running dsh (optional — `$DSH_HOME` and `~/.dsh` are the
  fallback).

## Build and test

```sh
cd packages/session-unpack
npm install
npm run bundle          # output in lib/ (not tracked)
```

The tests live in the repository root:

```sh
node --test tests/host-session-unpack.mjs      # the unpacking itself
node --test tests/host-tool-registration.mjs   # registration and approval order
```

`host-session-unpack.mjs` builds three artifacts on disk (multi-frame zstd / plain jsonl / zip) and
covers the frame scan and decoding, the installation-directory lookup, the transcript rendering, the
anchor (a fragment and a turn number), a missing anchor, the three artifacts, the zip export,
**a compressed log inside a zip**, **the newest generation winning inside a zip**, the plain
jsonl, plus **stopping on cancellation** and **the event loop still running while unpacking**,
and the range: **only the last turns**, **stopping at a turn**, **the event stream holding only the
exported turns**, **`fullEvents` for the whole session**, **the outline mode**, **leaving the tool calls
out**, **cutting a long message short**, **picking one by title**, **an empty range refused** and
**a session without a turn**,
plus the turn numbers: **a turn number as a number**, **a turn number as a text**, **a turn number the
session does not have**, and **a moment copied off the outline and handed back**.

`host-tool-registration.mjs` drives the registered tool through a fake context and covers the
registration shape, **asking before reading outside the workspace**, the no-question cases (inside the
workspace, full access, a granted directory), and no artifacts left behind after a refusal,
plus **unpacking a session by its title**, **refusing an id and a title together**,
**leaving the source out to read the home of the running dsh**, **a session id without the `session-`
prefix**, **a session directory used as the source**, **the configured `dshHome` beating the running one**,
**the anchor and the moment taking a text or a number**, and **a turn number as a number reaching the
exported range**.

## License

MIT
