/**
 * Where a dsh Session lives on disk.
 *
 * A dsh Session lives under a home directory as
 * `<home>/sessions/<workspace-slug>/<session-id>/session.v<version>.jsonl.zstd`.
 * The paths are resolved without reading any content, so a caller can ask the
 * user for permission before the artifact is touched.
 * @module dsh-enhance/session-unpack/paths
 */

import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { compareLogNames, isSessionLogName } from './catalog.js'

/**
 * The home directory of a dsh installation or of a dsh home itself.
 * @param source - the path the caller named.
 * @returns the directory that owns a `sessions` folder.
 */
export function resolveSessionHome(source) {
  const base = resolve(source)
  const candidates = [base, join(base, 'home')]
  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'sessions'))) return candidate
  }
  throw new Error(`no dsh session home at ${base}: expected a "sessions" folder there or under "home"`)
}

/**
 * The directory names one session id may have.
 *
 * The harness names its session directories `session-<id>`, but a reader who
 * copied the id off a screen usually has the bare `<id>`. Both spellings name
 * the same session, so both are tried.
 * @param sessionId - the session id to look for.
 * @returns the directory names to try, most specific first.
 */
function sessionDirectoryNames(sessionId) {
  return sessionId.startsWith('session-') ? [sessionId] : [sessionId, `session-${sessionId}`]
}

/**
 * The workspace directories under a `sessions` root.
 * @param sessionsRoot - the `sessions` directory.
 * @returns the directory names, or none when the root does not exist.
 */
function readWorkspaceDirectories(sessionsRoot) {
  try {
    return readdirSync(sessionsRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
  } catch {
    return []
  }
}

/**
 * The Session log file of one session id inside a home directory.
 * @param home - the directory that owns a `sessions` folder.
 * @param sessionId - the session id to find.
 * @returns the log file path.
 */
export function resolveSessionLogPath(home, sessionId) {
  const sessionsRoot = join(home, 'sessions')
  const names = sessionDirectoryNames(sessionId)
  const directories = []
  for (const name of names) {
    directories.push(join(sessionsRoot, name))
    for (const workspace of readWorkspaceDirectories(sessionsRoot)) {
      directories.push(join(sessionsRoot, workspace, name))
    }
  }
  for (const directory of directories) {
    if (!existsSync(directory)) continue
    const files = readdirSync(directory)
      .filter(isSessionLogName)
      .sort(compareLogNames)
    if (files.length > 0) return join(directory, files[0])
  }
  throw new Error(`no session log for ${sessionId} under ${sessionsRoot} (tried ${names.join(' and ')})`)
}

/**
 * The artifact path a request names: a file the caller pointed at, or the log
 * of one session inside a dsh home.
 *
 * A directory that holds a session log IS that session's directory, so a
 * reader who points at `.../sessions/<slug>/session-<id>` gets that session
 * without having to say which session it is.
 * @param source - the path the caller named.
 * @param session - the session id, when the source is a home directory.
 * @returns the artifact path.
 */
export function resolveArtifactPath(source, session) {
  if (!existsSync(source)) throw new Error(`no such path: ${source}`)
  if (statSync(source).isDirectory()) {
    const log = findSessionLogIn(source)
    if (log !== undefined) return log
    if (session === undefined) {
      throw new Error('a session id is required when the source is a dsh home directory')
    }
    return resolveSessionLogPath(resolveSessionHome(source), session)
  }
  return source
}

/**
 * The session log a directory holds, if it holds one.
 * @param directory - the directory to look in.
 * @returns the log file path, or undefined when the directory holds none.
 */
function findSessionLogIn(directory) {
  let files
  try {
    files = readdirSync(directory)
  } catch {
    return undefined
  }
  const logs = files.filter(isSessionLogName).sort(compareLogNames)
  return logs.length === 0 ? undefined : join(directory, logs[0])
}

/**
 * The artifact path a request names: a file the caller pointed at, or the log
 * of one session inside a dsh home. Only the path is resolved — nothing is read
 * — so a caller can ask the user for permission before touching the content.
 * @param request - what to read.
 * @returns the artifact path.
 */
export function resolveSessionArtifact(request) {
  const source = resolve(request.source)
  return request.logPath ?? resolveArtifactPath(source, request.session)
}
