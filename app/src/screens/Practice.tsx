import { useEffect, useState } from 'react'
import { practiceApi, useLoad, useSignals } from '../api'
import { clock, when } from '../format'
import { Empty, Problem, Screen } from '../parts'
import type { PracticeActive, PracticeCalibration, PracticeCommit, PracticeLesson, PracticePhase, PracticeRunRow, PracticeStep, PracticeView } from '../types'
import { PracticeLessons } from './PracticeLessons'
import { PracticeReview } from './PracticeReview'

export const repoName = (path: string) => path.replace(/\/+$/, '').split('/').pop() || path
export const firstLine = (text: string) => text.trim().split('\n')[0]
export const sourceLabel = (s: 'task' | 'replay') => (s === 'replay' ? 'Replay' : 'My task')
export const pct = (rate: number) => `${Math.round(rate * 100)}%`

// Which part of Practice the address asks for: #practice, #practice/lessons
// or #practice/12 for one run.
type Part = { kind: 'runs' } | { kind: 'lessons' } | { kind: 'run'; id: number }
function fromHash(): Part {
  const rest = location.hash.replace('#', '').split('/')[1]
  if (rest === 'lessons') return { kind: 'lessons' }
  const id = Number(rest)
  return id > 0 ? { kind: 'run', id } : { kind: 'runs' }
}

export function Practice({ name, user }: { name: string; user: string }) {
  const [part, setPart] = useState<Part>(fromHash)
  useEffect(() => {
    const onHash = () => setPart(fromHash())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])
  const view = useLoad<PracticeView>('/api/practice')
  const lessons = useLoad<PracticeLesson[]>('/api/practice/lessons')
  useSignals((s) => {
    if (s.kind === 'practice') {
      view.reload()
      lessons.reload()
    }
  })
  // A run in progress changes under the screen, so look again while one goes.
  const active = !!view.data?.active
  useEffect(() => {
    if (!active) return
    const timer = setInterval(view.reload, 5000)
    return () => clearInterval(timer)
  }, [active, view.reload])

  const count = lessons.data?.length ?? 0
  const tabs = (
    <nav className="pr-tabs" aria-label="Practice sections">
      <a href="#practice" aria-current={part.kind !== 'lessons' ? 'page' : undefined}>
        Runs
      </a>
      <a href="#practice/lessons" aria-current={part.kind === 'lessons' ? 'page' : undefined}>
        Lessons · {count}
      </a>
    </nav>
  )

  if (part.kind === 'run') return <PracticeReview id={part.id} name={name} user={user} />
  return (
    <Screen eyebrow="Practice" title={part.kind === 'lessons' ? 'What she has learned' : `${name} learning to code`} action={tabs}>
      <Problem message={view.error} />
      {part.kind === 'lessons' ? (
        <PracticeLessons user={user} calibration={view.data?.calibration} />
      ) : (
        view.data && <Runs view={view.data} name={name} reload={view.reload} />
      )}
    </Screen>
  )
}

// ---------- the runs part ----------

function Runs({ view, name, reload }: { view: PracticeView; name: string; reload: () => void }) {
  return (
    <>
      <p className="sub pr-lede">Sealed universe · no network · nothing leaves this Mac</p>
      <Tiles c={view.calibration} />
      {view.active && <Live run={view.active} reload={reload} />}
      <Start view={view} name={name} reload={reload} />
      <section className="pr-section" aria-label="Runs">
        <h2>Runs</h2>
        {view.runs.length === 0 ? (
          <Empty>No runs yet. Give her something to try.</Empty>
        ) : (
          <ul className="pr-runs">
            {view.runs.map((r) => (
              <li key={r.id}>
                <a href={`#practice/${r.id}`} className="pr-card pr-run">
                  <span className="pr-run-text">
                    <b>{clipTitle(firstLine(r.task))}</b>
                    <span className="sub">{runLine(r)}</span>
                  </span>
                  <RunPill r={r} />
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  )
}

const clipTitle = (s: string) => (s.length > 90 ? `${s.slice(0, 90)}…` : s)

function runLine(r: PracticeRunRow): string {
  const bits = [sourceLabel(r.source), repoName(r.repo), when(r.created_at)]
  if (r.status === 'failed' || r.status === 'cancelled') {
    bits.push(`stopped at ${r.phase}${r.error ? `: ${r.error}` : ''}`)
    return bits.join(' · ')
  }
  if (r.decisions) bits.push(`${r.decisions} decision${r.decisions === 1 ? '' : 's'}`)
  if (r.checks_run) bits.push(`checks ${r.checks_passed}/${r.checks_run}`)
  const marks = [r.right && `${r.right} right`, r.partly && `${r.partly} partly`, r.wrong && `${r.wrong} wrong`].filter(Boolean)
  if (marks.length) bits.push(`you: ${marks.join(', ')}`)
  return bits.join(' · ')
}

function RunPill({ r }: { r: PracticeRunRow }) {
  if (r.status === 'running') return <span className="pr-pill amber">running</span>
  if (r.status === 'failed') return <span className="pr-pill red">failed</span>
  if (r.status === 'cancelled') return <span className="pr-pill dim">stopped</span>
  if (r.reviewed_at.startsWith('0001-')) return <span className="pr-pill amber">waiting for your review</span>
  return <span className="pr-pill blue">reviewed</span>
}

function Tiles({ c }: { c: PracticeCalibration }) {
  const none = (a: { n: number }) => a.n === 0
  const known = c.prediction_last20
  const earlier = c.prediction_earlier
  let trend = 'she has not guessed any of your marks yet'
  if (!none(known)) {
    trend = 'her guess matched you'
    if (!none(earlier)) {
      const now = Math.round(known.rate * 100)
      const was = Math.round(earlier.rate * 100)
      trend += now === was ? ` · same as before` : ` · ${now > was ? '↑' : '↓'} from ${was}%`
    }
  }
  return (
    <section className="pr-tiles" aria-label="Calibration">
      <div className="pr-card pr-tile">
        <span className="label">Runs</span>
        <span className="pr-num">{c.runs.total}</span>
        <span className="sub">
          {c.runs.reviewed} reviewed · {c.runs.waiting} waiting
        </span>
      </div>
      <div className="pr-card pr-tile">
        <span className="label">Decisions right</span>
        <span className="pr-num">{none(c.user_right_last20) ? '—' : pct(c.user_right_last20.rate)}</span>
        <span className="sub">{none(c.user_right_last20) ? 'nothing reviewed yet' : `by your marks · last ${c.user_right_last20.n}`}</span>
      </div>
      <div className="pr-card pr-tile">
        <span className="label">Knows your verdict</span>
        <span className="pr-num amber">{none(known) ? '—' : pct(known.rate)}</span>
        <span className="sub">{trend}</span>
      </div>
      <div className="pr-card pr-tile">
        <span className="label">Checks passed</span>
        <span className="pr-num">{none(c.checks) ? '—' : pct(c.checks.rate)}</span>
        <span className="sub">{none(c.checks) ? 'no checks run yet' : 'tests she wrote in her plans'}</span>
      </div>
    </section>
  )
}

// ---------- live ----------

const stages: { phase: PracticePhase; label: string; hint: string }[] = [
  { phase: 'setup', label: 'Setup', hint: 'builds the universe' },
  { phase: 'investigate', label: 'Investigate', hint: 'reads, does not change' },
  { phase: 'plan', label: 'Plan', hint: 'decisions' },
  { phase: 'implement', label: 'Implement', hint: 'makes the changes' },
  { phase: 'check', label: 'Check', hint: 'runs her tests' },
  { phase: 'review', label: 'Self-review', hint: 'grades herself' },
]
const phaseWord: Record<string, string> = { setup: 'setup', investigate: 'investigate', plan: 'plan', implement: 'implement', check: 'check', review: 'self-review' }

function stepLine(s: PracticeStep): string {
  const args = (s.args ?? {}) as { path?: string; command?: string; url?: string }
  switch (s.tool) {
    case 'list_files':
      return `list ${args.path || '.'}`
    case 'read_file':
      return `read ${args.path}`
    case 'write_file':
      return `write ${args.path}${s.decision >= 0 ? ` · serves decision ${s.decision + 1}` : ''}`
    case 'exec':
      return `exec ${args.command}${s.exit !== undefined ? ` → exit ${s.exit}` : ''}`
    case 'screenshot':
      return `screenshot ${args.url}${s.decision >= 0 ? ` · decision ${s.decision + 1}` : ''}`
    case 'finish':
      return 'finished'
    default:
      return s.tool.replace('_', ' ')
  }
}

function Live({ run, reload }: { run: PracticeActive; reload: () => void }) {
  const [problem, setProblem] = useState('')
  const at = Math.max(0, stages.findIndex((s) => s.phase === run.phase))
  const limit = run.phase === 'investigate' ? run.investigate_limit : run.implement_limit
  const taken = run.phase === 'investigate' ? run.investigate_steps : run.implement_steps
  const recent = [...run.steps].reverse().slice(0, 4)
  const stageNote = (phase: PracticePhase, i: number, hint: string) => {
    if (phase === 'investigate' && run.investigate_steps) return `${run.investigate_steps} steps`
    if (phase === 'plan' && run.decisions) return `${run.decisions} decisions`
    if (phase === 'implement' && i === at) return `step ${run.implement_steps}`
    if (i < at) return 'done'
    return hint
  }
  async function stop() {
    setProblem('')
    try {
      await practiceApi.cancel()
      reload()
    } catch (e) {
      setProblem((e as Error).message)
    }
  }
  return (
    <section className="pr-card pr-live" aria-label="Now practising">
      <div className="pr-live-top">
        <span className="sub strong">Practising now</span>
        <span className="pr-pill amber">
          {phaseWord[run.phase]}
          {(run.phase === 'investigate' || run.phase === 'implement') && ` · step ${taken} of ${limit}`}
        </span>
        <span className="sub">
          {sourceLabel(run.source)} · {repoName(run.repo)} · started {clock(run.created_at)}
        </span>
        <button type="button" className="secondary pr-stop" onClick={() => void stop()}>
          Stop
        </button>
      </div>
      <h2>{clipTitle(firstLine(run.task))}</h2>
      <ol className="pr-stages">
        {stages.map((s, i) => {
          const fill = i === at && (s.phase === 'investigate' || s.phase === 'implement') && limit ? Math.min(100, (taken / limit) * 100) : 0
          return (
            <li key={s.phase} className={i < at ? 'done' : i === at ? 'now' : ''}>
              <span className="pr-bar">{i === at && <span style={{ width: `${fill || 8}%` }} />}</span>
              <span className="pr-stage-name">{s.label}</span>
              <span className="sub">{stageNote(s.phase, i, s.hint)}</span>
            </li>
          )
        })}
      </ol>
      <div className="pr-log" aria-live="polite">
        {recent.length === 0 && <div className="sub">Nothing yet.</div>}
        {recent.map((s, i) => (
          <div key={`${s.phase}-${s.n}`}>
            {i === 0 && s.thought && (
              <div>
                <span className="n">{s.n}</span> <span className="k">thought</span> {s.thought}
              </div>
            )}
            <div>
              <span className="n">{s.n}</span> <span className="k">{s.tool === 'write_file' ? 'write' : s.tool === 'read_file' ? 'read' : s.tool === 'list_files' ? 'list' : s.tool}</span> {stepLine(s).replace(/^\S+\s?/, '')}
            </div>
          </div>
        ))}
      </div>
      <p className="sub">If you write to her she answers you between steps, then carries on.</p>
      <Problem message={problem} />
    </section>
  )
}

// ---------- start ----------

type Mode = 'task' | 'replay'

function Start({ view, name, reload }: { view: PracticeView; name: string; reload: () => void }) {
  const [repo, setRepo] = useState(view.repos[0] ?? '')
  const [mode, setMode] = useState<Mode>('task')
  const [task, setTask] = useState('')
  const [commit, setCommit] = useState('')
  const [commits, setCommits] = useState<PracticeCommit[] | null>(null)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)

  // The chosen repo may have been removed in Settings.
  useEffect(() => {
    if (!view.repos.includes(repo)) setRepo(view.repos[0] ?? '')
  }, [view.repos, repo])

  useEffect(() => {
    if (mode !== 'replay' || !repo) return
    let live = true
    setCommits(null)
    setCommit('')
    practiceApi
      .commits(repo)
      .then((c) => live && setCommits(c))
      .catch((e: Error) => live && (setProblem(e.message), setCommits([])))
    return () => {
      live = false
    }
  }, [mode, repo])

  const big = (c: PracticeCommit) => c.files > 8 || c.lines > 400
  function surprise() {
    const small = (commits ?? []).filter((c) => !big(c))
    if (small.length) setCommit(small[Math.floor(Math.random() * small.length)].hash)
  }

  // Why the button is off, in plain words.
  let why = ''
  if (view.repos.length === 0) why = 'Add a project she may practise on in Settings first.'
  else if (view.blocked) why = view.blocked
  else if (mode === 'task' && !task.trim()) why = 'Write the task first.'
  else if (mode === 'replay' && !commit) why = 'Pick a commit, or ask for a surprise.'

  async function start() {
    setBusy(true)
    setProblem('')
    try {
      await practiceApi.start(mode === 'task' ? { repo, source: 'task', task } : { repo, source: 'replay', commit })
      setTask('')
      reload()
    } catch (e) {
      setProblem((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="pr-card pr-start" aria-label="Start a practice run">
      <h2>Give her something to try</h2>
      <div className="pr-two">
        <div className="field">
          <label htmlFor="pr-repo">Repository</label>
          <select id="pr-repo" value={repo} onChange={(e) => setRepo(e.target.value)} disabled={view.repos.length === 0}>
            {view.repos.length === 0 && <option>No projects yet</option>}
            {view.repos.map((r) => (
              <option key={r} value={r}>
                {repoName(r)} · {r}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <span className="field-label">What {name} does</span>
          <div role="radiogroup" aria-label="Mode" className="pr-modes">
            <button type="button" role="radio" aria-checked={mode === 'task'} className="secondary" onClick={() => setMode('task')}>
              My task
            </button>
            <button type="button" role="radio" aria-checked={mode === 'replay'} className="secondary" onClick={() => setMode('replay')}>
              Replay a past commit
            </button>
          </div>
        </div>
      </div>

      {mode === 'task' ? (
        <div className="field">
          <label htmlFor="pr-task">What should she do?</label>
          <textarea id="pr-task" rows={4} placeholder="Describe the change as you would to a colleague. She starts from the project as it is now." value={task} onChange={(e) => setTask(e.target.value)} />
        </div>
      ) : (
        <div className="field">
          <div className="pr-pick-head">
            <span className="field-label">Pick a commit. She starts just before it and gets only its message.</span>
            <button type="button" className="linkish" disabled={!commits?.some((c) => !big(c))} onClick={surprise}>
              Surprise me
            </button>
          </div>
          {commits === null ? (
            <p className="muted">Reading the history…</p>
          ) : commits.length === 0 ? (
            <p className="muted">No commits she can start from.</p>
          ) : (
            <ul className="pr-commits">
              {commits.map((c) => (
                <li key={c.hash} className={commit === c.hash ? 'on' : big(c) ? 'big' : ''}>
                  <label>
                    <input type="radio" name="pr-commit" checked={commit === c.hash} disabled={big(c)} onChange={() => setCommit(c.hash)} aria-label={c.short} />
                    <span className="sub">{c.short}</span>
                    <span className="pr-commit-msg">{c.subject}</span>
                    <span className="sub">{big(c) ? `too big · ${c.files} files` : `${c.files} file${c.files === 1 ? '' : 's'} · ${c.lines} lines`}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="pr-go">
        <button type="button" className="primary" disabled={busy || !!why} onClick={() => void start()}>
          Start practice
        </button>
        <span className="sub">{why || 'One run at a time. She answers you between her steps.'}</span>
      </div>
      <Problem message={problem} />
    </section>
  )
}
