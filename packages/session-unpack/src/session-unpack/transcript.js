/**
 * The Markdown transcript of a dsh Session.
 *
 * The transcript is what a model reads: the user messages are quoted, the tool
 * calls and their results are collapsed, and the closing reply of every turn
 * stands on its own.
 * @module dsh-enhance/session-unpack/transcript
 */

/**
 * How many events are processed between two yields to the event loop.
 */
const EVENTS_PER_YIELD = 200

/**
 * How many turns are rendered between two yields to the event loop.
 */
const TURNS_PER_YIELD = 50

/**
 * Give the event loop a turn, so a long transcript does not keep the Host busy.
 */
function yieldToEventLoop() {
  return new Promise(resolve => { setImmediate(resolve) })
}

/**
 * The text of one message's content blocks.
 * @param content - the message content blocks.
 * @returns the readable text.
 */
function visibleContent(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string' && block.text !== '') parts.push(block.text)
    else if (block.type === 'image') parts.push(imageLabel(block.attachment))
    else if (block.type === 'file') parts.push(fileLabel(block.attachment))
  }
  return parts.join('\n\n')
}

/**
 * The label one image attachment gets in a transcript.
 * @param attachment - the attachment reference.
 * @returns the label.
 */
function imageLabel(attachment) {
  const reference = attachment ?? {}
  return `[Image: ${labelName(reference.name)} (${String(reference.width)}×${String(reference.height)}, ${String(reference.bytes)} bytes)]`
}

/**
 * The label one file attachment gets in a transcript.
 * @param attachment - the attachment reference.
 * @returns the label.
 */
function fileLabel(attachment) {
  const reference = attachment ?? {}
  return `[File: ${labelName(reference.name)} (${String(reference.bytes)} bytes)]`
}

/**
 * The attachment name a label shows.
 * @param name - the attachment name.
 * @returns a safe label name.
 */
function labelName(name) {
  const normalized = typeof name === 'string' ? name.replace(/\s+/gu, ' ').replace(/\]/gu, '\\]').trim() : ''
  return normalized === '' ? 'attachment' : normalized
}

/**
 * Quote one user message the way the shipped Session log does.
 * @param text - the message text.
 * @returns the quoted block.
 */
function quote(text) {
  const normalized = text.replace(/\r\n?/gu, '\n').replace(/\n+$/u, '')
  return normalized.split('\n').map(line => (line === '' ? '>' : `> ${line}`)).join('\n')
}

/**
 * Fence one block of text, widening the fence past any fence it contains.
 * @param text - the text to fence.
 * @param language - the fence's language tag.
 * @returns the fenced block.
 */
function fenced(text, language = '') {
  const content = text.replace(/\n+$/u, '')
  let longest = 0
  for (const match of content.matchAll(/`+/gu)) longest = Math.max(longest, match[0].length)
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}${language}\n${content}\n${fence}`
}

/**
 * Indent one JSON argument string for the transcript.
 * @param argumentsText - the raw argument text.
 * @returns the pretty-printed text, or the raw text when it is not JSON.
 */
function jsonArguments(argumentsText) {
  try {
    return JSON.stringify(JSON.parse(argumentsText), null, 2)
  } catch {
    return argumentsText
  }
}

/**
 * One turn of the transcript: the segments a turn is made of.
 * @typedef {{kind: 'user', text: string}
 *   | {kind: 'assistant', text: string, toolCalls: boolean}
 *   | {kind: 'tool', name: string, arguments: string, result: {text: string, isError: boolean, reason: string | undefined} | undefined}} TurnSegment
 */

/**
 * Split the event stream into its turns.
 *
 * The event loop is given a turn every few hundred events, so a session with
 * tens of thousands of events does not keep the Host busy while it is read.
 * @param events - the event lines.
 * @param signal - the cancellation signal of the running call.
 * @returns the turns, in order.
 */
export async function collectTurns(events, signal) {
  const turns = []
  let current
  const begin = (eventIndex, number) => {
    current = { segments: [], calls: new Map(), eventStart: eventIndex, time: undefined, number }
    turns.push(current)
  }
  const active = () => current ?? begin(events.length, undefined)
  for (let index = 0; index < events.length; index += 1) {
    if (index % EVENTS_PER_YIELD === 0) {
      signal?.throwIfAborted()
      await yieldToEventLoop()
    }
    const event = events[index]
    if (current !== undefined && current.time === undefined && typeof event.time === 'number') {
      current.time = event.time
    }
    switch (event.type) {
      case 'turn/start':
        begin(index, turnNumber(event))
        break
      case 'turn/end':
        current = undefined
        break
      case 'user/message': {
        if (event.surfaceOp !== 'append') break
        const source = event.data?.source
        if (source?.kind !== 'user') break
        const text = visibleContent(event.data?.content)
        if (text !== '') active().segments.push({ kind: 'user', text })
        break
      }
      case 'assistant/message': {
        if (event.surfaceOp !== 'append') break
        const message = event.data?.message
        if (message === undefined) break
        const text = visibleContent(message.content)
        const toolCalls = Array.isArray(message.content)
          && message.content.some(block => block?.type === 'tool-call')
        if (text.trim() !== '') active().segments.push({ kind: 'assistant', text, toolCalls })
        break
      }
      case 'tool/call': {
        const entry = {
          kind: 'tool',
          name: String(event.data?.name ?? 'unknown'),
          arguments: String(event.data?.arguments ?? ''),
          result: undefined,
        }
        active().segments.push(entry)
        active().calls.set(String(event.data?.callId), entry)
        break
      }
      case 'tool/result': {
        if (event.surfaceOp !== 'append') break
        const message = event.data?.message
        const callId = String(message?.toolCallId)
        let entry = active().calls.get(callId)
        if (entry === undefined) {
          entry = { kind: 'tool', name: 'unknown', arguments: '', result: undefined }
          active().segments.push(entry)
          active().calls.set(callId, entry)
        }
        entry.result = {
          text: visibleContent(message?.content),
          isError: message?.isError === true,
          reason: event.data?.error?.reason,
        }
        break
      }
      default:
        break
    }
  }
  // Every turn knows which events belong to it, so a reader can cut the raw
  // event stream down to the same range the transcript shows. The events
  // before the first turn — the title, the descriptor — belong to it as well.
  for (let index = 0; index < turns.length; index += 1) {
    const turn = turns[index]
    turn.eventEnd = index + 1 < turns.length ? turns[index + 1].eventStart - 1 : events.length - 1
  }
  if (turns.length > 0) turns[0].eventStart = 0
  const kept = turns.filter(turn => turn.segments.length > 0)
  // A turn carries the number the Host gave it — the number the trail view
  // shows. A turn that never said anything still takes its number with it, so
  // the numbers a reader sees are the ones on screen.
  for (let index = 0; index < kept.length; index += 1) {
    if (kept[index].number === undefined) kept[index].number = index + 1
  }
  return kept
}

/**
 * The turn number one event carries.
 * @param event - the `turn/start` event.
 * @returns the number, or undefined when the event does not carry one.
 */
function turnNumber(event) {
  const number = event.data?.turn
  return typeof number === 'number' && Number.isFinite(number) ? number : undefined
}

/**
 * Render one tool entry as the shipped Session log renders it.
 * @param entry - the tool segment.
 * @param maxChars - the longest text to keep, or undefined for no limit.
 * @returns the rendered block.
 */
function renderToolEntry(entry, maxChars) {
  const heading = `**Tool: \`${entry.name}\`**`
  const argumentsText = entry.arguments === ''
    ? '(no arguments)'
    : fenced(jsonArguments(entry.arguments), 'json')
  const result = entry.result
  const resultHeading = result?.isError === true ? '**Result (error)**' : '**Result**'
  let body
  if (result === undefined) body = '(no result recorded)'
  else if (result.reason !== undefined && result.reason !== '') {
    body = `Error: ${result.reason}`
    if (result.text !== '') body += `\n\n${fenced(clip(result.text, maxChars))}`
  } else if (result.text === '') body = '(no output)'
  else body = fenced(clip(result.text, maxChars))
  return `${heading}\n\n${argumentsText}\n\n${resultHeading}\n\n${body}`
}

/**
 * Render the turns before a turn's closing reply as one collapsed block.
 * @param entries - the segments to collapse.
 * @param maxChars - the longest text to keep, or undefined for no limit.
 * @returns the collapsed block.
 */
function collapsibleSection(entries, maxChars) {
  const summary = entries.length === 1 ? '1 previous message' : `${String(entries.length)} previous messages`
  const body = entries.map(entry => renderSegment(entry, maxChars)).join('\n\n')
  return `<details><summary>${summary}</summary>\n\n${body}\n\n</details>`
}

/**
 * Render one turn segment.
 * @param entry - the segment.
 * @param maxChars - the longest text to keep, or undefined for no limit.
 * @returns the rendered block.
 */
function renderSegment(entry, maxChars) {
  if (entry.kind === 'assistant') return `**Assistant**\n\n${clip(entry.text, maxChars)}`
  return renderToolEntry(entry, maxChars)
}

/**
 * The index of the turn's closing reply, or -1 when it has none.
 * @param segments - the turn's segments.
 * @returns the closing reply's index.
 */
function finalReplyIndex(segments) {
  const index = segments.length - 1
  const entry = segments[index]
  return entry?.kind === 'assistant' && !entry.toolCalls ? index : -1
}

/**
 * Render one Session log as Markdown.
 * @param log - the decoded log.
 * @param options - the export options: the turn range, what to skip and how long a
 *   message may be.
 * @param signal - the cancellation signal of the running call.
 * @returns the Markdown transcript.
 */
export async function renderTranscript(log, options = {}, signal) {
  const turns = await collectTurns(log.events, signal)
  const start = options.start ?? 0
  const end = options.end ?? turns.length - 1
  const sections = [`# ${normalizeTitle(log)}`]
  sections.push(`Session file:\n\n${fenced(log.sourcePath, 'text')}`)
  if (options.totalTurns !== undefined && options.totalTurns > 0) {
    const startTurn = options.startTurn ?? start + 1
    const endTurn = options.endTurn ?? end + 1
    sections.push(`This session holds ${String(options.totalTurns)} turns; `
      + `this export covers turn ${String(startTurn)} to turn ${String(endTurn)}.`)
  } else if (options.totalTurns === 0) {
    sections.push('This session holds no turns yet.')
  }
  if (options.outline === true) {
    sections.push(renderOutline(turns.slice(start, end + 1), start))
    return `${sections.join('\n\n').trimEnd()}\n`
  }
  const selected = turns.slice(start, end + 1)
  for (let index = 0; index < selected.length; index += 1) {
    if (index % TURNS_PER_YIELD === 0) {
      signal?.throwIfAborted()
      await yieldToEventLoop()
    }
    const turn = selected[index]
    const segments = options.skipTools === true
      ? turn.segments.filter(segment => segment.kind !== 'tool')
      : turn.segments
    const closing = finalReplyIndex(segments)
    const end_ = closing < 0 ? segments.length : closing
    let pending = []
    for (const segment of segments.slice(0, end_)) {
      if (segment.kind === 'user') {
        if (pending.length > 0) {
          sections.push(collapsibleSection(pending, options.maxChars))
          pending = []
        }
        sections.push(quote(clip(segment.text, options.maxChars)))
      } else {
        pending.push(segment)
      }
    }
    if (pending.length > 0) sections.push(collapsibleSection(pending, options.maxChars))
    const final = segments[closing]
    if (final?.kind === 'assistant') sections.push(clip(final.text, options.maxChars))
  }
  return `${sections.join('\n\n').trimEnd()}\n`
}

/**
 * Render the turns as a table of contents: one line per turn.
 *
 * The turn number is the one the Host gave the turn — the number the trail
 * view shows — and the moment is written the way the clock on screen writes
 * it, so that the time can be handed back to the `since` filter.
 * @param turns - the turns to list.
 * @returns the Markdown outline.
 */
export function renderOutline(turns) {
  const lines = ['| Turn | Time | What was asked |', '| --- | --- | --- |']
  for (const turn of turns) {
    const number = turn.number ?? 0
    const time = turn.time === undefined ? '' : formatLocalTime(turn.time)
    const asked = clip(firstUserText(turn) ?? '(no user message)', 120).replace(/\|/gu, '\\|').replace(/\n/gu, ' ')
    lines.push(`| ${String(number)} | ${time} | ${asked} |`)
  }
  return lines.join('\n')
}

/**
 * Write a moment the way the clock on screen writes it.
 * @param time - the epoch milliseconds.
 * @returns the local time, as `YYYY-MM-DD HH:mm`.
 */
export function formatLocalTime(time) {
  const date = new Date(time)
  const pad = value => String(value).padStart(2, '0')
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + ` ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * Cut one message down to the length a reader asked for.
 * @param text - the message text.
 * @param maxChars - the longest text to keep, or undefined for no limit.
 * @returns the text, shortened when it is too long.
 */
export function clip(text, maxChars) {
  if (maxChars === undefined || text.length <= maxChars) return text
  return `${text.slice(0, maxChars)}\n\n… (cut off, ${String(text.length)} characters in total)`
}

/**
 * The title the log carries, when it has one.
 * @param log - the decoded log.
 * @returns the raw title, or undefined.
 */
export function sessionTitle(log) {
  const title = log.events.findLast(event => event.type === 'session/title')?.data?.title
  return typeof title === 'string' ? title : undefined
}

/**
 * The title a transcript starts with.
 * @param log - the decoded log.
 * @returns the title.
 */
export function normalizeTitle(log) {
  const title = sessionTitle(log)
  const line = typeof title === 'string' ? title.replace(/\r\n?|\n/gu, ' ').trim() : ''
  return line === '' ? 'Untitled Session' : line
}

/**
 * Find the turn an anchor names.
 *
 * A number names the turn the way the Host numbered it — the number the trail
 * view shows — and a text names the first user message that holds it. The
 * number may be written as a number or as a text; a reader who copied it from
 * the screen sends it either way.
 * @param turns - the session's turns.
 * @param anchor - the anchor text or turn number.
 * @returns the matching turn and the text that matched.
 */
export function findAnchor(turns, anchor) {
  const text = typeof anchor === 'number' ? String(anchor) : anchor.trim()
  const asNumber = /^\d+$/u.test(text) ? Number(text) : undefined
  if (asNumber !== undefined) {
    const index = turns.findIndex(turn => turn.number === asNumber)
    if (index < 0) {
      const highest = turns.reduce((top, turn) => Math.max(top, turn.number ?? 0), 0)
      throw new Error(`this session has no turn ${String(asNumber)}; its highest turn is ${String(highest)}`)
    }
    const text = firstUserText(turns[index]) ?? ''
    return { turn: index, text }
  }
  for (let index = 0; index < turns.length; index += 1) {
    for (const segment of turns[index].segments) {
      if (segment.kind === 'user' && segment.text.includes(text)) {
        return { turn: index, text: segment.text }
      }
    }
  }
  throw new Error(`no user message contains ${JSON.stringify(text)}`)
}

/**
 * The first user message of one turn.
 * @param turn - the turn.
 * @returns the message text, or undefined.
 */
function firstUserText(turn) {
  const segment = turn.segments.find(entry => entry.kind === 'user')
  return segment?.kind === 'user' ? segment.text : undefined
}

/**
 * Read a moment in time the caller named.
 *
 * The moment is written the way the outline writes it — `YYYY-MM-DD HH:mm`,
 * the local time — so that a reader can copy it back from the table. An ISO
 * date and the epoch milliseconds are read as well.
 * @param value - the local time, an ISO date or the epoch milliseconds.
 * @returns the epoch milliseconds.
 */
function parseTime(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('the time filter must be a number of milliseconds')
    return value
  }
  const text = value.trim()
  // A reader who copied the milliseconds out of a log may have written them as
  // a text; read them as the milliseconds they are.
  if (/^\d+$/u.test(text)) return Number(text)
  const local = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2}))?$/u.exec(text)
  if (local !== null) {
    return new Date(
      Number(local[1]),
      Number(local[2]) - 1,
      Number(local[3]),
      local[4] === undefined ? 0 : Number(local[4]),
      local[5] === undefined ? 0 : Number(local[5]),
    ).getTime()
  }
  const parsed = Date.parse(text)
  if (Number.isNaN(parsed)) {
    throw new Error(`cannot read the time filter ${JSON.stringify(value)}: `
      + 'write it as "YYYY-MM-DD HH:mm" (the local time the outline uses), as an ISO date, or as epoch milliseconds')
  }
  return parsed
}

/**
 * Work out which turns a request covers.
 *
 * The range starts at the earliest of the anchors the caller gave — a turn
 * number, a text anchor, "the last N turns" or "after this moment" — and ends
 * at the earliest of the limits it gave: an end turn, a turn count. Turn
 * numbers are the ones the Host gave the turns, so they are the ones the trail
 * view shows.
 * @param turns - the session's turns.
 * @param request - the range the caller asked for.
 * @returns the first and the last turn to read, zero-based, plus the total.
 */
export function resolveTurnRange(turns, request = {}) {
  const total = turns.length
  // A session that never got a turn — a seeded one, or one that was closed
  // before the first question — is not an error: it simply has nothing to
  // export.
  if (total === 0) return { start: 0, end: -1, total: 0 }
  let start = 0
  if (request.from !== undefined) start = findAnchor(turns, request.from).turn
  if (request.lastTurns !== undefined) {
    const count = request.lastTurns
    if (!Number.isInteger(count) || count < 1) throw new Error('lastTurns must be a positive integer')
    start = Math.max(start, total - count)
  }
  if (request.since !== undefined) {
    const since = parseTime(request.since)
    const index = turns.findIndex(turn => turn.time !== undefined && turn.time >= since)
    start = Math.max(start, index < 0 ? total : index)
  }
  let end = total - 1
  if (request.to !== undefined) {
    const to = request.to
    if (!Number.isInteger(to) || to < 1) throw new Error('to must be a positive turn number')
    // The end turn is the last turn whose number is at most the one asked for.
    let index = -1
    for (let position = 0; position < turns.length; position += 1) {
      if ((turns[position].number ?? position + 1) <= to) index = position
    }
    end = Math.min(end, index)
  }
  if (request.maxTurns !== undefined) {
    const count = request.maxTurns
    if (!Number.isInteger(count) || count < 1) throw new Error('maxTurns must be a positive integer')
    end = Math.min(end, start + count - 1)
  }
  if (end < start) {
    throw new Error(`this session holds ${String(total)} turns; the range asked for is empty`)
  }
  return { start, end, total }
}
