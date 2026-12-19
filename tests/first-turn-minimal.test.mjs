/*
 * Regression checks for ../standard-deferred/first-turn-minimal.mjs.
 *
 * Run: node --test .agent-presets/tests/
 *
 * Lives outside the preset directory on purpose: sync.ps1 copies every .mjs
 * of a preset directory into the installed bundle.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { format } from 'node:util'
import { apply } from '../standard-deferred/first-turn-minimal.mjs'

const INHERITED = [
  'ask_user_question', 'pwsh', 'read', 'glob', 'grep', 'web_search',
  'bash', 'write', 'edit', 'workflow', 'ralph', 'todo_write', 'mcp__x__tool',
]
/** The read-only set this machine can register: `bash` is absent on Windows. */
const ADMITTED = ['ask_user_question', 'glob', 'grep', 'pwsh', 'read', 'web_search']

/**
 * Build one fake host whose registry intersects restrictions like the real one.
 *
 * @param {object} [options] - `absent` unregisters inherited names, `local` registers names in the agent's own
 *   scope, `delegated`, `begun`, and `preset` describe the session, `broken` makes every restrict() throw.
 * @returns {object} the agent, an `emit` helper, `warnings`, `visible()` names, `inherited` names, and `assemble()`.
 */
function harness(options = {}) {
  const { absent = [], local = [], delegated = false, begun = false, preset = 'standard-deferred', broken = false, minimalTools } = options
  const inherited = new Set(INHERITED.filter((name) => !absent.includes(name)))
  const own = new Set(local)
  const active = []
  const listeners = new Map()
  const warnings = []
  const session = {
    id: 'agent-1',
    header: delegated ? { origin: 'subagent', delegationDepth: 1 } : {},
    snapshotEvents: () => (begun ? [{ type: 'step/start' }] : []),
  }
  const agent = { id: 'agent-1', session }
  /** Names the registry shows: own registrations, plus inherited ones every active mask admits. */
  const visible = () => [...inherited, ...own]
    .filter((name) => own.has(name) || active.every((set) => set.has(name)))
  agent.ctx = { tools: {
    get: (name) => (inherited.has(name) || own.has(name) ? { name } : undefined),
    getAll: () => visible().map((name) => ({ name })),
    restrict: ({ allow }) => {
      if (broken) throw new Error('registry unavailable')
      const unknown = allow.filter((name) => !inherited.has(name))
      if (unknown.length > 0) throw new Error(`names unknown global tool(s) ${unknown.join(', ')}`)
      const set = new Set(allow)
      active.push(set)
      return () => {
        const index = active.indexOf(set)
        if (index >= 0) active.splice(index, 1)
        emit('tools/change')
      }
    },
  } }
  const ctx = {
    tools: agent.ctx.tools,
    agentPresets: { composedPreset: () => preset },
    logger: { warn: (message, ...args) => warnings.push(format(message, ...args)) },
    on: (event, listener) => { listeners.set(event, [...(listeners.get(event) ?? []), listener]) },
    effect: (create) => create(),
  }
  const emit = (event, ...args) => {
    for (const listener of listeners.get(event) ?? []) listener(...args)
  }
  /** Run the assemble waterfall over the agent's step and return its presentation. */
  const assemble = async () => {
    const base = { sections: [{ name: 'base', text: 'base' }] }
    let presentation = base
    for (const listener of listeners.get('system-prompt/assemble') ?? []) {
      presentation = await listener(presentation, { agent, toolSet: {} }, async () => base)
    }
    return presentation
  }
  apply(ctx, minimalTools === undefined ? {} : { minimalTools })
  return { agent, ctx, emit, warnings, visible, inherited, assemble }
}

test('a fresh session masks every inherited tool outside the read-only set', () => {
  const h = harness({ absent: ['bash'] })
  h.emit('agent/created', { agent: h.agent })
  assert.deepEqual(h.visible().sort(), ADMITTED)
  const posix = harness()
  posix.emit('agent/created', { agent: posix.agent })
  assert.deepEqual(posix.visible().sort(), [...ADMITTED, 'bash'].sort())
})

test('the first step/start lifts the mask and later steps keep the full catalog', () => {
  const h = harness()
  h.emit('agent/created', { agent: h.agent })
  h.emit('session/event', h.agent.session, { type: 'step/start' })
  assert.deepEqual(h.visible().sort(), [...h.inherited].sort())
  h.emit('session/event', h.agent.session, { type: 'step/start' })
  h.emit('tools/change')
  assert.equal(h.visible().length, INHERITED.length)
})

test('a delegated child session, another preset, and a begun session are never masked', async () => {
  for (const options of [{ delegated: true }, { preset: 'standard' }, { begun: true }]) {
    const h = harness(options)
    h.emit('agent/created', { agent: h.agent })
    assert.equal(h.visible().length, INHERITED.length, JSON.stringify(options))
    assert.equal((await h.assemble()).sections.length, 1, JSON.stringify(options))
  }
})

test('a keep-list name missing on this machine is left out of the mask and reported', () => {
  const h = harness({ absent: ['bash'] })
  h.emit('agent/created', { agent: h.agent })
  assert.equal(h.visible().includes('bash'), false)
  assert.equal(h.visible().includes('read'), true)
  assert.equal(h.visible().includes('write'), false)
  assert.match(h.warnings.join('\n'), /not registered: bash$/)
})

test("a keep-list name only the agent's own scope registered stays visible and is reported as agent-local", () => {
  const h = harness({ absent: ['read'], local: ['read'], minimalTools: ['read', 'glob', 'pwsh'] })
  h.emit('agent/created', { agent: h.agent })
  assert.equal(h.visible().includes('read'), true)
  assert.equal(h.visible().includes('glob'), true)
  assert.equal(h.visible().includes('pwsh'), true)
  assert.equal(h.visible().includes('write'), false)
  assert.match(h.warnings.join('\n'), /agent-local\): read/)
})

test('a keep-list name shadowed in the agent\'s own scope is still admitted by the mask', () => {
  const h = harness({ local: ['read'] })
  h.emit('agent/created', { agent: h.agent })
  assert.equal(h.visible().includes('read'), true)
  assert.equal(h.visible().includes('write'), false)
})

test('a keep-list name registered after the mask is installed is admitted on tools/change', () => {
  const h = harness({ absent: ['web_search'] })
  h.emit('agent/created', { agent: h.agent })
  assert.equal(h.visible().includes('web_search'), false)
  h.inherited.add('web_search')
  h.emit('tools/change')
  assert.equal(h.visible().includes('web_search'), true)
  assert.equal(h.visible().includes('write'), false)
})

test('a registry that rejects the mask fails open with the full catalog and no notice', async () => {
  const h = harness({ broken: true })
  h.emit('agent/created', { agent: h.agent })
  assert.equal(h.visible().length, INHERITED.length)
  assert.equal((await h.assemble()).sections.length, 1)
  assert.match(h.warnings.join('\n'), /could not mask/)
})

test('the notice names the tools the first step admits and is withdrawn from the next step', async () => {
  const h = harness({ absent: ['bash'] })
  h.emit('agent/created', { agent: h.agent })
  const first = await h.assemble()
  assert.equal(first.sections.length, 2)
  assert.equal(first.sections[1].name, 'preset:first-turn-minimal:notice')
  for (const name of ADMITTED) assert.match(first.sections[1].text, new RegExp(`^- ${name}$`, 'm'))
  assert.doesNotMatch(first.sections[1].text, /^- (write|edit|bash)$/m)
  assert.match(first.sections[1].text, /权威清单/)
  h.emit('session/event', h.agent.session, { type: 'step/start' })
  const second = await h.assemble()
  assert.equal(second.sections.length, 2)
  assert.equal(second.sections[1].name, 'preset:first-turn-minimal:notice')
  assert.equal(second.sections[1].text, '')
  assert.match(second.sections[1].replacement, /首步精简限制已解除/)
})

test('a session starting in plan mode is not masked and gets no notice', async () => {
  const h = harness()
  h.ctx.agentPresets.serviceFor = () => ({ get: () => ({ active: true }) })
  h.emit('agent/created', { agent: h.agent })
  assert.equal(h.visible().length, INHERITED.length)
  assert.equal((await h.assemble()).sections.length, 1)
})

test('plan mode becoming active during the first step lifts the whole mask', () => {
  const h = harness()
  let plan = { active: false }
  h.ctx.agentPresets.serviceFor = () => ({ get: () => plan })
  h.emit('agent/created', { agent: h.agent })
  assert.equal(h.visible().includes('write'), false)
  plan = { active: true }
  h.emit('tools/change')
  assert.equal(h.visible().includes('write'), true)
})
