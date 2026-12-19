/*
 * workspace-maintenance - scheduled workspace consolidation for a DSH agent preset.
 *
 * Two phases, both model-led. The plugin never edits the workspace itself - the
 * model does that work with its own tools, so every mutation stays sandboxed,
 * approval-gated, and replayable from the session log.
 *
 * 1. Initialization (once per session, on its first turn): ask the model to
 *    write the workspace's own agent MD - the rules it must follow here.
 * 2. Maintenance (every N session turns): distil what was learned into the
 *    workspace's memory file, then archive or delete the disposable remainder.
 *
 * Mechanism: it hooks the "agent/pre-step" waterfall and splices UserMessages
 * into the claimed batch. The agent loop appends every non-runtime-context
 * message of that batch to the session log as a user/message event before the
 * request is built, so what the model sees is reconstructable from the log (see
 * "Model-visible iff logged" in the harness AGENTS.md). The messages carry the
 * producer kinds workspace-maintenance, workspace-memory and workspace-init; all
 * are open kinds in the v4 session format, and the client renders them as
 * context rows labelled with their kind, so they never masquerade as human
 * turns.
 *
 * Three messages, three jobs. The init brief asks for the agent MD. The
 * maintenance brief is the recurring task. The memory message carries the notes
 * earlier sessions left behind, read from the workspace once per session, so a
 * model starts from what previous work learned instead of re-deriving it.
 *
 * The agent MD is a harness-native file, not one of this plugin's own: the
 * agent-instructions plugin discovers AGENTS.md (and CLAUDE.md) per directory
 * from the project root down to the working directory, and re-projects the file
 * into the conversation as soon as the model writes it. Naming that file here
 * therefore needs no second reader: the harness loads it on the next session,
 * and the touch hook loads it in the very session that wrote it.
 *
 * Cadence: the pre-step payload's turn field is the session's durable turn
 * number - the same value the turn/start event records. It survives restarts and
 * never repeats, so the schedule needs no history read to resume: a turn whose
 * number is a multiple of the cadence is due. A due turn that could not be
 * served (plan mode, an empty batch, a rejected step) marks the cycle pending,
 * so the brief is retried on the next turn instead of being skipped for a whole
 * cycle. The pending flag is per session and in memory: it restores the
 * catch-up, while the schedule itself stays correct across a restart because it
 * is derived from the durable turn counter.
 *
 * Scope: this plugin is mounted at the bundle's TOP-LEVEL insert list, which is
 * host scope - the listener fires for every agent in the process, not only this
 * preset's agents, because the scope filter admits untagged listeners globally.
 * It therefore reads the composing preset id at step time and bails out for
 * every other preset. Three further gates keep the brief away from work that
 * must not be disturbed: delegated (subagent) sessions are skipped, plan mode is
 * skipped because plan mode forbids mutating the workspace, and a rejected
 * decision is left untouched.
 *
 * Delivery point: the messages ride the FIRST step of a turn, immediately after
 * the claimed batch - the same slot the workspace-instructions context uses - so
 * the user's own message still leads and the driver-appended runtime context
 * still follows. A first step with an empty batch owns a no-step turn: injecting
 * into it would spend a model call the harness did not plan, so an empty batch
 * is left alone and the brief is retried later.
 *
 * Paths: the briefs name the memory file, the agent MD, the archive directory,
 * and the protected paths as ABSOLUTE paths resolved against the session's
 * ORIGINAL directory. Absolute paths keep the plugin and the model pointing at
 * one file even when the model changes directory mid-session, which is the only
 * way a "write this, and I will read it back next session" contract can hold
 * across a cd. The memory file and the archive directory are protected paths
 * by construction: a maintenance pass must never archive the knowledge it just
 * recorded, nor the archive it is about to write.
 *
 * Placement: like first-turn-minimal.mjs, this file is referenced by a relative
 * ./workspace-maintenance.mjs name in a top-level insert row. dsh-app-boot's
 * anchorInsertedPluginNames resolves such names against the patch file's own
 * directory; names declared inside a preset's config.plugins list keep their
 * bare form and resolve against the preset's ctx.baseUrl (= profile directory),
 * so a relative path there cannot resolve. Every bundle that carries this file
 * ships its own copy; the copies are byte-identical and sync.ps1 refuses to
 * deploy divergent ones. Everything preset-specific - the cadence, the memory
 * and archive paths, the protected paths, and the brief text itself - is
 * configuration in that bundle's cordis.patch.yml, not code.
 *
 * Pure ESM; no TS/JSX. Exports a Cordis function plugin (named name + inject
 * + apply, no default export - see the AGENTS postmortem on default-export
 * dropping the namespace).
 */

export const name = 'workspace-maintenance';
export const inject = ['agentPresets'];

/** Producer kind of the maintenance brief. */
const BRIEF_SOURCE_KIND = 'workspace-maintenance';

/** Producer kind of the workspace-memory context. */
const MEMORY_SOURCE_KIND = 'workspace-memory';

/** Producer kind of the initialization brief. */
const INIT_SOURCE_KIND = 'workspace-init';

/** Id prefix of a logged maintenance brief; the text after it is the turn it served. */
const BRIEF_ID_PREFIX = 'ws-maint-brief-';

/** Id prefix of a logged workspace-memory message. */
const MEMORY_ID_PREFIX = 'ws-maint-memory-';

/** Id prefix of a logged initialization brief. */
const INIT_ID_PREFIX = 'ws-init-brief-';

/** Default ceiling on the injected memory text, in characters. */
const DEFAULT_MAX_MEMORY_CHARS = 20000;

/**
 * Bound for a notice summary, matching the harness's own limit. The client
 * shows the summary without expanding the row, so it must stay one line.
 */
const SUMMARY_MAX_CHARS = 120;

/**
 * Bound a one-line summary to the length the client expects.
 *
 * @param {string} summary - the producer's one-line account.
 * @returns {string} the account, ellipsized when it exceeds the bound.
 */
function boundSummary(summary) {
  return summary.length <= SUMMARY_MAX_CHARS
    ? summary
    : `${summary.slice(0, SUMMARY_MAX_CHARS - 3)}...`;
}

/**
 * Upper bound on the remembered sessions, so a long-lived host does not keep
 * one entry per session forever. The oldest entry is dropped first.
 */
const MAX_TRACKED_SESSIONS = 512;

/**
 * Read a required string setting.
 *
 * @param {unknown} value - configured value.
 * @param {string} key - setting name, for the failure message.
 * @returns {string} the configured value.
 */
function requireString(value, key) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`workspace-maintenance: config.${key} must be a non-empty string`);
  }
  return value;
}

/**
 * Read a required positive-integer setting.
 *
 * @param {unknown} value - configured value.
 * @param {string} key - setting name, for the failure message.
 * @returns {number} the configured value.
 */
function requirePositiveInteger(value, key) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`workspace-maintenance: config.${key} must be a positive integer`);
  }
  return value;
}

/**
 * Read a required list-of-strings setting.
 *
 * @param {unknown} value - configured value.
 * @param {string} key - setting name, for the failure message.
 * @returns {string[]} the configured values.
 */
function requireStringList(value, key) {
  if (!Array.isArray(value) || value.some(entry => typeof entry !== 'string' || entry === '')) {
    throw new Error(`workspace-maintenance: config.${key} must be an array of non-empty strings`);
  }
  return value;
}

/**
 * Resolve a path against a base directory, leaving absolute paths alone.
 *
 * The joined path uses the base directory's own separator style, so a Windows
 * workspace yields backslash paths and a POSIX one yields forward slashes.
 *
 * @param {string} base - absolute base directory.
 * @param {string} path - relative path, or an absolute path used as-is.
 * @returns {string} the absolute path.
 */
function absolutePath(base, path) {
  if (/^[A-Za-z]:[\\/]/.test(path) || path.startsWith('/')) return path;
  const separator = /^[A-Za-z]:[\\/]/.test(base) ? '\\' : '/';
  const trimmed = base.replace(/[\\/]+$/, '');
  const parts = path.split(/[\\/]+/).filter(part => part !== '');
  return [trimmed, ...parts].join(separator);
}

/**
 * Fill a brief template's placeholders.
 *
 * @param {string} template - configured template.
 * @param {object} values - replacement values by placeholder.
 * @returns {string} the rendered text.
 */
function renderTemplate(template, values) {
  let text = template;
  for (const [key, value] of Object.entries(values)) {
    text = text.replaceAll(key, value);
  }
  return text;
}

/**
 * Read the preset an agent was composed from.
 *
 * @param {object} ctx - Cordis context.
 * @param {object} agent - live agent handle.
 * @returns {string|undefined} the preset id, or undefined when the agent has none.
 */
function composedPreset(ctx, agent) {
  try {
    return ctx.agentPresets.composedPreset(agent.ctx);
  } catch {
    return undefined;
  }
}

/**
 * Whether a session belongs to a delegated child rather than a top-level agent.
 *
 * Both origin and delegationDepth are set for spawn and fork children alike, so
 * either one identifies delegated work.
 *
 * @param {object} agent - live agent handle.
 * @returns {boolean} true when the agent's session is a delegated child.
 */
function isDelegated(agent) {
  const header = agent.session?.header;
  if (undefined === header) return false;
  return header.origin === 'subagent' || (header.delegationDepth ?? 0) > 0;
}

/**
 * Whether plan mode forbids mutating the workspace right now.
 *
 * Plan mode lives in an isolated realm inside the preset, so it is reached
 * through the preset registry's serviceFor rather than ctx.get. A preset without
 * plan mode has no such service, which leaves the answer false. A controller
 * whose state cannot be read counts as plan mode: a brief that asks for file
 * changes must not be delivered while the workspace is off-limits.
 *
 * @param {object} ctx - Cordis context.
 * @param {object} agent - live agent handle.
 * @returns {boolean} true when plan mode is active, pending, or unreadable.
 */
function planModeActive(ctx, agent) {
  let controller;
  try {
    controller = ctx.agentPresets.serviceFor(agent, 'planMode');
  } catch {
    return false;
  }
  if (undefined === controller || typeof controller.get !== 'function') return false;
  try {
    const state = controller.get(agent);
    return state.active === true || state.pending === true;
  } catch {
    // The plan-mode projection is not readable yet, so plan mode may still
    // activate: treat the workspace as off-limits until it answers.
    return true;
  }
}

/**
 * The directory a session's workspace files live in.
 *
 * The session's ORIGINAL directory is used, not its current one: the memory file
 * must stay where the next session will look for it, even when the model changes
 * directory during this session.
 *
 * @param {object} ctx - Cordis context.
 * @param {object} agent - live agent handle.
 * @returns {string|undefined} the absolute directory, or undefined when unknown.
 */
function workspaceDirectory(ctx, agent) {
  const created = agent.session?.header?.cwd;
  if (typeof created === 'string' && '' !== created) return created;
  try {
    const service = ctx.get('workingDirectory');
    if (undefined === service) return undefined;
    const directory = service.get(agent.session);
    return typeof directory === 'string' && '' !== directory ? directory : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Read the workspace's memory file.
 *
 * @param {object} ctx - Cordis context.
 * @param {string} path - absolute path of the memory file.
 * @param {number} maxChars - ceiling on the returned text.
 * @param {AbortSignal} signal - abort signal for the read.
 * @returns {Promise<string|undefined>} the file's text, or undefined when there is none to read.
 */
async function readMemoryFile(ctx, path, maxChars, signal) {
  const fs = ctx.get('fs');
  if (undefined === fs) return undefined;
  try {
    const target = await fs.resolve(path, { signal });
    const text = await fs.readText(target, signal);
    if (typeof text !== 'string' || '' === text.trim()) return undefined;
    return text.length > maxChars ? `${text.slice(0, maxChars)}\n...` : text;
  } catch {
    // A missing or unreadable memory file is a normal state for a workspace that
    // has not recorded anything yet; it only means no context to add.
    return undefined;
  }
}

/**
 * Install the maintenance scheduler.
 *
 * @param {object} ctx - Cordis context.
 * @param {object} config - plugin configuration.
 */
export function apply(ctx, config = {}) {
  const presetId = requireString(config.presetId, 'presetId');
  const everyNTurns = requirePositiveInteger(config.everyNTurns, 'everyNTurns');
  const memoryFile = requireString(config.memoryFile, 'memoryFile');
  const agentMdFile = requireString(config.agentMdFile, 'agentMdFile');
  const archiveDir = requireString(config.archiveDir, 'archiveDir');
  const protectedPaths = requireStringList(config.protectedPaths, 'protectedPaths');
  const briefTemplate = requireString(config.brief, 'brief');
  const initTemplate = requireString(config.init, 'init');
  const maxMemoryChars = config.maxMemoryChars === undefined
    ? DEFAULT_MAX_MEMORY_CHARS
    : requirePositiveInteger(config.maxMemoryChars, 'maxMemoryChars');

  // Per-process bookkeeping, keyed by session id. It survives ordinary turns
  // and resume in this host process; a reload or restart starts a new table, so
  // the initialization/memory notices may be delivered again for an existing
  // session. The durable turn counter still keeps the cadence correct.
  const sessions = new Map();

  /**
   * Read one session's bookkeeping, creating it on first use. Refresh its
   * insertion order so long-lived active sessions are not evicted as stale.
   *
   * @param {string} sessionId - the session's id.
   * @returns {{ memoryRead: boolean, pending: boolean, initSent: boolean }} the session's bookkeeping.
   */
  const stateOf = (sessionId) => {
    let state = sessions.get(sessionId);
    if (undefined !== state) {
      sessions.delete(sessionId);
      sessions.set(sessionId, state);
      return state;
    }
    state = { memoryRead: false, pending: false, initSent: false };
    sessions.set(sessionId, state);
    while (sessions.size > MAX_TRACKED_SESSIONS) {
      const oldest = sessions.keys().next();
      if (oldest.done === true) break;
      sessions.delete(oldest.value);
    }
    return state;
  };

  ctx.on('agent/pre-step', async ({ agent, messages, turn, step, signal }, next) => {
    const decision = await next();

    const sessionId = agent.session?.header?.id;
    if (undefined === sessionId) return decision;

    const due = 0 === turn % everyNTurns;

    // Do not allocate bookkeeping for every other preset and delegated child:
    // those sessions share this host process and must not evict tracked work.
    if (composedPreset(ctx, agent) !== presetId) return decision;
    if (isDelegated(agent)) return decision;

    const state = stateOf(sessionId);

    /**
     * Leave the step alone, remembering a due cycle that could not be served.
     *
     * @returns {object} the unchanged decision.
     */
    const defer = () => {
      if (due) state.pending = true;
      return decision;
    };

    // Plan mode forbids mutating the workspace.
    if (planModeActive(ctx, agent)) return defer();

    if (decision.kind === 'reject') return defer();

    // Both messages ride the first step of a turn. Later steps of the same turn
    // must not re-arm the pending flag, or one due turn would deliver twice.
    if (step !== 1) return decision;

    // An empty first entry owns a no-step turn: adding a message to it would
    // turn that turn into a model call the harness did not plan.
    if (0 === decision.messages.length) return defer();

    const directory = workspaceDirectory(ctx, agent);
    if (undefined === directory) return defer();

    const memoryPath = absolutePath(directory, memoryFile);
    const agentMdPath = absolutePath(directory, agentMdFile);
    const archivePath = absolutePath(directory, archiveDir);
    // The knowledge file, the agent MD and the archive are on the cleanup
    // keep-out list by construction. The prompt still permits the explicit
    // memory rewrite and targeted AGENTS corrections that are their purpose.
    const protectedAbsolute = [...new Set([
      memoryPath,
      agentMdPath,
      archivePath,
      ...protectedPaths.map((path) => absolutePath(directory, path)),
    ])];

    const inserted = [];

    if (!state.memoryRead) {
      const memory = await readMemoryFile(ctx, memoryPath, maxMemoryChars, signal);
      if (signal?.aborted) return defer();
      state.memoryRead = true;
      if (undefined !== memory) {
        inserted.push({
          id: `${MEMORY_ID_PREFIX}${turn}`,
          kind: MEMORY_SOURCE_KIND,
          summary: boundSummary(`工作区记忆：${memoryFile}`),
          text: [
            `工作区记忆——此前的工作在这里留下的经验（${memoryPath}）。`,
            '把这些内容当作可借鉴的先前经验；看起来可疑或可能过期的地方要重新核实。',
            '',
            memory,
          ].join('\n'),
        });
      }
    }

    // Initialization: a fresh standard-deferred session's first step is the
    // intentionally write-free inspection step. Defer its init notice until
    // the mask lifts, so the prompt never asks this step to write a file.
    const deferInitForFirstStep = config.deferInitFirstStep === true && turn === 1 && step === 1;

    if (!state.initSent && !deferInitForFirstStep) {
      state.initSent = true;
      inserted.push({
        id: `${INIT_ID_PREFIX}${turn}`,
        kind: INIT_SOURCE_KIND,
        summary: boundSummary('写入工作区规则文件'),
        text: renderTemplate(initTemplate, {
          '{{base}}': directory,
          '{{memory}}': memoryPath,
          '{{agentmd}}': agentMdPath,
          '{{archive}}': archivePath,
          '{{protected}}': protectedAbsolute.map((path) => `- ${path}`).join('\n'),
          '{{every}}': String(everyNTurns),
        }),
      });
    }

    if (due || state.pending) {
      state.pending = false;
      inserted.push({
        id: `${BRIEF_ID_PREFIX}${turn}`,
        kind: BRIEF_SOURCE_KIND,
        summary: '例行工作区维护',
        text: renderTemplate(briefTemplate, {
          '{{base}}': directory,
          '{{memory}}': memoryPath,
          '{{agentmd}}': agentMdPath,
          '{{archive}}': archivePath,
          '{{protected}}': protectedAbsolute.map((path) => `- ${path}`).join('\n'),
          '{{every}}': String(everyNTurns),
        }),
      });
    }

    if (0 === inserted.length) return decision;

    // Fold the context right after the claimed batch, the slot the
    // workspace-instructions context uses, so the direct prompt precedes it and
    // the driver-appended runtime context follows it.
    const lastClaimedIndex = decision.messages.findLastIndex(message => messages.includes(message));
    const toInsert = inserted.map(entry => ({
      id: entry.id,
      role: 'user',
      content: [{ type: 'text', text: entry.text }],
      source: { kind: entry.kind, form: 'notice', summary: entry.summary },
    }));
    return { ...decision, messages: decision.messages.toSpliced(lastClaimedIndex + 1, 0, ...toInsert) };
  });
}
