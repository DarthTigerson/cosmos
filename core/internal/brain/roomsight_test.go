package brain

import (
	"context"
	"encoding/base64"
	"strings"
	"testing"
	"time"
)

func TestSheSeesWhatIsInFrontOfHer(t *testing.T) {
	r := newRig(t)
	eyes := &fakeEyes{}
	r.b.Eyes = eyes
	sig, unsub := r.b.Bus.Subscribe()
	defer unsub()
	// The app: a still for every look it is asked for.
	go func() {
		for s := range sig {
			if s.Kind != "room_look" {
				continue
			}
			m := s.Data.(map[string]any)
			if m["glance"] != true {
				t.Errorf("a glance was asked for as a look: %v", m)
			}
			r.b.Seen(m["id"].(int64), "data:image/jpeg;base64,"+base64.StdEncoding.EncodeToString(shade(t, 120)))
		}
	}()
	r.b.roomSightTick(context.Background())
	if eyes.seen != 1 {
		t.Fatalf("looked %d times", eyes.seen)
	}
	note := r.b.roomNote()
	if !strings.Contains(note, "your eyes saw: Someone stands in a white corridor.") {
		t.Errorf("note:\n%s", note)
	}
	// Nothing has changed: no new look for a while.
	r.b.roomSightTick(context.Background())
	if eyes.seen != 1 {
		t.Error("looked again at the same thing")
	}
	r.now = r.now.Add(16 * time.Minute)
	r.b.roomSightTick(context.Background())
	if eyes.seen != 2 {
		t.Error("did not look again after a while")
	}
	// The glance did not go with a reply.
	if r.b.eyesStill() != "" {
		t.Error("a glance was handed to the reply")
	}
}
