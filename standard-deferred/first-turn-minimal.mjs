/*
 * first-turn-minimal — first-step tool mask for the standard-deferred agent preset.
 *
 * On a fresh, top-level session composed from `standard-deferred`, this
 * preset-row plugin masks inherited tools outside `config.minimalTools` for
 * the session's first step. The mask is installed when the agent is created
 * (`agent/created` is awaited by the agent factory before any step runs) and
 * lifted when the first `step/start` is appended, so later steps, retried
 * steps, and resumed sessions get the normal catalog. A delegated child
 * session, a session on another preset, an already-started session, and a
 * session starting in plan mode are never masked.
 *
 * Mechanism: `agent.ctx.tools.restrict({ allow })`. The step tool set is
 * resolved at the start of each `preStep` and snapshots the restriction, so the
 * mask reaches tool declarations, lookup, and execution alike. Restrictions
 * apply only to inherited tools: tools registered in the agent's own scope
 * (for example `cua_run_code`, plan-mode's `exit_plan_mode`) remain visible.
 * The notice therefore lists `ctx.tools.getAll(agent)` at assembly time and
 * calls that list authoritative; `minimalTools` is a keep-list, not a claim
 * that an agent-local tool can be removed.
 *
 * The notice is a real admitted system-prompt section. When the mask lifts,
 * the hook emits the same section with empty text and a replacement notice,
 * so the core system-prompt admission retires the earlier first-step
 * instructions instead of leaving them active for the rest of the session.
 *
 * Bounds and failure handling: a restriction name must be an inherited tool.
 * Agent-local keep-list names stay visible and are reported. A late inherited
 * keep-list tool is picked up on `tools/change` by briefly lifting the old
 * restriction before recomputing the allow set. The hook fails open when its
 * session log cannot be read or the registry refuses the mask; disposal lifts
 * every mask owned by this plugin.
 *
 * Placement: lives at the bundle's top-level insert row. dsh-app-boot anchors
 * relative `./xxx.mjs` names at the patch file directory for top-level rows;
 * nested preset entries resolve against the preset's `ctx.baseUrl` instead.
 * Pure ESM. Exports a Cordis function plugin (`name` + `inject` + `apply`, no
 * default export).
 */
export const name = 'first-turn-minimal';
export const inject = ['agentPresets', 'tools'];

/** The id of the preset this hook belongs to; gates the mask to that preset's agents. */
const TARGET_PRESET = 'standard-deferred';

/** First-step keep-list used when `config.minimalTools` is absent. */
const DEFAULT_MINIMAL_TOOLS = [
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

/** Replacement emitted when the first-step instructions are withdrawn. */
const RETIRE_TEXT = '首步精简限制已解除。之后不再应用上述首步工具清单；以当前请求实际提供的工具，以及平台、模型路由和会话模式决定的能力为准。';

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
 * @param {object} agent - live agent handle.
 * @returns {boolean} true when the agent's session is a delegated child.
 */
function isDelegated(agent) {
  const header = agent.session?.header;
  if (header === undefined) return false;
  return header.origin === 'subagent' || (header.delegationDepth ?? 0) > 0;
}

/**
 * Whether the session is in, or entering, plan mode. Plan mode owns a
 * tool-mediated approval flow and the shipped plan section describes a stable
 * catalog, so the first-step mask must not degrade it.
 *
 * @param {object} ctx - Cordis context.
 * @param {object} agent - live agent handle.
 * @returns {boolean} true when the plan-mode controller reports active or pending.
 */
function planModeActive(ctx, agent) {
  if (typeof ctx.agentPresets.serviceFor !== 'function') return false;
  let controller;
  try {
    controller = ctx.agentPresets.serviceFor(agent, 'planMode');
  } catch (error) {
    // No plan-mode controller is mounted in this preset.
    return false;
  }
  if (controller === undefined || typeof controller.get !== 'function') return false;
  try {
    const state = controller.get(agent);
    return state?.active === true || state?.pending === true;
  } catch (error) {
    // An unreadable plan state may be an active approval flow; do not mask it.
    return true;
  }
}

/**
 * Whether the session log shows a step that already started. A log this build
 * cannot read counts as begun, so the mask fails open.
 *
 * @param {object} agent - live agent handle.
 * @returns {boolean} true when the session is not at its first step.
 */
function hasBegun(agent) {
  try {
    const events = typeof agent.session?.snapshotEvents === 'function'
      ? agent.session.snapshotEvents()
      : undefined;
    if (events === undefined) return true;
    return events.some((event) => event.type === 'step/start');
  } catch (error) {
    // An unreadable log is not proof of a fresh session.
    return true;
  }
}

/**
 * Whether the mask applies to an agent.
 *
 * @param {object} ctx - Cordis context.
 * @param {object} agent - live agent handle.
 * @returns {boolean} true for a fresh, top-level session of this preset outside plan mode.
 */
function eligible(ctx, agent) {
  if (agent?.session === undefined || isDelegated(agent) || hasBegun(agent)) return false;
  if (planModeActive(ctx, agent)) return false;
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
    ? '- （本步没有可见工具）'
    : visible.map((name) => '- ' + name).join('\n');
  return [
    '## 首步精简模式（仅本步骤）',
    '',
    '你正在一个全新会话的起始步骤。本预设只在当前步骤启用工具掩码；下面列出的工具是本步的权威清单。',
    '未列出的工具本步不可用，调用会返回 UNKNOWN_TOOL；即使前文、技能目录、角色说明或之前缓存的提示提到它们，本步也不适用。',
    '',
    '本步可见工具：',
    list,
    '',
    '本步保留的 shell 只用于只读检查；不要用它、cua_run_code 或其他可用工具写文件、改配置或执行会改动工作区的生成器。专用 write/edit 会在解除掩码后的步骤按当前目录提供，实际可用性仍受平台、模型路由、计划模式和团队状态约束。',
    '如果本步工具不足以完成操作，说明你现在能做什么，并把修改留到后续步骤；不要臆造工具名，也不要替用户拒绝。需要用户决定时使用 ask_user_question。',
  ].join('\n');
}

/**
 * Apply the hook: install, refresh, and lift the first-step mask, and manage
 * the admitted notice section.
 *
 * @param {object} ctx - Cordis context.
 * @param {{ minimalTools?: string[] }} [config] - `minimalTools` names tools the first step keeps.
 */
export function apply(ctx, config = {}) {
  const keep = [...new Set(config.minimalTools ?? DEFAULT_MINIMAL_TOOLS)];
  /** Per-session mask state while the agent is tracked. */
  const masks = new WeakMap();
  const tracked = new Set();
  /** Sessions whose notice was actually assembled and therefore need retirement. */
  const retiring = new WeakSet();
  /** Set while a mask is installed or replaced: `restrict()` and its disposer emit tools/change. */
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
   * The previous restriction is lifted before discovery, because a restricted
   * `tools.get(name, agent)` hides inherited tools and would make late names
   * permanently undiscoverable.
   *
   * @param {object} agent - live agent handle.
   */
  const install = (agent) => {
    const state = masks.get(agent.session);
    if (state === undefined) return;
    const tools = agent.ctx.tools;
    const previous = state.lift;
    installing = true;
    try {
      state.lift = () => {};
      state.admitted = new Set();
      previous?.();
      const present = keep.filter((name) => tools.get(name, agent) !== undefined);
      const local = [];
      let failure;
      try {
        state.lift = tools.restrict({ allow: present });
        state.admitted = new Set(present);
      } catch (error) {
        failure = error;
        // Agent-local names cannot be restricted; leave them visible and admit the rest.
        for (const name of present) {
          try {
            const dispose = tools.restrict({ allow: [name] });
            dispose();
            state.admitted.add(name);
          } catch (nameError) {
            local.push(name);
          }
        }
        if (state.admitted.size > 0) state.lift = tools.restrict({ allow: [...state.admitted] });
      }
      // Nothing admitted means nothing is masked; report the failure so the caller fails open.
      if (state.admitted.size === 0 && failure !== undefined) throw failure;
      const absent = keep.filter((name) => !present.includes(name));
      if (local.length > 0 || absent.length > 0) {
        warn('first-turn-minimal: first-step mask of agent %s keeps %d tools; not maskable (agent-local): %s; not registered: %s',
          agent.id, state.admitted.size, local.join(', ') || '(none)', absent.join(', ') || '(none)');
      }
    } finally {
      installing = false;
    }
  };

  /**
   * Lift the mask of one agent and stop tracking it. The first-step notice is
   * scheduled for withdrawal if a model request actually assembled it.
   *
   * @param {object} agent - live agent handle.
   */
  const lift = (agent) => {
    const state = masks.get(agent.session);
    if (state === undefined || state.lifted) return;
    state.lifted = true;
    if (state.noticed) retiring.add(agent.session);
    masks.delete(agent.session);
    tracked.delete(agent);
    try {
      state.lift?.();
    } catch (error) {
      warn('first-turn-minimal: could not lift the first-step mask of agent %s: %s', agent.id, String(error));
    }
  };

  /**
   * Recompute the mask after a tool-set change, or lift it when plan mode has
   * made its exit tool available.
   *
   * @param {object} agent - live agent handle.
   */
  const refresh = (agent) => {
    if (installing) return;
    const state = masks.get(agent.session);
    if (state === undefined || state.lifted) return;
    if (planModeActive(ctx, agent)) {
      lift(agent);
      return;
    }
    try {
      install(agent);
    } catch (error) {
      warn('first-turn-minimal: could not refresh the first-step mask of agent %s: %s', agent.id, String(error));
      lift(agent);
    }
  };

  ctx.on('agent/created', ({ agent }) => {
    let ok = false;
    try {
      ok = eligible(ctx, agent);
    } catch (error) {
      warn('first-turn-minimal: could not inspect agent %s at creation: %s', agent.id, String(error));
    }
    if (!ok) return undefined;
    masks.set(agent.session, { admitted: new Set(), lift: () => {}, lifted: false, noticed: false });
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
  // Restricted layers live on agent scopes; lift them when this plugin reloads or unloads.
  ctx.effect(() => () => {
    for (const agent of [...tracked]) lift(agent);
  });

  ctx.on('system-prompt/assemble', async (assembly, context, next) => {
    const assembled = await next();
    const agent = context?.agent;
    if (agent?.session === undefined || composedPreset(ctx, agent) !== TARGET_PRESET) return assembled;
    const state = masks.get(agent.session);
    if (state === undefined || state.lifted) {
      if (!retiring.has(agent.session)) return assembled;
      return {
        ...assembled,
        sections: [...(assembled.sections ?? []), {
          name: SECTION_NAME,
          order: 9999,
          text: '',
          replacement: RETIRE_TEXT,
        }],
      };
    }
    if (!eligible(ctx, agent)) return assembled;

    const visible = ctx.tools.getAll(agent).map((tool) => tool.name);
    state.noticed = true;
    // `order` is required; 9999 keeps the notice near the end of the assembled prompt.
    const notice = { name: SECTION_NAME, order: 9999, text: buildNoticeSection(visible) };
    return { ...assembled, sections: [...(assembled.sections ?? []), notice] };
  });
}
