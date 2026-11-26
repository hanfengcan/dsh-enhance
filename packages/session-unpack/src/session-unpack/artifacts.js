/**
 * The artifacts one unpacked Session is made of.
 *
 * A Session unpacks into a directory that holds three files: `transcript.md`
 * (the conversation as Markdown), `session.jsonl` (the raw event stream) and
 * `meta.json` (the session metadata). The transcript is cut down to the exported
 * turns; the event stream holds the exported turns too, unless `fullEvents`
 * asks for the whole session.
 * @module dsh-enhance/session-unpack/artifacts
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

import { readSessionLog } from './log.js'
import { resolveArtifactPath } from './paths.js'
import { collectTurns, renderTranscript, resolveTurnRange, sessionTitle } from './transcript.js'

/**
 * Unpack one Session into a directory with a transcript, the raw event stream
 * and the metadata.
 *
 * Every step is awaited, so the Host keeps serving while a long session is
 * unpacked, and the signal is observed between the steps.
 * @param request - what to read and where to write.
 * @param signal - the cancellation signal of the running call.
 * @returns the unpack result.
 */
export async function unpackSession(request, signal) {
  const source = resolve(request.source)
  const logPath = request.logPath ?? resolveArtifactPath(source, request.session)
  const log = await readSessionLog(logPath, signal)
  signal?.throwIfAborted()
  const sessionId = typeof log.header?.id === 'string'
    ? log.header.id
    : (request.session ?? basename(dirname(logPath)))
  const turns = await collectTurns(log.events, signal)
  const range = resolveTurnRange(turns, request)
  const outputPath = resolve(request.outputPath ?? join(tmpdir(), 'dsh-session-unpack', sessionId))
  const transcript = await renderTranscript(log, {
    start: range.start,
    end: range.end,
    totalTurns: range.total,
    startTurn: turnNumber(turns[range.start]),
    endTurn: turnNumber(turns[range.end]),
    skipTools: request.skipTools === true,
    maxChars: request.maxChars,
    outline: request.outline === true,
  }, signal)
  signal?.throwIfAborted()
  await mkdir(outputPath, { recursive: true })
  const transcriptPath = join(outputPath, 'transcript.md')
  const eventsPath = join(outputPath, 'session.jsonl')
  const metaPath = join(outputPath, 'meta.json')
  await writeFile(transcriptPath, transcript, 'utf8')
  await writeFile(eventsPath, eventText(log, turns, range, request.fullEvents === true), 'utf8')
  const meta = {
    sessionId,
    title: sessionTitle(log),
    sourcePath: logPath,
    header: log.header,
    events: log.events.length,
    turns: turns.length,
    range: {
      startTurn: turnNumber(turns[range.start]),
      endTurn: turnNumber(turns[range.end]),
      turns: range.end - range.start + 1,
      totalTurns: range.total,
    },
    options: {
      ...request.from === undefined ? {} : { from: request.from },
      ...request.to === undefined ? {} : { to: request.to },
      ...request.lastTurns === undefined ? {} : { lastTurns: request.lastTurns },
      ...request.since === undefined ? {} : { since: request.since },
      ...request.maxTurns === undefined ? {} : { maxTurns: request.maxTurns },
      ...request.skipTools === undefined ? {} : { skipTools: request.skipTools },
      ...request.maxChars === undefined ? {} : { maxChars: request.maxChars },
      ...request.outline === undefined ? {} : { outline: request.outline },
      ...request.fullEvents === undefined ? {} : { fullEvents: request.fullEvents },
    },
    fromTurn: turnNumber(turns[range.start]),
    anchor: request.from,
    files: ['transcript.md', 'session.jsonl', 'meta.json'],
    unpackedAt: new Date().toISOString(),
  }
  await writeFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
  return {
    sessionId,
    title: meta.title,
    sourcePath: logPath,
    outputPath,
    files: meta.files,
    turns: turns.length,
    events: log.events.length,
    range: meta.range,
    fromTurn: meta.fromTurn,
    anchor: request.from,
  }
}

/**
 * The number the Host shows for one turn.
 *
 * The turn numbers of the log are the ones the trajectory view shows; they can
 * skip when a turn produced nothing to show.
 * @param turn - the turn to number.
 * @returns the turn number, or 0 when there is no turn.
 */
function turnNumber(turn) {
  return turn?.number ?? 0
}

/**
 * The event stream to write: the exported turns, or the whole session.
 * @param log - the decoded log.
 * @param turns - the session's turns.
 * @param range - the exported turn range.
 * @param full - whether the whole event stream is wanted.
 * @returns the JSONL text.
 */
function eventText(log, turns, range, full) {
  if (full) return log.text
  const lines = []
  if (turns.length === 0) {
    return log.header === undefined ? '' : `${JSON.stringify(log.header)}\n`
  }
  // The header of the log belongs to the first turn's range: it describes the
  // session the events belong to.
  if (range.start === 0 && log.header !== undefined) lines.push(JSON.stringify(log.header))
  const first = turns[range.start]
  const last = turns[range.end]
  for (let index = first.eventStart; index <= last.eventEnd; index += 1) {
    const event = log.events[index]
    if (event !== undefined) lines.push(JSON.stringify(event))
  }
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`
}
