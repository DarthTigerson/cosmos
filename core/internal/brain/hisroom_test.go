package brain

import (
	"context"
	"strings"
	"testing"
	"time"

	"cosmos/core/internal/voice"
)

func TestSheNoticesHisRoomOnHerOwn(t *testing.T) {
	r := newRig(t)
	eyes := &fakeEyes{}
	r.b.Eyes = eyes
	r.b.Sounds = fakeTagger{[]voice.Sound{{Name: "Speech", Prob: 0.8}, {Name: "Dog", Prob: 0.7}}}
	ctx := context.Background()

	r.b.GlanceAtHisRoom(ctx, shade(t, 100))
	r.b.GlanceAtHisRoom(ctx, shade(t, 200)) // too soon after the last
	if eyes.seen != 1 {
		t.Errorf("looked %d times", eyes.seen)
	}
	r.b.HeardInHisRoom(ctx, []byte("wav"))
	note := r.b.roomNote()
	for _, want := range []string{"What you noticed of Thomas's room on your own", "just now, you saw: Someone stands in a white corridor.", "just now, you heard: dog"} {
		if !strings.Contains(note, want) {
			t.Errorf("note lacks %q:\n%s", want, note)
		}
	}
	// Gone after a while: only kept for a few minutes.
	r.now = r.now.Add(11 * time.Minute)
	if strings.Contains(r.b.roomNote(), "noticed of Thomas's room") {
		t.Error("still in her note after eleven minutes")
	}
}
