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

	"cosmos/core/internal/config"
	"cosmos/core/internal/llm"
	"cosmos/core/internal/mcp"
	"cosmos/core/internal/store"
)

// She can build things for the user in a universe, from the chat. The
// router tool workshop.build starts a run in the background: a fresh,
// empty universe, and a bounded loop of plan, write files, serve, look
// at it, fix. When it ends she says so in the chat with a short summary,
// the files and the screenshots. Nothing leaves the universe by itself;
// only the user can copy files out. A build has no step limit, and a time
// limit only when she gives it one (workshop.limit, up to a week): it goes
// until she finishes it, she or the user stops it, its time is up, or it
// is stuck.

const (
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
	Refs []int64 `json:"refs,omitempty"`
	// From is the build this one improves, whose files it starts from.
	From int64 `json:"from,omitempty"`
	// Notes are what the user said about it while it was being built.
	Notes     []BuildNote          `json:"notes,omitempty"`
	Steps     []store.PracticeStep `json:"steps"`
	StepCount int                  `json:"step_count"`
	// LimitMin is the time limit she gave it, in minutes of her awake
	// time; 0 is none. SpentSec is the awake time it has had so far.
	LimitMin   int       `json:"limit_min,omitempty"`
	SpentSec   int64     `json:"spent_sec,omitempty"`
	MaxSteps   int       `json:"max_steps,omitempty"` // only on builds from when there was a limit
	StartedAt  time.Time `json:"started_at"`
	FinishedAt time.Time `json:"finished_at"`
}

// BuildNote is something the user said while a build was going, taken in
// from its next step.
type BuildNote struct {
	At   time.Time `json:"at"`
	Text string    `json:"text"`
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

// BuildNote gives the build that is going what the user just said about
// it, to take in from its next step.
func (b *Brain) BuildNote(text string) (Build, error) {
	text = strings.TrimSpace(text)
	id := b.BuildActive()
	if id == 0 {
		return Build{}, errors.New("no build is going")
	}
	if text == "" {
		return Build{}, errors.New("there is nothing to tell the build")
	}
	run := b.updateBuild(id, func(x *Build) {
		x.Notes = append(x.Notes, BuildNote{At: b.Now(), Text: clip(text, 600)})
	})
	return run, nil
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
	return b.buildStart(ctx, brief, 0)
}

// buildStart begins a build, from nothing or from the files of build from.
func (b *Brain) buildStart(ctx context.Context, brief string, from int64) (Build, error) {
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
		Files: []string{}, Pictures: []int64{}, StartedAt: b.Now()}
	run.Refs = b.referencePictures(run.StartedAt)
	if from != 0 {
		run.From = from
		// What it was built from still holds: the reference pictures of
		// the build it improves, or else of the newest build that had any
		// (an earlier round of the same thing that went another way).
		for i := len(b.build.builds) - 1; i >= 0 && len(run.Refs) == 0; i-- {
			if x := b.build.builds[i]; x.ID == from {
				run.Refs = x.Refs
			}
		}
		for i := len(b.build.builds) - 1; i >= 0 && len(run.Refs) == 0; i-- {
			if x := b.build.builds[i]; b.Now().Sub(x.StartedAt) < 24*time.Hour {
				run.Refs = x.Refs
			}
		}
	}
	b.build.builds = append(b.build.builds, run)
	b.saveBuilds()
	b.launchBuild(ctx, run)
	b.build.mu.Unlock()
	return run, nil
}

// launchBuild runs a build in the background. Callers hold the lock.
func (b *Brain) launchBuild(ctx context.Context, run Build) {
	runCtx, stop := context.WithCancelCause(context.WithoutCancel(ctx))
	cancel := func() { stop(context.Canceled) }
	b.build.active, b.build.cancel = run.ID, cancel
	// Her limit, when she gave one, counts only the time she is awake:
	// asleep, the build waits. It is read each tick, so she can change it.
	go func() {
		spent := time.Duration(run.SpentSec) * time.Second
		saved := spent
		for {
			select {
			case <-runCtx.Done():
				return
			case <-time.After(buildClockTick):
			}
			if b.S.Get("state") == "asleep" {
				continue
			}
			spent += buildClockStep
			var cur Build
			if spent-saved >= time.Minute {
				saved = spent
				cur = b.updateBuild(run.ID, func(x *Build) { x.SpentSec = int64(spent / time.Second) })
			} else {
				cur, _ = b.BuildByID(run.ID)
			}
			if cur.LimitMin > 0 && spent >= time.Duration(cur.LimitMin)*time.Minute {
				b.updateBuild(run.ID, func(x *Build) { x.SpentSec = int64(spent / time.Second) })
				stop(context.DeadlineExceeded)
				return
			}
		}
	}()
	b.Bus.Publish("build", map[string]any{"build": run.ID, "status": "running", "n": run.StepCount})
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
 {"type":"object","properties":{"tool":{"const":"open_three_workshop"}},"required":["tool"]},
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
			if errors.Is(context.Cause(ctx), context.DeadlineExceeded) {
				msg = "it reached the time limit I gave it"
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
	cur, _ := b.BuildByID(run.ID)
	models, _, _ := b.findModels(context.WithoutCancel(ctx), run.Universe, builtModels(files, cur.Steps), 1)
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
	b.buildFelt(status, briefTitle(run.Brief))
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
		err := u.Create(ctx, run.Universe, "", "")
		if err != nil && strings.Contains(strings.ToLower(err.Error()), "already exists") && ctx.Err() == nil {
			// A box of this name is left from an earlier try that never got
			// going: it is this build's own, so clear it and start fresh.
			b.Log.Printf("build: %s was left from before; making it again", run.Universe)
			if derr := u.Destroy(ctx, run.Universe); derr == nil || errors.Is(derr, ErrNoUniverse) {
				err = u.Create(ctx, run.Universe, "", "")
			}
		}
		if err != nil {
			if ctx.Err() == nil {
				b.updateBuild(run.ID, func(x *Build) { x.Universe = "" })
			}
			return fmt.Errorf("the universe could not be set up: %w", err)
		}
		if restarted {
			b.recordBuildStep(run.ID, &steps, store.PracticeStep{Phase: "build", N: 1, Tool: "restart", Decision: -1,
				Result: "The app restarted and the universe I was building in was gone, so the build started again from nothing. No files exist yet."})
		}
		if run.From != 0 {
			b.recordBuildStep(run.ID, &steps, store.PracticeStep{Phase: "build", N: len(steps) + 1, Tool: "carry", Decision: -1,
				Result: b.carryBuild(ctx, run)})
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
	// What she knows that bears on it (her books, what she looked up) is
	// brought to the desk, chosen once for the brief.
	know := b.buildKnowledge(run.Brief) + b.buildFromNote(cfg, run)
	first := true
	for n := len(steps) + 1; !buildStuck(steps); n++ {
		plan := b.buildPlan(ctx, run.Universe)
		prompt := fmt.Sprintf(`What %s asked for:
%s%s%s

%s

How to work. Write the files: for a web page use plain index.html, style.css and script.js, so it works when opened from a folder. Make it good-looking: a clear layout, a considered colour palette, readable type, spacing, small transitions; and make it work. Serve it with "nohup python3 -m http.server 8000 > /tmp/serve.log 2>&1 &" followed by "sleep 1", then use screenshot on http://localhost:8000 and look at what it really looks like. Test logic you can run with node or python. When something looks or works wrong, fix it and look again. Write files with write_file, never with echo, printf or a heredoc in exec: shell quoting breaks on quotes and newlines. Use exec for short plain commands only. For a reference-based prop, custom outline, animated object or Three.js request, use open_three_workshop. It supplies offline Three.js, a modelling lesson, a runnable example and a pose exporter. Use its Y-up convention. For a simple static 3D model you can also write a shapes JSON file: {"name": "...", "parts": [{"name": "...", "shape": "box|roundedBox|cylinder|cone|sphere", "size": [x, y, z], "radius": r, "position": [x, y, z], "rotation": [x, y, z] in degrees, "color": [r, g, b] from 0 to 1, "roughness": 0-1, "metalness": 0-1}]}, z up, the front facing -y, sizes being the full size along each axis and position the centre; or as OBJ (with an MTL for colours) or STL. Look at it with view_model, which draws it from outside the universe (three_quarter, front, side, back or top), and fix what looks wrong. For static models the viewer lets them turn the model around. For animation deliver a working Three.js page and use OBJ for pose previews. If screenshot answers with an error, say in your thought that you cannot look at the page, do not keep retrying it, and judge the page by its code and by testing it. write_file writes a whole file (append: true adds to the end of one, for long files in parts). A command that runs long becomes a job: wait for it with job. When it is done and you have looked at it, finish with a short plain summary of what you made and how to use it, and anything that does not work yet.

%s Finish only when it is done and you have looked at it. This is step %d.

Steps so far:
%s%s
Choose the next action.`, cfg.UserName, run.Brief, refNote, know, plan, b.buildLimitNote(run.ID), n, practiceHistory(steps, "build"), b.buildNotesNote(cfg, run.ID))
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
		if a.Tool == "open_three_workshop" {
			res = pr.openThreeWorkshop(ctx)
		} else if a.Tool == "view_model" {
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
	// Stuck: she writes up what there is.
	var out struct {
		Summary string `json:"summary"`
	}
	err := pr.model(ctx, llm.Request{
		Tier: "main", Role: "build-finish", System: system, Schema: buildSummarySchema, MaxTokens: 1000, Temperature: 0.2,
		Messages: []llm.Message{{Role: "user", Content: fmt.Sprintf("What %s asked for:\n%s\n\nThe last %d steps all went wrong, so you are stopping here. Say plainly what you made and what is not done or not working.\n\nSteps:\n%s", cfg.UserName, run.Brief, buildStuckRun, practiceHistory(steps, "build"))}},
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

// A build's time limit is counted every buildClockTick, and may be up to
// buildMaxLimit. buildClockStep is the time each tick counts (a test
// makes it count faster).
var buildClockTick, buildClockStep = 5 * time.Second, 5 * time.Second

const buildMaxLimit = 7 * 24 * time.Hour

// setBuildLimit gives a build a time limit of hours of her awake time, or
// none for 0. It is kept within a quarter of an hour and a week.
func (b *Brain) setBuildLimit(id int64, hours float64) Build {
	m := 0
	if hours > 0 {
		d := time.Duration(hours * float64(time.Hour))
		m = int(max(15*time.Minute, min(d, buildMaxLimit)) / time.Minute)
	}
	return b.updateBuild(id, func(x *Build) { x.LimitMin = m })
}

// buildLimitWords says a build's limit as she would.
func buildLimitWords(x Build) string {
	if x.LimitMin <= 0 {
		return "It has no time limit: it goes until you finish it."
	}
	limit := time.Duration(x.LimitMin) * time.Minute
	left := limit - time.Duration(x.SpentSec)*time.Second
	return fmt.Sprintf("You gave it a time limit of %s of your awake time; about %s of it is left.", durationWords(limit), durationWords(max(0, left)))
}

func (b *Brain) buildLimitNote(id int64) string {
	x, _ := b.BuildByID(id)
	return buildLimitWords(x) + " There is no limit on steps."
}

// durationWords is a length of time in round words.
func durationWords(d time.Duration) string {
	switch {
	case d >= 48*time.Hour:
		return fmt.Sprintf("%.0f days", d.Hours()/24)
	case d >= 2*time.Hour:
		return fmt.Sprintf("%.0f hours", d.Hours())
	case d >= time.Hour:
		return fmt.Sprintf("%.1f hours", d.Hours())
	default:
		return fmt.Sprintf("%d minutes", int(d.Minutes()))
	}
}

// limitBuilding is the workshop.limit tool.
func (b *Brain) limitBuilding(hours float64) (any, error) {
	id := b.BuildActive()
	if id == 0 {
		return map[string]any{"set": false, "note": "You have no build going, so there is nothing to give a limit. Say so plainly; a limit can be given when one starts."}, nil
	}
	x := b.setBuildLimit(id, hours)
	return map[string]any{"set": true, "build_id": id, "limit": buildLimitWords(x)}, nil
}

// buildStuckRun is how many steps in a row going wrong stops a build: with
// no limit, it is what keeps one that cannot get anywhere from going forever.
const buildStuckRun = 12

func buildStuck(steps []store.PracticeStep) bool { return lastStepsWrong(steps, buildStuckRun) }

// buildEndedInErrors says whether the last steps before the end all went
// wrong: an error, or a command that exited with a failure.
func buildEndedInErrors(steps []store.PracticeStep) bool { return lastStepsWrong(steps, buildErrorRun) }

func lastStepsWrong(steps []store.PracticeStep, run int) bool {
	var work []store.PracticeStep
	for _, s := range steps {
		if s.Tool != "finish" && s.Tool != "restart" {
			work = append(work, s)
		}
	}
	if len(work) < run {
		return false
	}
	for _, s := range work[len(work)-run:] {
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
	b.Bus.Publish("build", map[string]any{"build": id, "status": "running", "n": s.N, "thought": s.Thought, "tool": s.Tool})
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
			if !errors.Is(err, ErrNoUniverse) && !strings.Contains(l, "no such") && !strings.Contains(l, "not found") {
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

// stopBuilding is the workshop.stop tool.
func (b *Brain) stopBuilding() (any, error) {
	id := b.BuildActive()
	if id == 0 {
		return map[string]any{"stopped": false, "note": "You have no build going, so there is nothing to stop. Say so plainly."}, nil
	}
	if err := b.BuildCancel(); err != nil {
		return nil, err
	}
	return map[string]any{"stopped": true, "build_id": id, "note": "The build is stopping; what was made so far is kept, and a short note on where it got to follows in this chat."}, nil
}

// buildNow tells her about the build she has going, for the room note.
func (b *Brain) buildNow() string {
	id := b.BuildActive()
	if id == 0 {
		return b.lastBuildNote()
	}
	x, ok := b.BuildByID(id)
	if !ok {
		return ""
	}
	user := b.Cfg.Get().UserName
	out := fmt.Sprintf("\nYou are building something right now, at your computer, in the background: %s. It is at step %d. %s", clip(x.Brief, 200), x.StepCount, buildLimitWords(x))
	for i := len(x.Steps) - 1; i >= 0; i-- {
		if t := strings.TrimSpace(x.Steps[i].Thought); t != "" {
			out += " Your last step: " + clip(t, 200)
			break
		}
	}
	if len(x.Notes) > 0 {
		out += fmt.Sprintf(" %s's notes on it (%d) are part of it.", user, len(x.Notes))
	}
	return out + " When " + user + " asks for changes to it, they go into this build; when they ask you to stop it, stop it with workshop.stop; you can set, change or take away its time limit with workshop.limit. You will show it in this chat when it is done."
}

// startBuilding is the workshop.build tool. While a build is going, what
// they ask for goes into that one instead: fixes, changes, more detail.
func (b *Brain) startBuilding(ctx context.Context, brief string, hours float64) (any, error) {
	if b.BuildActive() != 0 {
		if run, err := b.BuildNote(brief); err == nil {
			if hours > 0 {
				run = b.setBuildLimit(run.ID, hours)
			}
			return map[string]any{
				"added_to_running_build": true,
				"build_id":               run.ID,
				"steps_so_far":           run.StepCount,
				"limit":                  buildLimitWords(run),
				"note":                   "You are already building it. What they said has gone into that build, which takes it in from its next step; no new build was started. Say plainly that you are working it in now, and that you will show it in this chat when it is done.",
			}, nil
		}
	}
	run, err := b.BuildStart(ctx, brief)
	if err != nil {
		return nil, fmt.Errorf("I cannot start building: %w", err)
	}
	run = b.setBuildLimit(run.ID, hours)
	return map[string]any{
		"started":  true,
		"build_id": run.ID,
		"brief":    run.Brief,
		"limit":    buildLimitWords(run),
		"note":     "The build has only just started and runs in the background; nothing is made yet. Say plainly that you have started and will show it in this chat when it is done. Do not describe what it will look like as if it existed.",
	}, nil
}

// buildNotesNote is what the user said while the build was going, for its
// steps to take in.
func (b *Brain) buildNotesNote(cfg config.Config, id int64) string {
	cur, ok := b.BuildByID(id)
	if !ok || len(cur.Notes) == 0 {
		return ""
	}
	var sb strings.Builder
	fmt.Fprintf(&sb, "\n\nWhile you were building, %s told you (oldest first). This comes before the brief where they differ; work each point in, then look again to check it:\n", cfg.UserName)
	for _, n := range cur.Notes {
		fmt.Fprintf(&sb, "- at %s: %s\n", n.At.Format("15:04"), n.Text)
	}
	return strings.TrimRight(sb.String(), "\n")
}

// buildPlanMax is how much of plan.md each step is shown.
const buildPlanMax = 6000

// buildPlan is the plan she wrote in plan.md, shown to every step; before
// there is one, what the first step must do.
func (b *Brain) buildPlan(ctx context.Context, universe string) string {
	text, err := b.Univ.ReadFile(ctx, universe, "plan.md")
	if err != nil || strings.TrimSpace(text) == "" {
		return `Before anything else, plan. Your next action is write_file plan.md, and nothing is built until it exists. Use what you know (above) and the reference pictures. In it:
- What it is and what matters most about it, in a sentence or two.
- For a 3D model: every part, one line each: name, shape, size [x, y, z] in one unit (Three.js uses y up, shapes JSON uses z up with the front facing -y), the centre position, its colour, and what it touches and where (for example "neck: top meets the back of the body at z 1.9"). Check that touching parts really meet: an upright part’s top is its centre height plus half its height.
- For a page, game or tool: the sections or screens, what each does, the files, and how you will test it.
- The order you will build in, and for each part how you will check it (which view_model view, or which test), against the reference where there is one.
Keep it short and concrete: numbers, not adjectives.`
	}
	if len(text) > buildPlanMax {
		text = text[:buildPlanMax] + "\n(cut short)"
	}
	return "Your plan (plan.md). Build by it, part by part. When a look or a test shows the plan is wrong (a size, a position, a part that does not meet the next), fix plan.md first, then the files. Mark parts done in it as you finish them:\n" + strings.TrimSpace(text)
}

// What she knows goes to the desk in two parts: facts about the thing
// itself, from what she looked up, and how to make it, from her books.
const (
	buildFactsAtMost = 4
	buildCraftAtMost = 6
)

// build3D says whether a brief asks for a 3D model.
func build3D(brief string) bool {
	t := " " + norm(brief) + " "
	for _, w := range []string{" three js ", " threejs ", " 3d ", " model ", " shapes ", " furniture ", " figure ", " sculpt", " mesh ", " stl ", " obj "} {
		if strings.Contains(t, w) {
			return true
		}
	}
	return false
}

// buildKnowledge is what she knows that bears on a brief: what she looked
// up about the thing, and notes from the books she read (and her own views
// of them) on how such a thing is made.
func (b *Brain) buildKnowledge(brief string) string {
	mems, err := b.S.Memories()
	if err != nil {
		return ""
	}
	facts, craft := []store.Memory{}, []store.Memory{}
	for _, m := range mems {
		switch {
		case m.Kind == "learned":
			facts = append(facts, m)
		case m.Kind == "read" || (m.Kind == "view" && isBookMemory(m)):
			craft = append(craft, m)
		}
	}
	craftQuery := brief
	if build3D(brief) {
		// Only the craft: the brief's own words ("model", "build") would
		// bring notes on data models and build tools.
		craftQuery = "3D modelling of an object from simple shapes: proportions, coordinates, geometry, transforms, meshes, rounded edges and curves, held up against a reference picture"
	}
	facts = b.rank(onTopic(facts, brief), brief, b.Now(), buildFactsAtMost)
	craft = b.rank(onTopic(craft, craftQuery), craftQuery, b.Now(), buildCraftAtMost)
	if len(facts)+len(craft) == 0 {
		return ""
	}
	lines := []string{"\n\nWhat you know that bears on this. Use it in your plan and your work:"}
	for _, m := range facts {
		lines = append(lines, "- "+m.Content+" (you looked it up)")
	}
	for _, m := range craft {
		lines = append(lines, "- "+m.Content+" ("+strings.TrimPrefix(m.Source, "Read in ")+")")
	}
	return strings.Join(lines, "\n")
}
