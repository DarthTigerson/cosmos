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
	reply, err := r.b.startBuilding(context.Background(), "a site with a simple game")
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
	_, err := r.b.startBuilding(context.Background(), "a page")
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

func TestBuildStepLimitForcesAWriteUp(t *testing.T) {
	step := `{"thought":"more","action":{"tool":"exec","command":"ls"}}`
	script := []string{}
	for i := 0; i < buildMaxSteps; i++ {
		script = append(script, step)
	}
	r := newBuildRig(t, script)
	r.fake.Handlers["build-finish"] = func(llm.Request) (string, error) {
		return `{"summary":"Only half done."}`, nil
	}
	if _, err := r.b.BuildStart(context.Background(), "a page"); err != nil {
		t.Fatal(err)
	}
	r.wait(t)
	x := r.b.Builds()[0]
	if x.Status != "done" || x.StepCount != buildMaxSteps || x.Summary != "Only half done." {
		t.Fatalf("build = %+v", x)
	}
	evs, _ := r.b.S.RecentEvents(5, "initiative")
	if len(evs) != 1 || !strings.Contains(evs[0].Text, "I have no screenshot") {
		t.Fatalf("follow-up = %+v", evs)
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
