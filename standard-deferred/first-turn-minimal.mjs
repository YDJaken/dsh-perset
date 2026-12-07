/*
 * first-turn-minimal — first-step tool mask for the standard-deferred agent preset.
 *
 * On a brand-new, human-started session composed from `standard-deferred`, this
 * preset-row plugin masks every inherited tool except `config.minimalTools` for
 * the session's first step. The mask is installed when the agent is created
 * (`agent/created` is awaited by the agent factory before any step runs) and
 * lifted when the first `step/start` is appended, so every later step — second
 * step, second turn, a retried first step, a resumed session — gets the full
 * catalog. A delegated child session and any session on another preset are
 * never masked.
 *
 * Mechanism: `agent.ctx.tools.restrict({ allow })`. The step tool set is
 * resolved at the start of each `preStep` and snapshots the restriction, so the
 * mask reaches tool declarations, lookup, and execution alike: a masked tool is
 * absent from the request and a call to its name returns `UNKNOWN_TOOL`.
 * `system-prompt/assemble` carries no tools; its waterfall only appends the
 * notice that names the step's visible tools.
 *
 * Bounds: a restriction names inherited tools only. A `minimalTools` entry that
 * only the agent's own scope registered stays visible and is reported as
 * agent-local; an entry that nothing registered yet is admitted as soon as
 * `tools/change` makes it visible. The hook fails open: an unreadable session
 * log or an installation error leaves the full catalog in place.
 *
 * Placement: lives at the bundle's top-level insert row instead of inside the
 * preset row's `config.plugins[]`. dsh-app-boot's `anchorInsertedPluginNames`
 * resolves relative `./xxx.mjs` names against the patch file's directory for
 * top-level rows, but not for nested preset plugin entries — the latter are
 * activated against the preset's `ctx.baseUrl` (= profile directory), so a
 * relative path there fails to resolve. Hosting the plugin at the bundle's
 * top level keeps the relative path anchored to this file's directory.
 *
 * Pure ESM; no imports. Exports a Cordis function plugin (named `name` +
 * `inject` + `apply`, no default export — see the AGENTS postmortem on
 * default-export dropping the namespace). Loaded by this preset's
 * `cordis.patch.yml` as a relative `./first-turn-minimal.mjs` name.
 */
export const name = 'first-turn-minimal';
export const inject = ['agentPresets', 'tools'];

/** The id of the preset this hook belongs to; gates the mask to that preset's agents. */
const TARGET_PRESET = 'standard-deferred';

/** Read-only first-step set used when `config.minimalTools` is absent. */
const READ_ONLY_TOOLS = [
  'ask_user_question',
  'pwsh',
  'bash',
  'read',
  'glob',
  'grep',
  'web_search',
];

/** Name of the prompt section that tells the model which tools this step exposes. */
const SECTION_NAME = 'preset:first-turn-minimal:notice';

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
  } catch (error) {
    // The agent carries no composition yet; it is not this preset's to mask.
    return undefined;
  }
}

/**
 * Whether a session belongs to a delegated child rather than a top-level agent.
 *
 * `origin` and `delegationDepth` are set for spawn and fork children alike.
 *
 * @param {object} agent - live agent handle.
 * @returns {boolean} true when the agent's session is a delegated child.
 */
function isDelegated(agent) {
  const header = agent.session?.header;
  if (header === undefined) return false;
  return header.origin === 'subagent' || (header.delegationDepth ?? 0) > 0;
}

/**
 * Whether the session log shows a step that already started. A log this build
 * cannot read counts as begun, so the mask fails open.
 *
 * @param {object} agent - live agent handle.
 * @returns {boolean} true when the session is not at its first step.
 */
function hasBegun(agent) {
  const events = typeof agent.session?.snapshotEvents === 'function'
    ? agent.session.snapshotEvents()
    : undefined;
  if (events === undefined) return true;
  return events.some((event) => event.type === 'step/start');
}

/**
 * Whether the mask applies to an agent.
 *
 * @param {object} ctx - Cordis context.
 * @param {object} agent - live agent handle.
 * @returns {boolean} true for a fresh, top-level session of this preset.
 */
function eligible(ctx, agent) {
  if (agent?.session === undefined || isDelegated(agent) || hasBegun(agent)) return false;
  return composedPreset(ctx, agent) === TARGET_PRESET;
}

/**
 * Build the notice section for one first step.
 *
 * @param {string[]} visible - names of the tools the step admits.
 * @returns {string} the prompt section text.
 */
function buildNoticeSection(visible) {
  const list = visible.length === 0
    ? '- (no tools are visible this step)'
    : visible.map((name) => '- ' + name).join('\n');
  return [
    '## Minimal mode (first step only)',
    '',
    'You are at the very start of a fresh session. For THIS step only, this',
    'preset masks every tool except the ones listed below. From your next step',
    'on, the full catalog is restored automatically.',
    '',
    'Tools visible this step:',
    list,
    '',
    'A masked tool cannot be called this step: calling its name returns',
    'UNKNOWN_TOOL. This step has no write or edit tool, so inspect the',
    'workspace now and make every file change in a later step.',
    'If the user asks for something you cannot do with this set, answer with',
    'what you CAN do now and note that the full set arrives on the next',
    'step — do not invent tool names or refuse on the user\'s behalf.',
    'ask_user_question is kept so you can resolve ambiguity when a follow-up',
    'question is the right move.',
  ].join('\n');
}

/**
 * Apply the hook: install, refresh, and lift the first-step mask, and append
 * the notice section.
 *
 * @param {object} ctx - Cordis context.
 * @param {{ minimalTools?: string[] }} [config] - `minimalTools` names the tools the first step keeps.
 */
export function apply(ctx, config = {}) {
  const keep = [...(config.minimalTools ?? READ_ONLY_TOOLS)];
  /**
   * Mask state per session while its agent is tracked: `admitted` names the
   * inherited tools the mask keeps, `lift` removes the mask, and `lifted`
   * marks a session that must stay unmasked.
   */
  const masks = new WeakMap();
  const tracked = new Set();
  /** Set while a mask is installed or replaced: every `restrict()` emits `tools/change`. */
  let installing = false;

  /**
   * Log a warning; the hook never breaks agent creation over its own failure.
   *
   * @param {string} message - log message.
   * @param {unknown[]} args - log arguments.
   */
  const warn = (message, ...args) => {
    try {
      ctx.logger.warn(message, ...args);
    } catch (error) {
      // No logger service is mounted in this profile; the mask still fails open silently.
    }
  };

  /**
   * Install or replace the mask of one tracked agent.
   *
   * @param {object} agent - live agent handle.
   */
  const install = (agent) => {
    const state = masks.get(agent.session);
    const tools = agent.ctx.tools;
    const present = keep.filter((name) => tools.get(name, agent) !== undefined);
    const previous = state.lift;
    state.lift = () => {};
    state.admitted = new Set();
    const local = [];
    installing = true;
    try {
      previous?.();
      let failure;
      try {
        state.lift = tools.restrict({ allow: present });
        state.admitted = new Set(present);
      } catch (error) {
        failure = error;
        // A name registered only in the agent's own scope is not restrictable; admit the rest.
        for (const name of present) {
          try {
            tools.restrict({ allow: [name] })();
            state.admitted.add(name);
          } catch (nameError) {
            local.push(name);
          }
        }
        if (state.admitted.size > 0) state.lift = tools.restrict({ allow: [...state.admitted] });
      }
      // Nothing admitted means nothing is masked; report the failure so the caller fails open.
      if (state.admitted.size === 0 && failure !== undefined) throw failure;
    } finally {
      installing = false;
    }
    const absent = keep.filter((name) => !present.includes(name));
    if (local.length > 0 || absent.length > 0) {
      warn('first-turn-minimal: first-step mask of agent %s keeps %d tools; not maskable (agent-local): %s; not registered: %s',
        agent.id, state.admitted.size, local.join(', ') || '(none)', absent.join(', ') || '(none)');
    }
  };

  /**
   * Lift the mask of one agent and stop tracking it.
   *
   * @param {object} agent - live agent handle.
   */
  const lift = (agent) => {
    const state = masks.get(agent.session);
    if (state === undefined || state.lifted) return;
    state.lifted = true;
    masks.delete(agent.session);
    tracked.delete(agent);
    try {
      state.lift?.();
    } catch (error) {
      warn('first-turn-minimal: could not lift the first-step mask of agent %s: %s', agent.id, String(error));
    }
  };

  /**
   * Admit a `minimalTools` entry that became visible after the mask was installed.
   *
   * @param {object} agent - live agent handle.
   */
  const refresh = (agent) => {
    if (installing) return;
    const state = masks.get(agent.session);
    const tools = agent.ctx.tools;
    const present = keep.filter((name) => tools.get(name, agent) !== undefined);
    if (present.every((name) => state.admitted.has(name))) return;
    try {
      install(agent);
    } catch (error) {
      warn('first-turn-minimal: could not refresh the first-step mask of agent %s: %s', agent.id, String(error));
      lift(agent);
    }
  };

  ctx.on('agent/created', ({ agent }) => {
    if (!eligible(ctx, agent)) return undefined;
    masks.set(agent.session, { admitted: new Set(), lift: () => {}, lifted: false });
    tracked.add(agent);
    try {
      install(agent);
    } catch (error) {
      warn('first-turn-minimal: could not mask the first step of agent %s: %s', agent.id, String(error));
      lift(agent);
    }
    return undefined;
  });
  ctx.on('tools/change', () => {
    for (const agent of [...tracked]) refresh(agent);
  });
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'step/start') return;
    for (const agent of tracked) {
      if (agent.session === session) lift(agent);
    }
  });
  ctx.on('agent/disposed', ({ agent }) => lift(agent));

  ctx.on('system-prompt/assemble', async (assembly, context, next) => {
    const assembled = await next();
    const agent = context?.agent;
    const state = agent === undefined ? undefined : masks.get(agent.session);
    if (state === undefined || state.lifted || !eligible(ctx, agent)) return assembled;

    const visible = ctx.tools.getAll(agent).map((tool) => tool.name);
    // `order` is required on PromptSection; a missing key becomes `order: undefined`,
    // which the session's JSON snapshot validation rejects at the system/message append.
    const notice = { name: SECTION_NAME, order: 9999, text: buildNoticeSection(visible) };
    return { ...assembled, sections: [...(assembled.sections ?? []), notice] };
  });
}
