package brain

import (
	"context"
	"strings"
	"testing"
)

func TestSheKeepsWhatSheChooses(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	keep := func(what string) map[string]any {
		out, err := r.b.runTool(ctx, StepCall{Tool: "memory.keep", Query: what, Brief: "it made me happy"})
		if err != nil {
			t.Fatal(err)
		}
		return out.(map[string]any)
	}
	keep("I like the light in my study in the late afternoon.")
	if out := keep("I like the light in my study in the late afternoon."); out["note"] != "You already keep this." {
		t.Fatalf("kept twice: %v", out)
	}
	if len(r.b.keptMemories()) != 1 {
		t.Fatal("not kept")
	}
	_, notes, _ := r.b.writerParts(r.b.Cfg.Get(), r.b.Mood(), "the light in my study")
	if !strings.Contains(notes, "Things you chose to keep in mind yourself") || !strings.Contains(notes, "late afternoon") {
		t.Fatal("not in her notes")
	}
	if strings.Contains(notes[:strings.Index(notes, "Things you chose")], "late afternoon") {
		t.Fatal("filed as a fact about the user")
	}
}
