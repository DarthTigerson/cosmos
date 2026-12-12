package store

import (
	"database/sql"
	"path/filepath"
	"testing"
	"time"

	_ "modernc.org/sqlite"
)

func TestPracticeTablesAreAddedToAnOlderDatabase(t *testing.T) {
	path := filepath.Join(t.TempDir(), "cosmos.db")
	// A database from before practice existed: only the first tables.
	old, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := old.Exec(`CREATE TABLE kv(key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO kv VALUES('state','awake')`); err != nil {
		t.Fatal(err)
	}
	old.Close()

	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if s.Get("state") != "awake" {
		t.Error("what was there before is gone")
	}
	run, err := s.AddPracticeRun(PracticeRun{Source: "task", Repo: "/r", Task: "t", Status: "running", Phase: "setup", CreatedAt: time.Now()})
	if err != nil || run.ID == 0 {
		t.Fatalf("add run: %v", err)
	}
	s.Close()

	// Opening again changes nothing and loses nothing.
	s, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if got, ok := s.GetPracticeRun(run.ID); !ok || got.Task != "t" || got.Drift == nil || got.Steps == nil {
		t.Errorf("run = %+v, %v", got, ok)
	}
}

func TestPracticeRoundTrip(t *testing.T) {
	s, _ := Open(":memory:")
	defer s.Close()
	run, _ := s.AddPracticeRun(PracticeRun{Source: "replay", Repo: "/r", RealCommit: "abc", Task: "t", Status: "running", Phase: "setup", CreatedAt: time.Now()})
	code := 3
	run.Steps = []PracticeStep{{Phase: "implement", N: 1, Tool: "exec", Exit: &code, Decision: -1}}
	run.Drift = []PracticeDrift{{Decision: 1, What: "w", Why: "y"}}
	run.SilentDrift = []string{"a.go"}
	run.Replay = &PracticeReplay{HerFiles: []string{"a.go"}, Precision: 0.5}
	run.Status = "done"
	if err := s.SavePracticeRun(run); err != nil {
		t.Fatal(err)
	}
	got, _ := s.GetPracticeRun(run.ID)
	if got.Status != "done" || *got.Steps[0].Exit != 3 || got.Drift[0].What != "w" || got.SilentDrift[0] != "a.go" || got.Replay.Precision != 0.5 {
		t.Errorf("got %+v", got)
	}
	list, _ := s.PracticeRuns(10)
	if len(list) != 1 || list[0].Task != "t" {
		t.Errorf("list = %+v", list)
	}

	s.SavePracticeDecision(PracticeDecision{RunID: run.ID, Index: 0, Decision: "d", Alternatives: []string{"x"}, Check: "go test", HerPredicted: "right", UserGrade: "wrong", ReviewedAt: time.Now()})
	s.SavePracticeDecision(PracticeDecision{RunID: run.ID, Index: 1, Decision: "e"})
	ds, _ := s.PracticeDecisions(run.ID)
	if len(ds) != 2 || ds[0].Alternatives[0] != "x" || ds[1].Alternatives == nil {
		t.Errorf("decisions = %+v", ds)
	}
	if rev, _ := s.ReviewedPracticeDecisions(); len(rev) != 1 || rev[0].Index != 0 {
		t.Errorf("reviewed = %+v", rev)
	}

	l, _ := s.AddPracticeLesson(PracticeLesson{RunID: run.ID, Repo: "/r", Text: "t", Source: "user", CreatedAt: time.Now()})
	s.UsePracticeLessons([]int64{l.ID, l.ID})
	if all, _ := s.PracticeLessons(false); len(all) != 1 || all[0].UsedCount != 2 {
		t.Errorf("lessons = %+v", all)
	}
	if err := s.RetirePracticeLesson(l.ID, true); err != nil {
		t.Fatal(err)
	}
	if all, _ := s.PracticeLessons(false); len(all) != 0 {
		t.Error("a retired lesson is listed")
	}
	if s.RetirePracticeLesson(999, true) == nil {
		t.Error("retiring a lesson that is not there said nothing")
	}
}
