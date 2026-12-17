package brain

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"cosmos/core/internal/config"
	"cosmos/core/internal/llm"
	"cosmos/core/internal/mcp"
	"cosmos/core/internal/store"
)

// She learns to code by practising. A run is one graded exercise inside a
// universe, a sealed box with a copy of one of the user's projects:
// look around, plan as separate decisions, make the changes, run the
// checks, then mark her own work. The user reviews the plan decision by
// decision; what they say becomes lessons for later runs, and her guesses
// at their verdicts are scored against what they say.

const (
	practiceResultLimit = 4000             // of one tool result, in a prompt and in the record
	practiceRetryWait   = 20 * time.Second // after a failed model call, then twice that
	practiceWriteChunk  = 60000            // the most universe_write_file takes in one call
	practiceFullSteps   = 6                // recent steps shown in full; older ones as one line
	practiceLineSteps   = 40               // older steps shown as one line; any before them are counted
	practiceDiffLimit   = 400 << 10
	practiceMaxLessons  = 8
)

type practiceState struct {
	mu     sync.Mutex
	busy   bool
	runID  int64
	cancel context.CancelFunc
}

// PracticeRequest says what to practise on. Source "task" starts from the
// repo's current commit with the user's own task. Source "replay" starts
// from just before a past commit, and the task is that commit's message.
type PracticeRequest struct {
	Repo     string `json:"repo"`
	Source   string `json:"source"`
	Task     string `json:"task"`
	Commit   string `json:"commit"`
	Surprise bool   `json:"surprise"`
}

func (b *Brain) practiceChanged() { b.Bus.Publish("practice", nil) }

// PracticeBlocked says why a run cannot start now, or "" when it can.
func (b *Brain) PracticeBlocked() string {
	if b.Univ == nil {
		return "practice is switched off"
	}
	if err := b.Univ.Ready(); err != nil {
		return err.Error()
	}
	b.practice.mu.Lock()
	defer b.practice.mu.Unlock()
	if b.practice.busy {
		return "a practice run is going already"
	}
	return ""
}

// PracticeCommits lists the commits of a repo she may replay.
func (b *Brain) PracticeCommits(ctx context.Context, repo string) ([]Commit, error) {
	repo, ok := allowedRepo(b.Cfg.Get().PracticeRepos, repo)
	if !ok {
		return nil, errors.New("that project is not one she may practise on")
	}
	return recentCommits(ctx, repo)
}

func (b *Brain) pick(n int) int {
	if b.Rand != nil {
		return b.Rand(n)
	}
	return rand.Intn(n)
}

// PracticeStart begins a run in the background and returns it at once.
func (b *Brain) PracticeStart(ctx context.Context, req PracticeRequest) (store.PracticeRun, error) {
	cfg := b.Cfg.Get()
	repo, ok := allowedRepo(cfg.PracticeRepos, req.Repo)
	if !ok {
		return store.PracticeRun{}, errors.New("that project is not one she may practise on; add it in Settings")
	}
	if why := b.PracticeBlocked(); why != "" {
		return store.PracticeRun{}, errors.New(why)
	}
	run := store.PracticeRun{Source: req.Source, Repo: repo, Status: "running", Phase: "setup", CreatedAt: b.Now()}
	switch req.Source {
	case "task":
		run.Task = strings.TrimSpace(req.Task)
		if run.Task == "" {
			return store.PracticeRun{}, errors.New("write the task first")
		}
		head, err := repoHead(ctx, repo)
		if err != nil {
			return store.PracticeRun{}, err
		}
		run.BaseCommit = head
	case "replay":
		hash := strings.TrimSpace(req.Commit)
		if req.Surprise {
			commits, err := recentCommits(ctx, repo)
			if err != nil {
				return store.PracticeRun{}, err
			}
			small := smallEnough(commits)
			if len(small) == 0 {
				return store.PracticeRun{}, fmt.Errorf("none of the last %d commits is small enough (at most %d files and %d lines); pick one by hand", replayWindow, surpriseFiles, surpriseLines)
			}
			hash = small[b.pick(len(small))].Hash
		}
		if hash == "" {
			return store.PracticeRun{}, errors.New("pick a commit, or ask for a surprise")
		}
		parent, err := commitParent(ctx, repo, hash)
		if err != nil {
			return store.PracticeRun{}, errors.New("that commit has no earlier commit to start from")
		}
		full, err := gitIn(ctx, repo, "rev-parse", "--verify", hash+"^{commit}")
		if err != nil {
			return store.PracticeRun{}, err
		}
		task, err := commitTask(ctx, repo, hash)
		if err != nil || task == "" {
			return store.PracticeRun{}, errors.New("that commit has no message to use as the task")
		}
		run.RealCommit, run.BaseCommit, run.Task = strings.TrimSpace(full), parent, task
	default:
		return store.PracticeRun{}, errors.New("source must be task or replay")
	}

	b.practice.mu.Lock()
	if b.practice.busy {
		b.practice.mu.Unlock()
		return store.PracticeRun{}, errors.New("a practice run is going already")
	}
	run, err := b.S.AddPracticeRun(run)
	if err != nil {
		b.practice.mu.Unlock()
		return store.PracticeRun{}, err
	}
	runCtx, cancel := context.WithCancel(context.WithoutCancel(ctx))
	b.practice.busy, b.practice.runID, b.practice.cancel = true, run.ID, cancel
	b.practice.mu.Unlock()

	b.bg.Add(1)
	go func() {
		defer b.bg.Done()
		defer func() {
			cancel()
			b.practice.mu.Lock()
			b.practice.busy, b.practice.runID, b.practice.cancel = false, 0, nil
			b.practice.mu.Unlock()
			b.practiceChanged()
		}()
		b.runPractice(runCtx, run)
	}()
	b.practiceChanged()
	return run, nil
}

// PracticeCancel stops the run that is going. It records where it stopped.
func (b *Brain) PracticeCancel() error {
	b.practice.mu.Lock()
	defer b.practice.mu.Unlock()
	if !b.practice.busy || b.practice.cancel == nil {
		return errors.New("no practice run is going")
	}
	b.practice.cancel()
	return nil
}

// PracticeActive is the id of the run going now, or 0.
func (b *Brain) PracticeActive() int64 {
	b.practice.mu.Lock()
	defer b.practice.mu.Unlock()
	return b.practice.runID
}

// practiceTick is called from the heartbeat. It puts away universes left
// standing by a run that could not reach the server when it ended.
func (b *Brain) practiceTick(ctx context.Context) {
	if b.Univ == nil || b.Univ.Ready() != nil || b.PracticeActive() != 0 {
		return
	}
	left, _ := b.S.PracticeRunsWithUniverse()
	for _, r := range left {
		dctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
		err := b.Univ.Destroy(dctx, r.Universe)
		cancel()
		if err != nil && !strings.Contains(strings.ToLower(err.Error()), "no such") && !strings.Contains(strings.ToLower(err.Error()), "not found") {
			b.Log.Printf("practice: could not put away %s: %v", r.Universe, err)
			continue
		}
		r.Universe = ""
		b.S.SavePracticeRun(r)
	}
}

// ---------- one run ----------

type practiceRunner struct {
	b         *Brain
	cfg       config.Config
	run       store.PracticeRun
	name      string
	decisions []store.PracticeDecision
	// look is the picture from the last step, shown with the next prompt
	// to a model that can see.
	look []string
}

func (b *Brain) runPractice(ctx context.Context, run store.PracticeRun) {
	p := &practiceRunner{b: b, cfg: b.Cfg.Get(), run: run, name: fmt.Sprintf("practice-%d", run.ID)}
	// However the run ends, the universe is put away and the run says
	// where it got to.
	defer p.finish(ctx)
	if err := p.work(ctx); err != nil {
		p.run.Error = err.Error()
		if ctx.Err() != nil {
			p.run.Status, p.run.Error = "cancelled", "stopped before it was finished"
		} else {
			p.run.Status = "failed"
		}
		return
	}
	p.run.Status, p.run.Phase = "done", "done"
}

func (p *practiceRunner) finish(ctx context.Context) {
	p.run.FinishedAt = p.b.Now()
	if p.run.Universe != "" {
		// A cancelled run still cleans up, so this does not use its context.
		dctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
		err := p.b.Univ.Destroy(dctx, p.run.Universe)
		cancel()
		if err != nil {
			p.b.Log.Printf("practice: destroying %s: %v", p.run.Universe, err)
		} else {
			p.run.Universe = ""
		}
	}
	p.save()
	p.b.practiceChanged()
}

func (p *practiceRunner) save() {
	if err := p.b.S.SavePracticeRun(p.run); err != nil {
		p.b.Log.Printf("practice: saving run %d: %v", p.run.ID, err)
	}
}

func (p *practiceRunner) phase(name string) {
	p.run.Phase = name
	p.save()
	p.b.practiceChanged()
}

func (p *practiceRunner) work(ctx context.Context) error {
	// setup
	p.phase("setup")
	p.run.Universe = p.name
	p.save()
	if err := p.b.Univ.Create(ctx, p.name, p.run.Repo, p.run.BaseCommit); err != nil {
		if ctx.Err() == nil {
			// Nothing was made, so there is nothing to put away.
			p.run.Universe = ""
		}
		return fmt.Errorf("the universe could not be set up: %w", err)
	}

	p.phase("investigate")
	if err := p.investigate(ctx); err != nil {
		return err
	}
	p.phase("plan")
	if err := p.plan(ctx); err != nil {
		return err
	}
	p.phase("implement")
	if err := p.implement(ctx); err != nil {
		return err
	}
	p.phase("check")
	if err := p.check(ctx); err != nil {
		return err
	}
	p.phase("review")
	return p.selfReview(ctx)
}

// model takes the model for one call, once no message is waiting for it,
// and lets go straight after, so the user is never kept waiting for a
// whole run. While she sleeps the run waits.
func (p *practiceRunner) model(ctx context.Context, req llm.Request, out any) error {
	var err error
	for try := 0; try < 3; try++ {
		for p.b.S.Get("state") == "asleep" {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(20 * time.Second):
			}
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		p.b.lockForBackground()
		err = p.b.ask(ctx, req, out)
		p.b.turn.Unlock()
		if err == nil || ctx.Err() != nil {
			return err
		}
		p.b.Log.Printf("practice: %s call failed (try %d): %v", req.Role, try+1, err)
		// The model server may be restarting (another model was loaded on
		// its port for a moment): give it time to come back before trying again.
		if try < 2 {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(practiceRetryWait * time.Duration(try+1)):
			}
		}
	}
	return err
}

func (p *practiceRunner) system() string {
	return fmt.Sprintf(`You are %s, practising how to write code. You work inside a universe: a sealed box with a copy of %s's project in /workspace. It has no network, so nothing can be installed or downloaded. It has Python 3 (with pytest, numpy and pandas), Node 22, Go, git, make, gcc, ripgrep and jq. Paths are relative to /workspace. Reply only with the JSON asked for.`,
		p.cfg.CompanionName, p.cfg.UserName)
}

// shorten keeps the start and the end of a long result, where the
// command's answer and its errors usually are.
func shorten(s string, n int) string {
	if len(s) <= n {
		return s
	}
	head, tail := n*2/5, n*3/5
	for head > 0 && !utf8.RuneStart(s[head]) {
		head--
	}
	cut := len(s) - tail
	for cut < len(s) && !utf8.RuneStart(s[cut]) {
		cut++
	}
	return s[:head] + "\n[... " + fmt.Sprint(len(s)-head-(len(s)-cut)) + " characters left out ...]\n" + s[cut:]
}

func tailOf(s string, n int) string {
	s = strings.TrimSpace(s)
	if len(s) <= n {
		return s
	}
	cut := len(s) - n
	for cut < len(s) && !utf8.RuneStart(s[cut]) {
		cut++
	}
	return s[cut:]
}

// practiceHistory shows what was done so far in a phase: the latest steps in
// full and earlier ones as a line each, so a long run does not outgrow
// the model's context.
func practiceHistory(steps []store.PracticeStep, phase string) string {
	mine := []store.PracticeStep{}
	for _, s := range steps {
		if s.Phase == phase {
			mine = append(mine, s)
		}
	}
	if len(mine) == 0 {
		return "(nothing yet)"
	}
	var sb strings.Builder
	if skip := len(mine) - practiceFullSteps - practiceLineSteps; skip > 0 {
		// A long build: the earliest steps are only counted.
		fmt.Fprintf(&sb, "(%d earlier steps left out)\n", skip)
		mine = mine[skip:]
	}
	for i, s := range mine {
		what := s.Tool
		switch {
		case s.Tool == "write_file" || s.Tool == "read_file" || s.Tool == "list_files":
			var a practiceAction
			json.Unmarshal(s.Args, &a)
			what += " " + a.Path
		case s.Tool == "exec":
			var a practiceAction
			json.Unmarshal(s.Args, &a)
			what += " " + clip(a.Command, 200)
		}
		if i < len(mine)-practiceFullSteps {
			fmt.Fprintf(&sb, "step %d: %s (result left out)\n", s.N, what)
			continue
		}
		fmt.Fprintf(&sb, "step %d: %s\n  thought: %s\n  result: %s\n", s.N, what, clip(s.Thought, 300), s.Result)
	}
	return sb.String()
}

// record adds one step to the run, and tells the app.
func (p *practiceRunner) record(s store.PracticeStep) {
	s.At = p.b.Now()
	p.run.Steps = append(p.run.Steps, s)
	p.run.StepCount++
	p.save()
	p.b.Bus.Publish("practice", map[string]any{"run": p.run.ID, "phase": s.Phase, "n": s.N, "thought": s.Thought, "tool": s.Tool})
}

// outcome is what a tool call came to: words, the exit code of a command
// that finished, and any pictures.
type outcome struct {
	text   string
	exit   *int
	images []mcp.Image
	// lost says the universe itself is gone (the server restarted).
	lost bool
}

// act does one tool call in the universe and says what came of it.
func (p *practiceRunner) act(ctx context.Context, a practiceAction) outcome {
	u := p.b.Univ
	fail := func(err error) outcome {
		return outcome{text: "error: " + err.Error(), lost: errors.Is(err, ErrNoUniverse)}
	}
	switch a.Tool {
	case "list_files":
		out, err := u.ListFiles(ctx, p.name, a.Path)
		if err != nil {
			return fail(err)
		}
		return outcome{text: shorten(out, practiceResultLimit)}
	case "read_file":
		out, err := u.ReadFile(ctx, p.name, a.Path)
		if err != nil {
			return fail(err)
		}
		return outcome{text: shorten(out, practiceResultLimit)}
	case "write_file":
		if strings.TrimSpace(a.Path) == "" {
			return fail(errors.New("a path is needed"))
		}
		content, appendTo := a.Content, a.Append
		for first := true; first || content != ""; first = false {
			chunk := content
			if len(chunk) > practiceWriteChunk {
				cut := practiceWriteChunk
				for cut > 0 && !utf8.RuneStart(chunk[cut]) {
					cut--
				}
				chunk = chunk[:cut]
			}
			if err := u.WriteFile(ctx, p.name, a.Path, chunk, appendTo); err != nil {
				return fail(err)
			}
			content, appendTo = content[len(chunk):], true
		}
		return outcome{text: fmt.Sprintf("wrote %d bytes to %s", len(a.Content), a.Path)}
	case "exec":
		res, err := u.Exec(ctx, p.name, a.Command)
		if err != nil {
			return fail(err)
		}
		return execText(res)
	case "job":
		res, err := u.Job(ctx, p.name, a.JobID, max(1, a.WaitSeconds))
		if err != nil {
			return fail(err)
		}
		return execText(res)
	case "screenshot":
		shot, err := u.Screenshot(ctx, p.name, ShotOptions{URL: a.URL, Width: a.Width, Height: a.Height, FullPage: a.FullPage, WaitMs: a.WaitMs})
		if err != nil {
			return fail(err)
		}
		text := strings.TrimSpace(shot.Text)
		if len(shot.Images) == 0 {
			text += "\n(no picture came back)"
		}
		return outcome{text: shorten(strings.TrimSpace(text), practiceResultLimit), images: shot.Images}
	case "kill_job":
		if err := u.KillJob(ctx, p.name, a.JobID); err != nil {
			return fail(err)
		}
		return outcome{text: "stopped job " + a.JobID}
	}
	return fail(fmt.Errorf("there is no tool called %q", a.Tool))
}

func execText(res ExecResult) outcome {
	if res.Running {
		return outcome{text: shorten(res.Output, practiceResultLimit) + "\n(still running as job " + res.JobID + "; use job to wait for it)"}
	}
	code := res.Code
	return outcome{text: shorten(fmt.Sprintf("exit code %d\n%s", code, res.Output), practiceResultLimit), exit: &code}
}

var imageExt = map[string]string{"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif"}

// keepPictures writes the pictures of a step into the run's folder and
// returns their file names, and the same pictures as data: addresses for
// the model.
func (p *practiceRunner) keepPictures(n int, images []mcp.Image) (names, uris []string) {
	for i, img := range images {
		raw, err := base64.StdEncoding.DecodeString(img.Data)
		ext, known := imageExt[img.MimeType]
		if err != nil || !known || len(raw) == 0 {
			continue
		}
		uris = append(uris, "data:"+img.MimeType+";base64,"+img.Data)
		if p.b.PracticeDir == "" {
			continue
		}
		dir := filepath.Join(p.b.PracticeDir, fmt.Sprint(p.run.ID))
		name := fmt.Sprintf("step-%d-%d%s", n, i+1, ext)
		if os.MkdirAll(dir, 0o700) == nil && os.WriteFile(filepath.Join(dir, name), raw, 0o600) == nil {
			names = append(names, name)
		}
	}
	return names, uris
}

// PracticePicture is the path of one picture kept with a run, or "" when
// there is no such file. The name is checked, so only files this code
// wrote can be asked for.
func (b *Brain) PracticePicture(runID int64, name string) string {
	if b.PracticeDir == "" || name != filepath.Base(name) || !strings.HasPrefix(name, "step-") {
		return ""
	}
	path := filepath.Join(b.PracticeDir, fmt.Sprint(runID), name)
	if _, err := os.Stat(path); err != nil {
		return ""
	}
	return path
}

// loop runs the think-act cycle of one phase. It returns the action that
// finished the phase, or false when the steps ran out first.
func (p *practiceRunner) loop(ctx context.Context, phase string, limit int, schema json.RawMessage, maxTokens int, allowed map[string]bool, prompt func() string) (practiceAction, bool, error) {
	for n := 1; n <= limit; n++ {
		var out practiceStepOut
		err := p.model(ctx, llm.Request{
			Tier: "main", Role: "practice-" + phase, System: p.system(), Schema: schema,
			MaxTokens: maxTokens, Temperature: 0.2,
			Messages: []llm.Message{{Role: "user", Content: prompt(), Images: p.look}},
		}, &out)
		p.look = nil
		if err != nil {
			return practiceAction{}, false, fmt.Errorf("the %s step failed: %w", phase, err)
		}
		a := out.Action
		step := store.PracticeStep{Phase: phase, N: n, Thought: clip(out.Thought, 600), Tool: a.Tool, Decision: -1}
		if a.Tool == "finish" {
			step.Result = "finished"
			p.record(step)
			return a, true, nil
		}
		if !allowed[a.Tool] {
			step.Result = "error: " + a.Tool + " is not available in this phase"
			p.record(step)
			continue
		}
		args, _ := json.Marshal(a)
		if a.Tool == "write_file" {
			// The record keeps what was written to, not the whole file.
			shown := a
			shown.Content = fmt.Sprintf("(%d bytes)", len(a.Content))
			args, _ = json.Marshal(shown)
			step.Decision = a.Decision
		}
		step.Args = args
		if a.Tool == "screenshot" {
			step.Decision = a.Decision
		}
		res := p.act(ctx, a)
		if ctx.Err() != nil {
			return practiceAction{}, false, ctx.Err()
		}
		step.Result, step.Exit = res.text, res.exit
		if len(res.images) > 0 {
			var uris []string
			step.Images, uris = p.keepPictures(n, res.images)
			if p.cfg.Sees() {
				p.look = uris // she sees it on the next step
			} else {
				step.Result += "\n(a picture was kept for review; you cannot see pictures)"
			}
		}
		p.record(step)
	}
	return practiceAction{}, false, nil
}

// ---------- investigate ----------

func (p *practiceRunner) investigate(ctx context.Context) error {
	limit := max(1, p.cfg.PracticeInvestigateSteps)
	allowed := map[string]bool{"list_files": true, "read_file": true, "exec": true}
	prompt := func() string {
		return fmt.Sprintf(`Task:
%s

This step is for understanding, not for changing anything. Look at the project: list files, read the ones that matter, and use exec for things like rg, ls or running the tests to see how they fail now. Do not edit files. Dependencies were prepared on the host before the copy was made: run Go tests with go test in the module's folder, and type-check TypeScript with the project's own compiler (node node_modules/typescript/bin/tsc --noEmit in its folder). Never run npm install, go get or anything else that needs the network; it cannot work here. When you understand enough to plan the work, finish with your findings: where the relevant code is, how it works, what the tests look like, and what could go wrong.

You may take at most %d steps.

Steps so far:
%s
Choose the next action.`, p.run.Task, limit, practiceHistory(p.run.Steps, "investigate"))
	}
	fin, ok, err := p.loop(ctx, "investigate", limit, investigateSchema, 1500, allowed, prompt)
	if err != nil {
		return err
	}
	if !ok {
		var out struct {
			Findings string `json:"findings"`
		}
		err := p.model(ctx, llm.Request{
			Tier: "main", Role: "practice-finish", System: p.system(), Schema: findingsSchema, MaxTokens: 1200, Temperature: 0.2,
			Messages: []llm.Message{{Role: "user", Content: fmt.Sprintf("Task:\n%s\n\nYou have used all your steps looking around. Write up what you found.\n\nSteps:\n%s", p.run.Task, practiceHistory(p.run.Steps, "investigate"))}},
		}, &out)
		if err != nil {
			return fmt.Errorf("writing up the findings failed: %w", err)
		}
		fin.Findings = out.Findings
	}
	p.run.Findings = strings.TrimSpace(fin.Findings)
	p.save()
	return nil
}

// ---------- plan ----------

func (p *practiceRunner) plan(ctx context.Context) error {
	lessons := p.b.practiceLessonsFor(ctx, p.run.Repo, p.run.Task+"\n"+p.run.Findings, practiceMaxLessons)
	var lessonText string
	if len(lessons) > 0 {
		var sb strings.Builder
		sb.WriteString("\nThings you have learned from earlier runs. Let them shape the plan where they apply:\n")
		for _, l := range lessons {
			fmt.Fprintf(&sb, "- %s (%s, run %d)\n", l.Text, lessonCredit(l, p.cfg.UserName), l.RunID)
		}
		lessonText = sb.String()
	}
	var out struct {
		Decisions []struct {
			Decision     string   `json:"decision"`
			Why          string   `json:"why"`
			Alternatives []string `json:"alternatives"`
			Check        string   `json:"check"`
		} `json:"decisions"`
	}
	err := p.model(ctx, llm.Request{
		Tier: "main", Role: "practice-plan", System: p.system(), Schema: practicePlanSchema, MaxTokens: 2500, Temperature: 0.2,
		Messages: []llm.Message{{Role: "user", Content: fmt.Sprintf(`Task:
%s

What you found:
%s
%s
Plan the work as separate decisions, at most 8, each one thing %s can agree or disagree with: what you will do, why, what else you could have done, and a check. The check is a concrete shell command, run in /workspace, that exits 0 only if the decision worked (for example a test command). Write "review" as the check only when nothing can prove it but a person reading it, or "screenshot" when only a look at the page can judge it (you can take screenshots while you work). The plan cannot be changed once written.`,
			p.run.Task, p.run.Findings, lessonText, p.cfg.UserName)}},
	}, &out)
	if err != nil {
		return fmt.Errorf("the plan failed: %w", err)
	}
	for i, d := range out.Decisions {
		if i == 8 || strings.TrimSpace(d.Decision) == "" {
			break
		}
		check := strings.TrimSpace(d.Check)
		if check == "" {
			check = "review"
		}
		dec := store.PracticeDecision{RunID: p.run.ID, Index: i, Decision: strings.TrimSpace(d.Decision), Why: strings.TrimSpace(d.Why), Alternatives: d.Alternatives, Check: check}
		p.decisions = append(p.decisions, dec)
		if err := p.b.S.SavePracticeDecision(dec); err != nil {
			return err
		}
	}
	if len(p.decisions) == 0 {
		return errors.New("the plan had no decisions in it")
	}
	return nil
}

// isLookCheck says a decision's check is for a person, not a command.
func isLookCheck(check string) bool {
	return strings.EqualFold(check, "review") || strings.EqualFold(check, "screenshot")
}

func (p *practiceRunner) planText() string {
	var sb strings.Builder
	for _, d := range p.decisions {
		fmt.Fprintf(&sb, "[%d] %s\n    why: %s\n    check: %s\n", d.Index, d.Decision, d.Why, d.Check)
	}
	return sb.String()
}

// ---------- implement ----------

func (p *practiceRunner) implement(ctx context.Context) error {
	limit := max(1, p.cfg.PracticeImplementSteps)
	allowed := map[string]bool{"list_files": true, "read_file": true, "exec": true, "write_file": true, "screenshot": true, "job": true, "kill_job": true}
	prompt := func() string {
		return fmt.Sprintf(`Task:
%s

What you found:
%s

Your plan. It is fixed; do the work it describes:
%s
Now make the changes. write_file writes a whole file (append: true adds to the end of one, for long files written in parts); say which decision each write serves with its number, or -1 if none. Run the checks yourself with exec as you go. A command that runs long becomes a job: wait for it with job, stop it with kill_job. For work on a web page, start the dev server in the background (for example "nohup npm run dev > /tmp/dev.log 2>&1 &", then "sleep 3"), and use screenshot on http://localhost:PORT to see the page as it looks; say which decision it serves, or -1. A page has no test unless you write one, so look at it. When you are done, finish with a summary, and list in drift anything you did differently from the plan: which decision, what, and why. If you did not depart from it, drift is empty.

You may take at most %d steps.

Steps so far:
%s
Choose the next action.`, p.run.Task, p.run.Findings, p.planText(), limit, practiceHistory(p.run.Steps, "implement"))
	}
	fin, ok, err := p.loop(ctx, "implement", limit, implementSchema, 8000, allowed, prompt)
	if err != nil {
		return err
	}
	if !ok {
		var out struct {
			Summary string          `json:"summary"`
			Drift   []practiceDrift `json:"drift"`
		}
		err := p.model(ctx, llm.Request{
			Tier: "main", Role: "practice-finish", System: p.system(), Schema: summarySchema, MaxTokens: 1500, Temperature: 0.2,
			Messages: []llm.Message{{Role: "user", Content: fmt.Sprintf("Task:\n%s\n\nPlan:\n%s\nYou have used all your steps. Say what you did and what is not done, and list anything you did differently from the plan.\n\nSteps:\n%s", p.run.Task, p.planText(), practiceHistory(p.run.Steps, "implement"))}},
		}, &out)
		if err != nil {
			return fmt.Errorf("writing up the work failed: %w", err)
		}
		fin.Summary, fin.Drift = out.Summary, out.Drift
	}
	p.run.Summary = strings.TrimSpace(fin.Summary)
	p.run.Drift = nil
	for _, d := range fin.Drift {
		p.run.Drift = append(p.run.Drift, store.PracticeDrift{Decision: d.Decision, What: d.What, Why: d.Why})
	}
	p.save()
	return nil
}

// ---------- check ----------

// shellQuote makes one word of a shell command out of any text.
func shellQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// noise is what running tests leaves behind that is not her work.
const diffExcludes = `':!**/__pycache__/**' ':!*.pyc' ':!.pytest_cache/**' ':!**/.pytest_cache/**' ':!node_modules/**' ':!**/node_modules/**' ':!.venv/**'`

// captureDiff reads her changes out of the universe's git, file by file so
// no single answer is cut short.
func (p *practiceRunner) captureDiff(ctx context.Context) (diff, stat string, files []string, err error) {
	u := p.b.Univ
	limit := time.Duration(max(30, p.cfg.PracticeCheckSeconds)) * time.Second
	run := func(cmd string) (string, error) {
		res, _, err := runToEnd(ctx, u, p.name, cmd, limit)
		if err != nil {
			return "", err
		}
		if res.Code != 0 {
			return "", fmt.Errorf("%s: exit code %d: %s", cmd, res.Code, clip(res.Output, 200))
		}
		return res.Output, nil
	}
	if _, err = run("git add -A -- . " + diffExcludes); err != nil {
		return "", "", nil, err
	}
	names, err := run("git diff --cached --name-only")
	if err != nil {
		return "", "", nil, err
	}
	files = nonEmptyLines(names)
	if stat, err = run("git diff --cached --stat --no-color"); err != nil {
		return "", "", nil, err
	}
	var sb strings.Builder
	for _, f := range files {
		d, err := run("git diff --cached --no-color -- " + shellQuote(f))
		if err != nil {
			return "", "", nil, err
		}
		sb.WriteString(d)
		if !strings.HasSuffix(d, "\n") {
			sb.WriteString("\n")
		}
		if sb.Len() > practiceDiffLimit {
			sb.WriteString("[... the rest of the diff is left out ...]\n")
			break
		}
	}
	return sb.String(), strings.TrimSpace(stat), files, nil
}

// silentDrift lists the changed files that no decision of the plan names,
// by path or by file name. They are flagged, not blocked.
func silentDrift(files []string, decisions []store.PracticeDecision) []string {
	var text strings.Builder
	for _, d := range decisions {
		text.WriteString(strings.ToLower(d.Decision + "\n" + d.Why + "\n" + d.Check + "\n" + strings.Join(d.Alternatives, "\n") + "\n"))
	}
	all := text.String()
	out := []string{}
	for _, f := range files {
		if !strings.Contains(all, strings.ToLower(f)) && !strings.Contains(all, strings.ToLower(filepath.Base(f))) {
			out = append(out, f)
		}
	}
	return out
}

func (p *practiceRunner) check(ctx context.Context) error {
	diff, stat, files, err := p.captureDiff(ctx)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		// Not being able to read the changes is worth knowing, but the
		// checks can still say something.
		p.run.Error = "the changes could not be read back from the universe: " + err.Error()
	}
	p.run.Diff, p.run.DiffStat = diff, stat
	p.run.SilentDrift = silentDrift(files, p.decisions)
	if p.run.RealCommit != "" {
		realDiff, realFiles, gerr := commitDiff(ctx, p.run.Repo, p.run.RealCommit)
		if gerr != nil {
			p.b.Log.Printf("practice: reading the real commit: %v", gerr)
		} else {
			both, prec, rec := overlap(files, realFiles)
			p.run.RealDiff = realDiff
			p.run.Replay = &store.PracticeReplay{HerFiles: files, RealFiles: realFiles, Both: both, Precision: prec, Recall: rec}
		}
	}
	p.save()

	limit := time.Duration(max(10, p.cfg.PracticeCheckSeconds)) * time.Second
	for i := range p.decisions {
		d := &p.decisions[i]
		if isLookCheck(d.Check) {
			d.CheckStatus = "review"
		} else {
			res, timedOut, err := runToEnd(ctx, p.b.Univ, p.name, d.Check, limit)
			if ctx.Err() != nil {
				return ctx.Err()
			}
			switch {
			case err != nil:
				d.CheckStatus, d.CheckExit, d.CheckOutput = "fail", -1, "the check could not be run: "+err.Error()
			case timedOut:
				d.CheckStatus, d.CheckExit, d.CheckOutput = "timeout", -1, tailOf(res.Output, 2000)
			case res.Code == 0:
				d.CheckStatus, d.CheckExit, d.CheckOutput = "pass", 0, tailOf(res.Output, 2000)
			default:
				d.CheckStatus, d.CheckExit, d.CheckOutput = "fail", res.Code, tailOf(res.Output, 2000)
			}
		}
		if err := p.b.S.SavePracticeDecision(*d); err != nil {
			return err
		}
		p.b.practiceChanged()
	}
	return nil
}

// ---------- self-review ----------

func (p *practiceRunner) selfReview(ctx context.Context) error {
	var sb strings.Builder
	for _, d := range p.decisions {
		fmt.Fprintf(&sb, "[%d] %s\n    why: %s\n    check: %s\n    check result: %s", d.Index, d.Decision, d.Why, d.Check, d.CheckStatus)
		if d.CheckStatus == "review" {
			sb.WriteString(" (only a person can judge this one)")
		} else {
			fmt.Fprintf(&sb, " (exit code %d)\n    output tail: %s", d.CheckExit, clip(d.CheckOutput, 600))
		}
		sb.WriteString("\n")
	}
	drift := "none"
	if len(p.run.Drift) > 0 {
		lines := []string{}
		for _, d := range p.run.Drift {
			lines = append(lines, fmt.Sprintf("decision %d: %s (because %s)", d.Decision, d.What, d.Why))
		}
		drift = strings.Join(lines, "\n")
	}
	silent := "none"
	if len(p.run.SilentDrift) > 0 {
		silent = strings.Join(p.run.SilentDrift, ", ") + " (changed, but no decision mentions them)"
	}
	var out struct {
		Decisions []struct {
			Index     int    `json:"index"`
			Reason    string `json:"reason"`
			Grade     string `json:"grade"`
			Predicted string `json:"predicted_user_grade"`
		} `json:"decisions"`
		Weakest   string `json:"weakest_part"`
		Predicted string `json:"predicted_overall"`
	}
	err := p.model(ctx, llm.Request{
		Tier: "main", Role: "practice-review", System: p.system(), Schema: selfReviewSchema, MaxTokens: 2000, Temperature: 0.2,
		Messages: []llm.Message{{Role: "user", Content: fmt.Sprintf(`Mark your own work, honestly. %s will mark it too, decision by decision, and the two will be compared.

Task:
%s

Your plan, with how each check came out:
%s
What you said you did:
%s

Departures from the plan you reported:
%s

Files changed that no decision mentions:
%s

What changed:
%s

Changes:
%s

For each decision, give your grade (right, wrong or partly) with a reason, and guess the grade %s will give it. Then say which part of the work is weakest and guess %s's overall verdict. A passing check is evidence, not proof; a failing check or a departure from the plan counts against a decision.`,
			p.cfg.UserName, p.run.Task, sb.String(), p.run.Summary, drift, silent, p.run.DiffStat, shorten(p.run.Diff, 12000), p.cfg.UserName, p.cfg.UserName)}},
	}, &out)
	if err != nil {
		return fmt.Errorf("marking her own work failed: %w", err)
	}
	for _, o := range out.Decisions {
		if o.Index < 0 || o.Index >= len(p.decisions) {
			continue
		}
		d := &p.decisions[o.Index]
		d.HerGrade, d.HerReason, d.HerPredicted = o.Grade, strings.TrimSpace(o.Reason), o.Predicted
		if err := p.b.S.SavePracticeDecision(*d); err != nil {
			return err
		}
	}
	p.run.WeakestPart, p.run.PredictedOverall = strings.TrimSpace(out.Weakest), out.Predicted
	p.save()
	return nil
}
