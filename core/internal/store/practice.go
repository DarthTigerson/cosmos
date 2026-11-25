package store

import (
	"database/sql"
	"encoding/json"
	"time"
)

const practiceSchema = `
CREATE TABLE IF NOT EXISTS practice_runs(
  id INTEGER PRIMARY KEY, source TEXT NOT NULL, repo TEXT NOT NULL,
  base_commit TEXT NOT NULL DEFAULT '', real_commit TEXT NOT NULL DEFAULT '',
  task TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'running', phase TEXT NOT NULL DEFAULT 'setup',
  error TEXT NOT NULL DEFAULT '', universe TEXT NOT NULL DEFAULT '',
  findings TEXT NOT NULL DEFAULT '', summary TEXT NOT NULL DEFAULT '',
  drift TEXT NOT NULL DEFAULT '[]', silent_drift TEXT NOT NULL DEFAULT '[]',
  diff TEXT NOT NULL DEFAULT '', diffstat TEXT NOT NULL DEFAULT '',
  real_diff TEXT NOT NULL DEFAULT '', replay TEXT NOT NULL DEFAULT '',
  steps TEXT NOT NULL DEFAULT '[]', step_count INTEGER NOT NULL DEFAULT 0,
  weakest_part TEXT NOT NULL DEFAULT '', predicted_overall TEXT NOT NULL DEFAULT '',
  user_overall TEXT NOT NULL DEFAULT '', user_note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL, finished_at INTEGER NOT NULL DEFAULT 0,
  reviewed_at INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS practice_decisions(
  run_id INTEGER NOT NULL, idx INTEGER NOT NULL, decision TEXT NOT NULL,
  why TEXT NOT NULL DEFAULT '', alternatives TEXT NOT NULL DEFAULT '[]',
  check_cmd TEXT NOT NULL DEFAULT '', check_status TEXT NOT NULL DEFAULT '',
  check_exit INTEGER NOT NULL DEFAULT 0, check_output TEXT NOT NULL DEFAULT '',
  her_grade TEXT NOT NULL DEFAULT '', her_reason TEXT NOT NULL DEFAULT '',
  her_predicted TEXT NOT NULL DEFAULT '',
  user_grade TEXT NOT NULL DEFAULT '', user_comment TEXT NOT NULL DEFAULT '',
  reviewed_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(run_id, idx));
CREATE TABLE IF NOT EXISTS practice_lessons(
  id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL, decision_idx INTEGER NOT NULL,
  repo TEXT NOT NULL DEFAULT '', text TEXT NOT NULL, source TEXT NOT NULL,
  created_at INTEGER NOT NULL, used_count INTEGER NOT NULL DEFAULT 0,
  retired INTEGER NOT NULL DEFAULT 0);
`

// PracticeStep is one thing she did in a run: what she thought, what she
// asked the universe for and what came back.
type PracticeStep struct {
	Phase   string          `json:"phase"` // investigate or implement
	N       int             `json:"n"`
	Thought string          `json:"thought"`
	Tool    string          `json:"tool"`
	Args    json.RawMessage `json:"args,omitempty"`
	Result  string          `json:"result"`
	// Exit is the exit code of a command that finished; nil for anything
	// else, and for a command that went on running as a job.
	Exit *int `json:"exit,omitempty"`
	// Images are the pictures a step brought back (screenshots), by file
	// name, kept with the run.
	Images   []string  `json:"images,omitempty"`
	Decision int       `json:"decision"` // which plan decision a write served; -1 when none
	At       time.Time `json:"at"`
}

// PracticeDrift is a departure from the plan she owned up to.
type PracticeDrift struct {
	Decision int    `json:"decision"`
	What     string `json:"what"`
	Why      string `json:"why"`
}

// PracticeReplay compares her changes with the real commit's.
type PracticeReplay struct {
	HerFiles  []string `json:"her_files"`
	RealFiles []string `json:"real_files"`
	Both      []string `json:"both"`
	Precision float64  `json:"precision"` // of the files she changed, the share the commit changed too
	Recall    float64  `json:"recall"`    // of the files the commit changed, the share she changed
}

// PracticeRun is one graded practice run. Source is "task" or "replay".
// Status: running, done, failed, cancelled. Phase is where it is, or where
// it stopped: setup, investigate, plan, implement, check, review, done.
type PracticeRun struct {
	ID          int64           `json:"id"`
	Source      string          `json:"source"`
	Repo        string          `json:"repo"`
	BaseCommit  string          `json:"base_commit"`
	RealCommit  string          `json:"real_commit"`
	Task        string          `json:"task"`
	Status      string          `json:"status"`
	Phase       string          `json:"phase"`
	Error       string          `json:"error"`
	Universe    string          `json:"universe"` // the box still standing, if any
	Findings    string          `json:"findings"`
	Summary     string          `json:"summary"`
	Drift       []PracticeDrift `json:"drift"`
	SilentDrift []string        `json:"silent_drift"`
	Diff        string          `json:"diff"`
	DiffStat    string          `json:"diffstat"`
	RealDiff    string          `json:"real_diff"`
	Replay      *PracticeReplay `json:"replay"`
	Steps       []PracticeStep  `json:"steps"`
	StepCount   int             `json:"step_count"`
	// Her view of the whole run, and the user's.
	WeakestPart      string    `json:"weakest_part"`
	PredictedOverall string    `json:"predicted_overall"`
	UserOverall      string    `json:"user_overall"`
	UserNote         string    `json:"user_note"`
	CreatedAt        time.Time `json:"created_at"`
	FinishedAt       time.Time `json:"finished_at"`
	ReviewedAt       time.Time `json:"reviewed_at"`
}

// PracticeDecision is one decision of a run's plan, with how it checked
// out and how she and the user graded it. Grades are right, wrong or
// partly. CheckStatus is "" (not run), pass, fail, timeout or review (it
// can only be judged by a person).
type PracticeDecision struct {
	RunID        int64     `json:"run_id"`
	Index        int       `json:"index"`
	Decision     string    `json:"decision"`
	Why          string    `json:"why"`
	Alternatives []string  `json:"alternatives"`
	Check        string    `json:"check"`
	CheckStatus  string    `json:"check_status"`
	CheckExit    int       `json:"check_exit"`
	CheckOutput  string    `json:"check_output"`
	HerGrade     string    `json:"her_grade"`
	HerReason    string    `json:"her_reason"`
	HerPredicted string    `json:"her_predicted"`
	UserGrade    string    `json:"user_grade"`
	UserComment  string    `json:"user_comment"`
	ReviewedAt   time.Time `json:"reviewed_at"`
}

// PracticeLesson is something she carries into later plans. Source is
// "user" (a review) or "check" (a check that failed and then passed).
type PracticeLesson struct {
	ID        int64     `json:"id"`
	RunID     int64     `json:"run_id"`
	Decision  int       `json:"decision"`
	Repo      string    `json:"repo"`
	Text      string    `json:"text"`
	Source    string    `json:"source"`
	CreatedAt time.Time `json:"created_at"`
	UsedCount int       `json:"used_count"`
	Retired   bool      `json:"retired"`
}

const practiceRunCols = `id,source,repo,base_commit,real_commit,task,status,phase,error,universe,findings,summary,drift,silent_drift,diff,diffstat,real_diff,replay,steps,step_count,weakest_part,predicted_overall,user_overall,user_note,created_at,finished_at,reviewed_at`

func scanPracticeRun(row interface{ Scan(...any) error }) (PracticeRun, error) {
	var r PracticeRun
	var drift, silent, replay, steps string
	var created, finished, reviewed int64
	err := row.Scan(&r.ID, &r.Source, &r.Repo, &r.BaseCommit, &r.RealCommit, &r.Task, &r.Status, &r.Phase, &r.Error, &r.Universe,
		&r.Findings, &r.Summary, &drift, &silent, &r.Diff, &r.DiffStat, &r.RealDiff, &replay, &steps, &r.StepCount,
		&r.WeakestPart, &r.PredictedOverall, &r.UserOverall, &r.UserNote, &created, &finished, &reviewed)
	if err != nil {
		return r, err
	}
	r.CreatedAt, r.FinishedAt, r.ReviewedAt = stamp(created), stamp(finished), stamp(reviewed)
	r.Drift, r.SilentDrift, r.Steps = []PracticeDrift{}, []string{}, []PracticeStep{}
	json.Unmarshal([]byte(drift), &r.Drift)
	json.Unmarshal([]byte(silent), &r.SilentDrift)
	json.Unmarshal([]byte(steps), &r.Steps)
	if replay != "" {
		r.Replay = &PracticeReplay{}
		if json.Unmarshal([]byte(replay), r.Replay) != nil {
			r.Replay = nil
		}
	}
	return r, nil
}

func (s *Store) AddPracticeRun(r PracticeRun) (PracticeRun, error) {
	res, err := s.db.Exec(`INSERT INTO practice_runs(source,repo,base_commit,real_commit,task,status,phase,created_at) VALUES(?,?,?,?,?,?,?,?)`,
		r.Source, r.Repo, r.BaseCommit, r.RealCommit, r.Task, r.Status, r.Phase, ms(r.CreatedAt))
	if err != nil {
		return PracticeRun{}, err
	}
	r.ID, _ = res.LastInsertId()
	return s.mustPracticeRun(r.ID), nil
}

func (s *Store) mustPracticeRun(id int64) PracticeRun {
	r, _ := s.GetPracticeRun(id)
	return r
}

func (s *Store) GetPracticeRun(id int64) (PracticeRun, bool) {
	r, err := scanPracticeRun(s.db.QueryRow(`SELECT `+practiceRunCols+` FROM practice_runs WHERE id=?`, id))
	if err != nil {
		return PracticeRun{}, false
	}
	return r, true
}

// SavePracticeRun writes back everything about a run that changes while it
// goes on.
func (s *Store) SavePracticeRun(r PracticeRun) error {
	if r.Drift == nil {
		r.Drift = []PracticeDrift{}
	}
	if r.SilentDrift == nil {
		r.SilentDrift = []string{}
	}
	if r.Steps == nil {
		r.Steps = []PracticeStep{}
	}
	drift, _ := json.Marshal(r.Drift)
	silent, _ := json.Marshal(r.SilentDrift)
	steps, _ := json.Marshal(r.Steps)
	replay := ""
	if r.Replay != nil {
		raw, _ := json.Marshal(r.Replay)
		replay = string(raw)
	}
	_, err := s.db.Exec(`UPDATE practice_runs SET base_commit=?,real_commit=?,status=?,phase=?,error=?,universe=?,findings=?,summary=?,drift=?,silent_drift=?,diff=?,diffstat=?,real_diff=?,replay=?,steps=?,step_count=?,weakest_part=?,predicted_overall=?,user_overall=?,user_note=?,finished_at=?,reviewed_at=? WHERE id=?`,
		r.BaseCommit, r.RealCommit, r.Status, r.Phase, r.Error, r.Universe, r.Findings, r.Summary, string(drift), string(silent),
		r.Diff, r.DiffStat, r.RealDiff, replay, string(steps), r.StepCount, r.WeakestPart, r.PredictedOverall, r.UserOverall, r.UserNote,
		ms(r.FinishedAt), ms(r.ReviewedAt), r.ID)
	return err
}

// PracticeRuns lists runs, newest first, without their bulky parts (the
// diffs and the transcripts).
func (s *Store) PracticeRuns(limit int) ([]PracticeRun, error) {
	rows, err := s.db.Query(`SELECT id,source,repo,base_commit,real_commit,task,status,phase,error,step_count,created_at,finished_at,reviewed_at FROM practice_runs ORDER BY id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PracticeRun{}
	for rows.Next() {
		var r PracticeRun
		var created, finished, reviewed int64
		if err := rows.Scan(&r.ID, &r.Source, &r.Repo, &r.BaseCommit, &r.RealCommit, &r.Task, &r.Status, &r.Phase, &r.Error, &r.StepCount, &created, &finished, &reviewed); err != nil {
			return nil, err
		}
		r.CreatedAt, r.FinishedAt, r.ReviewedAt = stamp(created), stamp(finished), stamp(reviewed)
		r.Drift, r.SilentDrift, r.Steps = []PracticeDrift{}, []string{}, []PracticeStep{}
		out = append(out, r)
	}
	return out, rows.Err()
}

// StopPracticeRuns marks runs left "running" by a core that stopped, and
// returns them so their universes can be cleaned up.
func (s *Store) StopPracticeRuns(now time.Time) ([]PracticeRun, error) {
	rows, err := s.db.Query(`SELECT ` + practiceRunCols + ` FROM practice_runs WHERE status='running'`)
	if err != nil {
		return nil, err
	}
	stopped := []PracticeRun{}
	for rows.Next() {
		if r, err := scanPracticeRun(rows); err == nil {
			stopped = append(stopped, r)
		}
	}
	rows.Close()
	for i := range stopped {
		stopped[i].Status, stopped[i].Error, stopped[i].FinishedAt = "cancelled", "the core stopped while this was running", now
		s.SavePracticeRun(stopped[i])
	}
	return stopped, nil
}

// PracticeRunsWithUniverse lists finished runs whose universe was never
// destroyed (it could not be reached at the time).
func (s *Store) PracticeRunsWithUniverse() ([]PracticeRun, error) {
	rows, err := s.db.Query(`SELECT ` + practiceRunCols + ` FROM practice_runs WHERE universe<>'' AND status<>'running'`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PracticeRun{}
	for rows.Next() {
		if r, err := scanPracticeRun(rows); err == nil {
			out = append(out, r)
		}
	}
	return out, rows.Err()
}

// ---------- decisions ----------

const practiceDecisionCols = `run_id,idx,decision,why,alternatives,check_cmd,check_status,check_exit,check_output,her_grade,her_reason,her_predicted,user_grade,user_comment,reviewed_at`

func scanPracticeDecision(row interface{ Scan(...any) error }) (PracticeDecision, error) {
	var d PracticeDecision
	var alts string
	var reviewed int64
	err := row.Scan(&d.RunID, &d.Index, &d.Decision, &d.Why, &alts, &d.Check, &d.CheckStatus, &d.CheckExit, &d.CheckOutput,
		&d.HerGrade, &d.HerReason, &d.HerPredicted, &d.UserGrade, &d.UserComment, &reviewed)
	if err != nil {
		return d, err
	}
	d.ReviewedAt = stamp(reviewed)
	d.Alternatives = []string{}
	json.Unmarshal([]byte(alts), &d.Alternatives)
	return d, nil
}

// SavePracticeDecision inserts a decision, or replaces the one with the
// same run and index.
func (s *Store) SavePracticeDecision(d PracticeDecision) error {
	if d.Alternatives == nil {
		d.Alternatives = []string{}
	}
	alts, _ := json.Marshal(d.Alternatives)
	_, err := s.db.Exec(`INSERT OR REPLACE INTO practice_decisions(`+practiceDecisionCols+`) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		d.RunID, d.Index, d.Decision, d.Why, string(alts), d.Check, d.CheckStatus, d.CheckExit, d.CheckOutput,
		d.HerGrade, d.HerReason, d.HerPredicted, d.UserGrade, d.UserComment, ms(d.ReviewedAt))
	return err
}

func (s *Store) PracticeDecisions(runID int64) ([]PracticeDecision, error) {
	return s.queryDecisions(`SELECT `+practiceDecisionCols+` FROM practice_decisions WHERE run_id=? ORDER BY idx`, runID)
}

// ReviewedPracticeDecisions lists every decision the user has graded,
// oldest first.
func (s *Store) ReviewedPracticeDecisions() ([]PracticeDecision, error) {
	return s.queryDecisions(`SELECT ` + practiceDecisionCols + ` FROM practice_decisions WHERE user_grade<>'' ORDER BY reviewed_at, run_id, idx`)
}

func (s *Store) queryDecisions(q string, args ...any) ([]PracticeDecision, error) {
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PracticeDecision{}
	for rows.Next() {
		d, err := scanPracticeDecision(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// ---------- lessons ----------

const practiceLessonCols = `id,run_id,decision_idx,repo,text,source,created_at,used_count,retired`

func (s *Store) AddPracticeLesson(l PracticeLesson) (PracticeLesson, error) {
	res, err := s.db.Exec(`INSERT INTO practice_lessons(run_id,decision_idx,repo,text,source,created_at) VALUES(?,?,?,?,?,?)`,
		l.RunID, l.Decision, l.Repo, l.Text, l.Source, ms(l.CreatedAt))
	if err != nil {
		return PracticeLesson{}, err
	}
	l.ID, _ = res.LastInsertId()
	return l, nil
}

func (s *Store) PracticeLessons(includeRetired bool) ([]PracticeLesson, error) {
	q := `SELECT ` + practiceLessonCols + ` FROM practice_lessons`
	if !includeRetired {
		q += ` WHERE retired=0`
	}
	rows, err := s.db.Query(q + ` ORDER BY id DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PracticeLesson{}
	for rows.Next() {
		var l PracticeLesson
		var created int64
		if err := rows.Scan(&l.ID, &l.RunID, &l.Decision, &l.Repo, &l.Text, &l.Source, &created, &l.UsedCount, &l.Retired); err != nil {
			return nil, err
		}
		l.CreatedAt = stamp(created)
		out = append(out, l)
	}
	return out, rows.Err()
}

// PracticeOverall lists, for each reviewed run, her guess at the overall
// verdict and the user's, when both were given.
func (s *Store) PracticeOverall() ([][2]string, error) {
	rows, err := s.db.Query(`SELECT predicted_overall, user_overall FROM practice_runs WHERE user_overall<>'' AND predicted_overall<>'' ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := [][2]string{}
	for rows.Next() {
		var p [2]string
		if err := rows.Scan(&p[0], &p[1]); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// SetPracticeLessonFor changes the lesson a run's decision made from a
// source, when it has one (empty text keeps the words), so a review saved again edits its lessons
// instead of teaching the same thing twice. It reports whether there was one.
func (s *Store) SetPracticeLessonFor(runID int64, decision int, source, text string, retired bool) bool {
	res, err := s.db.Exec(`UPDATE practice_lessons SET text=CASE WHEN ?='' THEN text ELSE ? END, retired=? WHERE run_id=? AND decision_idx=? AND source=?`, text, text, retired, runID, decision, source)
	if err != nil {
		return false
	}
	n, _ := res.RowsAffected()
	return n > 0
}

func (s *Store) UsePracticeLessons(ids []int64) {
	for _, id := range ids {
		s.db.Exec(`UPDATE practice_lessons SET used_count=used_count+1 WHERE id=?`, id)
	}
}

func (s *Store) RetirePracticeLesson(id int64, retired bool) error {
	res, err := s.db.Exec(`UPDATE practice_lessons SET retired=? WHERE id=?`, retired, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return sql.ErrNoRows
	}
	return nil
}

// PracticeCheckStats counts the checks that were run (not left to a
// person) over all runs, and how many passed.
func (s *Store) PracticeCheckStats() (run, passed int) {
	s.db.QueryRow(`SELECT count(*), coalesce(sum(check_status='pass'),0) FROM practice_decisions WHERE check_status IN ('pass','fail','timeout')`).Scan(&run, &passed)
	return
}

// PracticeRunCounts says how many runs there are, how many finished and
// were reviewed, and how many finished and wait for review.
func (s *Store) PracticeRunCounts() (total, reviewed, waiting int) {
	s.db.QueryRow(`SELECT count(*), coalesce(sum(reviewed_at>0),0), coalesce(sum(status='done' AND reviewed_at=0),0) FROM practice_runs`).Scan(&total, &reviewed, &waiting)
	return
}
