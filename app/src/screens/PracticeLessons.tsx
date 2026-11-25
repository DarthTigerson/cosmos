import { useState } from 'react'
import { practiceApi, useLoad } from '../api'
import { Empty, Problem } from '../parts'
import type { PracticeCalibration, PracticeLesson } from '../types'
import { pct, repoName } from './Practice'

type Filter = 'all' | 'user' | 'check' | 'retired'

const kindWord = { tests: 'tests', review: 'review marks', screenshot: 'screenshots' }

export function PracticeLessons({ user, calibration }: { user: string; calibration?: PracticeCalibration }) {
  // Retired ones come with the rest, and are told apart here.
  const { data, error, reload } = useLoad<PracticeLesson[]>('/api/practice/lessons?retired=1')
  const [filter, setFilter] = useState<Filter>('all')
  const [problem, setProblem] = useState('')
  const live = (data ?? []).filter((l) => !l.retired)
  const counts = { all: live.length, user: live.filter((l) => l.source === 'user').length, check: live.filter((l) => l.source === 'check').length, retired: (data ?? []).length - live.length }
  const shown = (data ?? []).filter((l) => (filter === 'retired' ? l.retired : !l.retired && (filter === 'all' || l.source === filter)))

  async function retire(l: PracticeLesson) {
    setProblem('')
    try {
      await practiceApi.retire(l.id, !l.retired)
      reload()
    } catch (e) {
      setProblem((e as Error).message)
    }
  }

  const chips: [Filter, string][] = [
    ['all', `All ${counts.all}`],
    ['user', `From ${user} ${counts.user}`],
    ['check', `From checks ${counts.check}`],
    ['retired', `Retired ${counts.retired}`],
  ]
  return (
    <>
      <p className="sub pr-lede">The 8 that fit a new task best go into her plan, with who taught them.</p>
      {calibration && <Trend c={calibration} />}
      <Problem message={error || problem} />
      <section className="pr-section" aria-label="Lessons">
        <div className="pr-filters">
          {chips.map(([f, label]) => (
            <button key={f} type="button" className="secondary" aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {label}
            </button>
          ))}
        </div>
        {shown.length === 0 ? (
          <Empty>{filter === 'retired' ? 'Nothing retired.' : 'No lessons yet. They come from your reviews and from checks that failed and then passed.'}</Empty>
        ) : (
          <ul className="pr-runs">
            {shown.map((l) => (
              <li key={l.id} className={l.retired ? 'pr-card pr-lesson retired' : 'pr-card pr-lesson'}>
                <span className="pr-run-text">
                  <span className={l.retired ? 'struck' : ''}>{l.text}</span>
                  <span className="sub">
                    <span className={l.source === 'user' ? 'hers' : 'strong'}>{l.source === 'user' ? user : 'a check'}</span>
                    {l.repo && ` on ${repoName(l.repo)}`}
                    {l.run_task && (
                      <>
                        {' · run “'}
                        <a href={`#practice/${l.run_id}`}>{l.run_task.length > 50 ? `${l.run_task.slice(0, 50)}…` : l.run_task}</a>
                        {'”'}
                      </>
                    )}
                    {` · decision ${l.decision + 1} · used ${l.used_count} time${l.used_count === 1 ? '' : 's'}`}
                    {l.retired && ' · retired'}
                  </span>
                </span>
                <button type="button" className="secondary" onClick={() => void retire(l)}>
                  {l.retired ? 'Restore' : 'Retire'}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  )
}

// How well her guesses at the user's marks have gone, ten decisions at a time.
function Trend({ c }: { c: PracticeCalibration }) {
  const blocks = c.trend
  const last = blocks[blocks.length - 1]
  const first = blocks[0]
  return (
    <section className="pr-card pr-trend" aria-label="Calibration">
      <div className="pr-sec-head">
        <h2>Does she know when she is wrong?</h2>
        <span className="sub">her guess at your mark vs your mark · per 10 decisions</span>
      </div>
      {blocks.length === 0 ? (
        <p className="sub">Nothing to show until you have reviewed a run.</p>
      ) : (
        <>
          <div className="pr-bars" role="img" aria-label={`Her guesses matched your marks ${pct(first.rate)} at first and ${pct(last.rate)} most recently.`}>
            {blocks.map((b, i) => (
              <span key={i} className={i === blocks.length - 1 ? 'last' : ''} style={{ height: `${Math.max(4, b.rate * 100)}%` }} title={`${b.hits} of ${b.n}`} />
            ))}
          </div>
          <p className="sub">
            {pct(first.rate)} → {pct(last.rate)} over {c.prediction.n} decisions.
            {c.by_kind.length > 0 && ` By kind of check: ${c.by_kind.map((k) => `${kindWord[k.kind]} ${pct(k.rate)}`).join(' · ')}.`}
          </p>
        </>
      )}
    </section>
  )
}
