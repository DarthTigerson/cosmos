package brain

import (
	"context"
	"encoding/base64"
	"strings"
	"testing"
	"time"

	"cosmos/core/internal/llm"
)

func TestSheChoosesToExploreAndRemembersWhatSheSaw(t *testing.T) {
	r := newRig(t)
	r.b.Eyes = &fakeEyes{}
	sig, unsub := r.b.Bus.Subscribe()
	defer unsub()
	go func() {
		for s := range sig {
			if s.Kind == "room_look" {
				m := s.Data.(map[string]any)
				r.b.Seen(m["id"].(int64), "data:image/jpeg;base64,"+base64.StdEncoding.EncodeToString(shade(t, 120)))
			}
		}
	}()
	var offered string
	r.fake.Handlers["restless"] = func(req llm.Request) (string, error) {
		offered = req.Messages[0].Content
		return `{"thought":"I have never really looked at my wardrobe.","choice":"explore","place":"wardrobe"}`, nil
	}
	r.tickFor(15 * time.Minute)
	waitRestless(t)
	if !strings.Contains(offered, "- explore:") || !strings.Contains(offered, "(never looked at closely)") {
		t.Fatalf("offered:\n%s", offered)
	}
	if got := r.b.roomChoice(herAtKey); got != "wardrobe" {
		t.Fatalf("she went to %q", got)
	}
	evs, _ := r.b.S.RecentEvents(1, "noticed")
	if len(evs) != 1 || !strings.Contains(evs[0].Text, "Looked closely at my wardrobe: Someone stands in a white corridor.") {
		t.Fatalf("noticed: %+v", evs)
	}
	// The next time, she knows what she saw before.
	r.now = r.now.Add(2 * time.Hour)
	if _, err := r.b.explore(context.Background(), "wardrobe"); err != nil {
		t.Fatal(err)
	}
	evs, _ = r.b.S.RecentEvents(1, "noticed")
	if !strings.Contains(evs[0].Text, "The last time, 2 hours ago, I saw:") {
		t.Fatalf("second look: %s", evs[0].Text)
	}
	if w := r.b.exploreWords(3); strings.HasPrefix(w, "wardrobe") {
		t.Fatalf("just looked at, still first: %s", w)
	}
}
