package brain

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"

	"cosmos/core/internal/llm"
	"cosmos/core/internal/mcp"
	"cosmos/core/internal/store"
)

// She can build things for the user in a universe, from the chat. The
// router tool workshop.build starts a run in the background: a fresh,
// empty universe, and a bounded loop of plan, write files, serve, look
// at it, fix. When it ends she says so in the chat with a short summary,
// the files and the screenshots. Nothing leaves the universe by itself;
// only the user can copy files out.

const (
	buildMaxSteps  = 40
	buildMaxTime   = 30 * time.Minute
	buildKeepRuns  = 20 // builds remembered
	buildKeepBoxes = 3  // universes left standing, newest first, so files can be copied out
	buildMaxShots  = 6  // pictures kept per build
	buildKey       = "builds"
)

// Build is one build run, as the app lists it.
type Build struct {
	ID       int64    `json:"id"`
	Brief    string   `json:"brief"`
	Status   string   `json:"status"` // running, done, failed, cancelled, stopped
	Universe string   `json:"universe"`
	Summary  string   `json:"summary"`
	Error    string   `json:"error,omitempty"`
	Files    []string `json:"files"`
	Pictures []int64  `json:"pictures"`         // image ids, newest last
	Models   []int64  `json:"models,omitempty"` // the pictures that show a model, which open in 3D
	// Refs are the pictures the user gave with the request, to build from.
	Refs       []int64              `json:"refs,omitempty"`
	Steps      []store.PracticeStep `json:"steps"`
	StepCount  int                  `json:"step_count"`
	MaxSteps   int                  `json:"max_steps"`
	StartedAt  time.Time            `json:"started_at"`
	FinishedAt time.Time            `json:"finished_at"`
}

type buildState struct {
	mu     sync.Mutex
	loaded bool
	builds []Build
	active int64
	cancel context.CancelFunc
}

func (b *Brain) buildChanged(id int64, status string) {
	b.Bus.Publish("build", map[string]any{"build": id, "status": status})
}

// loadBuilds reads the remembered builds once. One that was still going
// when the core stopped is marked stopped. Callers hold the lock.
func (b *Brain) loadBuilds() {
	if b.build.loaded {
		return
	}
	b.build.loaded = true
	b.S.GetJSON(buildKey, &b.build.builds)
	for i := range b.build.builds {
		if b.build.builds[i].Status == "running" {
			// The newest is taken up again by ResumeBuild; any older one
			// was cut off long ago.
			b.build.builds[i].Status = "stopped"
			b.build.builds[i].Error = "the core stopped before it was finished"
			if i == len(b.build.builds)-1 {
				b.build.builds[i].Status = "interrupted"
				b.build.builds[i].Error = ""
			}
		}
	}
}

// ResumeBuild takes up a build the core stopped in the middle of, in the
// same universe from the step it reached, once the universe server answers.
// If it does not within a minute, the build is marked stopped.
func (b *Brain) ResumeBuild(ctx context.Context) {
	b.build.mu.Lock()
	b.loadBuilds()
	var run *Build
	for i := range b.build.builds {
		if b.build.builds[i].Status == "interrupted" {
			run = &b.build.builds[i]
		}
	}
	if run == nil {
		b.build.mu.Unlock()
		return
	}
	id := run.ID
	b.build.mu.Unlock()

	var err error
	for wait := 0; wait < 30; wait++ {
		if err = b.Univ.Ready(); err == nil {
			break
		}
		if sleepFor(ctx, 2*time.Second) != nil {
			return
		}
	}
	b.build.mu.Lock()
	if err != nil || b.build.active != 0 {
		for i := range b.build.builds {
			if b.build.builds[i].ID == id {
				b.build.builds[i].Status = "stopped"
				b.build.builds[i].Error = "the core stopped before it was finished"
			}
		}
		b.saveBuilds()
		b.build.mu.Unlock()
		return
	}
	var again Build
	for i := range b.build.builds {
		if b.build.builds[i].ID == id {
			b.build.builds[i].Status = "running"
			again = b.build.builds[i]
		}
	}
	b.saveBuilds()
	b.launchBuild(ctx, again)
	b.build.mu.Unlock()
}

// saveBuilds keeps the list. Callers hold the lock. Results are cut short
// in what is kept: the pictures and files are what matter afterwards.
func (b *Brain) saveBuilds() {
	if len(b.build.builds) > buildKeepRuns {
		b.build.builds = b.build.builds[len(b.build.builds)-buildKeepRuns:]
	}
	b.S.SetJSON(buildKey, b.build.builds)
}

// update changes one build under the lock and keeps the list.
func (b *Brain) updateBuild(id int64, f func(*Build)) Build {
	b.build.mu.Lock()
	defer b.build.mu.Unlock()
	for i := range b.build.builds {
		if b.build.builds[i].ID == id {
			f(&b.build.builds[i])
			b.saveBuilds()
			return b.build.builds[i]
		}
	}
	return Build{}
}

// Builds lists the builds, newest first, without their steps' bulk.
func (b *Brain) Builds() []Build {
	b.build.mu.Lock()
	defer b.build.mu.Unlock()
	b.loadBuilds()
	out := make([]Build, 0, len(b.build.builds))
	for i := len(b.build.builds) - 1; i >= 0; i-- {
		out = append(out, b.build.builds[i])
	}
	return out
}

// BuildByID is one build, or false.
func (b *Brain) BuildByID(id int64) (Build, bool) {
	for _, x := range b.Builds() {
		if x.ID == id {
			return x, true
		}
	}
	return Build{}, false
}

// BuildActive is the id of the build going now, or 0.
func (b *Brain) BuildActive() int64 {
	b.build.mu.Lock()
	defer b.build.mu.Unlock()
	return b.build.active
}

// BuildBlocked says why a build cannot start now, or "" when it can.
func (b *Brain) BuildBlocked() string {
	if b.Univ == nil {
		return "building is switched off"
	}
	if err := b.Univ.Ready(); err != nil {
		return err.Error()
	}
	if b.BuildActive() != 0 {
		return "I am already building something"
	}
	return ""
}

// BuildCancel stops the build that is going.
func (b *Brain) BuildCancel() error {
	b.build.mu.Lock()
	defer b.build.mu.Unlock()
	if b.build.active == 0 || b.build.cancel == nil {
		return errors.New("no build is going")
	}
	b.build.cancel()
	return nil
}

// BuildStart begins a build in the background and returns it at once.
func (b *Brain) BuildStart(ctx context.Context, brief string) (Build, error) {
	brief = strings.TrimSpace(brief)
	if brief == "" {
		return Build{}, errors.New("there is nothing to build: say what it should be")
	}
	if why := b.BuildBlocked(); why != "" {
		return Build{}, errors.New(why)
	}
	b.build.mu.Lock()
	b.loadBuilds()
	if b.build.active != 0 {
		b.build.mu.Unlock()
		return Build{}, errors.New("I am already building something")
	}
	var id int64 = 1
	for _, x := range b.build.builds {
		id = max(id, x.ID+1)
	}
	run := Build{ID: id, Brief: clip(brief, 600), Status: "running", Universe: fmt.Sprintf("build-%d", id),
		Files: []string{}, Pictures: []int64{}, MaxSteps: buildMaxSteps, StartedAt: b.Now()}
	run.Refs = b.referencePictures(run.StartedAt)
	b.build.builds = append(b.build.builds, run)
	b.saveBuilds()
	b.launchBuild(ctx, run)
	b.build.mu.Unlock()
	return run, nil
}

// launchBuild runs a build in the background. Callers hold the lock.
func (b *Brain) launchBuild(ctx context.Context, run Build) {
	runCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), buildMaxTime)
	b.build.active, b.build.cancel = run.ID, cancel
	b.Bus.Publish("build", map[string]any{"build": run.ID, "status": "running", "n": run.StepCount, "max": buildMaxSteps})
	b.bg.Add(1)
	go func() {
		defer b.bg.Done()
		defer cancel()
		b.runBuild(runCtx, run)
		b.build.mu.Lock()
		b.build.active, b.build.cancel = 0, nil
		b.build.mu.Unlock()
		b.buildChanged(run.ID, "ended")
	}()
}

// ---------- one run ----------

var buildSchema = json.RawMessage(`{"type":"object","properties":{
 "thought":{"type":"string","maxLength":600},
 "action":{"anyOf":[
 {"type":"object","properties":{"tool":{"const":"list_files"},"path":{"type":"string","maxLength":200}},"required":["tool","path"]},
 {"type":"object","properties":{"tool":{"const":"read_file"},"path":{"type":"string","maxLength":200}},"required":["tool","path"]},
 {"type":"object","properties":{"tool":{"const":"exec"},"command":{"type":"string","maxLength":600}},"required":["tool","command"]},
 {"type":"object","properties":{"tool":{"const":"write_file"},"path":{"type":"string","maxLength":200},"append":{"type":"boolean"},"content":{"type":"string","maxLength":24000}},"required":["tool","path","append","content"]},
 {"type":"object","properties":{"tool":{"const":"screenshot"},"url":{"type":"string","maxLength":300},"width":{"type":"integer","minimum":200,"maximum":2400},"height":{"type":"integer","minimum":200,"maximum":2400},"full_page":{"type":"boolean"},"wait_ms":{"type":"integer","minimum":0,"maximum":10000}},"required":["tool","url","width","height","full_page","wait_ms"]},
 {"type":"object","properties":{"tool":{"const":"view_model"},"path":{"type":"string","maxLength":200},"view":{"enum":["three_quarter","front","side","back","top"]}},"required":["tool","path","view"]},
 {"type":"object","properties":{"tool":{"const":"job"},"job_id":{"type":"string","maxLength":80},"wait_seconds":{"type":"integer","minimum":1,"maximum":60}},"required":["tool","job_id","wait_seconds"]},
 {"type":"object","properties":{"tool":{"const":"kill_job"},"job_id":{"type":"string","maxLength":80}},"required":["tool","job_id"]},
 {"type":"object","properties":{"tool":{"const":"finish"},"summary":{"type":"string","maxLength":1000}},"required":["tool","summary"]}
]}},"required":["thought","action"]}`)

var buildSummarySchema = json.RawMessage(`{"type":"object","properties":{"summary":{"type":"string","maxLength":1000}},"required":["summary"]}`)

// runBuild works the build to its end and then tells the user.
func (b *Brain) runBuild(ctx context.Context, run Build) {
	cfg := b.Cfg.Get()
	pr := &practiceRunner{b: b, cfg: cfg, name: run.Universe}
	err := b.buildWork(ctx, pr, run)
	status, msg := "done", ""
	if err != nil {
		status, msg = "failed", err.Error()
		if ctx.Err() != nil {
			status, msg = "cancelled", "stopped before it was finished"
			if errors.Is(ctx.Err(), context.DeadlineExceeded) {
				msg = "it took longer than the time I allow myself"
			}
		}
	}
	// The files so far, whatever happened: they are what there is to show.
	files := b.buildFiles(context.WithoutCancel(ctx), run.Universe)
	if status == "done" {
		// Saying it is finished is only honest if there is something made.
		cur, _ := b.BuildByID(run.ID)
		switch {
		case len(files) == 0:
			status, msg = "failed", "nothing was built: the universe has no files in it"
		case buildEndedInErrors(cur.Steps):
			status, msg = "failed", fmt.Sprintf("the last %d steps all went wrong, so it is not working", buildErrorRun)
		}
	}
	// Any model in it is drawn from outside, the picture he sees first.
	models, _, _ := b.findModels(context.WithoutCancel(ctx), run.Universe, files, 2)
	done := b.updateBuild(run.ID, func(x *Build) {
		x.Status, x.Error, x.Files, x.FinishedAt = status, msg, files, b.Now()
		x.Pictures = append(x.Pictures, models...)
		x.Models = append(x.Models, models...)
	})
	if len(models) > 0 {
		// The finished model turns on her monitor while the build lingers.
		b.Bus.Publish("build", map[string]any{"build": run.ID, "status": "running", "picture": models[0], "model": true})
	}
	b.buildChanged(run.ID, status)
	b.putAwayOldBuilds(context.WithoutCancel(ctx))
	b.postBuild(done)
}

func (b *Brain) buildWork(ctx context.Context, pr *practiceRunner, run Build) error {
	u := b.Univ
	var steps []store.PracticeStep
	restarted := false
	if len(run.Steps) > 0 {
		// Taken up again: its universe and its steps so far are kept,
		// unless the universe went away meanwhile (the server that held it
		// restarted with the core).
		if _, err := u.ListFiles(ctx, run.Universe, "."); err == nil {
			steps = append(steps, run.Steps...)
		} else {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			restarted = true
			b.updateBuild(run.ID, func(x *Build) { x.Steps, x.StepCount, x.Pictures = nil, 0, []int64{} })
		}
	}
	if len(steps) == 0 {
		if err := u.Create(ctx, run.Universe, "", ""); err != nil {
			if ctx.Err() == nil {
				b.updateBuild(run.ID, func(x *Build) { x.Universe = "" })
			}
			return fmt.Errorf("the universe could not be set up: %w", err)
		}
		if restarted {
			b.recordBuildStep(run.ID, &steps, store.PracticeStep{Phase: "build", N: 1, Tool: "restart", Decision: -1,
				Result: "The app restarted and the universe I was building in was gone, so the build started again from nothing. No files exist yet."})
		}
	}
	lostBefore := false
	cfg := pr.cfg
	system := fmt.Sprintf(`You are %s, building something for %s in a universe: a sealed box with an empty /workspace. It has no network, so nothing can be installed or downloaded, and a page may not load anything from the internet (no CDN, no web fonts, no remote images): everything it needs is in its own files. It has Python 3, Node 22, Go, git, make and jq. Paths are relative to /workspace. Reply only with the JSON asked for.`,
		cfg.CompanionName, cfg.UserName)
	var look []string
	shots := 0
	// What the user gave to build from is shown with the first step and
	// with every look, so what she made is held up against it.
	refs := b.pictureURIs(b.buildRefs(run))
	refNote := ""
	if len(refs) > 0 {
		refNote = fmt.Sprintf("\n\n%s gave you %d reference picture(s) of what to make. They come first among the pictures with your first step and with every screenshot or view_model look. Study them closely before you start: shape, proportions, depth and thickness, the side and back, colours, small details. After each look, compare what you made with them side by side and fix what differs.", cfg.UserName, len(refs))
	}
	first := true
	for n := len(steps) + 1; n <= buildMaxSteps; n++ {
		prompt := fmt.Sprintf(`What %s asked for:
%s%s

How to work. First make a short plan in your thought and write the files: for a web page use plain index.html, style.css and script.js, so it works when opened from a folder. Make it good-looking: a clear layout, a considered colour palette, readable type, spacing, small transitions; and make it work. Serve it with "nohup python3 -m http.server 8000 > /tmp/serve.log 2>&1 &" followed by "sleep 1", then use screenshot on http://localhost:8000 and look at what it really looks like. Test logic you can run with node or python. When something looks or works wrong, fix it and look again. Write files with write_file, never with echo, printf or a heredoc in exec: shell quoting breaks on quotes and newlines. Use exec for short plain commands only. For a 3D model (an object, a piece of furniture, a figure), write it as a shapes JSON file: {"name": "...", "parts": [{"name": "...", "shape": "box|roundedBox|cylinder|cone|sphere", "size": [x, y, z], "radius": r, "position": [x, y, z], "rotation": [x, y, z] in degrees, "color": [r, g, b] from 0 to 1, "roughness": 0-1, "metalness": 0-1}]}, z up, the front facing -y, sizes being the full size along each axis and position the centre; or as OBJ (with an MTL for colours) or STL. Look at it with view_model, which draws it from outside the universe (three_quarter, front, side, back or top), and fix what looks wrong. Do not write your own renderer: when the build ends, the model is drawn for them and they can turn it round in 3D. If screenshot answers with an error, say in your thought that you cannot look at the page, do not keep retrying it, and judge the page by its code and by testing it. write_file writes a whole file (append: true adds to the end of one, for long files in parts). A command that runs long becomes a job: wait for it with job. When it is done and you have looked at it, finish with a short plain summary of what you made and how to use it, and anything that does not work yet.

You may take at most %d steps; this is step %d.

Steps so far:
%s
Choose the next action.`, cfg.UserName, run.Brief, refNote, buildMaxSteps, n, practiceHistory(steps, "build"))
		images := look
		if len(refs) > 0 && (first || len(look) > 0) {
			images = append(append([]string{}, refs...), look...)
		}
		first = false
		var out practiceStepOut
		err := pr.model(ctx, llm.Request{
			Tier: "main", Role: "build", System: system, Schema: buildSchema, MaxTokens: 8000, Temperature: 0.2,
			Messages: []llm.Message{{Role: "user", Content: prompt, Images: images}},
		}, &out)
		look = nil
		if err != nil {
			return fmt.Errorf("a build step failed: %w", err)
		}
		a := out.Action
		step := store.PracticeStep{Phase: "build", N: n, Thought: clip(out.Thought, 600), Tool: a.Tool, Decision: -1}
		if a.Tool == "finish" {
			step.Result = "finished"
			b.recordBuildStep(run.ID, &steps, step)
			b.updateBuild(run.ID, func(x *Build) { x.Summary = strings.TrimSpace(a.Summary) })
			return nil
		}
		args, _ := json.Marshal(a)
		if a.Tool == "write_file" {
			shown := a
			shown.Content = fmt.Sprintf("(%d bytes)", len(a.Content))
			args, _ = json.Marshal(shown)
		}
		step.Args = args
		var res outcome
		var model *Model3D
		if a.Tool == "view_model" {
			text, shot, m := b.viewModel(ctx, run.Universe, a.Path, a.View)
			model = m
			res.text = text
			if strings.HasPrefix(text, "error: ") {
				code := 1
				res.exit = &code
			}
			if shot != nil {
				res.images = []mcp.Image{{Data: base64.StdEncoding.EncodeToString(shot), MimeType: "image/jpeg"}}
			}
		} else {
			res = pr.act(ctx, a)
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		step.Result, step.Exit = res.text, res.exit
		if res.lost {
			// The universe went away under her: make a new empty one once.
			if lostBefore {
				return errors.New("the universe was lost twice while building, so I stopped")
			}
			lostBefore = true
			if err := u.Create(ctx, run.Universe, "", ""); err != nil {
				return fmt.Errorf("the universe was lost and could not be made again: %w", err)
			}
			step.Result = "The universe was lost (the server that held it restarted) and every file in it is gone. It is now a new, empty universe: write all the files again from the start, and start any server again."
			code := 1
			step.Exit = &code
			b.recordBuildStep(run.ID, &steps, step)
			continue
		}
		if len(res.images) > 0 {
			var ids []int64
			var uris []string
			for _, img := range res.images {
				data, derr := base64.StdEncoding.DecodeString(img.Data)
				if derr != nil || len(data) == 0 {
					continue
				}
				uris = append(uris, "data:"+img.MimeType+";base64,"+img.Data)
				if shots < buildMaxShots {
					if kept, kerr := b.keepPicture("build", data, b.Now()); kerr == nil {
						ids = append(ids, kept.ID)
						shots++
					}
				}
			}
			if len(ids) > 0 {
				newest := ids[len(ids)-1]
				isModel := model != nil && b.keepModelFor(newest, model) == nil
				b.updateBuild(run.ID, func(x *Build) {
					x.Pictures = append(x.Pictures, ids...)
					if isModel {
						x.Models = append(x.Models, newest)
					}
				})
				// Her monitor shows the newest picture as it comes; a model
				// turns round on it.
				b.Bus.Publish("build", map[string]any{"build": run.ID, "status": "running", "picture": newest, "model": isModel})
			}
			if cfg.Sees() {
				look = uris
			} else {
				step.Result += "\n(a picture was kept; you cannot see pictures, so judge the page by its code and by testing it)"
			}
		}
		b.recordBuildStep(run.ID, &steps, step)
	}
	// The steps ran out: she writes up what there is.
	var out struct {
		Summary string `json:"summary"`
	}
	err := pr.model(ctx, llm.Request{
		Tier: "main", Role: "build-finish", System: system, Schema: buildSummarySchema, MaxTokens: 1000, Temperature: 0.2,
		Messages: []llm.Message{{Role: "user", Content: fmt.Sprintf("What %s asked for:\n%s\n\nYou have used all your steps. Say plainly what you made and what is not done or not working.\n\nSteps:\n%s", cfg.UserName, run.Brief, practiceHistory(steps, "build"))}},
	}, &out)
	if err != nil {
		return fmt.Errorf("writing up the build failed: %w", err)
	}
	b.updateBuild(run.ID, func(x *Build) { x.Summary = strings.TrimSpace(out.Summary) })
	return nil
}

// buildRefsAtMost is how many reference pictures a build is given.
const buildRefsAtMost = 2

// referencePictures are the pictures the user put in the chat just before
// a build was asked for (the message asking for it included), newest last.
func (b *Brain) referencePictures(at time.Time) []int64 {
	evs, err := b.S.EventsBetween(at.Add(-15*time.Minute), at.Add(time.Minute), "user_msg")
	if err != nil {
		return nil
	}
	var ids []int64
	for _, e := range evs {
		var m struct {
			ImageIDs []int64 `json:"image_ids"`
		}
		if json.Unmarshal(e.Meta, &m) == nil {
			ids = append(ids, m.ImageIDs...)
		}
	}
	if len(ids) > buildRefsAtMost {
		ids = ids[len(ids)-buildRefsAtMost:]
	}
	return ids
}

// buildRefs are a build's reference pictures; a build from before they
// were kept looks them up by when it started.
func (b *Brain) buildRefs(x Build) []int64 {
	if x.Refs != nil {
		return x.Refs
	}
	return b.referencePictures(x.StartedAt)
}

// pictureURIs reads kept pictures as data URIs, leaving out any that are gone.
func (b *Brain) pictureURIs(ids []int64) []string {
	var uris []string
	for _, id := range ids {
		img, ok := b.S.GetImage(id)
		if !ok {
			continue
		}
		data, err := os.ReadFile(img.Path)
		if err != nil {
			continue
		}
		uris = append(uris, "data:image/jpeg;base64,"+base64.StdEncoding.EncodeToString(data))
	}
	return uris
}

// buildErrorRun is how many steps in a row going wrong means the build
// failed, even if she then said it was finished.
const buildErrorRun = 5

// buildEndedInErrors says whether the last steps before the end all went
// wrong: an error, or a command that exited with a failure.
func buildEndedInErrors(steps []store.PracticeStep) bool {
	var work []store.PracticeStep
	for _, s := range steps {
		if s.Tool != "finish" && s.Tool != "restart" {
			work = append(work, s)
		}
	}
	if len(work) < buildErrorRun {
		return false
	}
	for _, s := range work[len(work)-buildErrorRun:] {
		bad := strings.HasPrefix(s.Result, "error") || (s.Exit != nil && *s.Exit != 0)
		if !bad {
			return false
		}
	}
	return true
}

// recordBuildStep adds a step to the build, and tells the app.
func (b *Brain) recordBuildStep(id int64, steps *[]store.PracticeStep, s store.PracticeStep) {
	s.At = b.Now()
	*steps = append(*steps, s)
	kept := s
	kept.Result = shorten(kept.Result, 500)
	b.updateBuild(id, func(x *Build) { x.Steps = append(x.Steps, kept); x.StepCount++ })
	b.Bus.Publish("build", map[string]any{"build": id, "status": "running", "n": s.N, "max": buildMaxSteps, "thought": s.Thought, "tool": s.Tool})
}

// buildFiles lists the files the build made, as the box says.
func (b *Brain) buildFiles(ctx context.Context, name string) []string {
	if name == "" {
		return []string{}
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	res, err := b.Univ.Exec(ctx, name, "find . -type f -not -path './.git/*' -not -path './node_modules/*' -not -name '*.pyc' | sed 's|^\\./||' | sort | head -60")
	if err != nil || res.Code != 0 {
		return []string{}
	}
	files := []string{}
	for _, l := range strings.Split(res.Output, "\n") {
		if l = strings.TrimSpace(l); l != "" {
			files = append(files, l)
		}
	}
	return files
}

// putAwayOldBuilds destroys the universes of all but the newest few
// builds. The newest are left standing so the user can copy files out.
func (b *Brain) putAwayOldBuilds(ctx context.Context) {
	b.build.mu.Lock()
	var old []Build
	if n := len(b.build.builds) - buildKeepBoxes; n > 0 {
		for _, x := range b.build.builds[:n] {
			if x.Universe != "" {
				old = append(old, x)
			}
		}
	}
	b.build.mu.Unlock()
	for _, x := range old {
		dctx, cancel := context.WithTimeout(ctx, 30*time.Second)
		err := b.Univ.Destroy(dctx, x.Universe)
		cancel()
		if err != nil {
			l := strings.ToLower(err.Error())
			if !strings.Contains(l, "no such") && !strings.Contains(l, "not found") {
				b.Log.Printf("build: could not put away %s: %v", x.Universe, err)
				continue
			}
		}
		b.updateBuild(x.ID, func(y *Build) { y.Universe = "" })
	}
}

// buildMessage is what she says in the chat when a build ends. It is put
// together here from what the build recorded, so it claims nothing more.
func buildMessage(userName string, x Build) string {
	var sb strings.Builder
	switch x.Status {
	case "done":
		sb.WriteString("I have finished building it.")
		if x.Summary != "" {
			sb.WriteString(" " + x.Summary)
		}
	case "cancelled":
		sb.WriteString("I stopped building before it was finished (" + x.Error + ").")
		if x.Summary != "" {
			sb.WriteString(" " + x.Summary)
		}
	default:
		sb.WriteString("The build did not work out: " + x.Error + ".")
	}
	if len(x.Files) > 0 {
		sb.WriteString("\n\nFiles:")
		for i, f := range x.Files {
			if i == 12 {
				fmt.Fprintf(&sb, "\n- and %d more", len(x.Files)-12)
				break
			}
			sb.WriteString("\n- " + f)
		}
	}
	if len(x.Pictures) == 0 {
		sb.WriteString("\n\nI have no screenshot of it to show.")
	}
	if x.Universe != "" && len(x.Files) > 0 {
		sb.WriteString("\n\nIt is still in the universe, and nothing has left it. Copy it out when you want it.")
	}
	return sb.String()
}

// postBuild says in the chat that a build has ended, with the last
// screenshots.
func (b *Brain) postBuild(x Build) {
	cfg := b.Cfg.Get()
	pics := x.Pictures
	if len(pics) > 2 {
		pics = pics[len(pics)-2:]
	}
	about := map[string]any{"build_id": x.ID, "image_ids": pics}
	var models []int64
	for _, id := range pics {
		for _, m := range x.Models {
			if id == m {
				models = append(models, id)
			}
		}
	}
	if len(models) > 0 {
		about["image_models"] = models
	}
	meta, _ := json.Marshal(about)
	now := b.Now()
	sess, ok := b.ChatSession()
	if !ok {
		sess = b.startSession(now, "nova", "What I built")
	}
	ev, err := b.S.AddEvent(store.Event{At: now, Kind: "initiative", Actor: cfg.CompanionName, Text: buildMessage(cfg.UserName, x), Importance: 3, Meta: meta, SessionID: sess.ID})
	if err != nil {
		b.Log.Printf("build: posting the result: %v", err)
		return
	}
	b.touch(&sess, now, "")
	b.Bus.Publish("message", ev)
	b.Bus.Publish("sessions", nil)
}

// startBuilding is the workshop.build tool.
func (b *Brain) startBuilding(ctx context.Context, brief string) (any, error) {
	run, err := b.BuildStart(ctx, brief)
	if err != nil {
		return nil, fmt.Errorf("I cannot start building: %w", err)
	}
	return map[string]any{
		"started":  true,
		"build_id": run.ID,
		"brief":    run.Brief,
		"note":     "The build has only just started and runs in the background; nothing is made yet. Say plainly that you have started and will show it in this chat when it is done. Do not describe what it will look like as if it existed.",
	}, nil
}
