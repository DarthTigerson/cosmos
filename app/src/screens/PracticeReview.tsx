import { useEffect, useMemo, useState } from 'react'
import { pictureAddress, practiceApi, useAsset, useLoad } from '../api'
import { isZero, when } from '../format'
import { Problem } from '../parts'
import type { Grade, PracticeDecision, PracticeDetail, PracticeStep } from '../types'
import { firstLine, repoName, sourceLabel } from './Practice'

const grades: { value: Grade; label: string }[] = [
  { value: 'right', label: 'Right' },
  { value: 'partly', label: 'Partly' },
  { value: 'wrong', label: 'Wrong' },
]

// One file of a diff, with how many lines it adds and takes away.
interface FileDiff {
  name: string
  added: number
  removed: number
  lines: string[]
}

// parseDiff cuts a unified diff into its files. A diff with no file
// headers is kept as one piece.
function parseDiff(diff: string): FileDiff[] {
  if (!diff.trim()) return []
  const files: FileDiff[] = []
  let cur: FileDiff | null = null
  for (const line of diff.split('\n')) {
    const head = /^diff --git a\/(.+?) b\/(.+)$/.exec(line)
    if (head) {
      cur = { name: head[2], added: 0, removed: 0, lines: [] }
      files.push(cur)
      continue
    }
    if (!cur) {
      cur = { name: 'changes', added: 0, removed: 0, lines: [] }
      files.push(cur)
    }
    if (line.startsWith('+') && !line.startsWith('+++')) cur.added++
    else if (line.startsWith('-') && !line.startsWith('---')) cur.removed++
    cur.lines.push(line)
  }
  return files
}

const lineClass = (l: string) => {
  if (l.startsWith('@@')) return 'hunk'
  if (l.startsWith('+++') || l.startsWith('---') || l.startsWith('index ') || l.startsWith('new file') || l.startsWith('deleted file')) return 'meta'
  if (l.startsWith('+')) return 'add'
  if (l.startsWith('-')) return 'del'
  return ''
}

// A very long file is cut here, so the page stays quick.
const SHOWN = 600

function DiffColumn({ title, tone, files, note }: { title: string; tone: 'hers' | 'yours'; files: FileDiff[]; note: (f: FileDiff) => { text: string; bad: boolean } | null }) {
  return (
    <div className="pr-diffcol">
      <span className={`label ${tone === 'hers' ? 'strong' : 'hers'}`}>{title}</span>
      {files.length === 0 && <p className="sub">No changes.</p>}
      {files.map((f, i) => {
        const n = note(f)
        return (
          <details key={f.name + i} open={i === 0} className={n?.bad ? 'pr-file bad' : 'pr-file'}>
            <summary className={n?.bad ? 'sub bad' : 'sub'}>
              {f.name} · +{f.added} −{f.removed}
              {n ? ` · ${n.text}` : ''}
            </summary>
            <pre className="pr-code">
              {f.lines.slice(0, SHOWN).map((l, j) => (
                <span key={j} className={lineClass(l)}>
                  {l}
                  {'\n'}
                </span>
              ))}
              {f.lines.length > SHOWN && <span className="hunk">[{f.lines.length - SHOWN} more lines left out]</span>}
            </pre>
          </details>
        )
      })}
    </div>
  )
}

function Thumb({ runId, name, open }: { runId: number; name: string; open: () => void }) {
  const url = useAsset(pictureAddress(runId, name))
  return (
    <button type="button" className="pr-thumb" onClick={open} aria-label="Enlarge this screenshot">
      {url && <img src={url} alt="A screenshot she took" />}
    </button>
  )
}

function Shots({ runId, steps, open }: { runId: number; steps: PracticeStep[]; open: (name: string) => void }) {
  if (steps.length === 0) return null
  return (
    <div className="pr-shots">
      <span className="label">Screenshots</span>
      <div className="pr-thumbs">
        {steps.flatMap((s) => (s.images ?? []).map((name) => <Thumb key={`${s.n}-${name}`} runId={runId} name={name} open={() => open(name)} />))}
      </div>
    </div>
  )
}

function Lightbox({ runId, name, close }: { runId: number; name: string; close: () => void }) {
  const url = useAsset(pictureAddress(runId, name))
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])
  return (
    <div className="pr-lightbox" role="dialog" aria-label="Screenshot" onClick={close}>
      {url && <img src={url} alt="A screenshot she took" />}
      <button type="button" className="secondary" onClick={close}>
        Close
      </button>
    </div>
  )
}

function CheckLine({ d }: { d: PracticeDecision }) {
  const pill =
    d.check_status === 'pass' ? (
      <span className="pr-pill blue">passed · exit 0</span>
    ) : d.check_status === 'fail' ? (
      <span className="pr-pill red">failed · exit {d.check_exit}</span>
    ) : d.check_status === 'timeout' ? (
      <span className="pr-pill red">timed out</span>
    ) : null
  if (d.check_status === 'review' || (!d.check_status && /^(review|screenshot)$/i.test(d.check))) {
    return (
      <div className="pr-checkline">
        <span className="label">Check</span>
        <span className="sub">{/^screenshot$/i.test(d.check) ? 'screenshot · only a look can judge this one' : 'review · only you can judge this one'}</span>
      </div>
    )
  }
  return (
    <>
      <div className="pr-checkline">
        <span className="label">Check</span>
        <code>{d.check}</code>
        {pill ?? <span className="sub">not run</span>}
      </div>
      {d.check_output && d.check_status !== 'pass' && <pre className="pr-code fail">{d.check_output}</pre>}
      {d.check_output && d.check_status === 'pass' && (
        <details className="pr-output">
          <summary className="sub">Show what it printed</summary>
          <pre className="pr-code">{d.check_output}</pre>
        </details>
      )}
    </>
  )
}

type Marks = Record<number, { grade: Grade | ''; comment: string }>

export function PracticeReview({ id, name, user }: { id: number; name: string; user: string }) {
  const { data, error, reload } = useLoad<PracticeDetail>(`/api/practice/runs/${id}`)
  const [marks, setMarks] = useState<Marks>({})
  const [overall, setOverall] = useState<Grade | ''>('')
  const [note, setNote] = useState('')
  const [problem, setProblem] = useState('')
  const [toast, setToast] = useState('')
  const [busy, setBusy] = useState(false)
  const [zoom, setZoom] = useState('')
  const [seeded, setSeeded] = useState(0)

  // Start from what was saved, once per run.
  useEffect(() => {
    if (!data || seeded === data.run.id) return
    setMarks(Object.fromEntries(data.decisions.map((d) => [d.index, { grade: d.user_grade, comment: d.user_comment }])))
    setOverall(data.run.user_overall)
    setNote(data.run.user_note)
    setSeeded(data.run.id)
  }, [data, seeded])
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(''), 2500)
    return () => clearTimeout(timer)
  }, [toast])

  const hers = useMemo(() => parseDiff(data?.run.diff ?? ''), [data?.run.diff])
  const real = useMemo(() => parseDiff(data?.run.real_diff ?? ''), [data?.run.real_diff])

  if (!data) {
    return (
      <main className="screen">
        <a href="#practice" className="link">
          ← Runs
        </a>
        <Problem message={error} />
        {!error && <p className="muted">Loading…</p>}
      </main>
    )
  }
  const { run, decisions } = data
  const finished = run.status === 'done'
  const reviewed = !isZero(run.reviewed_at)
  const replay = run.replay
  const checksRun = decisions.filter((d) => ['pass', 'fail', 'timeout'].includes(d.check_status))
  const passed = checksRun.filter((d) => d.check_status === 'pass').length
  const marked = decisions.filter((d) => marks[d.index]?.grade).length
  const lessons = decisions.filter((d) => marks[d.index]?.grade && marks[d.index]?.comment.trim()).length
  const minutes = !isZero(run.finished_at) ? Math.max(1, Math.round((new Date(run.finished_at).getTime() - new Date(run.created_at).getTime()) / 60000)) : 0
  const mark = (index: number, patch: Partial<Marks[number]>) => setMarks((m) => ({ ...m, [index]: { ...(m[index] ?? { grade: '', comment: '' }), ...patch } }))
  const shotSteps = (decision: number) => run.steps.filter((s) => s.decision === decision && (s.images?.length ?? 0) > 0)
  const looseShots = run.steps.filter((s) => (s.images?.length ?? 0) > 0 && (s.decision < 0 || s.decision >= decisions.length))
  const inHers = new Set(replay?.her_files ?? [])
  const inReal = new Set(replay?.real_files ?? [])

  async function save() {
    setBusy(true)
    setProblem('')
    try {
      await practiceApi.review(run.id, { decisions: decisions.map((d) => ({ index: d.index, grade: marks[d.index]?.grade ?? '', comment: marks[d.index]?.comment ?? '' })), overall, note })
      setSeeded(0)
      reload()
      setToast('Saved.')
    } catch (e) {
      setProblem((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const status =
    run.status === 'failed' ? <span className="pr-pill red">failed</span> : run.status === 'cancelled' ? <span className="pr-pill dim">stopped</span> : run.status === 'running' ? <span className="pr-pill amber">running</span> : reviewed ? <span className="pr-pill blue">reviewed</span> : <span className="pr-pill amber">waiting for your review</span>

  return (
    <main className="screen pr-review">
      <header className="pr-review-head">
        <a href="#practice" className="link">
          ← Runs
        </a>
        <span className="label">{[sourceLabel(run.source), repoName(run.repo), run.real_commit && run.real_commit.slice(0, 7), when(run.created_at), minutes && `${minutes} min`].filter(Boolean).join(' · ')}</span>
        <h1>{firstLine(run.task)}</h1>
        <div className="pr-pills">
          {status}
          <span className="pr-pill line">
            {decisions.length} decision{decisions.length === 1 ? '' : 's'}
          </span>
          {checksRun.length > 0 && (
            <span className="pr-pill line blue">
              checks {passed} of {checksRun.length} passed
            </span>
          )}
          {replay && (
            <span className="pr-pill line">
              files vs your commit: {replay.both.length} of {replay.real_files.length}
              {replay.her_files.length - replay.both.length > 0 ? ` · ${replay.her_files.length - replay.both.length} extra` : ''}
            </span>
          )}
          {run.silent_drift.length > 0 && <span className="pr-pill line red">{run.silent_drift.length} silent drift</span>}
        </div>
      </header>

      <Problem message={error} />
      {!finished && (
        <p className="problem" role="status">
          {run.status === 'running' ? `${name} is still working on this one.` : `This run stopped at ${run.phase}${run.error ? `: ${run.error}` : ''}. There is nothing to mark.`}
        </p>
      )}

      {run.task.includes('\n') && (
        <section className="pr-card pr-block">
          <span className="label">The task{run.source === 'replay' ? ' (the commit message)' : ''}</span>
          <p className="pr-pre">{run.task}</p>
        </section>
      )}

      {run.findings && (
        <section className="pr-card pr-block">
          <span className="label">What she found first</span>
          <p className="pr-pre">{run.findings}</p>
        </section>
      )}

      {decisions.length > 0 && (
        <section className="pr-section">
          <div className="pr-sec-head">
            <h2>Her plan, one decision at a time</h2>
            <span className="sub">Her grade and her guess at yours are shown before you mark.</span>
          </div>
          {decisions.map((d) => {
            const m = marks[d.index] ?? { grade: '', comment: '' }
            const shots = shotSteps(d.index)
            return (
              <article key={d.index} className="pr-card pr-decision">
                <div className="pr-dec-title">
                  <span className="sub strong">{d.index + 1}</span>
                  <h3>{d.decision}</h3>
                </div>
                {(d.why || d.alternatives.length > 0) && (
                  <div className="pr-two pr-why">
                    {d.why && (
                      <div>
                        <span className="label">Why</span>
                        <p>{d.why}</p>
                      </div>
                    )}
                    {d.alternatives.length > 0 && (
                      <div>
                        <span className="label">Instead of</span>
                        <p>{d.alternatives.join(' · ')}</p>
                      </div>
                    )}
                  </div>
                )}
                <CheckLine d={d} />
                {shots.length > 0 && <Shots runId={run.id} steps={shots} open={setZoom} />}
                {d.her_grade && (
                  <div className="pr-hers">
                    <span>
                      <span className="sub">She graded</span> <b className={`g-${d.her_grade}`}>{d.her_grade}</b>
                    </span>
                    {d.her_predicted && (
                      <span>
                        <span className="sub">She thinks you'll say</span> <b>{d.her_predicted}</b>
                      </span>
                    )}
                    {d.her_reason && <span className="muted">“{d.her_reason}”</span>}
                  </div>
                )}
                <div className="pr-marks" role="group" aria-label={`Your mark for decision ${d.index + 1}`}>
                  <span className="sub">You</span>
                  {grades.map((g) => (
                    <button key={g.value} type="button" className={`pr-mark g-${g.value}`} aria-pressed={m.grade === g.value} disabled={!finished} onClick={() => mark(d.index, { grade: m.grade === g.value ? '' : g.value })}>
                      {g.label}
                    </button>
                  ))}
                  {m.grade === 'right' && !m.comment && <span className="sub">no comment needed</span>}
                </div>
                {(m.grade === 'partly' || m.grade === 'wrong' || m.comment) && (
                  <div className="field">
                    <label htmlFor={`pr-c-${d.index}`}>
                      What {name} should learn (becomes a lesson, credited to {user})
                    </label>
                    <textarea id={`pr-c-${d.index}`} rows={2} value={m.comment} disabled={!finished} onChange={(e) => mark(d.index, { comment: e.target.value })} />
                  </div>
                )}
              </article>
            )
          })}
        </section>
      )}

      {(run.drift.length > 0 || run.silent_drift.length > 0) && (
        <section className="pr-card pr-drift">
          <span className="label bad">Drift</span>
          {run.drift.map((d, i) => (
            <p key={i}>
              <b>She said:</b>{' '}
              <span className="muted">
                {d.decision >= 0 ? `Decision ${d.decision + 1} changed: ` : ''}
                {d.what}
                {d.why ? `, because ${d.why}` : ''}.
              </span>
            </p>
          ))}
          {run.silent_drift.map((f) => (
            <p key={f}>
              <b className="bad">Not explained:</b> <span className="muted">changed</span> <code>{f}</code> <span className="muted">· no decision mentions it</span>
            </p>
          ))}
        </section>
      )}

      {looseShots.length > 0 && (
        <section className="pr-card pr-block">
          <Shots runId={run.id} steps={looseShots} open={setZoom} />
        </section>
      )}

      {(hers.length > 0 || real.length > 0) && (
        <section className="pr-section">
          <div className="pr-sec-head">
            <h2>{replay ? 'Her change beside yours' : 'Her change'}</h2>
            {replay && (
              <span className="sub">
                Same files {replay.both.length}
                {replay.her_files.length - replay.both.length > 0 && ` · only hers: ${replay.her_files.filter((f) => !inReal.has(f)).join(', ')}`}
                {replay.real_files.length - replay.both.length > 0 && ` · only yours: ${replay.real_files.filter((f) => !inHers.has(f)).join(', ')}`}
              </span>
            )}
          </div>
          <div className={replay ? 'pr-two pr-diffs' : 'pr-diffs one'}>
            <DiffColumn title={name} tone="hers" files={hers} note={(f) => (replay && !inReal.has(f.name) ? { text: 'not in your commit', bad: true } : null)} />
            {replay && <DiffColumn title={`${user} · ${run.real_commit.slice(0, 7)}`} tone="yours" files={real} note={(f) => (!inHers.has(f.name) ? { text: 'she missed this', bad: false } : null)} />}
          </div>
        </section>
      )}

      {finished && (
        <section className="pr-card pr-block">
          <span className="label">Her overall read</span>
          <p className="muted">
            <b>Weakest part:</b> {run.weakest_part ? run.weakest_part.replace(/\.$/, '') : 'she did not say'}.
            {run.predicted_overall && (
              <>
                {' '}
                <b>Thinks you'll say overall:</b> {run.predicted_overall}.
              </>
            )}
          </p>
          <div className="pr-marks" role="group" aria-label="Your overall mark">
            <span className="sub">You, overall</span>
            {grades.map((g) => (
              <button key={g.value} type="button" className={`pr-mark g-${g.value}`} aria-pressed={overall === g.value} onClick={() => setOverall(overall === g.value ? '' : g.value)}>
                {g.label}
              </button>
            ))}
            <span className="sub">optional</span>
          </div>
          <div className="field">
            <label htmlFor="pr-note">Your overall note (optional)</label>
            <textarea id="pr-note" rows={2} placeholder="Anything about the run as a whole" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <div className="pr-go">
            <button type="button" className="primary" disabled={busy || marked === 0} onClick={() => void save()}>
              Save review
            </button>
            <span className="sub">
              {marked} of {decisions.length} marked · {lessons} lesson{lessons === 1 ? '' : 's'} will be added
            </span>
            {toast && (
              <span className="sub strong" role="status">
                {toast}
              </span>
            )}
          </div>
          <Problem message={problem} />
        </section>
      )}
      {zoom && <Lightbox runId={run.id} name={zoom} close={() => setZoom('')} />}
    </main>
  )
}
