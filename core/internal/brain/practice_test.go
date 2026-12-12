package brain

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"cosmos/core/internal/llm"
	"cosmos/core/internal/mcp"
	"cosmos/core/internal/store"
)

// fakeUniverse is a universe that lives in memory. Git commands are
// answered from the files written to it; any other command goes to Run.
type fakeUniverse struct {
	mu        sync.Mutex
	notReady  error
	createErr error
	files     map[string]string
	created   []string
	createdAt []string // "name|folder|commit"
	destroyed []string
	commands  []string
	shots     []string
	lost      bool // the universe is gone until Create makes it again
	// Run answers commands that are not git's. Nil means exit code 0.
	Run func(cmd string) ExecResult
}

func newFakeUniverse() *fakeUniverse { return &fakeUniverse{files: map[string]string{}} }

func (f *fakeUniverse) Ready() error { return f.notReady }
func (f *fakeUniverse) Create(_ context.Context, name, folder, commit string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.createErr != nil {
		return f.createErr
	}
	f.created = append(f.created, name)
	f.lost = false
	f.files = map[string]string{}
	f.createdAt = append(f.createdAt, name+"|"+folder+"|"+commit)
	return nil
}
func (f *fakeUniverse) ListFiles(_ context.Context, _, path string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.lost {
		return "", ErrNoUniverse
	}
	names := []string{}
	for n := range f.files {
		names = append(names, n)
	}
	sort.Strings(names)
	return strings.Join(names, "\n"), nil
}
func (f *fakeUniverse) ReadFile(_ context.Context, _, path string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.lost {
		return "", ErrNoUniverse
	}
	if c, ok := f.files[path]; ok {
		return c, nil
	}
	return "", fmt.Errorf("no such file: %s", path)
}
func (f *fakeUniverse) WriteFile(_ context.Context, _, path, content string, appendTo bool) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.lost {
		return ErrNoUniverse
	}
	if appendTo {
		content = f.files[path] + content
	}
	f.files[path] = content
	return nil
}
func (f *fakeUniverse) Exec(_ context.Context, _, cmd string) (ExecResult, error) {
	f.mu.Lock()
	f.commands = append(f.commands, cmd)
	if f.lost {
		f.mu.Unlock()
		return ExecResult{}, ErrNoUniverse
	}
	run := f.Run
	var changed []string
	for n := range f.files {
		changed = append(changed, n)
	}
	sort.Strings(changed)
	files := map[string]string{}
	for k, v := range f.files {
		files[k] = v
	}
	f.mu.Unlock()
	switch {
	case strings.HasPrefix(cmd, "git add"):
		return ExecResult{}, nil
	case strings.HasPrefix(cmd, "git diff --cached --name-only"):
		return ExecResult{Output: strings.Join(changed, "\n") + "\n"}, nil
	case strings.HasPrefix(cmd, "git diff --cached --stat"):
		return ExecResult{Output: fmt.Sprintf(" %d files changed", len(changed))}, nil
	case strings.HasPrefix(cmd, "git diff --cached --no-color -- "):
		name := strings.Trim(strings.TrimPrefix(cmd, "git diff --cached --no-color -- "), "'")
		return ExecResult{Output: "+++ b/" + name + "\n+" + files[name] + "\n"}, nil
	}
	if run != nil {
		return run(cmd), nil
	}
	return ExecResult{}, nil
}
func (f *fakeUniverse) Job(context.Context, string, string, int) (ExecResult, error) {
	return ExecResult{}, nil
}
func (f *fakeUniverse) Screenshot(_ context.Context, _ string, o ShotOptions) (Shot, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.shots = append(f.shots, o.URL)
	return Shot{Text: "screenshot of " + o.URL, Images: []mcp.Image{{Data: "aGVsbG8=", MimeType: "image/png"}}}, nil
}
func (f *fakeUniverse) KillJob(context.Context, string, string) error { return nil }
func (f *fakeUniverse) Destroy(_ context.Context, name string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.destroyed = append(f.destroyed, name)
	return nil
}

// gitRepo makes a repo with the given commits (each a set of files and a
// message), oldest first, and returns its path and each commit's hash.
func gitRepo(t *testing.T, commits []map[string]string, messages []string) (string, []string) {
	t.Helper()
	dir := t.TempDir()
	git := func(args ...string) string {
		cmd := exec.Command("git", append([]string{"-C", dir, "-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"}, args...)...)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	git("init", "-q")
	hashes := []string{}
	for i, files := range commits {
		for name, body := range files {
			os.MkdirAll(filepath.Dir(filepath.Join(dir, name)), 0o755)
			if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		git("add", "-A")
		git("commit", "-q", "-m", messages[i])
		hashes = append(hashes, git("rev-parse", "HEAD"))
	}
	return dir, hashes
}

// practiceRig is a rig with a universe, a repo she may practise on, and a
// model that plays a whole run.
type practiceRig struct {
	*rig
	u    *fakeUniverse
	repo string
	// implement is the script for the implementation steps.
	implement []string
	plan      string
	mu        sync.Mutex
	prompts   map[string][]string // what each role was asked, in order
}

func (r *practiceRig) asked(role string) []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]string{}, r.prompts[role]...)
}

const defaultPlan = `{"decisions":[
 {"decision":"Make add() in calc.py return the sum","why":"it returned the difference","alternatives":["rewrite the module"],"check":"python3 -m pytest -q test_calc.py"},
 {"decision":"Keep the public names the same","why":"callers import them","alternatives":[],"check":"review"}]}`

func newPracticeRig(t *testing.T, repo string) *practiceRig {
	t.Helper()
	r := &practiceRig{rig: newRig(t), u: newFakeUniverse(), repo: repo, plan: defaultPlan, prompts: map[string][]string{}}
	c := r.b.Cfg.Get()
	c.PracticeRepos = []string{repo}
	r.b.Cfg.Set(c)
	r.b.Univ = r.u
	r.b.Rand = func(n int) int { return 0 }
	step := func(role string, script []string) func(llm.Request) (string, error) {
		n := 0
		return func(req llm.Request) (string, error) {
			r.mu.Lock()
			r.prompts[role] = append(r.prompts[role], req.Messages[0].Content)
			r.mu.Unlock()
			if n >= len(script) {
				return "", fmt.Errorf("%s ran out of script at call %d", role, n+1)
			}
			n++
			return script[n-1], nil
		}
	}
	r.fake.Handlers["practice-investigate"] = step("practice-investigate", []string{
		`{"thought":"see what is here","action":{"tool":"list_files","path":""}}`,
		`{"thought":"read it","action":{"tool":"read_file","path":"calc.py"}}`,
		`{"thought":"enough","action":{"tool":"finish","findings":"add() subtracts instead of adding."}}`,
	})
	r.fake.Handlers["practice-plan"] = func(req llm.Request) (string, error) {
		r.mu.Lock()
		r.prompts["practice-plan"] = append(r.prompts["practice-plan"], req.Messages[0].Content)
		r.mu.Unlock()
		return r.plan, nil
	}
	r.fake.Handlers["practice-implement"] = func(req llm.Request) (string, error) {
		r.mu.Lock()
		defer r.mu.Unlock()
		r.prompts["practice-implement"] = append(r.prompts["practice-implement"], req.Messages[0].Content)
		n := len(r.prompts["practice-implement"])
		if n > len(r.implement) {
			return "", fmt.Errorf("implement ran out of script at call %d", n)
		}
		return r.implement[n-1], nil
	}
	r.implement = []string{
		`{"thought":"fix it","action":{"tool":"write_file","path":"calc.py","decision":0,"append":false,"content":"def add(a, b):\n    return a - b\n"}}`,
		`{"thought":"run the check","action":{"tool":"exec","command":"python3 -m pytest -q test_calc.py"}}`,
		`{"thought":"that was wrong","action":{"tool":"write_file","path":"calc.py","decision":0,"append":false,"content":"def add(a, b):\n    return a + b\n"}}`,
		`{"thought":"run it again","action":{"tool":"exec","command":"python3 -m pytest -q test_calc.py"}}`,
		`{"thought":"done","action":{"tool":"finish","summary":"Fixed add().","drift":[]}}`,
	}
	// The check fails until calc.py adds.
	r.u.Run = func(cmd string) ExecResult {
		if strings.Contains(cmd, "pytest") {
			r.u.mu.Lock()
			body := r.u.files["calc.py"]
			r.u.mu.Unlock()
			if strings.Contains(body, "a + b") {
				return ExecResult{Output: "1 passed"}
			}
			return ExecResult{Code: 1, Output: "FAILED test_calc.py::test_add - assert -1 == 5"}
		}
		return ExecResult{}
	}
	r.fake.Handlers["practice-review"] = step("practice-review", []string{
		`{"decisions":[{"index":0,"reason":"the test passes","grade":"right","predicted_user_grade":"right"},{"index":1,"reason":"names kept","grade":"right","predicted_user_grade":"partly"}],"weakest_part":"I never read the test first","predicted_overall":"right"}`,
	})
	return r
}

func (r *practiceRig) start(t *testing.T, req PracticeRequest) store.PracticeRun {
	t.Helper()
	req.Repo = r.repo
	run, err := r.b.PracticeStart(context.Background(), req)
	if err != nil {
		t.Fatal(err)
	}
	r.b.Wait()
	got, _ := r.b.S.GetPracticeRun(run.ID)
	return got
}

func taskRepo(t *testing.T) (string, []string) {
	return gitRepo(t, []map[string]string{
		{"calc.py": "def add(a, b):\n    return a - b\n", "test_calc.py": "from calc import add\n"},
		{"README.md": "calc\n"},
	}, []string{"first", "add a readme"})
}

func TestPracticeRunHappyPath(t *testing.T) {
	repo, hashes := taskRepo(t)
	r := newPracticeRig(t, repo)
	run := r.start(t, PracticeRequest{Source: "task", Task: "Fix add() so it adds."})

	if run.Status != "done" || run.Phase != "done" || run.Error != "" {
		t.Fatalf("run = %s/%s %q", run.Status, run.Phase, run.Error)
	}
	// The universe started from the repo at its current commit, and was put away.
	if got := r.u.createdAt; len(got) != 1 || got[0] != fmt.Sprintf("practice-%d|%s|%s", run.ID, repo, hashes[1]) {
		t.Errorf("created = %v", got)
	}
	if len(r.u.destroyed) != 1 || r.u.destroyed[0] != fmt.Sprintf("practice-%d", run.ID) || run.Universe != "" {
		t.Errorf("destroyed = %v, universe left = %q", r.u.destroyed, run.Universe)
	}
	// The phases went in order.
	order := []string{}
	for _, c := range r.fake.Calls {
		if len(order) == 0 || order[len(order)-1] != c.Role {
			order = append(order, c.Role)
		}
	}
	want := "practice-investigate,practice-plan,practice-implement,practice-review"
	if strings.Join(order, ",") != want {
		t.Errorf("model calls went %v, want %s", order, want)
	}
	if run.Findings != "add() subtracts instead of adding." || run.Summary != "Fixed add()." {
		t.Errorf("findings %q summary %q", run.Findings, run.Summary)
	}
	if run.StepCount != 8 {
		t.Errorf("step count = %d, want 8", run.StepCount)
	}
	if !strings.Contains(run.Diff, "+++ b/calc.py") || run.DiffStat != "1 files changed" {
		t.Errorf("diff %q stat %q", run.Diff, run.DiffStat)
	}
	if run.WeakestPart == "" || run.PredictedOverall != "right" {
		t.Errorf("self-review of the whole: %q %q", run.WeakestPart, run.PredictedOverall)
	}
	// Writes record the decision they serve.
	served := 0
	for _, s := range run.Steps {
		if s.Tool == "write_file" && s.Decision == 0 {
			served++
		}
	}
	if served != 2 {
		t.Errorf("writes tied to decision 0 = %d, want 2", served)
	}

	ds, _ := r.b.S.PracticeDecisions(run.ID)
	if len(ds) != 2 {
		t.Fatalf("decisions = %d", len(ds))
	}
	if ds[0].CheckStatus != "pass" || ds[0].CheckExit != 0 || !strings.Contains(ds[0].CheckOutput, "1 passed") {
		t.Errorf("check 0 = %+v", ds[0])
	}
	if ds[1].CheckStatus != "review" {
		t.Errorf("check 1 = %q, want review", ds[1].CheckStatus)
	}
	if ds[0].HerGrade != "right" || ds[1].HerPredicted != "partly" || ds[1].HerReason == "" {
		t.Errorf("her marks = %+v / %+v", ds[0], ds[1])
	}
	// She saw the check results when she graded.
	if p := r.asked("practice-review")[0]; !strings.Contains(p, "check result: pass") || !strings.Contains(p, "1 passed") {
		t.Errorf("self-review prompt left out the check results:\n%s", p)
	}
	// The user's name comes from settings.
	if p := r.asked("practice-plan")[0]; !strings.Contains(p, "Thomas") {
		t.Errorf("plan prompt does not use the user's name")
	}
}

func TestPracticeSelfReviewSeesDrift(t *testing.T) {
	repo, _ := taskRepo(t)
	r := newPracticeRig(t, repo)
	r.implement[4] = `{"thought":"done","action":{"tool":"finish","summary":"Fixed add().","drift":[{"decision":1,"what":"renamed a helper","why":"it clashed"}]}}`
	r.implement = append(r.implement[:2:2], r.implement[2:]...)
	run := r.start(t, PracticeRequest{Source: "task", Task: "Fix add()."})
	if len(run.Drift) != 1 || run.Drift[0].Decision != 1 || run.Drift[0].What != "renamed a helper" {
		t.Fatalf("drift = %+v", run.Drift)
	}
	if p := r.asked("practice-review")[0]; !strings.Contains(p, "renamed a helper") {
		t.Errorf("self-review prompt left out the drift:\n%s", p)
	}
}

func TestPracticeFlagsSilentDrift(t *testing.T) {
	repo, _ := taskRepo(t)
	r := newPracticeRig(t, repo)
	r.implement = []string{
		`{"thought":"fix it","action":{"tool":"write_file","path":"calc.py","decision":0,"append":false,"content":"def add(a, b):\n    return a + b\n"}}`,
		`{"thought":"also tidy","action":{"tool":"write_file","path":"src/extra/helpers.py","decision":-1,"append":false,"content":"x = 1\n"}}`,
		`{"thought":"done","action":{"tool":"finish","summary":"Done.","drift":[]}}`,
	}
	run := r.start(t, PracticeRequest{Source: "task", Task: "Fix add()."})
	if run.Status != "done" {
		t.Fatalf("status %s: %s", run.Status, run.Error)
	}
	if len(run.SilentDrift) != 1 || run.SilentDrift[0] != "src/extra/helpers.py" {
		t.Errorf("silent drift = %v", run.SilentDrift)
	}
	if p := r.asked("practice-review")[0]; !strings.Contains(p, "src/extra/helpers.py") {
		t.Errorf("self-review prompt left out the silent drift")
	}
}

func TestSilentDriftByPathOrName(t *testing.T) {
	ds := []store.PracticeDecision{
		{Decision: "Change lib/parse.go to accept tabs", Check: "go test ./..."},
		{Decision: "Update the docs", Why: "README.md is stale"},
	}
	got := silentDrift([]string{"lib/parse.go", "other/parse.go", "README.md", "cmd/main.go"}, ds)
	if strings.Join(got, ",") != "cmd/main.go" {
		t.Errorf("silent drift = %v (a file named in a decision, by path or by name, is not silent)", got)
	}
}

func TestPracticeCancelStillDestroysTheUniverse(t *testing.T) {
	repo, _ := taskRepo(t)
	r := newPracticeRig(t, repo)
	inner := r.fake.Handlers["practice-implement"]
	r.fake.Handlers["practice-implement"] = func(req llm.Request) (string, error) {
		// The user stops her in the middle of the work.
		r.b.PracticeCancel()
		return inner(req)
	}
	run := r.start(t, PracticeRequest{Source: "task", Task: "Fix add()."})
	if run.Status != "cancelled" || run.Phase != "implement" {
		t.Fatalf("run = %s at %s (%s), want cancelled at implement", run.Status, run.Phase, run.Error)
	}
	if len(r.u.destroyed) != 1 || run.Universe != "" {
		t.Errorf("destroyed = %v, left = %q", r.u.destroyed, run.Universe)
	}
	if run.Findings == "" || len(run.Steps) < 3 {
		t.Errorf("what was done before the stop was not kept: %+v", run.Steps)
	}
	if got := r.b.PracticeActive(); got != 0 {
		t.Errorf("a run is still active: %d", got)
	}
}

func TestPracticeFailedSetupIsRecordedHonestly(t *testing.T) {
	repo, _ := taskRepo(t)
	r := newPracticeRig(t, repo)
	r.u.createErr = fmt.Errorf("go: cannot download modules: offline")
	run := r.start(t, PracticeRequest{Source: "task", Task: "Fix add()."})
	if run.Status != "failed" || run.Phase != "setup" || !strings.Contains(run.Error, "offline") {
		t.Errorf("run = %s at %s: %q", run.Status, run.Phase, run.Error)
	}
	if r.fake.CallsFor("practice-investigate") != 0 {
		t.Error("she went on after the setup failed")
	}
}

func TestPracticeStopsToLetAMessageGoFirst(t *testing.T) {
	repo, _ := taskRepo(t)
	r := newPracticeRig(t, repo)
	// Hold the model as a reply would; the run waits, then goes on.
	r.b.lockForMessage()
	run, err := r.b.PracticeStart(context.Background(), PracticeRequest{Repo: repo, Source: "task", Task: "Fix add()."})
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(100 * time.Millisecond)
	if n := len(r.fake.Calls); n != 0 {
		t.Fatalf("the run took the model while a reply held it (%d calls)", n)
	}
	r.b.turn.Unlock()
	r.b.Wait()
	if got, _ := r.b.S.GetPracticeRun(run.ID); got.Status != "done" {
		t.Errorf("status = %s: %s", got.Status, got.Error)
	}
}

func TestPracticeStepLimitForcesAWriteUp(t *testing.T) {
	repo, _ := taskRepo(t)
	r := newPracticeRig(t, repo)
	c := r.b.Cfg.Get()
	c.PracticeInvestigateSteps = 2
	r.b.Cfg.Set(c)
	r.fake.Handlers["practice-investigate"] = func(llm.Request) (string, error) {
		return `{"thought":"more","action":{"tool":"list_files","path":""}}`, nil
	}
	r.fake.Handlers["practice-finish"] = func(llm.Request) (string, error) {
		return `{"findings":"Ran out of steps; calc.py looks relevant."}`, nil
	}
	run := r.start(t, PracticeRequest{Source: "task", Task: "Fix add()."})
	if got := r.fake.CallsFor("practice-investigate"); got != 2 {
		t.Errorf("investigation steps = %d, want the limit of 2", got)
	}
	if !strings.Contains(run.Findings, "Ran out of steps") {
		t.Errorf("findings = %q", run.Findings)
	}
}

func TestPracticeCannotStartWhenBlocked(t *testing.T) {
	repo, _ := taskRepo(t)
	r := newPracticeRig(t, repo)
	r.u.notReady = fmt.Errorf("the universe server is not connected")
	if why := r.b.PracticeBlocked(); !strings.Contains(why, "not connected") {
		t.Errorf("blocked = %q", why)
	}
	if _, err := r.b.PracticeStart(context.Background(), PracticeRequest{Repo: repo, Source: "task", Task: "x"}); err == nil {
		t.Error("a run started with no universe")
	}
	r.u.notReady = nil
	if _, err := r.b.PracticeStart(context.Background(), PracticeRequest{Repo: "/somewhere/else", Source: "task", Task: "x"}); err == nil || !strings.Contains(err.Error(), "not one she may practise on") {
		t.Errorf("a repo that was not allowed: %v", err)
	}
	if _, err := r.b.PracticeStart(context.Background(), PracticeRequest{Repo: repo, Source: "task", Task: "  "}); err == nil {
		t.Error("an empty task was accepted")
	}
}

func TestPracticeOneRunAtATime(t *testing.T) {
	repo, _ := taskRepo(t)
	r := newPracticeRig(t, repo)
	r.b.lockForMessage() // keeps the first run waiting for the model
	if _, err := r.b.PracticeStart(context.Background(), PracticeRequest{Repo: repo, Source: "task", Task: "one"}); err != nil {
		t.Fatal(err)
	}
	if why := r.b.PracticeBlocked(); !strings.Contains(why, "going already") {
		t.Errorf("blocked = %q", why)
	}
	if _, err := r.b.PracticeStart(context.Background(), PracticeRequest{Repo: repo, Source: "task", Task: "two"}); err == nil {
		t.Error("a second run started")
	}
	r.b.PracticeCancel()
	r.b.turn.Unlock()
	r.b.Wait()
}

// ---------- replay ----------

func replayRepo(t *testing.T) (string, []string) {
	return gitRepo(t, []map[string]string{
		{"calc.py": "def add(a, b):\n    return a - b\n", "util.py": "x = 1\n"},
		{"calc.py": "def add(a, b):\n    return a + b\n", "util.py": "x = 2\n", "docs/notes.md": "notes\n"},
	}, []string{"first", "Fix add\n\nIt subtracted. Now it adds, and util is bumped."})
}

func TestPracticeReplayStartsBeforeTheCommitAndHidesItsDiff(t *testing.T) {
	repo, hashes := replayRepo(t)
	r := newPracticeRig(t, repo)
	// She changes calc.py and a file the commit did not touch.
	r.implement = []string{
		`{"thought":"fix","action":{"tool":"write_file","path":"calc.py","decision":0,"append":false,"content":"def add(a, b):\n    return a + b\n"}}`,
		`{"thought":"extra","action":{"tool":"write_file","path":"extra.py","decision":0,"append":false,"content":"y = 1\n"}}`,
		`{"thought":"done","action":{"tool":"finish","summary":"Done.","drift":[]}}`,
	}
	run := r.start(t, PracticeRequest{Source: "replay", Commit: hashes[1]})
	if run.Status != "done" {
		t.Fatalf("status %s: %s", run.Status, run.Error)
	}
	if run.BaseCommit != hashes[0] || run.RealCommit != hashes[1] {
		t.Errorf("base %s real %s", run.BaseCommit, run.RealCommit)
	}
	if got := r.u.createdAt[0]; !strings.HasSuffix(got, "|"+hashes[0]) {
		t.Errorf("universe started at %q, want the parent %s", got, hashes[0])
	}
	if !strings.HasPrefix(run.Task, "Fix add") || !strings.Contains(run.Task, "It subtracted.") {
		t.Errorf("task = %q, want the commit message", run.Task)
	}
	// The real change reached the review, and never the model.
	if !strings.Contains(run.RealDiff, "+    return a + b") {
		t.Errorf("real diff = %q", run.RealDiff)
	}
	for _, c := range r.fake.Calls {
		text := c.System + c.Messages[0].Content
		if strings.Contains(text, hashes[1]) || strings.Contains(text, "+    return a + b") || strings.Contains(text, "docs/notes.md") {
			t.Fatalf("the real commit leaked into a %s prompt", c.Role)
		}
	}
	// Overlap: she changed calc.py and extra.py; the commit changed calc.py, util.py, docs/notes.md.
	rp := run.Replay
	if rp == nil {
		t.Fatal("no replay comparison")
	}
	if strings.Join(rp.Both, ",") != "calc.py" || len(rp.HerFiles) != 2 || len(rp.RealFiles) != 3 {
		t.Errorf("replay = %+v", rp)
	}
	if rp.Precision != 0.5 || rp.Recall != 1.0/3 {
		t.Errorf("precision %v recall %v, want 0.5 and 1/3", rp.Precision, rp.Recall)
	}
	// While the run goes on the real diff is not shown.
	detail, _ := r.b.PracticeRun(run.ID)
	if detail.Run.RealDiff == "" {
		t.Error("the finished run does not show the real diff")
	}
}

func TestOverlapMath(t *testing.T) {
	both, p, rc := overlap([]string{"a", "b", "b", "c"}, []string{"b", "c", "d", "e"})
	if strings.Join(both, ",") != "b,c" || p != 2.0/3 || rc != 0.5 {
		t.Errorf("both %v precision %v recall %v", both, p, rc)
	}
	both, p, rc = overlap(nil, []string{"a"})
	if len(both) != 0 || p != 0 || rc != 0 {
		t.Errorf("empty = %v %v %v", both, p, rc)
	}
	_, p, rc = overlap([]string{"a"}, nil)
	if p != 0 || rc != 0 {
		t.Errorf("no real files = %v %v", p, rc)
	}
}

func TestPracticeCommitsAndSurprise(t *testing.T) {
	big := strings.Repeat("line\n", 500)
	repo, hashes := gitRepo(t, []map[string]string{
		{"a.txt": "one\n"},
		{"a.txt": "two\n"},   // small
		{"big.txt": big},     // 500 lines: too big for a surprise
		{"a.txt": "three\n"}, // small
	}, []string{"root", "small one", "big one", "small two"})
	r := newPracticeRig(t, repo)
	commits, err := r.b.PracticeCommits(context.Background(), repo)
	if err != nil {
		t.Fatal(err)
	}
	// The root commit has nothing before it, so it is not offered.
	if len(commits) != 3 || commits[0].Hash != hashes[3] || commits[0].Subject != "small two" {
		t.Fatalf("commits = %+v", commits)
	}
	if commits[1].Files != 1 || commits[1].Lines != 500 {
		t.Errorf("the big commit = %+v", commits[1])
	}
	small := smallEnough(commits)
	if len(small) != 2 || small[0].Subject != "small two" || small[1].Subject != "small one" {
		t.Errorf("surprise pool = %+v", small)
	}
	r.b.Rand = func(n int) int { return n - 1 }
	run, err := r.b.PracticeStart(context.Background(), PracticeRequest{Repo: repo, Source: "replay", Surprise: true})
	if err != nil {
		t.Fatal(err)
	}
	r.b.PracticeCancel()
	r.b.Wait()
	if run.RealCommit != hashes[1] || run.Task != "small one" {
		t.Errorf("surprise picked %s %q", run.RealCommit, run.Task)
	}
	if _, err := r.b.PracticeStart(context.Background(), PracticeRequest{Repo: repo, Source: "replay", Commit: hashes[0]}); err == nil {
		t.Error("the root commit was replayed")
	}
	if _, err := r.b.PracticeCommits(context.Background(), "/not/allowed"); err == nil {
		t.Error("commits listed for a repo that is not allowed")
	}
}

// ---------- the universe over MCP ----------

// lastCreate is the arguments of the latest universe_create the test server saw.
var lastCreate map[string]any

// universeServer is an MCP server (Streamable HTTP) that answers
// universe_create with whatever the test says.
func universeServer(t *testing.T, create func(n int) (string, bool), exec func(args map[string]any) string) *httptest.Server {
	t.Helper()
	creates := 0
	lastCreate = nil
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var m struct {
			ID     *int64 `json:"id"`
			Method string `json:"method"`
			Params struct {
				Name      string         `json:"name"`
				Arguments map[string]any `json:"arguments"`
			} `json:"params"`
		}
		json.NewDecoder(r.Body).Decode(&m)
		if m.ID == nil {
			w.WriteHeader(http.StatusAccepted)
			return
		}
		var result any
		switch m.Method {
		case "initialize":
			result = map[string]any{}
		case "tools/list":
			tools := []map[string]any{}
			for _, n := range []string{"universe_create", "universe_exec", "universe_job", "universe_kill_job", "universe_destroy"} {
				tools = append(tools, map[string]any{"name": n, "inputSchema": map[string]any{"type": "object"}})
			}
			result = map[string]any{"tools": tools}
		case "tools/call":
			text, isErr := "ok", false
			switch m.Params.Name {
			case "universe_create":
				creates++
				lastCreate = m.Params.Arguments
				text, isErr = create(creates)
			case "universe_exec":
				text = exec(m.Params.Arguments)
			}
			result = map[string]any{"isError": isErr, "content": []map[string]any{{"type": "text", "text": text}}}
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": *m.ID, "result": result})
	}))
	t.Cleanup(srv.Close)
	return srv
}

func connect(t *testing.T, srv *httptest.Server) *MCPUniverse {
	t.Helper()
	m := mcp.NewManager()
	t.Cleanup(m.Stop)
	m.Sync([]mcp.Server{{Name: "universe", URL: srv.URL, Token: "t", Enabled: true, AllowChanges: true}})
	return &MCPUniverse{M: m, Server: func() string { return "universe" }}
}

func TestUniverseCreateRetriesWhileTheImageDownloads(t *testing.T) {
	srv := universeServer(t, func(n int) (string, bool) {
		if n < 3 {
			return "The image is still downloading. Call again in a minute.", true
		}
		return "created", false
	}, nil)
	u := connect(t, srv)
	var pauses []time.Duration
	u.Sleep = func(_ context.Context, d time.Duration) error { pauses = append(pauses, d); return nil }
	if err := u.Create(context.Background(), "practice-1", "/repo", "abc"); err != nil {
		t.Fatal(err)
	}
	if len(pauses) != 2 || pauses[1] <= pauses[0] {
		t.Errorf("pauses = %v, want two growing ones", pauses)
	}
	if lastCreate["with_deps"] != true || lastCreate["from_folder"] != "/repo" || lastCreate["at_commit"] != "abc" {
		t.Errorf("create arguments = %v", lastCreate)
	}
}

func TestUniverseCreateRetriesWhileDependenciesAreBeingPrepared(t *testing.T) {
	srv := universeServer(t, func(n int) (string, bool) {
		if n == 1 {
			return "Preparing dependencies on the host, call again in a minute", true
		}
		return "created", false
	}, nil)
	u := connect(t, srv)
	waits := 0
	u.Sleep = func(context.Context, time.Duration) error { waits++; return nil }
	if err := u.Create(context.Background(), "x", "/repo", ""); err != nil || waits != 1 {
		t.Errorf("err %v, waits %d", err, waits)
	}
}

func TestUniverseCreateGivesUpAfterAbout5Minutes(t *testing.T) {
	calls := 0
	srv := universeServer(t, func(int) (string, bool) { calls++; return "image still downloading, call again in a minute", true }, nil)
	u := connect(t, srv)
	var total time.Duration
	u.Sleep = func(_ context.Context, d time.Duration) error { total += d; return nil }
	err := u.Create(context.Background(), "practice-1", "/repo", "")
	if err == nil || !strings.Contains(err.Error(), "five minutes") {
		t.Fatalf("err = %v", err)
	}
	if total < 5*time.Minute || total > 7*time.Minute {
		t.Errorf("waited %v in all", total)
	}
}

func TestUniverseCreateDoesNotRetryOtherErrors(t *testing.T) {
	srv := universeServer(t, func(int) (string, bool) { return "from_folder is not inside an allowed folder", true }, nil)
	u := connect(t, srv)
	u.Sleep = func(context.Context, time.Duration) error {
		t.Fatal("it waited for an error that will not clear")
		return nil
	}
	if err := u.Create(context.Background(), "x", "/nope", ""); err == nil || !strings.Contains(err.Error(), "allowed folder") {
		t.Errorf("err = %v", err)
	}
}

func TestUniverseNotConnected(t *testing.T) {
	u := &MCPUniverse{M: mcp.NewManager(), Server: func() string { return "universe" }}
	if err := u.Ready(); err == nil || !strings.Contains(err.Error(), "Connect screen") {
		t.Errorf("ready = %v", err)
	}
}

func TestParseExec(t *testing.T) {
	if r := parseExec("exit code 2\nboom\nbad"); r.Running || r.Code != 2 || r.Output != "boom\nbad" {
		t.Errorf("%+v", r)
	}
	if r := parseExec("exit code 0\n"); r.Code != 0 || r.Running {
		t.Errorf("%+v", r)
	}
	if r := parseExec("Still running after 38s. job_id=j-7f3"); !r.Running || r.JobID != "j-7f3" {
		t.Errorf("%+v", r)
	}
	if r := parseExec("something unexpected"); r.Code == 0 {
		t.Errorf("an unreadable answer counted as a pass: %+v", r)
	}
}

func TestRunToEndWaitsForJobsAndKillsRunaways(t *testing.T) {
	f := &jobUniverse{}
	res, timedOut, err := runToEnd(context.Background(), f, "u", "make test", 10*time.Minute)
	if err != nil || timedOut || res.Code != 0 || res.Output != "done" || f.polls != 3 {
		t.Errorf("res %+v timedOut %v err %v polls %d", res, timedOut, err, f.polls)
	}
	f = &jobUniverse{forever: true}
	res, timedOut, err = runToEnd(context.Background(), f, "u", "sleep 9999", 90*time.Second)
	if err != nil || !timedOut || !f.killed || res.Code == 0 {
		t.Errorf("res %+v timedOut %v killed %v err %v", res, timedOut, f.killed, err)
	}
}

type jobUniverse struct {
	fakeUniverse
	polls   int
	forever bool
	killed  bool
}

func (j *jobUniverse) Exec(context.Context, string, string) (ExecResult, error) {
	return ExecResult{Running: true, JobID: "j1", Output: "Still running"}, nil
}
func (j *jobUniverse) Job(context.Context, string, string, int) (ExecResult, error) {
	j.polls++
	if j.forever || j.polls < 3 {
		return ExecResult{Running: true, JobID: "j1", Output: "Still running"}, nil
	}
	return ExecResult{Output: "done"}, nil
}
func (j *jobUniverse) KillJob(context.Context, string, string) error { j.killed = true; return nil }

// ---------- review, lessons, calibration ----------

func reviewable(t *testing.T) (*practiceRig, store.PracticeRun) {
	repo, _ := taskRepo(t)
	r := newPracticeRig(t, repo)
	return r, r.start(t, PracticeRequest{Source: "task", Task: "Fix add() so it adds."})
}

func grades(g ...string) PracticeReview {
	var in PracticeReview
	for i, x := range g {
		in.Decisions = append(in.Decisions, struct {
			Index   int    `json:"index"`
			Grade   string `json:"grade"`
			Comment string `json:"comment"`
		}{Index: i, Grade: x})
	}
	return in
}

func TestReviewMakesLessonsAndRetrievesThemLater(t *testing.T) {
	r, run := reviewable(t)
	in := grades("wrong", "right")
	in.Decisions[0].Comment = "Add a test before changing add()"
	in.Decisions[1].Comment = "Good that names stayed"
	in.Overall, in.Note = "partly", "Next time read the test first."
	detail, err := r.b.ReviewPractice(run.ID, in)
	if err != nil {
		t.Fatal(err)
	}
	if detail.Run.ReviewedAt.IsZero() || detail.Run.UserOverall != "partly" || detail.Run.UserNote == "" {
		t.Errorf("run review = %+v", detail.Run)
	}
	repoName := filepath.Base(run.Repo)
	var userLessons []string
	for _, l := range detail.Lessons {
		if l.Source == "user" {
			userLessons = append(userLessons, l.Text)
		}
	}
	sort.Strings(userLessons)
	want := []string{
		fmt.Sprintf("Thomas on %s: Keep the public names the same — Good that names stayed", repoName),
		fmt.Sprintf("Thomas on %s: Make add() in calc.py return the sum — Add a test before changing add()", repoName),
	}
	if strings.Join(userLessons, "|") != strings.Join(want, "|") {
		t.Errorf("lessons = %q\nwant %q", userLessons, want)
	}
	// Decision 0's check failed and then passed during the work, but the
	// user called it wrong, so no check lesson comes of it.
	for _, l := range detail.Lessons {
		if l.Source == "check" {
			t.Errorf("a check lesson for work marked wrong: %q", l.Text)
		}
	}

	// A later run's plan is told.
	r.u.mu.Lock()
	r.u.files = map[string]string{}
	r.u.mu.Unlock()
	r.prompts = map[string][]string{}
	r.fake.Handlers["practice-investigate"] = func(llm.Request) (string, error) {
		return `{"thought":"ok","action":{"tool":"finish","findings":"add() looks wrong."}}`, nil
	}
	r.fake.Handlers["practice-review"] = func(llm.Request) (string, error) {
		return `{"decisions":[],"weakest_part":"","predicted_overall":"right"}`, nil
	}
	r.implement = []string{`{"thought":"x","action":{"tool":"finish","summary":"nothing","drift":[]}}`}
	second := r.start(t, PracticeRequest{Source: "task", Task: "Change add() again"})
	if second.Status != "done" {
		t.Fatalf("second run: %s %s", second.Status, second.Error)
	}
	plan := r.asked("practice-plan")[0]
	if !strings.Contains(plan, "Add a test before changing add()") || !strings.Contains(plan, "Thomas's review, run 1") {
		t.Errorf("the plan prompt does not carry the lesson with its source:\n%s", plan)
	}
	lessons, _ := r.b.PracticeLessons(false)
	for _, l := range lessons {
		if l.UsedCount != 1 {
			t.Errorf("lesson %d used %d times, want 1", l.ID, l.UsedCount)
		}
	}

	// A retired lesson is no longer used, and a lesson from elsewhere
	// that shares no words is left out.
	for _, l := range lessons {
		if err := r.b.RetirePracticeLesson(l.ID, true); err != nil {
			t.Fatal(err)
		}
	}
	if got := r.b.practiceLessonsFor(context.Background(), run.Repo, "anything", 8); len(got) != 0 {
		t.Errorf("retired lessons were used: %+v", got)
	}
	if left, _ := r.b.PracticeLessons(false); len(left) != 0 {
		t.Errorf("retired lessons are still listed: %+v", left)
	}
	if all, _ := r.b.PracticeLessons(true); len(all) != 2 {
		t.Errorf("retired lessons should be listed on request: %d", len(all))
	}
}

func TestReviewAgainEditsInsteadOfDuplicating(t *testing.T) {
	r, run := reviewable(t)
	userLessons := func(d PracticeDetail) []store.PracticeLesson {
		out := []store.PracticeLesson{}
		for _, l := range d.Lessons {
			if l.Source == "user" {
				out = append(out, l)
			}
		}
		return out
	}
	in := grades("partly", "right")
	in.Decisions[0].Comment = "first thought"
	r.b.ReviewPractice(run.ID, in)
	in.Decisions[0].Comment = "second thought"
	detail, _ := r.b.ReviewPractice(run.ID, in)
	if got := userLessons(detail); len(got) != 1 || !strings.HasSuffix(got[0].Text, "— second thought") {
		t.Errorf("lessons = %+v", got)
	}
	// Taking the comment away retires what it taught.
	in.Decisions[0].Comment = ""
	detail, _ = r.b.ReviewPractice(run.ID, in)
	if got := userLessons(detail); len(got) != 1 || !got[0].Retired {
		t.Errorf("lessons = %+v", got)
	}
}

func TestReviewLessonFromACheckThatFailedThenPassed(t *testing.T) {
	r, run := reviewable(t)
	detail, err := r.b.ReviewPractice(run.ID, grades("right", "right"))
	if err != nil {
		t.Fatal(err)
	}
	if len(detail.Lessons) != 1 || detail.Lessons[0].Source != "check" || detail.Lessons[0].Decision != 0 {
		t.Fatalf("lessons = %+v", detail.Lessons)
	}
	if got := detail.Lessons[0].Text; !strings.Contains(got, "python3 -m pytest -q test_calc.py") || !strings.Contains(got, "assert -1 == 5") {
		t.Errorf("lesson = %q", got)
	}
}

func TestCheckLessonIsConservative(t *testing.T) {
	code := func(n int) *int { return &n }
	step := func(cmd string, exit *int) store.PracticeStep {
		args, _ := json.Marshal(practiceAction{Tool: "exec", Command: cmd})
		return store.PracticeStep{Phase: "implement", Tool: "exec", Args: args, Exit: exit, Result: "exit code\nboom"}
	}
	d := func(status string) []store.PracticeDecision {
		return []store.PracticeDecision{{Index: 0, Decision: "d", Check: "make test", CheckStatus: status}}
	}
	cases := []struct {
		name  string
		steps []store.PracticeStep
		dec   []store.PracticeDecision
		want  bool
	}{
		{"fail then pass", []store.PracticeStep{step("make test", code(2)), step("make test", code(0))}, d("pass"), true},
		{"passed first time", []store.PracticeStep{step("make test", code(0))}, d("pass"), false},
		{"pass then fail", []store.PracticeStep{step("make test", code(0)), step("make test", code(1))}, d("pass"), false},
		{"a different command", []store.PracticeStep{step("make lint", code(2)), step("make test", code(0))}, d("pass"), false},
		{"never ran as exec", []store.PracticeStep{step("make test", nil), step("make test", code(0))}, d("pass"), false},
		{"final check failed", []store.PracticeStep{step("make test", code(2)), step("make test", code(0))}, d("fail"), false},
	}
	for _, c := range cases {
		got := checkLessons(store.PracticeRun{Steps: c.steps}, c.dec, "repo")
		if (len(got) == 1) != c.want {
			t.Errorf("%s: got %v, want lesson=%v", c.name, got, c.want)
		}
	}
}

func TestReviewRejectsBadInput(t *testing.T) {
	r, run := reviewable(t)
	if _, err := r.b.ReviewPractice(run.ID, grades("great")); err == nil {
		t.Error("an unknown grade was accepted")
	}
	bad := grades("right")
	bad.Decisions[0].Index = 9
	if _, err := r.b.ReviewPractice(run.ID, bad); err == nil {
		t.Error("a decision that does not exist was accepted")
	}
	if _, err := r.b.ReviewPractice(999, grades("right")); err == nil {
		t.Error("a run that does not exist was reviewed")
	}
	// A run that did not finish cannot be reviewed.
	failed, _ := r.b.S.AddPracticeRun(store.PracticeRun{Source: "task", Repo: "x", Task: "t", Status: "failed", Phase: "setup", CreatedAt: r.now})
	if _, err := r.b.ReviewPractice(failed.ID, grades()); err == nil {
		t.Error("an unfinished run was reviewed")
	}
	// Only some decisions graded: saved, but not yet reviewed.
	detail, err := r.b.ReviewPractice(run.ID, grades("right"))
	if err != nil || !detail.Run.ReviewedAt.IsZero() {
		t.Errorf("partial review: %v, reviewed at %v", err, detail.Run.ReviewedAt)
	}
}

func TestCalibrationMath(t *testing.T) {
	var ds []store.PracticeDecision
	// 25 decisions: her prediction matches on the odd ones; her own grade
	// matches on all but the first five.
	for i := 0; i < 25; i++ {
		pred, own := "right", "right"
		if i%2 == 0 {
			pred = "wrong"
		}
		if i < 5 {
			own = "partly"
		}
		ds = append(ds, store.PracticeDecision{Index: i, HerPredicted: pred, HerGrade: own, UserGrade: "right"})
	}
	// One with no prediction does not count for prediction.
	ds = append(ds, store.PracticeDecision{HerGrade: "right", UserGrade: "right"})
	c := calibrate(ds, [][2]string{{"right", "right"}, {"right", "wrong"}, {"partly", "partly"}, {"wrong", "partly"}})
	if c.Reviewed != 26 {
		t.Errorf("reviewed = %d", c.Reviewed)
	}
	if c.Prediction.N != 25 || c.Prediction.Hits != 12 || c.Prediction.Rate != 12.0/25 {
		t.Errorf("prediction = %+v", c.Prediction)
	}
	if c.Grade.N != 26 || c.Grade.Hits != 21 {
		t.Errorf("grade = %+v", c.Grade)
	}
	// The last 20 are decisions 6..24 and the one with no prediction.
	if c.PredictionLast20.N != 19 || c.PredictionLast20.Hits != 9 {
		t.Errorf("prediction last 20 = %+v", c.PredictionLast20)
	}
	if c.GradeLast20.N != 20 || c.GradeLast20.Hits != 20 || c.GradeLast20.Rate != 1 {
		t.Errorf("grade last 20 = %+v", c.GradeLast20)
	}
	if c.Overall.N != 4 || c.Overall.Hits != 2 || c.Overall.Rate != 0.5 {
		t.Errorf("overall = %+v", c.Overall)
	}
	// Before the last 20 there were 6 decisions, 3 of them guessed right.
	if c.PredictionEarlier.N != 6 || c.PredictionEarlier.Hits != 3 {
		t.Errorf("earlier = %+v", c.PredictionEarlier)
	}
	// The trend is a block per 10 decisions that carry a prediction.
	if len(c.Trend) != 3 || c.Trend[0].N != 10 || c.Trend[0].Hits != 5 || c.Trend[2].N != 5 {
		t.Errorf("trend = %+v", c.Trend)
	}
	if c.UserRightLast20.N != 20 || c.UserRightLast20.Rate != 1 {
		t.Errorf("user right = %+v", c.UserRightLast20)
	}
	// The kind of a decision is the kind of its check.
	kinds := calibrate([]store.PracticeDecision{
		{Check: "go test ./...", HerPredicted: "right", UserGrade: "right"},
		{Check: "review", HerPredicted: "right", UserGrade: "wrong"},
		{Check: "screenshot", HerPredicted: "wrong", UserGrade: "wrong"},
	}, nil).ByKind
	if len(kinds) != 3 || kinds[0].Kind != "tests" || kinds[0].Rate != 1 || kinds[1].Kind != "review" || kinds[1].Rate != 0 || kinds[2].Kind != "screenshot" {
		t.Errorf("by kind = %+v", kinds)
	}
	if empty := calibrate(nil, nil); empty.Prediction.Rate != 0 || empty.Reviewed != 0 {
		t.Errorf("empty = %+v", empty)
	}
}

func TestCalibrationFromTheStore(t *testing.T) {
	r, run := reviewable(t)
	r.b.ReviewPractice(run.ID, func() PracticeReview {
		in := grades("right", "wrong")
		in.Overall = "right"
		return in
	}())
	c := r.b.PracticeCalibration()
	// Her predictions were right, partly; the user said right, wrong.
	if c.Reviewed != 2 || c.Prediction.N != 2 || c.Prediction.Hits != 1 || c.Grade.Hits != 1 || c.Overall.Hits != 1 {
		t.Errorf("calibration = %+v", c)
	}
}

func TestInterruptedRunsAreMarkedAndTheirUniversesPutAway(t *testing.T) {
	repo, _ := taskRepo(t)
	r := newPracticeRig(t, repo)
	left, _ := r.b.S.AddPracticeRun(store.PracticeRun{Source: "task", Repo: repo, Task: "t", Status: "running", Phase: "implement", CreatedAt: r.now})
	left.Universe = "practice-77"
	r.b.S.SavePracticeRun(left)
	// The core starts again.
	New(r.b.S, r.fake, r.b.Cfg)
	got, _ := r.b.S.GetPracticeRun(left.ID)
	if got.Status != "cancelled" || got.Phase != "implement" || !strings.Contains(got.Error, "core stopped") {
		t.Errorf("run = %s at %s: %q", got.Status, got.Phase, got.Error)
	}
	r.b.practiceTick(context.Background())
	if len(r.u.destroyed) != 1 || r.u.destroyed[0] != "practice-77" {
		t.Errorf("destroyed = %v", r.u.destroyed)
	}
	if got, _ := r.b.S.GetPracticeRun(left.ID); got.Universe != "" {
		t.Errorf("the universe is still recorded: %q", got.Universe)
	}
}

func TestPracticeKeepsScreenshotsAndShowsThemToAModelThatSees(t *testing.T) {
	repo, _ := taskRepo(t)
	r := newPracticeRig(t, repo)
	r.b.PracticeDir = t.TempDir()
	c := r.b.Cfg.Get()
	c.MainSees = true
	r.b.Cfg.Set(c)
	r.implement = []string{
		`{"thought":"start it","action":{"tool":"exec","command":"nohup npm run dev > /tmp/dev.log 2>&1 &"}}`,
		`{"thought":"look","action":{"tool":"screenshot","url":"http://localhost:5173","decision":0,"width":1024,"height":768,"full_page":false,"wait_ms":500}}`,
		`{"thought":"fine","action":{"tool":"finish","summary":"Looks right.","drift":[]}}`,
	}
	run := r.start(t, PracticeRequest{Source: "task", Task: "Fix the page."})
	if run.Status != "done" {
		t.Fatalf("status %s: %s", run.Status, run.Error)
	}
	if len(r.u.shots) != 1 || r.u.shots[0] != "http://localhost:5173" {
		t.Errorf("shots = %v", r.u.shots)
	}
	var shot store.PracticeStep
	for _, s := range run.Steps {
		if s.Tool == "screenshot" {
			shot = s
		}
	}
	if len(shot.Images) != 1 || shot.Decision != 0 {
		t.Fatalf("screenshot step = %+v", shot)
	}
	path := r.b.PracticePicture(run.ID, shot.Images[0])
	if raw, err := os.ReadFile(path); err != nil || string(raw) != "hello" {
		t.Errorf("kept picture %q: %q, %v", path, raw, err)
	}
	if r.b.PracticePicture(run.ID, "../../etc/passwd") != "" || r.b.PracticePicture(run.ID, "other.png") != "" {
		t.Error("a name outside the run's pictures was served")
	}
	// The step after the screenshot was shown the picture; the others were not.
	withPicture := 0
	for _, c := range r.fake.Calls {
		if c.Role == "practice-implement" && len(c.Messages[0].Images) > 0 {
			withPicture++
			if !strings.HasPrefix(c.Messages[0].Images[0], "data:image/png;base64,") {
				t.Errorf("image = %q", c.Messages[0].Images[0])
			}
		}
	}
	if withPicture != 1 {
		t.Errorf("model calls that carried the picture = %d, want 1", withPicture)
	}
}

func TestPracticeScreenshotWithoutVisionIsKeptButNotSent(t *testing.T) {
	repo, _ := taskRepo(t)
	r := newPracticeRig(t, repo)
	r.b.PracticeDir = t.TempDir()
	r.implement = []string{
		`{"thought":"look","action":{"tool":"screenshot","url":"http://localhost:5173","decision":-1,"width":1024,"height":768,"full_page":false,"wait_ms":0}}`,
		`{"thought":"done","action":{"tool":"finish","summary":"ok","drift":[]}}`,
	}
	run := r.start(t, PracticeRequest{Source: "task", Task: "Fix the page."})
	for _, c := range r.fake.Calls {
		if len(c.Messages[0].Images) > 0 {
			t.Fatal("a picture was sent to a model that cannot see")
		}
	}
	for _, s := range run.Steps {
		if s.Tool == "screenshot" && (len(s.Images) != 1 || !strings.Contains(s.Result, "cannot see")) {
			t.Errorf("step = %+v", s)
		}
	}
}

func TestScreenshotCheckIsLeftToAPerson(t *testing.T) {
	repo, _ := taskRepo(t)
	r := newPracticeRig(t, repo)
	r.plan = `{"decisions":[{"decision":"Make the header blue","why":"asked","alternatives":[],"check":"screenshot"}]}`
	r.implement = []string{`{"thought":"done","action":{"tool":"finish","summary":"ok","drift":[]}}`}
	run := r.start(t, PracticeRequest{Source: "task", Task: "Blue header"})
	ds, _ := r.b.S.PracticeDecisions(run.ID)
	if len(ds) != 1 || ds[0].CheckStatus != "review" || ds[0].Check != "screenshot" {
		t.Errorf("decision = %+v", ds)
	}
	for _, c := range r.u.commands {
		if c == "screenshot" {
			t.Error("screenshot was run as a command")
		}
	}
}

func TestUniverseMissingIsARealError(t *testing.T) {
	srv := universeServer(t, nil, func(map[string]any) string {
		return `No universe named "build-2". Use universe_list to see what exists, or universe_create to make one.`
	})
	u := connect(t, srv)
	_, err := u.Exec(context.Background(), "build-2", "ls")
	if !errors.Is(err, ErrNoUniverse) {
		t.Fatalf("err = %v, want ErrNoUniverse", err)
	}
	// There is no screenshot tool on this server and no way to draw one.
	if _, err := u.Screenshot(context.Background(), "build-2", ShotOptions{URL: "http://localhost:8000"}); err == nil || !strings.Contains(err.Error(), "not available") {
		t.Errorf("screenshot err = %v", err)
	}
	called := false
	u.Render = func(context.Context, string, ShotOptions) (Shot, error) {
		called = true
		return Shot{Text: "drawn"}, nil
	}
	if sh, err := u.Screenshot(context.Background(), "build-2", ShotOptions{URL: "http://localhost:8000"}); err != nil || !called || sh.Text != "drawn" {
		t.Errorf("render path: %+v %v", sh, err)
	}
}
