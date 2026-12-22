import { expect, mock, test } from 'claude-code/testing'

const measure = (five: number) => ({
  context: { tokens: 50_000, window: 1_000_000 },
  rateLimits: [
    { kind: 'five_hour', percentUsed: five, resetsAt: '2026-10-13T23:30:00.000Z' },
    { kind: 'seven_day', percentUsed: 10, resetsAt: '2026-10-15T05:00:00.000Z' },
  ],
  changed: ['rateLimits' as const],
})
const withCost = (five: number, usd: number) => ({ ...measure(five), cost: { usd } })

/** Llama a una skill de OpToken como lo hace Claude y devuelve lo que Claude lee. */
const skill = async ($: any, name: 'effort' | 'plan', args: string): Promise<string> => {
  const call = await $.tool.call({ tool: 'Skill', skill: `optoken:${name}`, args })
  if (call.deny !== undefined) return call.deny
  return (await $.skill.prompt({ skill: `optoken:${name}`, text: `file text\n\nARGUMENTS: ${args}` })).text
}
const ok = { result: { stdout: 'ok', stderr: '', interrupted: false }, text: 'ok' }
const boom = { result: { stdout: '', stderr: 'boom', interrupted: false }, isError: true as const, text: 'boom' }
const edit = (file_path = 'a.ts') => ({ tool: 'Edit', file_path, old_string: 'a', new_string: 'b' }) as never

test('adds its fixed directive to the system prompt', async ($, on) => {
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'base', scope: 'shared' as const }] }))
  const res = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] })
  expect(res.sections.map(s => s.id)).toEqual(['intro', 'optoken:directive'])
})

test('flags the same failing command on its third run', async ($, on) => {
  on('tool.call', () => ({ result: { stdout: '', stderr: 'boom', interrupted: false }, isError: true, text: 'boom' }))
  const run = () => $.tool.call({ tool: 'Bash', command: 'npm test' })
  expect((await run()).context).toBeUndefined()
  expect((await run()).context).toBeUndefined()
  const third = await run()
  expect(third.context?.join(' ')).toContain('trial and error')
})

test('the effort skill sets the effort and /optoken shows it', async ($, on) => {
  on('tool.call', () => ok)
  expect(await skill($, 'effort', 'high')).toContain('Effort set to high')
  const shown = await $.command.run({ command: 'optoken', args: '' } as never)
  expect(shown.text).toContain('esfuerzo high')
})

test('at 95% with the user present it only warns', async ($, on) => {
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('clock.now', () => ({ value: Date.parse('2026-10-13T20:00:00.000Z') }))
  on('tool.call', () => ({ result: { stdout: 'ok', stderr: '', interrupted: false }, text: 'ok' }))
  await $.session.measure(measure(96))
  const res = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(res.context?.join(' ')).toContain('they decide')
  const again = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(again.context).toBeUndefined()
})

test('the effort returns to low after an answer', async ($, on) => {
  on('turn.complete', () => ({ text: '' }))
  on('tool.call', () => ok)
  await skill($, 'effort', 'high')
  await $.turn.complete({ turnId: 't', reason: 'answer', answer: 'ok' } as never)
  const shown = await $.command.run({ command: 'optoken', args: '' } as never)
  expect(shown.text).toContain('esfuerzo low')
})

test('a failing command keeps its count across turns', async ($, on) => {
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('tool.call', () => ({ result: { stdout: '', stderr: 'boom', interrupted: false }, isError: true, text: 'boom' }))
  const run = () => $.tool.call({ tool: 'Bash', command: 'npm test' })
  await run()
  await $.turn.start({ turnId: 't2' } as never)
  await run()
  await $.turn.start({ turnId: 't3' } as never)
  expect((await run()).context?.join(' ')).toContain('trial and error')
})

test('at 95% working alone it stops and resumes as the settings say', async ($, on) => {
  mock.store(on)
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('clock.now', () => ({ value: Date.parse('2026-10-13T20:00:00.000Z') }))
  on('tool.call', () => ({ result: { stdout: 'ok', stderr: '', interrupted: false }, text: 'ok' }))
  await $.tool.call({ tool: 'mcp__optoken__optoken', action: 'settings_set', resume: 'always' } as never)
  const start = await $.tool.call({ tool: 'mcp__optoken__optoken', action: 'solo_start' } as never)
  expect(String(start.result)).toContain('Resume setting: always')
  await $.session.measure(measure(96))
  const res = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(res.context?.join(' ')).toContain('plus 10 minutes')
})

test('settings are saved and read back', async ($, on) => {
  mock.store(on)
  await $.tool.call({ tool: 'mcp__optoken__optoken', action: 'settings_set', weekly: true, project: 'me/app', days: '1' } as never)
  const got = await $.tool.call({ tool: 'mcp__optoken__optoken', action: 'settings_get' } as never)
  expect(String(got.result)).toContain('"project":"me/app"')
  expect(String(got.result)).toContain('"resume":"ask"')
})

test('typing OpToken opens the settings menu', async ($, on) => {
  on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }) as never)
  const res = await $.prompt.submit({ text: 'OpToken' } as never)
  expect(JSON.stringify(res)).toContain('settings menu')
})

test('edits and commits are refused while no plan is open', async ($, on) => {
  on('tool.call', () => ({ result: { stdout: 'ok', stderr: '', interrupted: false }, text: 'ok' }))
  const edit = await $.tool.call({ tool: 'Edit', file_path: 'a.ts', old_string: 'a', new_string: 'b' } as never)
  expect(edit.deny).toContain('no plan is open')
  const commit = await $.tool.call({ tool: 'Bash', command: 'git -C repo commit -m x' })
  expect(commit.deny).toContain('no plan is open')
  const ls = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(ls.deny).toBeUndefined()
})

test('a plan opens, sets its effort, lets edits through and measures the real cost', async ($, on) => {
  mock.store(on)
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('clock.now', () => ({ value: Date.parse('2026-10-13T20:00:00.000Z') }))
  on('tool.call', () => ({ result: { stdout: 'ok', stderr: '', interrupted: false }, text: 'ok' }))
  await $.session.measure(measure(10))
  expect(await skill($, 'plan', 'S | 2 | medium | botón | nada')).toContain('Effort set to medium')
  const edit = await $.tool.call({ tool: 'Edit', file_path: 'a.ts', old_string: 'a', new_string: 'b' } as never)
  expect(edit.deny).toBeUndefined()
  await $.session.measure(measure(16))
  expect(await skill($, 'plan', 'done')).toContain('real 6% against 2% estimated: well over')
  const after = await $.tool.call({ tool: 'Edit', file_path: 'a.ts', old_string: 'a', new_string: 'b' } as never)
  expect(after.deny).toContain('no plan is open')
  const shown = await $.command.run({ command: 'optoken', args: '' } as never)
  expect(shown.text).toContain('estimado 2% → real 6%')
})

test('different commands failing in a row are flagged too', async ($, on) => {
  on('tool.call', () => ({ result: { stdout: '', stderr: 'boom', interrupted: false }, isError: true, text: 'boom' }))
  await $.tool.call({ tool: 'Bash', command: 'npm test' })
  await $.tool.call({ tool: 'Bash', command: 'npm run e2e' })
  const third = await $.tool.call({ tool: 'Bash', command: 'node x.js' })
  expect(third.context?.join(' ')).toContain('failed in a row')
})

test('working alone, turns without changes suggest pausing the routines', async ($, on) => {
  mock.store(on)
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }) as never)
  await $.tool.call({ tool: 'mcp__optoken__optoken', action: 'solo_start' } as never)
  for (const id of ['a', 'b', 'c']) {
    await $.turn.start({ turnId: id } as never)
    await $.turn.complete({ turnId: id, reason: 'answer', answer: 'nada' } as never)
  }
  const res = await $.prompt.submit({ text: 'despertador' } as never)
  expect(JSON.stringify(res)).toContain('pause your routines')
})

test('a typed /optoken:effort works without the Skill tool', async $ => {
  const res = await $.skill.prompt({ skill: 'optoken:effort', text: 'file text\n\nARGUMENTS: xhigh' })
  expect(res.text).toContain('Effort set to xhigh')
})

test('a plan with wrong args is refused and explains the format', async ($, on) => {
  on('tool.call', () => ok)
  expect(await skill($, 'plan', 'fix the button')).toContain('size | cost | effort')
  expect((await $.tool.call(edit())).deny).toContain('no plan is open')
})

test('a subagent cannot move the effort or the plan', async ($, on) => {
  on('tool.call', () => ok)
  const res = await $.tool.call({ tool: 'Skill', skill: 'optoken:effort', args: 'max', agentId: 'a1' } as never)
  expect(res.deny).toContain('only the main conversation')
})

test('shell commands that change files need a plan; reading and scratch do not', async ($, on) => {
  on('tool.call', () => ok)
  const denied = async (command: string) => (await $.tool.call({ tool: 'Bash', command })).deny !== undefined
  for (const c of [
    "sed -i 's/a/b/' src/a.ts",
    'sed -n -i 1p a.ts',
    'echo hi > notes.md',
    "cat > a.ts <<'E'\nx\nE",
    "cat <<'E' > a.ts\nx\nE",
    'echo x | tee a.txt',
    'cd app && git add -A && git commit -m "x"',
    'git --no-pager -c user.name=x commit -m x',
    'npm test >> out.log',
  ])
    expect([c, await denied(c)]).toEqual([c, true])
  for (const c of [
    'ls',
    'npm test 2>&1 | tail -5',
    'npm test > /dev/null 2>&1',
    'npm test 2>/dev/null',
    'grep -rn "git commit" .',
    "grep -n 'a > b' x.ts",
    "node -e 'const f = x => x > 1'",
    'echo x > /tmp/a.txt',
    'echo x > "$OUT/a.txt"',
    "sed -i 's/a/b/' /tmp/a.ts",
    'cd /tmp/work && echo x > a && git commit -m x',
    "sed -n '1,20p' a.ts",
    'git log --grep commit',
    'git push -u origin main',
    "cat <<'E'\na > b\nsed -i x\nE",
  ])
    expect([c, await denied(c)]).toEqual([c, false])
  expect((await $.tool.call(edit('/tmp/x/a.ts'))).deny).toBeUndefined()
})

test('the next plan closes the open one', async ($, on) => {
  mock.store(on)
  on('clock.now', () => ({ value: Date.parse('2026-10-13T20:00:00.000Z') }))
  on('tool.call', () => ok)
  await skill($, 'plan', 'S | 1 | low | uno | nothing')
  const two = await skill($, 'plan', 'M | 3 | medium | dos | nothing')
  expect(two).toContain('no usage reading yet')
  expect(two).toContain('Plan closed: uno')
  expect(two).toContain('Plan open: M · dos')
})

test('small tasks get a real cost from the session spend, and it teaches the next estimate', async ($, on) => {
  mock.store(on)
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('clock.now', () => ({ value: Date.parse('2026-10-13T20:00:00.000Z') }))
  on('tool.call', () => ok)
  // 4 puntos = 2 dólares: medio dólar por punto.
  await $.session.measure(withCost(10, 1))
  await $.session.measure(withCost(14, 3))
  for (const [i, usd] of [3, 3.2].entries()) {
    await $.session.measure(withCost(14, usd))
    await skill($, 'plan', `S | 2 | low | t${i} | nothing`)
    await $.session.measure(withCost(14, usd + 0.2))
    expect(await skill($, 'plan', 'done')).toContain('real 0.4% against 2%')
  }
  expect(await skill($, 'plan', 'S | 2 | low | t3 | nothing')).toContain('median estimate 2%, median real 0.4%')
})

test('points spent by another session do not count as own cost', async ($, on) => {
  mock.store(on)
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('clock.now', () => ({ value: Date.parse('2026-10-13T20:00:00.000Z') }))
  on('tool.call', () => ok)
  await $.session.measure(withCost(10, 1))
  await $.session.measure(withCost(14, 3))
  await skill($, 'plan', 'S | 1 | low | t | nothing')
  await $.session.measure(withCost(40, 3))
  expect(await skill($, 'plan', 'done')).toContain('real 0% against 1%')
})

test('a plan that does not fit the window says so', async ($, on) => {
  mock.store(on)
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('clock.now', () => ({ value: Date.parse('2026-10-13T20:00:00.000Z') }))
  on('tool.call', () => ok)
  await $.session.measure(measure(90))
  expect(await skill($, 'plan', 'L | 10 | medium | grande | nothing')).toContain('does not fit')
})

test('an open plan keeps its effort between turns and is remembered on the next prompt', async ($, on) => {
  mock.store(on)
  on('clock.now', () => ({ value: Date.parse('2026-10-13T20:00:00.000Z') }))
  on('tool.call', () => ok)
  on('turn.complete', () => ({ text: '' }))
  on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }) as never)
  await skill($, 'plan', 'M | 3 | medium | larga | nothing')
  await skill($, 'effort', 'max')
  await $.turn.complete({ turnId: 't', reason: 'aborted' } as never)
  const shown = await $.command.run({ command: 'optoken', args: '' } as never)
  expect(shown.text).toContain('esfuerzo medium')
  expect(JSON.stringify(await $.prompt.submit({ text: 'seguí' } as never))).toContain('still open')
})

test('editing one file many times is flagged only with failures in between', async ($, on) => {
  mock.store(on)
  on('clock.now', () => ({ value: Date.parse('2026-10-13T20:00:00.000Z') }))
  on('tool.call', ($, e) => (e.tool === 'Bash' ? boom : ok) as never)
  await skill($, 'plan', 'M | 3 | medium | t | nothing')
  for (let i = 0; i < 4; i++) expect((await $.tool.call(edit())).context).toBeUndefined()
  const seen: string[] = []
  for (let i = 0; i < 3; i++) {
    await $.tool.call({ tool: 'Bash', command: `npm test ${i}` })
    seen.push(...((await $.tool.call(edit())).context ?? []))
  }
  expect(seen.join(' ')).toContain('failures in between')
})

test('failures of parallel agents are not added together', async ($, on) => {
  on('tool.call', () => boom)
  for (const agentId of ['a', 'b', 'c'])
    expect((await $.tool.call({ tool: 'Bash', command: `x ${agentId}`, agentId } as never)).context).toBeUndefined()
})

test('a queued warning is not lost when the call is refused', async ($, on) => {
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('clock.now', () => ({ value: Date.parse('2026-10-13T20:00:00.000Z') }))
  on('tool.call', () => ok)
  await $.session.measure(measure(96))
  expect((await $.tool.call(edit())).deny).toContain('no plan')
  expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).context?.join(' ')).toContain('they decide')
})

test('steps carry the effort, agents keep one set for them, and a model that rewrites its cache is noticed', async ($, on) => {
  on('clock.now', () => ({ value: Date.parse('2026-10-13T20:00:00.000Z') }))
  on('tool.call', () => ok)
  on('turn.complete', () => ({ text: '' }))
  on('agent.list', () => ({ value: [{ id: 'plain' }, { id: 'set', effort: 'high' }] }) as never)
  const sent: unknown[] = []
  let cached = 0
  on('turn.step', async function* ($: unknown, e: any) {
    sent.push(e.effort)
    const usage = { input_tokens: 0, output_tokens: 1, cache_read_input_tokens: cached, cache_creation_input_tokens: 80_000 - cached, model: e.model }
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage } as never
  } as never)
  const step = async (agentId?: string) => {
    for await (const _ of $.turn.step({ turnId: 't', index: 0, model: 'old', effort: 'medium', messageCount: 1, agentId } as never) as any);
  }
  await step()
  cached = 79_000
  await step()
  await step('plain')
  await step('set')
  expect(await skill($, 'effort', 'high')).not.toContain('whole cache')
  cached = 0
  await step()
  expect(sent).toEqual(['low', 'low', 'medium', 'medium', 'high'])
  expect(await skill($, 'effort', 'low')).toContain('whole cache')
  await skill($, 'effort', 'high')
  await $.turn.complete({ turnId: 't', reason: 'answer', answer: 'x' } as never)
  const shown = await $.command.run({ command: 'optoken', args: '' } as never)
  expect(shown.text).toContain('esfuerzo high')
})
