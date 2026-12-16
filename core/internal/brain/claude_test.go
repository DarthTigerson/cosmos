package brain

import (
	"context"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"cosmos/core/internal/llm"
	"cosmos/core/internal/store"
)

// fakeClaude answers from a script and remembers what it was shown.
type fakeClaude struct {
	mu      sync.Mutex
	answers []string
	asked   []string
	systems []string
	resumed []string
	seen    []string // the files in its folder, at the first question
	folder  string
}

func (f *fakeClaude) Ask(_ context.Context, dir, system, message, resume string) (string, string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.asked) == 0 {
		f.folder = dir
		filepath.Walk(dir, func(p string, info os.FileInfo, err error) error {
			if err == nil && !info.IsDir() {
				rel, _ := filepath.Rel(dir, p)
				f.seen = append(f.seen, rel)
			}
			return nil
		})
		sort.Strings(f.seen)
	}
	f.asked = append(f.asked, message)
	f.systems = append(f.systems, system)
	f.resumed = append(f.resumed, resume)
	if len(f.answers) == 0 {
		return "", "", os.ErrDeadlineExceeded
	}
	a := f.answers[0]
	f.answers = f.answers[1:]
	return a, "conv-1", nil
}

func (r *buildRig) waitTalk(t *testing.T) {
	t.Helper()
	for i := 0; i < 500; i++ {
		r.b.talk.mu.Lock()
		active := r.b.talk.active
		r.b.talk.mu.Unlock()
		if active == 0 {
			r.b.bg.Wait()
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("the talk never ended")
}

// newTalkRig has one finished build, and Claude.
func newTalkRig(t *testing.T, answers ...string) (*buildRig, *fakeClaude) {
	t.Helper()
	r := newBuildRig(t, happyScript)
	if _, err := r.b.startBuilding(context.Background(), "a site with a simple game", 0); err != nil {
		t.Fatal(err)
	}
	r.wait(t)
	c := &fakeClaude{answers: answers}
	r.b.Claude = c
	return r, c
}

func TestAskClaudeTalksAboutTheBuildInItsOwnSession(t *testing.T) {
	r, c := newTalkRig(t, "The star game is fun. Add a score so it has a goal.", "Yes: a small counter in the corner is enough.")
	var mu sync.Mutex
	herTurns := 0
	r.fake.Handlers["claude_talk"] = func(req llm.Request) (string, error) {
		mu.Lock()
		defer mu.Unlock()
		herTurns++
		if !strings.Contains(req.System, "not talking with Thomas") || !strings.Contains(req.System, "the fixing is yours") || !strings.Contains(req.Messages[0].Content, "Add a score") {
			t.Errorf("her turn was not told who she talks with, or what Claude said: %s", req.System)
		}
		if herTurns == 1 {
			return `{"say":"A score! Should it sit in a corner?","done":false}`, nil
		}
		return `{"say":"Thank you, I will add it.","done":true}`, nil
	}
	before, _ := r.b.ChatSession()

	reply, err := r.b.askClaude(context.Background(), "What would you improve in my game?", 0)
	if err != nil {
		t.Fatal(err)
	}
	if m, _ := reply.(map[string]any); m["asked"] != true || !strings.Contains(m["note"].(string), "not Thomas") {
		t.Fatalf("reply = %v", reply)
	}
	r.waitTalk(t)

	talks := r.b.ClaudeTalks()
	if len(talks) != 1 || talks[0].Status != "done" {
		t.Fatalf("talks = %+v", talks)
	}
	x := talks[0]
	whos := []string{}
	for _, l := range x.Lines {
		whos = append(whos, l.Who)
	}
	if got := strings.Join(whos, ","); got != "her,claude,her,claude,her" {
		t.Fatalf("lines went %s", got)
	}
	// Only the build went: its brief, summary, files and screenshot.
	want := []string{"brief.md", "files/index.html", "screenshots/screenshot-1.jpg", "summary.md"}
	if strings.Join(c.seen, " ") != strings.Join(want, " ") {
		t.Errorf("Claude was shown %v, want %v", c.seen, want)
	}
	if _, err := os.Stat(c.folder); !os.IsNotExist(err) {
		t.Errorf("the folder for Claude was left behind: %v", err)
	}
	if !strings.Contains(c.systems[0], "You are talking with Nova, not with Thomas") || !strings.Contains(c.systems[0], "Never write code for her") {
		t.Errorf("Claude was not told who it talks with: %s", c.systems[0])
	}
	if c.resumed[0] != "" || c.resumed[1] != "conv-1" || c.asked[1] != "A score! Should it sit in a corner?" {
		t.Errorf("asked %q resumed %q", c.asked, c.resumed)
	}
	// Its own session, which his chat never goes into.
	sess, ok := r.b.S.GetSession(x.SessionID)
	if !ok || sess.StartedBy != "claude" || !strings.HasPrefix(sess.Title, "With Claude: ") || sess.Messages != 5 {
		t.Fatalf("session = %+v", sess)
	}
	evs, _ := r.b.S.SessionEvents(x.SessionID, 0, "claude_talk")
	if len(evs) != 5 || evs[1].Actor != "Claude" || evs[0].Actor != "Nova" {
		t.Fatalf("events = %+v", evs)
	}
	if now, _ := r.b.ChatSession(); now.ID != before.ID {
		t.Errorf("the chat moved to session %d", now.ID)
	}
	notes, _ := r.b.S.SessionEvents(before.ID, 0, "initiative")
	if len(notes) == 0 || !strings.Contains(notes[len(notes)-1].Text, "talked with Claude") {
		t.Errorf("he was not told about the talk: %+v", notes)
	}
}

func TestAskClaudeStopsWhenSheWouldNameSomeone(t *testing.T) {
	r, c := newTalkRig(t, "Nice work.")
	r.b.S.SavePerson(store.Person{Name: "Keith", Relationship: "best friend"}, time.Now())
	if _, err := r.b.askClaude(context.Background(), "Keith liked it, what do you think?", 0); err == nil {
		t.Fatal("a question naming Keith went to Claude")
	}
	r.fake.Handlers["claude_talk"] = func(llm.Request) (string, error) {
		return `{"say":"Keith will love that.","done":false}`, nil
	}
	if _, err := r.b.askClaude(context.Background(), "What do you think, as Thomas asked me to build it?", 0); err != nil {
		t.Fatal(err)
	}
	r.waitTalk(t)
	x := r.b.ClaudeTalks()[0]
	if len(x.Lines) != 2 || len(c.asked) != 1 {
		t.Fatalf("the talk went on after she named someone: %+v", x.Lines)
	}
}

func TestAskClaudeNeedsClaudeAndABuild(t *testing.T) {
	r := newBuildRig(t, nil)
	if _, err := r.b.askClaude(context.Background(), "hi", 0); err == nil || !strings.Contains(err.Error(), "not set up") {
		t.Errorf("no Claude: err = %v", err)
	}
	r.b.Claude = &fakeClaude{}
	if _, err := r.b.askClaude(context.Background(), "hi", 0); err == nil || !strings.Contains(err.Error(), "no finished build") {
		t.Errorf("no build: err = %v", err)
	}
}

func TestAskClaudeFailsPlainlyWhenClaudeCannotBeReached(t *testing.T) {
	r, _ := newTalkRig(t) // no answers
	if _, err := r.b.askClaude(context.Background(), "What do you think?", 0); err != nil {
		t.Fatal(err)
	}
	r.waitTalk(t)
	x := r.b.ClaudeTalks()[0]
	if x.Status != "failed" || x.Waiting != "" || !strings.Contains(x.Error, "could not be reached") {
		t.Fatalf("talk = %+v", x)
	}
}

func TestAskClaudeTalksAboutTheNewestBuildThatMadeSomething(t *testing.T) {
	r := newBuildRig(t, nil)
	r.b.S.SetJSON(buildKey, []Build{
		{ID: 1, Status: "done", Files: []string{"old.html"}},
		{ID: 2, Status: "done", Files: []string{"clock.html"}},
		{ID: 3, Status: "done", Files: []string{}}, // every step failed
		{ID: 4, Status: "failed", Files: []string{"half.html"}},
	})
	x, ok := r.b.buildToShow(0)
	if !ok || x.ID != 2 {
		t.Fatalf("picked build %d (%v), want 2", x.ID, ok)
	}
}
