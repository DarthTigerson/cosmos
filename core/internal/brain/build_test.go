package brain

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"cosmos/core/internal/llm"
	"cosmos/core/internal/store"
)

type buildRig struct {
	*rig
	u *fakeUniverse
}

// newBuildRig is a rig with a universe, and a model that plays the build
// steps from a script, then finishes.
func newBuildRig(t *testing.T, script []string) *buildRig {
	t.Helper()
	r := &buildRig{rig: newRig(t), u: newFakeUniverse()}
	r.b.Univ = r.u
	r.b.SightDir = t.TempDir()
	r.u.Run = func(cmd string) ExecResult {
		if strings.HasPrefix(cmd, "find ") {
			return ExecResult{Output: "index.html\nstyle.css\nscript.js\n"}
		}
		return ExecResult{Output: "ok"}
	}
	var mu sync.Mutex
	n := 0
	r.fake.Handlers["build"] = func(llm.Request) (string, error) {
		mu.Lock()
		defer mu.Unlock()
		if n >= len(script) {
			return "", fmt.Errorf("ran out of script at call %d", n+1)
		}
		n++
		return script[n-1], nil
	}
	return r
}

func (r *buildRig) wait(t *testing.T) {
	t.Helper()
	for i := 0; i < 500; i++ {
		if r.b.BuildActive() == 0 {
			r.b.bg.Wait()
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("the build never ended")
}

const buildHappy = `{"thought":"plan: a page, a game, serve, look","action":{"tool":"write_file","path":"index.html","append":false,"content":"<h1>game</h1>"}}`

var happyScript = []string{
	buildHappy,
	`{"thought":"serve it","action":{"tool":"exec","command":"nohup python3 -m http.server 8000 > /tmp/serve.log 2>&1 &"}}`,
	`{"thought":"look","action":{"tool":"screenshot","url":"http://localhost:8000","width":1000,"height":700,"full_page":false,"wait_ms":0}}`,
	`{"thought":"it looks right","action":{"tool":"finish","summary":"A small catch-the-star game with a dark sky."}}`,
}

func TestBuildRunsInTheBackgroundAndPostsTheResult(t *testing.T) {
	r := newBuildRig(t, happyScript)
	reply, err := r.b.startBuilding(context.Background(), "a site with a simple game", 0)
	if err != nil {
		t.Fatal(err)
	}
	if m, _ := reply.(map[string]any); m["started"] != true {
		t.Fatalf("reply = %v", reply)
	}
	r.wait(t)
	list := r.b.Builds()
	if len(list) != 1 || list[0].Status != "done" || list[0].StepCount != 4 {
		t.Fatalf("builds = %+v", list)
	}
	x := list[0]
	if len(x.Files) != 3 || len(x.Pictures) != 1 || !strings.Contains(x.Summary, "catch-the-star") {
		t.Fatalf("build = %+v", x)
	}
	if got := r.u.createdAt[0]; got != "build-1||" {
		t.Errorf("universe was made as %q, want a fresh one", got)
	}
	if r.u.files["index.html"] != "<h1>game</h1>" || len(r.u.shots) != 1 {
		t.Errorf("files %v shots %v", r.u.files, r.u.shots)
	}
	if len(r.u.destroyed) != 0 {
		t.Errorf("the universe was put away before the user could copy files out: %v", r.u.destroyed)
	}
	evs, _ := r.b.S.RecentEvents(5, "initiative")
	if len(evs) != 1 || !strings.Contains(evs[0].Text, "catch-the-star") || !strings.Contains(evs[0].Text, "- index.html") || !strings.Contains(string(evs[0].Meta), "image_ids") {
		t.Fatalf("follow-up = %+v", evs)
	}
	if !strings.Contains(evs[0].Text, "nothing has left it") {
		t.Errorf("does not say nothing left the universe: %s", evs[0].Text)
	}
}

func TestBuildRefusesWhenTheUniverseIsNotReady(t *testing.T) {
	r := newBuildRig(t, nil)
	r.u.notReady = errors.New("the universe server is not connected; add it on the Connect screen")
	_, err := r.b.startBuilding(context.Background(), "a page", 0)
	if err == nil || !strings.Contains(err.Error(), "not connected") {
		t.Fatalf("err = %v", err)
	}
	if len(r.b.Builds()) != 0 || len(r.u.created) != 0 {
		t.Error("a build was started anyway")
	}
	r.b.Univ = nil
	if _, err := r.b.BuildStart(context.Background(), "a page"); err == nil {
		t.Error("started with no universe")
	}
	r.b.Univ = r.u
	r.u.notReady = nil
	if _, err := r.b.BuildStart(context.Background(), "  "); err == nil {
		t.Error("started with no brief")
	}
}

func TestBuildOneAtATimeAndCancel(t *testing.T) {
	r := newBuildRig(t, nil)
	release := make(chan struct{})
	r.fake.Handlers["build"] = func(llm.Request) (string, error) {
		<-release
		return buildHappy, nil
	}
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
	}()
	if _, err := r.b.BuildStart(context.Background(), "a page"); err != nil {
		t.Fatal(err)
	}
	if _, err := r.b.BuildStart(context.Background(), "another"); err == nil || !strings.Contains(err.Error(), "already") {
		t.Fatalf("second build: %v", err)
	}
	if v := r.b.HerRoom(); !v.Clarke.Building || v.Clarke.At != "computer" || v.Clarke.Activity != "talking" {
		t.Errorf("she is not at her computer building: %+v", v.Clarke)
	}
	if err := r.b.BuildCancel(); err != nil {
		t.Fatal(err)
	}
	close(release)
	r.wait(t)
	list := r.b.Builds()
	if list[0].Status != "cancelled" || !strings.Contains(list[0].Error, "stopped") {
		t.Fatalf("build = %+v", list[0])
	}
	if err := r.b.BuildCancel(); err == nil {
		t.Error("cancelled a build that was not going")
	}
	if v := r.b.HerRoom(); v.Clarke.Building {
		t.Error("still building after it ended")
	}
	evs, _ := r.b.S.RecentEvents(5, "initiative")
	if len(evs) != 1 || !strings.Contains(evs[0].Text, "stopped building") {
		t.Fatalf("follow-up = %+v", evs)
	}
}

func TestAStuckBuildStopsAndWritesUp(t *testing.T) {
	step := `{"thought":"more","action":{"tool":"exec","command":"false"}}`
	script := []string{}
	for i := 0; i < buildStuckRun+5; i++ {
		script = append(script, step)
	}
	r := newBuildRig(t, script)
	r.u.Run = func(cmd string) ExecResult {
		if strings.HasPrefix(cmd, "find ") {
			return ExecResult{Output: "index.html\n"}
		}
		return ExecResult{Output: "no", Code: 1}
	}
	r.fake.Handlers["build-finish"] = func(llm.Request) (string, error) {
		return `{"summary":"Only half done."}`, nil
	}
	if _, err := r.b.BuildStart(context.Background(), "a page"); err != nil {
		t.Fatal(err)
	}
	r.wait(t)
	x := r.b.Builds()[0]
	if x.Status != "failed" || x.StepCount != buildStuckRun || x.Summary != "Only half done." {
		t.Fatalf("build = %+v", x)
	}
}

func TestABuildHasNoStepLimit(t *testing.T) {
	step := `{"thought":"more","action":{"tool":"exec","command":"ls"}}`
	script := []string{}
	for i := 0; i < 60; i++ {
		script = append(script, step)
	}
	script = append(script, `{"thought":"done","action":{"tool":"finish","summary":"All of it."}}`)
	r := newBuildRig(t, script)
	if _, err := r.b.BuildStart(context.Background(), "a page"); err != nil {
		t.Fatal(err)
	}
	r.wait(t)
	if x := r.b.Builds()[0]; x.Status != "done" || x.StepCount != 61 || x.Summary != "All of it." {
		t.Fatalf("build = %+v", x)
	}
}

func TestBuildFailedSetupIsSaidPlainly(t *testing.T) {
	r := newBuildRig(t, nil)
	r.u.createErr = errors.New("no room")
	if _, err := r.b.BuildStart(context.Background(), "a page"); err != nil {
		t.Fatal(err)
	}
	r.wait(t)
	x := r.b.Builds()[0]
	if x.Status != "failed" || !strings.Contains(x.Error, "no room") || x.Universe != "" {
		t.Fatalf("build = %+v", x)
	}
	evs, _ := r.b.S.RecentEvents(5, "initiative")
	if len(evs) != 1 || !strings.Contains(evs[0].Text, "did not work out") {
		t.Fatalf("follow-up = %+v", evs)
	}
}

func TestBuildOldUniversesArePutAway(t *testing.T) {
	r := newBuildRig(t, nil)
	for i := 0; i < buildKeepBoxes+1; i++ {
		r.fake.Handlers["build"] = func(llm.Request) (string, error) {
			return `{"thought":"done","action":{"tool":"finish","summary":"ok"}}`, nil
		}
		if _, err := r.b.BuildStart(context.Background(), "a page"); err != nil {
			t.Fatal(err)
		}
		r.wait(t)
	}
	if len(r.u.destroyed) != 1 || r.u.destroyed[0] != "build-1" {
		t.Errorf("destroyed = %v", r.u.destroyed)
	}
	list := r.b.Builds()
	if list[0].ID != 4 || list[len(list)-1].Universe != "" {
		t.Errorf("builds = %+v", list)
	}
}

func TestBuildsSurviveARestartAsStopped(t *testing.T) {
	r := newBuildRig(t, nil)
	r.b.S.SetJSON(buildKey, []Build{{ID: 6, Brief: "old", Status: "running"}, {ID: 7, Brief: "x", Status: "running"}})
	list := r.b.Builds()
	if len(list) != 2 || list[0].Status != "interrupted" || list[1].Status != "stopped" {
		t.Fatalf("builds = %+v", list)
	}
	// The universe server never answers: the cut-off build is stopped.
	r.u.notReady = errors.New("down")
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	r.b.ResumeBuild(ctx)
	if got := r.b.Builds()[0].Status; got != "interrupted" && got != "stopped" {
		t.Fatalf("status = %q", got)
	}
}

func TestBuildCutOffByARestartGoesOnFromItsStep(t *testing.T) {
	r := newBuildRig(t, happyScript[2:])
	r.b.S.SetJSON(buildKey, []Build{{ID: 3, Brief: "a game", Status: "running", Universe: "build-3", StepCount: 2,
		Steps: []store.PracticeStep{{Phase: "build", N: 1, Tool: "write_file"}, {Phase: "build", N: 2, Tool: "exec"}}}})
	r.b.ResumeBuild(context.Background())
	r.wait(t)
	list := r.b.Builds()
	if len(list) != 1 || list[0].Status != "done" || list[0].StepCount != 4 {
		t.Fatalf("builds = %+v", list)
	}
	if len(r.u.created) != 0 {
		t.Errorf("a resumed build made a new universe: %v", r.u.created)
	}
	if n := list[0].Steps[2].N; n != 3 {
		t.Errorf("it went on from step %d, want 3", n)
	}
}

func TestBuildToolIsKnownToTheRouter(t *testing.T) {
	if !strings.Contains(stepShapes, `"workshop.build"`) || !strings.Contains(toolHelp, "workshop.build") {
		t.Error("workshop.build is missing from the schema or the help")
	}
}

// scripted plays the model's steps in order, running a hook before a step.
func (r *buildRig) scripted(before func(n int), script []string) {
	var mu sync.Mutex
	n := 0
	r.fake.Handlers["build"] = func(llm.Request) (string, error) {
		mu.Lock()
		defer mu.Unlock()
		if n >= len(script) {
			return "", fmt.Errorf("ran out of script at call %d", n+1)
		}
		n++
		if before != nil {
			before(n)
		}
		return script[n-1], nil
	}
}

func (r *buildRig) lose() {
	r.u.mu.Lock()
	r.u.lost = true
	r.u.mu.Unlock()
}

func TestBuildRecreatesALostUniverseOnce(t *testing.T) {
	r := newBuildRig(t, nil)
	r.scripted(func(n int) {
		if n == 2 {
			r.lose()
		}
	}, []string{buildHappy, buildHappy, buildHappy, `{"thought":"done","action":{"tool":"finish","summary":"A page."}}`})
	if _, err := r.b.BuildStart(context.Background(), "a page"); err != nil {
		t.Fatal(err)
	}
	r.wait(t)
	x := r.b.Builds()[0]
	if x.Status != "done" || len(r.u.created) != 2 {
		t.Fatalf("build = %+v created %v", x, r.u.created)
	}
	if !strings.Contains(x.Steps[1].Result, "every file in it is gone") {
		t.Errorf("step 2 = %q", x.Steps[1].Result)
	}
	if r.u.files["index.html"] == "" {
		t.Error("the files were not written again")
	}
}

func TestBuildFailsPlainlyWhenTheUniverseIsLostTwice(t *testing.T) {
	r := newBuildRig(t, nil)
	r.scripted(func(n int) {
		if n == 2 || n == 4 {
			r.lose()
		}
	}, []string{buildHappy, buildHappy, buildHappy, buildHappy, buildHappy})
	if _, err := r.b.BuildStart(context.Background(), "a page"); err != nil {
		t.Fatal(err)
	}
	r.wait(t)
	x := r.b.Builds()[0]
	if x.Status != "failed" || !strings.Contains(x.Error, "lost twice") {
		t.Fatalf("build = %+v", x)
	}
}

func TestBuildResumeWhenTheUniverseIsGoneStartsFresh(t *testing.T) {
	r := newBuildRig(t, []string{buildHappy, `{"thought":"done","action":{"tool":"finish","summary":"A page."}}`})
	r.lose()
	r.b.S.SetJSON(buildKey, []Build{{ID: 2, Brief: "a game", Status: "running", Universe: "build-2", StepCount: 2, Pictures: []int64{9},
		Steps: []store.PracticeStep{{Phase: "build", N: 1, Tool: "write_file"}, {Phase: "build", N: 2, Tool: "exec"}}}})
	r.b.ResumeBuild(context.Background())
	r.wait(t)
	x := r.b.Builds()[0]
	if x.Status != "done" || len(r.u.created) != 1 {
		t.Fatalf("build = %+v created %v", x, r.u.created)
	}
	if x.Steps[0].Tool != "restart" || x.Steps[0].N != 1 || x.Steps[1].N != 2 || len(x.Pictures) != 0 {
		t.Errorf("steps = %+v pictures %v", x.Steps, x.Pictures)
	}
}

func TestBuildWithNoFilesIsFailedEvenIfFinished(t *testing.T) {
	r := newBuildRig(t, []string{`{"thought":"done","action":{"tool":"finish","summary":"All built."}}`})
	r.u.Run = func(string) ExecResult { return ExecResult{} }
	if _, err := r.b.BuildStart(context.Background(), "a page"); err != nil {
		t.Fatal(err)
	}
	r.wait(t)
	x := r.b.Builds()[0]
	if x.Status != "failed" || !strings.Contains(x.Error, "no files") {
		t.Fatalf("build = %+v", x)
	}
	evs, _ := r.b.S.RecentEvents(5, "initiative")
	if len(evs) != 1 || strings.Contains(evs[0].Text, "finished") || !strings.Contains(evs[0].Text, "did not work out") {
		t.Fatalf("follow-up = %+v", evs)
	}
}

func TestBuildWhoseLastStepsAllFailedIsFailed(t *testing.T) {
	bad := `{"thought":"again","action":{"tool":"read_file","path":"nothing.txt"}}`
	r := newBuildRig(t, []string{buildHappy, bad, bad, bad, bad, bad, `{"thought":"done","action":{"tool":"finish","summary":"All built."}}`})
	if _, err := r.b.BuildStart(context.Background(), "a page"); err != nil {
		t.Fatal(err)
	}
	r.wait(t)
	x := r.b.Builds()[0]
	if x.Status != "failed" || !strings.Contains(x.Error, "all went wrong") {
		t.Fatalf("build = %+v", x)
	}
}

func TestPageShotRoundTrip(t *testing.T) {
	r := newBuildRig(t, nil)
	r.u.files["index.html"] = "<h1>hi</h1>"
	r.u.files["style.css"] = "h1{color:red}"
	r.u.Run = func(cmd string) ExecResult {
		if strings.HasPrefix(cmd, "find ") {
			return ExecResult{Output: "index.html\nstyle.css\n"}
		}
		return ExecResult{}
	}
	sub, unsub := r.b.Bus.Subscribe()
	defer unsub()
	go func() {
		for s := range sub {
			if s.Kind != "page_shot" {
				continue
			}
			d := s.Data.(map[string]any)
			id := d["id"].(int64)
			files, ok := r.b.PageShotFiles(id)
			if !ok || len(files) != 2 || d["page"] != "index.html" || d["width"] != 800 {
				r.b.PageShotDone(id, "", "unexpected request")
				return
			}
			r.b.PageShotDone(id, "data:image/png;base64,aGVsbG8=", "")
			return
		}
	}()
	shot, err := r.b.RenderPage(context.Background(), r.u, "build-1", ShotOptions{URL: "http://localhost:8000", Width: 800, Height: 600})
	if err != nil || len(shot.Images) != 1 || shot.Images[0].MimeType != "image/png" || shot.Images[0].Data != "aGVsbG8=" {
		t.Fatalf("shot = %+v err %v", shot, err)
	}
	if _, err := r.b.RenderPage(context.Background(), r.u, "build-1", ShotOptions{URL: "http://localhost:8000/missing.html"}); err == nil {
		t.Error("a page that is not there was drawn")
	}
}

func TestPageOf(t *testing.T) {
	for in, want := range map[string]string{"http://localhost:8000": "index.html", "http://localhost:8000/": "index.html", "http://localhost:8000/play.html?x=1": "play.html", "http://localhost:8000/docs/": "docs/index.html", "http://localhost:8000/../etc": "etc/index.html"} {
		if got := pageOf(in); got != want {
			t.Errorf("pageOf(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestWhatHeSaysWhileSheBuildsGoesIntoTheBuild(t *testing.T) {
	r := newBuildRig(t, nil)
	step := make(chan string)
	next := make(chan struct{})
	n := 0
	r.fake.Handlers["build"] = func(q llm.Request) (string, error) {
		step <- q.Messages[len(q.Messages)-1].Content
		<-next
		n++
		if n == 2 {
			return `{"thought":"done","action":{"tool":"finish","summary":"An iMac."}}`, nil
		}
		return buildHappy, nil
	}
	if _, err := r.b.startBuilding(context.Background(), "a yellow iMac", 0); err != nil {
		t.Fatal(err)
	}
	if first := <-step; strings.Contains(first, "While you were building") {
		t.Fatal("nothing was said yet")
	}
	out, err := r.b.startBuilding(context.Background(), "the stand is wrong and the back logo should be flat", 0)
	if err != nil {
		t.Fatal(err)
	}
	if m := out.(map[string]any); m["added_to_running_build"] != true {
		t.Fatalf("a second ask should go into the running build: %v", m)
	}
	next <- struct{}{}
	second := <-step
	if !strings.Contains(second, "While you were building") || !strings.Contains(second, "the back logo should be flat") {
		t.Fatalf("the build was not told:\n%s", second)
	}
	next <- struct{}{}
	r.wait(t)
	if list := r.b.Builds(); len(list) != 1 || len(list[0].Notes) != 1 {
		t.Fatalf("one build with one note: %+v", list)
	}
}

func TestABuildPlansFirstWithWhatSheKnows(t *testing.T) {
	r := newBuildRig(t, nil)
	r.b.S.AddMemory(store.Memory{Kind: "read", Category: "book", Content: "Gambetta says a 3D object is modelled from simple shapes placed by coordinates, so touching parts must share a face.", Source: "Read in Computer Graphics From Scratch by Gabriel Gambetta, chapter 10", Importance: 3})
	r.b.S.AddMemory(store.Memory{Kind: "learned", Category: "research", Content: "The iMac 24-inch is 54.7 cm wide and 46.1 cm tall with its stand.", Importance: 2})
	r.b.S.AddMemory(store.Memory{Kind: "fact", Category: "personal", Content: "Thomas likes yellow model iMacs.", Importance: 3})
	r.b.S.AddMemory(store.Memory{Kind: "read", Category: "book", Content: "Habits compound over time like interest.", Source: "Read in Atomic Habits", Importance: 3})
	var prompts []string
	r.fake.Handlers["build"] = func(q llm.Request) (string, error) {
		prompts = append(prompts, q.Messages[len(q.Messages)-1].Content)
		switch len(prompts) {
		case 1:
			return `{"thought":"plan","action":{"tool":"write_file","path":"plan.md","append":false,"content":"- body: roundedBox size [54.7, 1.2, 41] centre z 30"}}`, nil
		case 2:
			return buildHappy, nil
		}
		return `{"thought":"done","action":{"tool":"finish","summary":"An iMac."}}`, nil
	}
	if _, err := r.b.BuildStart(context.Background(), "a 3D model of a yellow iMac"); err != nil {
		t.Fatal(err)
	}
	r.wait(t)
	first := prompts[0]
	if !strings.Contains(first, "touching parts must share a face") || !strings.Contains(first, "Computer Graphics From Scratch") || !strings.Contains(first, "54.7 cm wide") {
		t.Fatalf("what she knows did not reach the build:\n%s", first)
	}
	if strings.Contains(first, "Thomas likes yellow") || strings.Contains(first, "Habits compound") {
		t.Fatalf("only her reading and research on the topic belong here:\n%s", first)
	}
	if !strings.Contains(first, "Your next action is write_file plan.md") {
		t.Fatalf("the first step should be told to plan:\n%s", first)
	}
	if !strings.Contains(prompts[1], "Your plan (plan.md)") || !strings.Contains(prompts[1], "body: roundedBox size [54.7, 1.2, 41]") {
		t.Fatalf("later steps should be shown the plan:\n%s", prompts[1])
	}
}

func TestABuildStopsAtTheLimitSheGaveIt(t *testing.T) {
	r := newBuildRig(t, nil)
	defer func(tick, step time.Duration) { buildClockTick, buildClockStep = tick, step }(buildClockTick, buildClockStep)
	buildClockTick, buildClockStep = time.Millisecond, time.Minute
	release := make(chan struct{})
	r.fake.Handlers["build"] = func(llm.Request) (string, error) {
		<-release
		return "", errors.New("stopped")
	}
	defer close(release)
	if _, err := r.b.startBuilding(context.Background(), "a page", 2); err != nil {
		t.Fatal(err)
	}
	x := r.b.Builds()[0]
	r.b.S.Set("state", "asleep")
	if x.LimitMin != 120 {
		t.Fatalf("limit = %d", x.LimitMin)
	}
	// Asleep, none of it counts.
	r.b.S.Set("state", "asleep")
	time.Sleep(50 * time.Millisecond)
	if r.b.BuildActive() == 0 {
		t.Fatal("asleep, the build should wait")
	}
	r.b.S.Set("state", "awake")
	r.wait(t)
	if b := r.b.Builds()[0]; b.Status != "cancelled" || !strings.Contains(b.Error, "time limit") {
		t.Fatalf("build = %+v", b)
	}
}

func TestSheCanSetAndTakeAwayALimit(t *testing.T) {
	r := newBuildRig(t, nil)
	release := make(chan struct{})
	r.fake.Handlers["build"] = func(llm.Request) (string, error) {
		<-release
		return buildHappy, nil
	}
	if _, err := r.b.startBuilding(context.Background(), "a page", 0); err != nil {
		t.Fatal(err)
	}
	if x := r.b.Builds()[0]; x.LimitMin != 0 {
		t.Fatalf("no limit was asked for: %d", x.LimitMin)
	}
	for _, c := range []struct {
		hours float64
		want  int
	}{{24, 1440}, {1000, 7 * 24 * 60}, {0.01, 15}, {0, 0}} {
		res, err := r.b.limitBuilding(c.hours)
		if err != nil {
			t.Fatal(err)
		}
		if x := r.b.Builds()[0]; x.LimitMin != c.want {
			t.Fatalf("hours %v: limit = %d, want %d (%v)", c.hours, x.LimitMin, c.want, res)
		}
	}
	if !strings.Contains(r.b.buildNow(), "no time limit") {
		t.Fatalf("room note = %s", r.b.buildNow())
	}
	r.b.BuildCancel()
	close(release)
	r.wait(t)
}

func TestSheKnowsWhatSheIsBuildingAndCanStopIt(t *testing.T) {
	r := newBuildRig(t, nil)
	release := make(chan struct{})
	r.fake.Handlers["build"] = func(llm.Request) (string, error) {
		<-release
		return buildHappy, nil
	}
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
	}()
	if strings.Contains(r.b.roomNote(), "You are building") {
		t.Fatal("nothing is being built yet")
	}
	if _, err := r.b.BuildStart(context.Background(), "a yellow iMac"); err != nil {
		t.Fatal(err)
	}
	if note := r.b.roomNote(); !strings.Contains(note, "You are building something right now") || !strings.Contains(note, "a yellow iMac") {
		t.Fatalf("she should know what she is building:\n%s", note)
	}
	out, err := r.b.stopBuilding()
	if err != nil || out.(map[string]any)["stopped"] != true {
		t.Fatalf("stop: %v %v", out, err)
	}
	close(release)
	r.wait(t)
	if b := r.b.Builds()[0]; b.Status != "cancelled" {
		t.Fatalf("build = %+v", b)
	}
	if out, _ := r.b.stopBuilding(); out.(map[string]any)["stopped"] != false {
		t.Fatal("there is nothing to stop now")
	}
}

// keptUniverse keeps its files when a new universe is made, as the old
// build's own universe would.
type keptUniverse struct{ *fakeUniverse }

func (k keptUniverse) Create(_ context.Context, name, _, _ string) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.created = append(k.created, name)
	return nil
}

func TestImprovingABuildStartsFromItsFilesAndItsReview(t *testing.T) {
	r := newBuildRig(t, happyScript)
	r.b.Univ = keptUniverse{r.u}
	if _, err := r.b.BuildStart(context.Background(), "a yellow iMac"); err != nil {
		t.Fatal(err)
	}
	r.wait(t)
	first := r.b.Builds()[0]
	r.u.WriteFile(context.Background(), first.Universe, "plan.md", "- chin: 3 cm", false)
	r.b.S.SetJSON(claudeKey, []ClaudeTalk{{ID: 1, BuildID: first.ID, Status: "done", Lines: []ClaudeLine{
		{Who: "her", Text: "what is off?"},
		{Who: "claude", Text: "Chin too short by about 4 cm. Stand is thin flat plate."},
	}}})
	if note := r.b.roomNote(); !strings.Contains(note, "Chin too short by about 4 cm") || !strings.Contains(note, "workshop.improve") {
		t.Fatalf("she should know what Claude said of her newest build:\n%s", note)
	}

	var prompt string
	r.fake.Handlers["build"] = func(q llm.Request) (string, error) {
		if prompt == "" {
			prompt = q.Messages[len(q.Messages)-1].Content
		}
		return `{"thought":"done","action":{"tool":"finish","summary":"Taller chin."}}`, nil
	}
	out, err := r.b.improveBuilding(context.Background(), "make the chin taller", 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if m := out.(map[string]any); m["improves"] != first.ID {
		t.Fatalf("improve: %v", m)
	}
	r.wait(t)
	next := r.b.Builds()[0]
	if next.From != first.ID {
		t.Fatalf("build = %+v", next)
	}
	if note := r.b.roomNote(); !strings.Contains(note, "build 1 (done)") || !strings.Contains(note, "build 2 (done)") || !strings.Contains(note, "Claude's review of build 1") {
		t.Fatalf("she should know her builds and which one Claude reviewed:\n%s", note)
	}
	if _, err := r.b.improveBuilding(context.Background(), "go back to the first", 7, 0); err == nil {
		t.Fatal("there is no build 7")
	}
	if !strings.Contains(prompt, "Do not start over") || !strings.Contains(prompt, "Chin too short by about 4 cm") || !strings.Contains(prompt, "A small catch-the-star game") {
		t.Fatalf("the build should start from the old one and its review:\n%s", prompt)
	}
	if !strings.Contains(prompt, "Brought over the files of build 1") || !strings.Contains(prompt, "plan.md") {
		t.Fatalf("the files should come over:\n%s", prompt)
	}
	if !strings.Contains(prompt, "Your plan (plan.md)") {
		t.Fatalf("the carried plan should be shown, not a new one asked for:\n%s", prompt)
	}
}

func TestAnImprovedBuildKeepsTheReferencePictures(t *testing.T) {
	r := newBuildRig(t, nil)
	r.b.Univ = keptUniverse{r.u}
	r.fake.Handlers["build"] = func(llm.Request) (string, error) {
		return `{"thought":"done","action":{"tool":"finish","summary":"An iMac."}}`, nil
	}
	r.u.WriteFile(context.Background(), "", "imac.json", "{}", false)
	r.b.BuildStart(context.Background(), "a yellow iMac")
	r.wait(t)
	r.b.updateBuild(1, func(x *Build) { x.Refs = []int64{178} })
	// A second round that went another way, without the picture.
	r.b.BuildStart(context.Background(), "a silver iMac")
	r.wait(t)
	if _, err := r.b.improveBuilding(context.Background(), "fix the chin", 0, 0); err != nil {
		t.Fatal(err)
	}
	r.wait(t)
	if x := r.b.Builds()[0]; x.From != 2 || len(x.Refs) != 1 || x.Refs[0] != 178 {
		t.Fatalf("the reference picture should come along: %+v", x)
	}
}
