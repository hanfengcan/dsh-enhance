/**
 * Host half of the dsh-enhance-session-unpack component.
 *
 * The component reads one dsh Session — from this installation, from another
 * installation's home directory, or from an exported archive — and unpacks it
 * into a directory a model can read.
 *
 * The Host half imports no Harness package: the tool registry accepts a plain
 * definition object, so the only dependency is Node itself.
 * @module dsh-enhance-session-unpack
 */

import { homedir } from 'node:os'
import { isAbsolute, join, relative as relativePath, resolve } from 'node:path'

import { findSessionByTitle } from './session-unpack/catalog.js'
import { resolveSessionArtifact, resolveSessionHome } from './session-unpack/paths.js'
import { unpackSession } from './session-unpack/artifacts.js'

/** Cordis plugin name. */
export const name = 'dsh-enhance-session-unpack'

/** Services this half needs. */
export const inject = ['tools']

/**
 * Register the session-unpack tool for this composition.
 * @param ctx - the composed host context.
 * @param config - the plugin's configuration.
 */
export function apply(ctx, config = {}) {
  const home = resolveHarnessHome(ctx, config)
  ctx.tools.register({
    name: 'unpack_session',
    description: 'Unpack one dsh Session into a readable directory: transcript.md (the conversation as Markdown), '
      + 'session.jsonl (the raw event stream) and meta.json (the session metadata). The source is either a dsh '
      + 'installation or home directory (pass its session id, or a title to pick it by) or one session artifact: a '
      + 'session.vN.jsonl.zstd log, a session.vN.jsonl log, or a ZIP exported from the Session log export. Use it to '
      + 'read a conversation that this session cannot see — another installation, an archived session, or an earlier '
      + 'part of a long session. Keep the read narrow: "lastTurns" for the last few turns, "from" for a start turn or a '
      + 'line of the conversation, "to" for an end turn, "since" for a moment in time, "outline" for a table of contents '
      + 'to choose from first, "skipTools" to leave the tool calls out, "maxChars" to cut long messages short. The turn '
      + 'numbers are the ones the Session view shows. The event stream holds only the exported turns; pass "fullEvents" '
      + 'for the whole session. Leave "source" out to read from the home of the running dsh, and give "session" the id '
      + 'the Session view shows. Reading a session outside this session\'s workspace needs the user\'s approval.',
    // The raw JSON Schema the model sees — the same shape `defineTool` would
    // compile the author DSL into, without importing that helper.
    parameters: {
      type: 'object',
      required: [],
      properties: {
        source: {
          type: 'string',
          description: 'Where to read the session from. Leave it out to read from the home of the running dsh '
            + '(or the home this plugin is configured with). Otherwise: a dsh installation directory, a dsh home '
            + 'directory, one session directory, or one session artifact file (session.vN.jsonl.zstd, session.vN.jsonl, '
            + 'or an exported .zip).',
        },
        session: {
          type: 'string',
          description: 'The session id, required when the source is a home directory. The "session-" prefix is '
            + 'optional: "6a51e36c-..." finds "session-6a51e36c-...".',
        },
        title: {
          type: 'string',
          description: 'Pick the session by a fragment of its title instead of its id. Only when the source is a '
            + 'directory, and only when exactly one session matches.',
        },
        from: {
          description: 'Export from here on. Either the turn number the Session view shows (a number, or the same '
            + 'number written as a text), or a fragment of a user message. The turn that holds the fragment is the '
            + 'first exported turn.',
          oneOf: [
            { type: 'string', description: 'A fragment of a user message, or a turn number written as a text.' },
            { type: 'number', description: 'The turn number the Session view shows.' },
          ],
        },
        to: {
          type: 'number',
          description: 'Stop at this turn: the turn number the Session view shows. The turn is included.',
        },
        lastTurns: {
          type: 'number',
          description: 'Export only the last turns of the session.',
        },
        since: {
          description: 'Export only the turns at or after this moment. Write it the way the outline writes it — '
            + '"YYYY-MM-DD HH:mm", the local time — or as the epoch milliseconds of the turn.',
          oneOf: [
            { type: 'string', description: 'The local time, as "YYYY-MM-DD HH:mm".' },
            { type: 'number', description: 'The epoch milliseconds of the turn.' },
          ],
        },
        maxTurns: {
          type: 'number',
          description: 'Stop after this many turns. Omit to export to the end of the session.',
        },
        skipTools: {
          type: 'boolean',
          description: 'Leave the tool calls and their results out, and keep the conversation only.',
        },
        maxChars: {
          type: 'number',
          description: 'Cut every message down to this many characters. Omit to keep them whole.',
        },
        outline: {
          type: 'boolean',
          description: 'Write a table of contents — one line per turn — instead of the conversation itself.',
        },
        fullEvents: {
          type: 'boolean',
          description: 'Write the whole event stream into session.jsonl, not only the exported turns.',
        },
        out: {
          type: 'string',
          description: 'The directory to write the three artifacts into. Defaults to a temporary directory named after '
            + 'the session.',
        },
      },
    },
    output: {
      // The tool registry takes the raw JSON Schema subset, where requiredness
      // is an object-level array — not the author DSL's per-property flag.
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['sessionId', 'path', 'turns', 'events'],
        properties: {
          sessionId: { type: 'string', description: 'The session that was unpacked.' },
          path: { type: 'string', description: 'The directory holding the three artifacts.' },
          sourcePath: { type: 'string', description: 'The session log that was read.' },
          title: { type: 'string', description: 'The session title, when the log carries one.' },
          turns: { type: 'number', description: 'How many turns the session holds.' },
          events: { type: 'number', description: 'How many event lines the log holds.' },
          fromTurn: { type: 'number', description: 'The first exported turn.' },
          range: {
            type: 'object',
            additionalProperties: false,
            required: ['startTurn', 'endTurn', 'turns', 'totalTurns'],
            properties: {
              startTurn: { type: 'number', description: 'The first exported turn, counted from one.' },
              endTurn: { type: 'number', description: 'The last exported turn, counted from one.' },
              turns: { type: 'number', description: 'How many turns were exported.' },
              totalTurns: { type: 'number', description: 'How many turns the session holds.' },
            },
          },
          files: { type: 'array', items: { type: 'string' }, description: 'The written artifacts.' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Unpacked ${value.sessionId} into ${value.path}\n`
          + `turns: ${String(value.turns)}, events: ${String(value.events)}`
          + `${value.range === undefined ? '' : `, exported ${String(value.range.startTurn)} to ${String(value.range.endTurn)}`}\n`
          + `files: ${value.files.join(', ')}`,
      }],
    },
    async execute(args, exec) {
      if (args.source !== undefined && (typeof args.source !== 'string' || args.source.trim() === '')) {
        throw new Error('source must be a string')
      }
      for (const name of ['session', 'title', 'out']) {
        if (args[name] !== undefined && typeof args[name] !== 'string') {
          throw new Error(`${name} must be a string`)
        }
      }
      // The anchor may be written as a turn number or as a text: a reader who
      // copied the number off the screen sends it either way.
      if (args.from !== undefined && typeof args.from !== 'string' && typeof args.from !== 'number') {
        throw new Error('from must be a turn number or a text')
      }
      if (typeof args.from === 'number' && (!Number.isInteger(args.from) || args.from < 1)) {
        throw new Error('from must be a positive turn number')
      }
      if (args.since !== undefined && typeof args.since !== 'string' && typeof args.since !== 'number') {
        throw new Error('since must be a time or a number of milliseconds')
      }
      for (const name of ['to', 'lastTurns', 'maxTurns', 'maxChars']) {
        if (args[name] !== undefined && (!Number.isInteger(args[name]) || args[name] < 1)) {
          throw new Error(`${name} must be a positive integer`)
        }
      }
      for (const name of ['skipTools', 'outline', 'fullEvents']) {
        if (args[name] !== undefined && typeof args[name] !== 'boolean') {
          throw new Error(`${name} must be a boolean`)
        }
      }
      // No source means the home of the running dsh: the reader usually wants
      // a session of the installation that is already running.
      const source = args.source === undefined ? home : args.source
      let logPath
      let session = args.session
      if (args.title !== undefined) {
        if (session !== undefined) {
          throw new Error('pass either a session id or a title, not both')
        }
        // Picking a session by its title means reading the logs of the home
        // first, so the permission is asked for the home itself.
        const titleHome = resolveSessionHome(resolve(source))
        await approveHostRead(ctx, exec, titleHome, `unpack_session reads the session logs of ${titleHome} to pick a session by its title`)
        const match = await findSessionByTitle(titleHome, args.title)
        session = match.id
        logPath = match.path
      } else {
        // Resolve the artifact path first: the permission question is about a
        // path, and nothing may be read before the user has answered it.
        logPath = resolveSessionArtifact({ source, session: args.session })
        await approveHostRead(ctx, exec, logPath)
      }
      const result = await unpackSession({
        source,
        session,
        logPath,
        from: args.from,
        to: args.to,
        lastTurns: args.lastTurns,
        since: args.since,
        maxTurns: args.maxTurns,
        skipTools: args.skipTools,
        maxChars: args.maxChars,
        outline: args.outline,
        fullEvents: args.fullEvents,
        outputPath: args.out,
      }, exec.signal)
      // The canonical value must be lossless JSON: an undefined key is not one.
      return {
        sessionId: result.sessionId,
        path: result.outputPath,
        sourcePath: result.sourcePath,
        ...result.title === undefined ? {} : { title: result.title },
        turns: result.turns,
        events: result.events,
        ...result.fromTurn === undefined ? {} : { fromTurn: result.fromTurn },
        ...result.range === undefined ? {} : { range: result.range },
        files: result.files,
      }
    },
  })

}

/**
 * The Harness home the plugin reads from.
 *
 * The order is the harness's own: the configured home wins, then the home the
 * running dsh reports, then `$DSH_HOME`, then `~/.dsh`. A deployment that
 * keeps several dsh homes apart points this plugin at one of them with the
 * `dshHome` config field.
 * @param ctx - the composed host context.
 * @param config - the plugin's configuration.
 * @returns the absolute home directory.
 */
function resolveHarnessHome(ctx, config) {
  const configured = typeof config?.dshHome === 'string' ? config.dshHome.trim() : ''
  if (configured !== '') return resolve(configured)
  // The boot glue provides the running harness's own resolver on the root
  // context; it honours the same precedence as the code above.
  const resolver = ctx.get('dshHomePath')
  if (typeof resolver === 'function') return resolver()
  const env = process.env.DSH_HOME
  if (typeof env === 'string' && env.trim() !== '') return resolve(env)
  return join(homedir(), '.dsh')
}

/**
 * Ask the user for permission when a session artifact lives outside this
 * session's workspace. A deployment that already runs with full access needs
 * no question.
 * @param ctx - the composed host context.
 * @param exec - the running tool call.
 * @param artifactPath - the artifact the call reads.
 * @param reason - the reason to show, when the default one does not fit.
 */
async function approveHostRead(ctx, exec, artifactPath, reason) {
  const policy = ctx.get('sandboxPolicy')
  const resolved = policy?.resolve(exec.agent === undefined ? {} : { session: exec.agent.session })
  if (resolved?.mode === 'danger-full-access') return
  const root = resolved?.workspaceRoot
  if (root !== undefined && isInside(root, artifactPath)) return
  // A directory the deployment granted on purpose needs no second question.
  const granted = resolved?.additionalWritableRoots
  if (granted !== undefined && granted.some(entry => isInside(entry, artifactPath))) return
  const approver = ctx.get('approval')
  if (approver === undefined) {
    throw new Error(`reading ${artifactPath} needs approval, but no approval service is composed`)
  }
  if (exec.agent === undefined) {
    throw new Error(`reading ${artifactPath} needs approval, but the call has no agent to route it through`)
  }
  const outcome = await approver.request({
    agent: exec.agent,
    toolName: 'unpack_session',
    callId: exec.callId,
    reason: reason ?? `unpack_session reads a session artifact outside this session's workspace: ${artifactPath}`,
    displayReason: {
      en: `Read the dsh session artifact ${artifactPath}? It lives outside this session's workspace.`,
    },
    signal: exec.signal,
  })
  if (outcome !== 'allowed-once') {
    throw new Error(`reading ${artifactPath} was not approved (${outcome}). `
      + 'unpack_session reads session artifacts outside this session\'s workspace, so the user has to allow it; '
      + 'a session whose approval policy is "never" cannot use it.')
  }
}

/**
 * Tell whether a path lies inside a directory.
 * @param root - the directory to test against.
 * @param candidate - the path to test.
 * @returns true when the candidate is the root itself or lives under it.
 */
function isInside(root, candidate) {
  const relative = relativePath(resolve(root), resolve(candidate))
  return relative === '' || (!relative.startsWith('..') && !isAbsolute(relative))
}
