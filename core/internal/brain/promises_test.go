package brain

import (
	"context"
	"strings"
	"testing"
	"time"

	"cosmos/core/internal/llm"
)

func TestSheKeepsHerWordAfterTheTalk(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	r.fake.Handlers["writer"] = func(req llm.Request) (string, error) {
		if strings.Contains(req.Messages[0].Content, "You have now done it") {
			return "I looked at my printer: it shows models I build in my workshop.", nil
		}
		return "Let me look at what I have in there. Give me a minute.", nil
	}
	r.fake.Handlers["promise"] = func(llm.Request) (string, error) {
		return `{"task":"look at my hologram printer and workshop tools"}`, nil
	}
	routed := ""
	r.fake.Handlers["route"] = func(req llm.Request) (string, error) {
		routed += req.Messages[len(req.Messages)-1].Content
		return `{"intent":"room","mode":"once","steps":[{"tool":"room.go","name":"printer"}]}`, nil
	}
	if _, err := r.b.HandleMessage(ctx, "Check out your mcp tools"); err != nil {
		t.Fatal(err)
	}
	r.b.Wait()
	open, _ := r.b.S.Intentions("open")
	var found bool
	for _, i := range open {
		found = found || (i.Kind == "promise" && strings.Contains(i.Text, "printer"))
	}
	if !found {
		t.Fatalf("no promise kept: %+v", open)
	}
	// Not straight away: the talk can go on first.
	routed = ""
	r.b.Tick(ctx)
	if strings.Contains(routed, "Now do what you said") {
		t.Fatal("kept before its time")
	}
	r.now = r.now.Add(3 * time.Minute)
	r.b.Tick(ctx)
	if !strings.Contains(routed, "Now do what you said") {
		t.Fatalf("not done: %q", routed)
	}
	evs, _ := r.b.S.RecentEvents(5, "initiative")
	told := false
	for _, e := range evs {
		told = told || strings.Contains(string(e.Meta), `"kind":"kept"`) && strings.Contains(e.Text, "printer")
	}
	if !told {
		t.Fatalf("never told: %+v", evs)
	}
}

func TestNoPromiseNoTask(t *testing.T) {
	if promises("The weather is fine today.") {
		t.Fatal("no promise in that")
	}
	if !promises("Give me a minute, I'll check.") {
		t.Fatal("that is a promise")
	}
}
