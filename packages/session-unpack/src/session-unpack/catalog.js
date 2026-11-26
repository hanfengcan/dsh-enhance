/**
 * The catalog of the sessions in one dsh home.
 *
 * A dsh home holds one directory per session, under a directory per workspace.
 * The catalog walks those directories and reads only as much of a log as it
 * takes to learn the session's id, title and creation time, so a reader can
 * pick a session before it reads a whole conversation.
 * @module dsh-enhance/session-unpack/catalog
 */

import { readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { zstdDecompress } from 'node:zlib'
import { promisify } from 'node:util'

import { scanZstdFrames } from './frames.js'

/** The asynchronous form of zlib's Zstandard decompress. */
const zstdDecompressAsync = promisify(zstdDecompress)

/**
 * How many directory levels below `sessions/` are walked.
 */
const MAX_DEPTH = 2

/**
 * The name of a session log file.
 * @param name - the file name.
 * @returns true when the file carries a session log.
 */
export function isSessionLogName(name) {
  return /^session(\.v\d+)?\.jsonl(\.zstd)?$/.test(name)
}

/**
 * Order two log file names so the newest generation wins.
 * @param left - one file name.
 * @param right - the other file name.
 * @returns a negative number when `left` is the newer generation.
 */
export function compareLogNames(left, right) {
  const version = name => {
    const matched = /\.v(\d+)\.jsonl/.exec(name)
    return matched === null ? 0 : Number(matched[1])
  }
  const difference = version(right) - version(left)
  if (difference !== 0) return difference
  // A compressed log is the current default; keep it ahead of its plain twin.
  return (right.endsWith('.zstd') ? 1 : 0) - (left.endsWith('.zstd') ? 1 : 0)
}

/**
 * Every session log in one home directory.
 * @param home - the directory that owns a `sessions` folder.
 * @returns one entry per session log.
 */
export async function listSessionLogs(home) {
  const sessionsRoot = join(home, 'sessions')
  const found = []
  const walk = async (directory, workspace, depth) => {
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const child = join(directory, entry.name)
      const files = (await readdir(child)).filter(isSessionLogName).sort(compareLogNames)
      if (files.length > 0) {
        found.push({
          id: entry.name,
          workspace,
          path: join(child, files[0]),
          bytes: (await stat(join(child, files[0]))).size,
        })
        continue
      }
      if (depth < MAX_DEPTH) await walk(child, entry.name, depth + 1)
    }
  }
  await walk(sessionsRoot, '', 0)
  return found
}

/**
 * Read just enough of a log to know which session it is.
 *
 * A compressed log is decoded frame by frame and the walk stops at the frame
 * that carries the title, so listing the sessions of a home does not decode
 * every conversation in it.
 * @param path - the log file.
 * @returns the header and the title of the session.
 */
export async function readSessionSummary(path) {
  if (path.endsWith('.zstd')) return readCompressedSummary(path)
  const text = await readFile(path, 'utf8')
  return summarize(text)
}

/**
 * Read the summary of a compressed log, frame by frame.
 * @param path - the log file.
 * @returns the header and the title of the session.
 */
async function readCompressedSummary(path) {
  const bytes = await readFile(path)
  const frames = scanZstdFrames(bytes)
  let header
  let title
  let pending = ''
  for (const frame of frames) {
    const chunk = (await zstdDecompressAsync(bytes.subarray(frame.start, frame.end))).toString('utf8')
    const lines = `${pending}${chunk}`.split('\n')
    pending = lines.pop() ?? ''
    for (const line of lines) {
      const event = tryParse(line)
      if (event === undefined) continue
      if (header === undefined && event.type === 'session') header = event
      if (event.type === 'session/title' && typeof event.data?.title === 'string') {
        return { header, title: event.data.title }
      }
    }
  }
  const last = tryParse(pending)
  if (last !== undefined && last.type === 'session/title' && typeof last.data?.title === 'string') {
    title = last.data.title
  }
  return { header, title }
}

/**
 * Summarize a decoded log.
 * @param text - the log text.
 * @returns the header and the title of the session.
 */
function summarize(text) {
  let header
  let title
  for (const line of text.split('\n')) {
    const event = tryParse(line)
    if (event === undefined) continue
    if (header === undefined && event.type === 'session') header = event
    if (event.type === 'session/title' && typeof event.data?.title === 'string') {
      title = event.data.title
      break
    }
  }
  return { header, title }
}

/**
 * Parse one JSON line, tolerating a line that is not JSON.
 * @param line - the JSON line.
 * @returns the parsed object, or undefined.
 */
function tryParse(line) {
  if (line.trim() === '') return undefined
  try {
    const parsed = JSON.parse(line)
    return typeof parsed === 'object' && parsed !== null ? parsed : undefined
  } catch {
    return undefined
  }
}

/**
 * List the sessions of one home directory.
 * @param home - the directory that owns a `sessions` folder.
 * @param options - the filter: a title fragment and how many to return.
 * @returns one entry per session.
 */
export async function listSessions(home, options = {}) {
  const logs = await listSessionLogs(home)
  const sessions = []
  for (const log of logs) {
    const summary = await readSessionSummary(log.path)
    const title = summary.title ?? '(untitled)'
    if (options.title !== undefined && !title.toLowerCase().includes(options.title.toLowerCase())) continue
    sessions.push({
      id: log.id,
      title,
      ...summary.header?.createdAt === undefined
        ? {}
        : { createdAt: new Date(summary.header.createdAt).toISOString() },
      ...summary.header?.cwd === undefined ? {} : { cwd: summary.header.cwd },
      workspace: log.workspace,
      bytes: log.bytes,
      path: log.path,
    })
  }
  sessions.sort((left, right) => (left.createdAt ?? '').localeCompare(right.createdAt ?? ''))
  const limit = options.limit === undefined ? sessions.length : options.limit
  return { sessions: sessions.slice(0, limit), total: sessions.length }
}

/**
 * Find the one session whose title holds a fragment.
 * @param home - the directory that owns a `sessions` folder.
 * @param title - the title fragment.
 * @returns the session that matched.
 */
export async function findSessionByTitle(home, title) {
  const needle = title.toLowerCase()
  const { sessions } = await listSessions(home)
  const matches = sessions.filter(session => session.title.toLowerCase().includes(needle))
  if (matches.length === 0) {
    throw new Error(`no session in ${home} has a title containing ${JSON.stringify(title)}`)
  }
  if (matches.length > 1) {
    const names = matches.map(session => `${session.id} (${session.title})`).join(', ')
    throw new Error(`${String(matches.length)} sessions have a title containing ${JSON.stringify(title)}: ${names}. `
      + 'Pass the session id instead.')
  }
  return matches[0]
}
