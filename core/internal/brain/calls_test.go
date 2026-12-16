package brain

import (
	"context"
	"strings"
	"testing"
)

func TestOnAVideoCallSheTurnsHerPhoneToShowThings(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	cam := func(place, name string) (map[string]any, error) {
		out, err := r.b.runTool(ctx, StepCall{Tool: "phone.camera", Place: place, Name: name})
		if err != nil {
			return nil, err
		}
		return out.(map[string]any), nil
	}
	if _, err := cam("world", "bookshelf"); err == nil {
		t.Fatal("turned a camera nobody sees")
	}
	r.b.SetCall(true, false)
	if _, err := cam("world", "bookshelf"); err == nil {
		t.Fatal("a voice call has no picture")
	}
	if !strings.Contains(r.b.callNote(), "voice call") {
		t.Fatalf("note: %s", r.b.callNote())
	}
	r.b.SetCall(true, true)
	if c := r.b.HerRoom().Call; c == nil || !c.Video || c.Camera != "selfie" {
		t.Fatalf("view: %+v", c)
	}
	out, err := cam("world", "bookshelf")
	if err != nil || !strings.Contains(out["note"].(string), "bookshelf") {
		t.Fatalf("world: %v %v", out, err)
	}
	if r.b.HerRoom().Call.At != "bookshelf" || !strings.Contains(r.b.callNote(), "turned round") {
		t.Fatalf("not showing the bookshelf: %+v", r.b.HerRoom().Call)
	}
	if _, err := cam("world", "spaceship"); err == nil {
		t.Fatal("showed something she does not have")
	}
	cam("selfie", "")
	if r.b.HerRoom().Call.Camera != "selfie" {
		t.Fatal("not back to her face")
	}
	r.b.SetCall(false, false)
	if r.b.HerRoom().Call != nil || r.b.callNote() != "" {
		t.Fatal("call still on")
	}
}
