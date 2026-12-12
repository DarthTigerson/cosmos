package brain

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"cosmos/core/internal/store"
)

// ---------- lessons ----------

func lessonCredit(l store.PracticeLesson, user string) string {
	if l.Source == "check" {
		return "a check"
	}
	return user + "'s review"
}

// practiceLessonsFor picks the lessons that bear on a piece of work:
// those from the same project first, then any whose words or meaning
// come close. It counts each one as used.
func (b *Brain) practiceLessonsFor(ctx context.Context, repo, query string, limit int) []store.PracticeLesson {
	all, err := b.S.PracticeLessons(false)
	if err != nil || len(all) == 0 {
		return nil
	}
	if len(all) > 80 {
		all = all[:80] // the newest
	}
	terms := map[string]bool{}
	for _, t := range tokens(query) {
		terms[t] = true
	}
	// By meaning, when an embedding model is set up: the lessons are
	// embedded now with the query, since there are few of them.
	var qv []float32
	var vecs [][]float32
	if b.E != nil && b.Cfg.Get().Embed.BaseURL != "" {
		texts := []string{asQuery + clip(query, 600)}
		for _, l := range all {
			texts = append(texts, asDocument+clip(l.Text, 400))
		}
		ectx, cancel := context.WithTimeout(ctx, 8*time.Second)
		out, err := b.E.Embed(ectx, texts)
		cancel()
		if err == nil && len(out) == len(texts) {
			qv, vecs = out[0], out[1:]
		}
	}
	type scored struct {
		l     store.PracticeLesson
		score float64
	}
	picks := []scored{}
	for i, l := range all {
		score := 0.0
		if l.Repo == repo {
			score += 3
		}
		for _, t := range tokens(l.Text) {
			if terms[t] {
				score++
			}
		}
		if qv != nil {
			if c := cosine(qv, vecs[i]); c > 0.5 {
				score += c * 6
			}
		}
		if score > 0 {
			picks = append(picks, scored{l, score})
		}
	}
	sort.SliceStable(picks, func(i, j int) bool {
		if picks[i].score != picks[j].score {
			return picks[i].score > picks[j].score
		}
		return picks[i].l.ID > picks[j].l.ID
	})
	out := []store.PracticeLesson{}
	ids := []int64{}
	for _, p := range picks {
		if len(out) == limit {
			break
		}
		out = append(out, p.l)
		ids = append(ids, p.l.ID)
	}
	b.S.UsePracticeLessons(ids)
	return out
}

// PracticeLessons lists the lessons, retired ones too when asked.
func (b *Brain) PracticeLessons(includeRetired bool) ([]store.PracticeLesson, error) {
	return b.S.PracticeLessons(includeRetired)
}

func (b *Brain) RetirePracticeLesson(id int64, retired bool) error {
	if err := b.S.RetirePracticeLesson(id, retired); err != nil {
		return errors.New("no such lesson")
	}
	b.practiceChanged()
	return nil
}

// ---------- review ----------

// PracticeReview is what the user says about a run: a grade and an
// optional comment for each decision, and for the whole.
type PracticeReview struct {
	Decisions []struct {
		Index   int    `json:"index"`
		Grade   string `json:"grade"`
		Comment string `json:"comment"`
	} `json:"decisions"`
	Overall string `json:"overall"` // right, wrong, partly, or empty
	Note    string `json:"note"`
}

// PracticeDetail is one run with everything the review screen shows.
type PracticeDetail struct {
	Run       store.PracticeRun        `json:"run"`
	Decisions []store.PracticeDecision `json:"decisions"`
	Lessons   []store.PracticeLesson   `json:"lessons"`
}

func validGrade(g string) bool { return g == "right" || g == "wrong" || g == "partly" }

// PracticeRun gives one run with its decisions and lessons. The real
// commit's diff stays out of it until the run is over.
func (b *Brain) PracticeRun(id int64) (PracticeDetail, error) {
	run, ok := b.S.GetPracticeRun(id)
	if !ok {
		return PracticeDetail{}, errors.New("no such run")
	}
	if run.Status == "running" {
		run.RealDiff, run.Replay = "", nil
	}
	decisions, err := b.S.PracticeDecisions(id)
	if err != nil {
		return PracticeDetail{}, err
	}
	lessons := []store.PracticeLesson{}
	all, _ := b.S.PracticeLessons(true)
	for _, l := range all {
		if l.RunID == id {
			lessons = append(lessons, l)
		}
	}
	return PracticeDetail{Run: run, Decisions: decisions, Lessons: lessons}, nil
}

// ReviewPractice takes the user's verdicts. Reviewing again replaces the
// verdicts and edits the lessons they made, so nothing is taught twice.
func (b *Brain) ReviewPractice(id int64, in PracticeReview) (PracticeDetail, error) {
	run, ok := b.S.GetPracticeRun(id)
	if !ok {
		return PracticeDetail{}, errors.New("no such run")
	}
	if run.Status != "done" {
		return PracticeDetail{}, errors.New("only a run that finished can be reviewed")
	}
	if in.Overall != "" && !validGrade(in.Overall) {
		return PracticeDetail{}, errors.New("the overall grade must be right, wrong or partly")
	}
	decisions, err := b.S.PracticeDecisions(id)
	if err != nil {
		return PracticeDetail{}, err
	}
	for _, v := range in.Decisions {
		if v.Index < 0 || v.Index >= len(decisions) {
			return PracticeDetail{}, fmt.Errorf("there is no decision %d", v.Index)
		}
		if v.Grade != "" && !validGrade(v.Grade) {
			return PracticeDetail{}, errors.New("a grade must be right, wrong or partly")
		}
	}
	now := b.Now()
	cfg := b.Cfg.Get()
	for _, v := range in.Decisions {
		d := &decisions[v.Index]
		d.UserGrade, d.UserComment = v.Grade, strings.TrimSpace(v.Comment)
		d.ReviewedAt = now
		if v.Grade == "" {
			d.ReviewedAt = time.Time{}
		}
		if err := b.S.SavePracticeDecision(*d); err != nil {
			return PracticeDetail{}, err
		}
	}
	repoName := filepath.Base(run.Repo)
	earned := checkLessons(run, decisions, repoName)
	for _, d := range decisions {
		// The user's own words.
		text := ""
		if d.UserGrade != "" && d.UserComment != "" {
			text = fmt.Sprintf("%s on %s: %s — %s", cfg.UserName, repoName, d.Decision, d.UserComment)
		}
		b.keepLesson(run, d.Index, "user", text)
		// What the checks showed, only for work the user did not mark wrong.
		cl := ""
		if d.UserGrade != "wrong" {
			cl = earned[d.Index]
		}
		if d.UserGrade != "" {
			b.keepLesson(run, d.Index, "check", cl)
		}
	}
	run.UserOverall, run.UserNote = in.Overall, strings.TrimSpace(in.Note)
	run.ReviewedAt = time.Time{}
	graded := 0
	for _, d := range decisions {
		if d.UserGrade != "" {
			graded++
		}
	}
	if graded == len(decisions) {
		run.ReviewedAt = now
	}
	if err := b.S.SavePracticeRun(run); err != nil {
		return PracticeDetail{}, err
	}
	b.practiceChanged()
	return b.PracticeRun(id)
}

// keepLesson makes, edits or retires the lesson a decision earned from a
// source. An empty text means the review no longer teaches anything there.
func (b *Brain) keepLesson(run store.PracticeRun, idx int, source, text string) {
	if b.S.SetPracticeLessonFor(run.ID, idx, source, text, text == "") || text == "" {
		return
	}
	b.S.AddPracticeLesson(store.PracticeLesson{RunID: run.ID, Decision: idx, Repo: run.Repo, Text: text, Source: source, CreatedAt: b.Now()})
}

// checkLessons finds the decisions whose check failed while she worked and
// then passed after a later change, and ends up passing. It is cautious:
// the very same command must have been run directly during the
// implementation, first with a non-zero exit and later with zero.
func checkLessons(run store.PracticeRun, decisions []store.PracticeDecision, repoName string) map[int]string {
	out := map[int]string{}
	for _, d := range decisions {
		cmd := strings.TrimSpace(d.Check)
		if cmd == "" || isLookCheck(cmd) || d.CheckStatus != "pass" {
			continue
		}
		failed, firstFailure := false, ""
		for _, s := range run.Steps {
			if s.Phase != "implement" || s.Tool != "exec" || s.Exit == nil {
				continue
			}
			var a practiceAction
			if json.Unmarshal(s.Args, &a) != nil || strings.TrimSpace(a.Command) != cmd {
				continue
			}
			if *s.Exit != 0 && !failed {
				failed, firstFailure = true, lastLine(s.Result)
			} else if *s.Exit == 0 && failed {
				out[d.Index] = fmt.Sprintf("%s: %s — its check (%s) failed at first (%s) and passed only after a fix.", repoName, d.Decision, cmd, firstFailure)
				break
			}
		}
	}
	return out
}

func lastLine(s string) string {
	lines := nonEmptyLines(s)
	if len(lines) == 0 {
		return "no output"
	}
	return clip(lines[len(lines)-1], 160)
}

// ---------- calibration ----------

// Agreement counts how often two grades matched.
type Agreement struct {
	N    int     `json:"n"`
	Hits int     `json:"hits"`
	Rate float64 `json:"rate"`
}

func (a *Agreement) add(x, y string) {
	if x == "" || y == "" {
		return
	}
	a.N++
	if x == y {
		a.Hits++
	}
}

func (a *Agreement) done() {
	if a.N > 0 {
		a.Rate = float64(a.Hits) / float64(a.N)
	}
}

// PracticeCalibration says how well she knows what the user will think:
// her predicted grade against the user's, and her own grade against the
// user's, over all reviewed decisions and over the last 20. The rest is
// for the calibration tiles and the trend.
type PracticeCalibration struct {
	Reviewed         int       `json:"reviewed"`
	Prediction       Agreement `json:"prediction"`
	PredictionLast20 Agreement `json:"prediction_last20"`
	// PredictionEarlier is the same as Last20 for the decisions before
	// those 20, to show which way it is going.
	PredictionEarlier Agreement `json:"prediction_earlier"`
	Grade             Agreement `json:"grade"`
	GradeLast20       Agreement `json:"grade_last20"`
	Overall           Agreement `json:"overall"`
	// UserRightLast20 counts how many of the last 20 the user marked right.
	UserRightLast20 Agreement `json:"user_right_last20"`
	// Trend is the prediction agreement of each 10 reviewed decisions with
	// a prediction, oldest first, at most the last 10 blocks.
	Trend  []Agreement `json:"trend"`
	ByKind []KindAgree `json:"by_kind"`
	// Checks that were run (not left to a person), over all runs, and how
	// many passed.
	Checks Agreement `json:"checks"`
	Runs   RunCounts `json:"runs"`
}

// KindAgree is the prediction agreement for one kind of check.
type KindAgree struct {
	Kind string `json:"kind"` // tests, review or screenshot
	Agreement
}

type RunCounts struct {
	Total    int `json:"total"`
	Reviewed int `json:"reviewed"`
	Waiting  int `json:"waiting"`
}

func checkKind(check string) string {
	switch {
	case strings.EqualFold(strings.TrimSpace(check), "review"):
		return "review"
	case strings.EqualFold(strings.TrimSpace(check), "screenshot"):
		return "screenshot"
	}
	return "tests"
}

// calibrate works over decisions oldest first, and pairs of her overall
// guess and the user's.
func calibrate(decisions []store.PracticeDecision, overall [][2]string) PracticeCalibration {
	c := PracticeCalibration{Reviewed: len(decisions), Trend: []Agreement{}, ByKind: []KindAgree{}}
	kinds := map[string]*Agreement{}
	var block Agreement
	for i, d := range decisions {
		c.Prediction.add(d.HerPredicted, d.UserGrade)
		c.Grade.add(d.HerGrade, d.UserGrade)
		if i >= len(decisions)-20 {
			c.PredictionLast20.add(d.HerPredicted, d.UserGrade)
			c.GradeLast20.add(d.HerGrade, d.UserGrade)
			c.UserRightLast20.add("right", d.UserGrade)
		} else {
			c.PredictionEarlier.add(d.HerPredicted, d.UserGrade)
		}
		k := checkKind(d.Check)
		if kinds[k] == nil {
			kinds[k] = &Agreement{}
		}
		kinds[k].add(d.HerPredicted, d.UserGrade)
		// Each 10 decisions that carry a prediction make a block.
		before := block.N
		block.add(d.HerPredicted, d.UserGrade)
		if block.N != before && block.N == 10 {
			block.done()
			c.Trend = append(c.Trend, block)
			block = Agreement{}
		}
	}
	if block.N > 0 {
		block.done()
		c.Trend = append(c.Trend, block)
	}
	if len(c.Trend) > 10 {
		c.Trend = c.Trend[len(c.Trend)-10:]
	}
	for _, p := range overall {
		c.Overall.add(p[0], p[1])
	}
	for _, name := range []string{"tests", "review", "screenshot"} {
		if a := kinds[name]; a != nil && a.N > 0 {
			a.done()
			c.ByKind = append(c.ByKind, KindAgree{Kind: name, Agreement: *a})
		}
	}
	for _, a := range []*Agreement{&c.Prediction, &c.PredictionLast20, &c.PredictionEarlier, &c.Grade, &c.GradeLast20, &c.Overall, &c.UserRightLast20} {
		a.done()
	}
	return c
}

func (b *Brain) PracticeCalibration() PracticeCalibration {
	decisions, _ := b.S.ReviewedPracticeDecisions()
	overall, _ := b.S.PracticeOverall()
	c := calibrate(decisions, overall)
	c.Checks.N, c.Checks.Hits = b.S.PracticeCheckStats()
	c.Checks.done()
	c.Runs.Total, c.Runs.Reviewed, c.Runs.Waiting = b.S.PracticeRunCounts()
	return c
}

// PracticeRunRow is a run in the list, with how its decisions came out.
type PracticeRunRow struct {
	store.PracticeRun
	Decisions    int `json:"decisions"`
	ChecksRun    int `json:"checks_run"`
	ChecksPassed int `json:"checks_passed"`
	Right        int `json:"right"`
	Partly       int `json:"partly"`
	Wrong        int `json:"wrong"`
}

func (b *Brain) PracticeRows(limit int) []PracticeRunRow {
	runs, _ := b.S.PracticeRuns(limit)
	rows := make([]PracticeRunRow, 0, len(runs))
	for _, run := range runs {
		row := PracticeRunRow{PracticeRun: run}
		ds, _ := b.S.PracticeDecisions(run.ID)
		row.Decisions = len(ds)
		for _, d := range ds {
			switch d.CheckStatus {
			case "pass":
				row.ChecksRun++
				row.ChecksPassed++
			case "fail", "timeout":
				row.ChecksRun++
			}
			switch d.UserGrade {
			case "right":
				row.Right++
			case "partly":
				row.Partly++
			case "wrong":
				row.Wrong++
			}
		}
		rows = append(rows, row)
	}
	return rows
}

// PracticeLessonRow is a lesson with the task of the run it came from.
type PracticeLessonRow struct {
	store.PracticeLesson
	RunTask string `json:"run_task"`
}

func (b *Brain) PracticeLessonRows(includeRetired bool) ([]PracticeLessonRow, error) {
	lessons, err := b.S.PracticeLessons(includeRetired)
	if err != nil {
		return nil, err
	}
	tasks := map[int64]string{}
	rows := make([]PracticeLessonRow, 0, len(lessons))
	for _, l := range lessons {
		task, ok := tasks[l.RunID]
		if !ok {
			if run, found := b.S.GetPracticeRun(l.RunID); found {
				task = firstLine(run.Task)
			}
			tasks[l.RunID] = task
		}
		rows = append(rows, PracticeLessonRow{PracticeLesson: l, RunTask: task})
	}
	return rows, nil
}

func firstLine(s string) string {
	line, _, _ := strings.Cut(strings.TrimSpace(s), "\n")
	return strings.TrimSpace(line)
}
