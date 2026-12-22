import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Effort, LastStep, Mark, Measure, Plan, Rate, Settings, Step } from '../types'

const P = 'optoken'
const measure = atom({ plugin: 'optoken', key: 'measure' } as const, null)
const wanted = atom({ plugin: 'optoken', key: 'wanted' } as const, null)
const steps = atom({ plugin: 'optoken', key: 'steps' } as const, [])
const strikes = atom({ plugin: 'optoken', key: 'strikes' } as const, {})
const pending = atom({ plugin: 'optoken', key: 'pending' } as const, [])
const warned = atom({ plugin: 'optoken', key: 'warned' } as const, [])
const solo = atom({ plugin: 'optoken', key: 'solo' } as const, false)
const plan = atom({ plugin: 'optoken', key: 'plan' } as const, null)
const highCalls = atom({ plugin: 'optoken', key: 'highCalls' } as const, 0)
const failRun = atom({ plugin: 'optoken', key: 'failRun' } as const, {})
const reply = atom({ plugin: 'optoken', key: 'reply' } as const, null)
const last = atom({ plugin: 'optoken', key: 'last' } as const, null)
const rewrites = atom({ plugin: 'optoken', key: 'rewrites' } as const, [])
const mark = atom({ plugin: 'optoken', key: 'mark' } as const, null)
const worked = atom({ plugin: 'optoken', key: 'worked' } as const, false)
const idle = atom({ plugin: 'optoken', key: 'idle' } as const, 0)

const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']
const DEFAULT_EFFORT: Effort = 'low'
const SUBAGENT_EFFORT: Effort = 'medium'
const WEEK_MS = 7 * 24 * 3600 * 1000
const STRIKES = 3
const EDIT_TOOLS = ['Edit', 'Write', 'NotebookEdit']
const DEFAULT_SETTINGS: Settings = { resume: 'ask', weekly: false }
const SIZES = ['S', 'M', 'L'] as const
/** Llamadas en esfuerzo alto, con plan en curso, antes de preguntar si ya se puede bajar. */
const HIGH_CALLS = 8
/** Turnos seguidos sin cambios, trabajando solo, antes de sugerir pausar las rutinas. */
const IDLE_TURNS = 3
/** Tareas que se guardan en el registro (`/optoken`). */
const LOG_MAX = 50
const HIGH: Effort[] = ['high', 'xhigh', 'max']
/** Desde este contexto, en modelos que reescriben el caché al cambiar el esfuerzo, conviene no moverlo. */
const REWRITE_MIN = 30_000
/** Vida mínima del caché: pasado este tiempo, un caché vacío no se debe al esfuerzo. */
const CACHE_MS = 5 * 60 * 1000
/** Puntos de la ventana de 5 h medidos antes de confiar en la equivalencia costo → %. */
const RATE_MIN = 3
/** Con esta cantidad de puntos se reduce a la mitad el historial, para que pese más lo reciente. */
const RATE_MAX = 100
const RESUMES = ['ask', 'always', 'never'] as const
const DAYS = ['both', '2', '1'] as const

// Fixed text: it sits in the system prompt, so it must never change between
// requests or it breaks the prompt cache. Live numbers go through the tool.
const BANNER = `
 ██████╗ ██████╗ ████████╗ ██████╗ ██╗  ██╗███████╗███╗   ██╗
██╔═══██╗██╔══██╗╚══██╔══╝██╔═══██╗██║ ██╔╝██╔════╝████╗  ██║
██║   ██║██████╔╝   ██║   ██║   ██║█████╔╝ █████╗  ██╔██╗ ██║
██║   ██║██╔═══╝    ██║   ██║   ██║██╔═██╗ ██╔══╝  ██║╚██╗██║
╚██████╔╝██║        ██║   ╚██████╔╝██║  ██╗███████╗██║ ╚████║
 ╚═════╝ ╚═╝        ╚═╝    ╚═════╝ ╚═╝  ╚═╝╚══════╝╚═╝  ╚═══╝
   Same results. Fewer tokens.
                                              BY ZEROFPSYT`

// Sent once when the user types "OpToken": the settings menu.
const MENU = `The user opened the OpToken settings menu. Show this banner first, as a code block, and nothing else before the questions:
${BANNER}

Then ask these questions one at a time with AskUserQuestion (multiple choice, in the user's language, header "OpToken · Ajustes (n/4)"), and skip 3 and 4 when the answer to 2 is no:
1. When the user asks you to keep working without them, do you resume after the usage limit resets? Ask each time (recommended) / Always / Never.
2. Use the weekly limit that is about to expire unused? A cloud session opens by itself before the weekly reset and does small, safe tasks of one project. Yes (recommended) / No.
3. Which project? Offer the user's projects, most recent first: cloud repositories (list_repos, when that tool exists) and local ones (folders under ~/.claude/projects that still exist). The routine runs in the cloud, so the project needs a GitHub repository.
4. When? Both days (recommended) / 2 days before the reset / 1 day before, with the times in the user's local time, computed from the seven_day reset in the \`optoken\` tool's status.

Then save the answers with \`optoken\` settings_set, set up the weekly routine with the weekly skill (optoken:weekly) (or remove it when the answer to 2 is no) and confirm in one line.`

const DIRECTIVE = `# OpToken (budget self-regulation)

Goal: the best result at the lowest cost. Two skills of the optoken plugin drive it, called with the Skill tool: \`optoken:effort\` sets your reasoning effort from the next step on ("status" reports the usage limits) and \`optoken:plan\` opens and closes a task. Effort starts at low and returns to low after every answer, or to the plan's effort while a plan is open.

1. Conversation and questions: stay at low.
2. Every task that changes something needs an open plan; edits and commits are refused without one. Args: "size | cost | effort | task | delegation": size S / M / L, cost as % of the 5-hour window, the lowest effort that executes without errors. Tell the user the plan in one short line.
   - Small and clear (S): open the plan directly, in the same message as the first calls of the work.
   - M, L or unclear: first \`optoken:effort\` high, find the cheapest way to the best result, then open the plan.
3. Close it with "done" in the same message as the last call of the task, or open the next plan, which closes the previous one. The real cost is measured against your estimate, and the next plan shows how your estimates went: correct them.
4. While working: if the rest is mechanical, lower the effort; if something turns hard, raise it.
5. Every request reads the whole conversation again, so requests are the main cost: send independent calls together, chain commands that need no decision in between, search and read parts, keep outputs short, never reread.
6. Limits, with the user present: when a plan does not fit the margin left, tell the user in one line; they decide whether to go on.
7. Working alone: only after the user explicitly asks you to keep working without them (e.g. "keep going, I'm off to bed"). Then call the \`optoken\` tool with solo_start (solo_stop when they are back) and follow what it answers. Pick work you can finish before 95% of the 5-hour window: large tasks with a wide margin, small ones with little; when nothing fits, pause. At 95% or on a pause: save the state (commit + push), schedule the continuation as the resume setting says and tell the user in one line.
8. Delegation (this counts as the user's permission): spawn subagents without asking for broad searches, independent parallel work or a fresh-eyes review; never for small tasks, since a subagent starts cold. Haiku for broad or mechanical searches, Sonnet for simple code with a plan, Opus for planning and diagnosis. Subagents run at medium effort unless the call sets another.
9. When the plugin flags trial and error: switch to high, redo the diagnosis from scratch and explain the new approach before continuing.
10. Check before spending: confirm a hypothesis with the smallest test that can disprove it before a fix; run long suites (browser, end to end) once at the end, not after every small change.
11. Working with another session: before taking a task, read what it has taken and announce yours; never both on the same task without agreeing who touches which files.`

function percent(m: Measure | null, kind: string): number | undefined {
  return m?.limits.find(l => l.kind === kind)?.percentUsed
}

function paceText(pace: number | undefined): string {
  if (pace === undefined) return ''
  if (pace > 5) return ` (adelantado ${Math.round(pace)})`
  if (pace < -5) return ` (atrasado ${Math.round(-pace)})`
  return ' (al día)'
}

function line(m: Measure | null, effort: string): string {
  const five = percent(m, 'five_hour')
  const week = percent(m, 'seven_day')
  const limits = m?.limits.length
    ? [five !== undefined ? `5h ${five}%` : '', week !== undefined ? `sem ${week}%${paceText(m.pace)}` : '']
        .filter(Boolean)
        .join(' · ')
    : 'límites: sin dato'
  const ctx = m?.contextTokens !== undefined ? ` · ctx ${Math.round(m.contextTokens / 1000)}k` : ''
  return `${limits} · esfuerzo ${effort}${ctx}`
}

function status(m: Measure | null, w: Effort | null): string {
  const resets = (m?.limits ?? []).map(l => `${l.kind} resets at ${l.resetsAt ?? '?'}`).join('; ')
  const pace =
    m?.pace === undefined
      ? ''
      : `\nWeekly pace: ${m.pace > 0 ? '+' : ''}${Math.round(m.pace)} points against the time elapsed (negative = limit left unused).`
  return `${line(m, w ?? DEFAULT_EFFORT)}\n${resets}${pace}`
}

function toMeasure(
  rateLimits: readonly { kind: string; percentUsed: number; resetsAt?: string }[],
  contextTokens: number | undefined,
  now: number,
  usd?: number,
): Measure {
  // Una ventana cuyo reinicio ya pasó está vacía, aunque la última respuesta no lo sepa todavía.
  const limits = rateLimits.map(l => {
    const isOver = l.resetsAt !== undefined && Date.parse(l.resetsAt) <= now
    return { kind: l.kind, percentUsed: isOver ? 0 : l.percentUsed, resetsAt: l.resetsAt }
  })
  const week = limits.find(l => l.kind === 'seven_day')
  let pace: number | undefined
  if (week?.resetsAt) {
    const left = Date.parse(week.resetsAt) - now
    if (Number.isFinite(left)) pace = week.percentUsed - (1 - Math.min(Math.max(left / WEEK_MS, 0), 1)) * 100
  }
  return { limits, contextTokens, pace, usd }
}

function atLimit(s: Settings): string {
  const how = 'schedule the continuation at the 5-hour reset plus 10 minutes and tell the user in one line.'
  if (s.resume === 'never') return 'stop without scheduling a continuation (resume setting: never).'
  if (s.resume === 'always') return how
  return `if the user said to resume when they handed over, ${how} Otherwise stop.`
}

async function getSettings($: { store: { get: (k: string) => Promise<unknown> } }): Promise<Settings> {
  const v = (await $.store.get('settings')) as Partial<Settings> | undefined
  return { ...DEFAULT_SETTINGS, ...(v ?? {}) }
}

function resumeText(s: Settings): string {
  if (s.resume === 'never') return 'Resume setting: never. At 95% or on a pause, save the state and stop; do not schedule a continuation.'
  const how =
    'schedule the continuation at the 5-hour reset plus 10 minutes (five_hour reset, from the `optoken` tool, action status; send_later in cloud sessions, a one-shot CronCreate locally)'
  if (s.resume === 'always') return `Resume setting: always. At 95% or on a pause, save the state and ${how}.`
  return `Resume setting: ask. Ask the user now, once, whether to resume after the limit (yes / no). If yes, at 95% or on a pause, save the state and ${how}; if no, save the state and stop.`
}

function planLine(p: Plan): string {
  const real = p.real === undefined ? '' : ` → real ${p.real}%`
  return `${p.size} · ${p.task} · estimado ${p.cost}%${real} · esfuerzo ${p.effort}${p.delegate ? ` · delega: ${p.delegate}` : ''}`
}

async function getLog($: { store: { get: (k: string) => Promise<unknown> } }): Promise<Plan[]> {
  try {
    const v = await $.store.get('log')
    return Array.isArray(v) ? (v as Plan[]) : []
  } catch {
    return []
  }
}

async function getRate($: { store: { get: (k: string) => Promise<unknown> } }): Promise<Rate> {
  try {
    const v = (await $.store.get('rate')) as Rate | undefined
    return v && v.points > 0 ? v : { usd: 0, points: 0 }
  } catch {
    return { usd: 0, points: 0 }
  }
}

/** Costo real en % de la ventana: por el gasto de esta sesión si ya se sabe cuánto vale un punto. */
function realCost(p: Plan, rate: Rate): number | undefined {
  if (p.usd !== undefined && rate.points >= RATE_MIN && rate.usd > 0) return Math.round((p.usd / (rate.usd / rate.points)) * 10) / 10
  return p.real
}

/** Cómo salieron las últimas tareas de ese tamaño, para corregir la próxima estimación. */
function history(log: Plan[], size: Plan['size'], rate: Rate): string {
  const done = log
    .filter(p => p.size === size)
    .map(p => ({ cost: p.cost, real: realCost(p, rate) }))
    .filter((p): p is { cost: number; real: number } => p.real !== undefined)
    .slice(-10)
  if (done.length < 2) return ''
  const median = (v: number[]) => {
    const o = [...v].sort((a, b) => a - b)
    const i = o.length >> 1
    return Math.round((o.length % 2 ? o[i]! : (o[i - 1]! + o[i]!) / 2) * 10) / 10
  }
  return `Your last ${done.length} ${size} tasks: median estimate ${median(done.map(p => p.cost))}%, median real ${median(done.map(p => p.real))}%.`
}

/** Carpetas de trabajo temporal o del propio Claude: escribir ahí no cambia el proyecto. */
function isScratch(path: string): boolean {
  return /^(&|\/tmp\b|\/private\/tmp\b|\/var\/(tmp|folders)\b|\/dev\/|\$)/.test(path) || /\/\.claude\/(plans|projects)\/|[\\/]AppData[\\/]Local[\\/]Temp[\\/]/i.test(path)
}

/** ¿El comando cambia archivos del proyecto? Solo lo evidente: ante la duda no frena. */
function changesProject(command: string): boolean {
  const plain = command
    .replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n(?:[\s\S]*?\n)?\s*\2(?=\s|$)/g, '$3')
    .replace(/'([^']*)'|"((?:\\.|[^"\\])*)"/g, (_, a?: string, b?: string) => {
      const text = a ?? b ?? ''
      return /^[\w./$~{}-]+$/.test(text) ? text : 'Q'
    })
  let scratch = false
  for (const part of plain.split(/[;\n]|&&|\|\|?/)) {
    const cmd = part.trim().replace(/^[({]\s*/, '')
    const cd = /^cd\s+(\S+)/.exec(cmd)
    if (cd) scratch = isScratch(cd[1]!)
    if (scratch) continue
    if (/^(?:\w+=\S*\s+)*git\s+(?:-\S+(?:\s+[^-\s]\S*)?\s+)*?(?:commit|cherry-pick|revert|apply|am|mv|rm)(?=\s|$)/.test(cmd)) return true
    const inPlace = /^(?:sed|perl)\s(?:.*\s)?(?:-[a-zA-Z]*i\S*|--in-place\S*)(?=\s|$)/.test(cmd) && !/\s-M/.test(cmd)
    if ((inPlace || /^(?:patch|tee)(?=\s|$)/.test(cmd)) && !cmd.split(/\s+/).slice(1).some(isScratch)) return true
    for (const m of cmd.matchAll(/(?:^|[^=\-<])>{1,2}\s*([^\s)>]+)/g)) if (!isScratch(m[1]!)) return true
  }
  return false
}

type Engine = EngineInterface

/** Lectura al momento; si no hay, la última que llegó. */
async function fresh($: Engine): Promise<Measure | null> {
  try {
    const u = await $.session.usage()
    if (u.rateLimits.length) return toMeasure(u.rateLimits, u.context.tokens, await $.clock.now(), u.cost?.usd)
  } catch {}
  return read($, measure)
}

async function runEffort($: Engine, args: string): Promise<string> {
  const chosen = EFFORTS.find(x => x === args.trim().toLowerCase())
  if (chosen) {
    await update($, wanted, () => chosen)
    await update($, highCalls, () => 0)
  }
  const text = status(await fresh($), await read($, wanted))
  const seen = await read($, last)
  const cost =
    chosen && seen && seen.sent !== chosen && seen.total > REWRITE_MIN && (await read($, rewrites)).includes(seen.model)
      ? `\nThis model writes its whole cache again when the effort changes (~${Math.round(seen.total / 1000)}k tokens): change it only when it clearly pays.`
      : ''
  return (chosen ? `Effort set to ${chosen}. Carry on.\n` : '') + text + cost
}

async function closePlan($: Engine, open: Plan, m: Measure | null): Promise<string> {
  const five = percent(m, 'five_hour')
  const points = five !== undefined && open.fiveAtStart !== undefined && five >= open.fiveAtStart ? five - open.fiveAtStart : undefined
  const usd = m?.usd !== undefined && open.usdAtStart !== undefined && m.usd >= open.usdAtStart ? m.usd - open.usdAtStart : undefined
  const real = realCost({ ...open, usd, real: points }, await getRate($))
  await update($, plan, () => null)
  await update($, strikes, () => ({}))
  await $.store.set('log', [...(await getLog($)), { ...open, real, usd, endedAt: await $.clock.now() }].slice(-LOG_MAX))
  if (real === undefined) {
    const isReset = five !== undefined && open.fiveAtStart !== undefined
    return `Plan closed: ${open.task}: real cost unknown (${isReset ? 'the 5-hour window reset meanwhile' : 'no usage reading yet when it started'}).`
  }
  return `Plan closed: ${open.task}: real ${real}% against ${open.cost}% estimated${real > open.cost * 1.5 + 1 ? ': well over the estimate, estimate higher next time' : ''}.`
}

/** Abre o cierra un plan. `error` cuando no se entiende el pedido. */
async function runPlan($: Engine, args: string): Promise<{ text: string } | { error: string }> {
  const open = await read($, plan)
  if (/^\s*done\s*$/i.test(args)) {
    if (!open) return { text: 'No plan is open. Carry on.' }
    const text = await closePlan($, open, await fresh($))
    // Sin plan, lo que queda del turno es contarlo.
    await update($, wanted, () => null)
    return { text: `${text} Tell the user in one line.` }
  }
  const [size0, cost0, effort0, task, ...rest] = args.split('|').map(x => x.trim())
  const size = SIZES.find(x => x === size0?.toUpperCase())
  const cost = Number.parseFloat((cost0 ?? '').replace(/^[~<≈\s]+/, '').replace(',', '.'))
  const effort = EFFORTS.find(x => x === effort0?.toLowerCase())
  if (!size || !Number.isFinite(cost) || !effort || !task)
    return { error: 'OpToken: args must be "size | cost | effort | task | delegation", e.g. "S | 1 | medium | fix the login test | nothing", or "done".' }
  const m = await fresh($)
  const lines: string[] = []
  if (open) lines.push(await closePlan($, open, m))
  const five = percent(m, 'five_hour')
  const p: Plan = {
    task,
    size,
    cost,
    effort,
    delegate: rest.join(' | ') || undefined,
    fiveAtStart: five,
    usdAtStart: m?.usd,
    startedAt: await $.clock.now(),
  }
  await update($, plan, () => p)
  await update($, wanted, () => effort)
  await update($, highCalls, () => 0)
  lines.push(`Plan open: ${planLine(p)}. Effort set to ${effort}. Tell the user this line and work.`)
  const past = history(await getLog($), size, await getRate($))
  if (past) lines.push(past)
  if (five !== undefined && five + cost > 95)
    lines.push(
      `It does not fit: the 5-hour window is at ${five}%. ${(await read($, solo)) ? 'Take a smaller task or pause.' : 'Tell the user in one line; they decide whether to go on.'}`,
    )
  return { text: lines.join('\n') }
}

/** Aprende cuánto gasto de la sesión equivale a un punto de la ventana de 5 h. */
async function learnRate($: Engine, five: number, usd: number | undefined): Promise<void> {
  if (usd === undefined) return
  const from: Mark | null = await read($, mark)
  if (from && five === from.five && usd >= from.usd) return
  await update($, mark, () => ({ five, usd }))
  // Sin gasto propio, el punto lo consumió otra sesión.
  if (!from || five < from.five || usd <= from.usd) return
  const r = await getRate($)
  const k = r.points >= RATE_MAX ? 0.5 : 1
  await $.store.set('rate', { usd: r.usd * k + usd - from.usd, points: r.points * k + five - from.five })
}

/** La respuesta que dejó preparada `tool.call`, una sola vez. */
async function takeReply($: Engine): Promise<string | null> {
  const ready = await read($, reply)
  if (ready !== null) await update($, reply, () => null)
  return ready
}

function typedArgs(text: string): string {
  return /ARGUMENTS:\s*([\s\S]*)$/.exec(text)?.[1] ?? ''
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.tool.register({
      name: 'optoken',
      description:
        'OpToken: status reports the usage limits, weekly pace, effort and context; settings_get / settings_set read or save the user settings (resume, weekly, project, days); solo_start / solo_stop mark when you work alone after the user explicitly asked you to.',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['status', 'settings_get', 'settings_set', 'solo_start', 'solo_stop'] },
          resume: { type: 'string', enum: [...RESUMES] },
          weekly: { type: 'boolean' },
          project: { type: 'string', description: 'GitHub owner/repo for the weekly routine' },
          days: { type: 'string', enum: [...DAYS] },
        },
        required: ['action'],
      },
      isDeferred: false,
    })
    await $.command.register({ name: 'optoken', description: 'Muestra límites, ritmo, esfuerzo y últimos pasos de OpToken' })
    return next(e)
  })

  on('prompt.compose', async ($, e, next) => {
    const res = await next(e)
    return { sections: [...res.sections, { id: `${P}:directive`, text: DIRECTIVE, scope: 'session' }] }
  })

  // Warnings also ride on the next prompt, for turns that use no tool.
  on('prompt.submit', async ($, e, next) => {
    if (/^\s*op\s*token\s*$/i.test(e.text)) return next({ ...e, context: [...(e.context ?? []), MENU] })
    const notes = [...(await read($, pending))]
    if (notes.length) await update($, pending, () => [])
    // Solo al empezar un turno: dentro de uno, Claude ya sabe en qué anda.
    if (e.turnId === undefined) {
      const open = await read($, plan)
      if (open) notes.push(`OpToken: the plan "${open.task}" is still open. If that task is finished, close it (optoken:plan done).`)
      if ((await read($, solo)) && ['composer', 'bridge', 'sdk'].includes(e.origin?.kind))
        notes.push('OpToken: you are marked as working alone. If this message is from the user and they are back, call the optoken tool with solo_stop.')
    }
    return next(notes.length ? { ...e, context: [...(e.context ?? []), ...notes] } : e)
  }).catch(($, e, next) => next(e))

  // Lo que Claude lee de las dos skills es el resultado, no el texto del archivo.
  // Sin respuesta preparada, la escribió el usuario (`/optoken:effort high`).
  on('skill.prompt', { skill: 'optoken:effort' }, async ($, e) => ({ text: (await takeReply($)) ?? (await runEffort($, typedArgs(e.text))) }))
  on('skill.prompt', { skill: 'optoken:plan' }, async ($, e) => {
    const ready = await takeReply($)
    if (ready !== null) return { text: ready }
    const res = await runPlan($, typedArgs(e.text))
    return { text: 'error' in res ? res.error : res.text }
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    // Edits to one file are counted per turn; a failing command keeps its count
    // across turns ("try again") until it succeeds.
    await update($, strikes, s => Object.fromEntries(Object.entries(s).filter(([k]) => k.includes('|cmd:') || !k.startsWith('main|'))))
    await update($, worked, () => false)
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const main = e.agentId === undefined

    // Sin plan no se cambia nada: ni ediciones ni commits (los subagentes trabajan dentro del plan de quien los lanzó).
    const target = e as unknown as { file_path?: string; notebook_path?: string }
    const path = target.file_path ?? target.notebook_path ?? ''
    const changes = EDIT_TOOLS.includes(e.tool) ? !isScratch(path) : e.tool === 'Bash' && changesProject(e.command)
    if (main && changes && !(await read($, plan)))
      return {
        deny: 'OpToken: no plan is open. Open one with the Skill tool, optoken:plan, args "size | cost | effort | task | delegation" (if the task is not small and clear, optoken:effort high first and think the cheapest way), and send this again in the same message.',
      }

    const notes: string[] = []
    if (main) {
      const queued = await read($, pending)
      if (queued.length) {
        notes.push(...queued)
        await update($, pending, () => [])
      }
    }

    // El esfuerzo va por skills y no por herramientas: a mitad de turno, los modelos con esfuerzo
    // por mensaje solo toman un nivel nuevo si el paso trae un mensaje, y cargar una skill trae uno.
    if (e.tool === 'Skill') {
      const { skill, args } = e as unknown as { skill?: string; args?: string }
      if (skill === `${P}:effort` || skill === `${P}:plan`) {
        if (!main) return { deny: 'OpToken: only the main conversation sets the effort and the plan. Carry on with your task.' }
        const res = skill === `${P}:plan` ? await runPlan($, args ?? '') : { text: await runEffort($, args ?? '') }
        if ('error' in res) return { deny: res.error }
        await update($, reply, () => res.text)
        const ran = await next(e)
        if (ran.deny !== undefined || ran.isError) await update($, reply, () => null)
        return notes.length && ran.deny === undefined ? { ...ran, context: [...(ran.context ?? []), ...notes] } : ran
      }
    }

    if (main && (await read($, plan)) && HIGH.includes((await read($, wanted)) ?? DEFAULT_EFFORT)) {
      let n = 0
      await update($, highCalls, c => (n = c + 1))
      if (n === HIGH_CALLS)
        notes.push(`OpToken: ${n} steps at high effort in this plan. If the planning is done and the rest is mechanical, lower the effort now (optoken:effort).`)
    }

    if (e.tool === `mcp__${P}__optoken`) {
      const a = e as unknown as { action?: string; resume?: string; weekly?: boolean; project?: string; days?: string }
      let s = await getSettings($)
      let text: string
      if (a.action === 'settings_set') {
        s = {
          resume: RESUMES.find(x => x === a.resume) ?? s.resume,
          weekly: typeof a.weekly === 'boolean' ? a.weekly : s.weekly,
          project: a.project ?? s.project,
          days: DAYS.find(x => x === a.days) ?? s.days,
        }
        await $.store.set('settings', s)
        text = 'Settings saved.'
      } else if (a.action === 'solo_start') {
        await update($, solo, () => true)
        text = `Working alone.\n${resumeText(s)}`
      } else if (a.action === 'solo_stop') {
        await update($, solo, () => false)
        text = 'Back with the user: warn about the margin, they decide.'
      } else if (a.action === 'status') text = status(await fresh($), await read($, wanted))
      else text = 'Settings:'
      return { result: a.action === 'status' ? text : `${text}\n${JSON.stringify(s)}`, ...(notes.length ? { context: notes } : {}) }
    }

    const res = await next(e)
    if (res.deny !== undefined) return res
    if (changes) await update($, worked, () => true)

    // Prueba y error, por agente: el mismo comando que vuelve a fallar, varios distintos seguidos,
    // o el mismo archivo editado una y otra vez con fallas en el medio.
    const who = e.agentId ?? 'main'
    let what: string | undefined
    const bump = async (id: string): Promise<number> => {
      let n = 0
      await update($, strikes, s => ({ ...s, [id]: (n = (s[id] ?? 0) + 1) }))
      return n
    }
    if (e.tool === 'Bash') {
      const id = `${who}|cmd:${e.command.trim()}`
      const failed = res.isError === true
      let run = 0
      await update($, failRun, f => ({ ...f, [who]: (run = failed ? (f[who] ?? 0) + 1 : 0) }))
      if (failed) {
        await bump(`${who}|fails`)
        const same = await bump(id)
        if (same % STRIKES === 0) what = `the same command failed ${same} times`
        else if (run % STRIKES === 0) what = `${run} commands failed in a row`
      } else await update($, strikes, s => (id in s ? Object.fromEntries(Object.entries(s).filter(([k]) => k !== id)) : s))
    } else if (EDIT_TOOLS.includes(e.tool) && res.isError !== true) {
      const s = await read($, strikes)
      const fails = s[`${who}|fails`] ?? 0
      if (fails > (s[`${who}|seen:${path}`] ?? 0)) {
        await update($, strikes, x => ({ ...x, [`${who}|seen:${path}`]: fails }))
        const n = await bump(`${who}|file:${path}`)
        if (n % STRIKES === 0) what = `the same file was edited ${n} times with failures in between`
      }
    }
    if (what) {
      notes.push(
        `OpToken: ${what}. If this is trial and error, stop: ${main ? 'call optoken:effort with high, ' : ''}redo the diagnosis from scratch and explain the new approach before continuing.`,
      )
      if (main) $.ui.toast('OpToken: posible prueba y error')
    }

    return notes.length ? { ...res, context: [...(res.context ?? []), ...notes] } : res
  }).catch(($, e, next) => next(e))

  on('session.measure', async ($, e, next) => {
    const m = toMeasure(e.rateLimits, e.context.tokens, await $.clock.now(), e.cost?.usd)
    const before = percent(await read($, measure), 'five_hour')
    await update($, measure, () => m)

    const five = percent(m, 'five_hour')
    if (five !== undefined) {
      await learnRate($, five, m.usd)
      if (before !== undefined && five < before) await update($, warned, () => [])
      const done = await read($, warned)
      const notes: string[] = []
      if (five >= 95 && !done.includes(95)) {
        if (await read($, solo)) {
          notes.push(`OpToken: the 5-hour window is at ${five}%. Stop now: save the state (commit + push), then ${atLimit(await getSettings($))}`)
          $.ui.toast(`OpToken: ventana de 5 h al ${five}%, cerrando`)
        } else {
          notes.push(`OpToken: the 5-hour window is at ${five}%. Tell the user in one line; they decide whether to go on.`)
          $.ui.toast(`OpToken: ventana de 5 h al ${five}%`)
        }
      } else if (five >= 80 && !done.includes(80)) {
        notes.push(
          `OpToken: the 5-hour window is at ${five}%. Before each new step, check that its estimated cost fits the margin left.`,
        )
      }
      if (notes.length) {
        await update($, warned, w => [...w, five >= 95 ? 95 : 80, 80])
        await update($, pending, p => [...p, ...notes])
      }
    }

    $.ui.status(line(m, (await read($, wanted)) ?? DEFAULT_EFFORT))
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const main = e.agentId === undefined
    const sent = main ? ((await read($, wanted)) ?? DEFAULT_EFFORT) : SUBAGENT_EFFORT
    let override = e.effort !== undefined
    if (override && !main) {
      // Un esfuerzo pedido para ese agente (en la llamada o en su definición) se respeta.
      try {
        if ((await $.agent.list()).find(a => a.id === e.agentId)?.effort !== undefined) override = false
      } catch {}
    }
    const at = await $.clock.now()
    const res = yield* next(override ? { ...e, effort: sent } : e)
    const u = res.usage
    const step: Step = {
      agent: e.agentId ?? 'main',
      model: e.model,
      sent: override ? sent : e.effort === undefined ? undefined : String(e.effort),
      read: u?.cache_read_input_tokens ?? 0,
      wrote: u?.cache_creation_input_tokens ?? 0,
      input: u?.input_tokens ?? 0,
    }
    await update($, steps, s => [...s, step].slice(-10))
    if (main && u) {
      const seen = await read($, last)
      const total = step.read + step.wrote + step.input
      // Cambió solo el esfuerzo, con el caché vigente, y se perdió: este modelo lo reescribe entero.
      const lost =
        seen !== null && seen.model === step.model && seen.sent !== step.sent && at - seen.at < CACHE_MS && total >= seen.total && step.read < seen.total / 2
      if (lost) await update($, rewrites, r => (r.includes(step.model) ? r : [...r, step.model]))
      const now: LastStep = { model: step.model, sent: step.sent, total, at }
      await update($, last, () => now)
    }
    return res
  })

  on('turn.complete', async ($, e, next) => {
    const res = await next(e)
    if (e.agentId) return res
    const used = (await read($, wanted)) ?? DEFAULT_EFFORT
    // Vuelve a bajo, o al esfuerzo del plan si sigue abierto. En modelos que reescriben el caché
    // con cada cambio y con mucho contexto, bajarlo cuesta más que dejarlo.
    const open = await read($, plan)
    const seen = await read($, last)
    const hold = seen !== null && seen.total > REWRITE_MIN && (await read($, rewrites)).includes(seen.model)
    if (open || !hold) await update($, wanted, () => open?.effort ?? null)
    if (e.reason !== 'answer') return res
    // Fresh figures: this turn's session.measure arrives after the line is drawn.
    const m = await fresh($)
    // Trabajando solo, turnos seguidos sin cambios: despertares que gastan sin aportar.
    if (await read($, solo)) {
      let n = 0
      const did = await read($, worked)
      await update($, idle, c => (n = did ? 0 : c + 1))
      if (n === IDLE_TURNS)
        await update($, pending, p => [
          ...p,
          `OpToken: ${n} turns in a row without changes while working alone. If there is nothing to do without the user, pause your routines and watchers (scheduled tasks enabled=false) and tell the user in one line; they resume them.`,
        ])
    }
    return { ...res, text: `[optoken] ${line(m, used)}` }
  })

  on('command.run', { command: 'optoken' }, async $ => {
    const rows = (await read($, steps)).map(
      x => `${x.agent} ${x.model} esfuerzo=${x.sent ?? '—'} caché=${x.read} escrito=${x.wrote} nuevo=${x.input}`,
    )
    const open = await read($, plan)
    const rate = await getRate($)
    const log = (await getLog($)).slice(-10).map(p => `  ${planLine({ ...p, real: realCost(p, rate) })}`)
    return {
      text: [
        status(await read($, measure), await read($, wanted)),
        `Plan abierto: ${open ? planLine(open) : 'ninguno'}`,
        'Últimas tareas (estimado → real):',
        ...(log.length ? log : ['  (ninguna todavía)']),
        'Últimos pasos:',
        ...rows,
      ].join('\n'),
    }
  })
}
