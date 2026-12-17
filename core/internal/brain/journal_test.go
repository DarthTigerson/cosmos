package brain

import (
	"strings"
	"testing"
	"time"

	"cosmos/core/internal/store"
)

func TestHerJournalGoesBackToHerFirstNight(t *testing.T) {
	r := newRig(t)
	start := r.b.Now().Add(-26 * 24 * time.Hour)
	for d := 0; d < 26; d++ {
		r.b.S.AddEvent(store.Event{At: start.Add(time.Duration(d)*24*time.Hour + 23*time.Hour), Kind: "journal", Actor: "Clarke",
			Text: "Night " + string(rune('A'+d)) + ": a day of things."})
	}
	r.b.S.AddEvent(store.Event{At: start, Kind: "user_msg", Text: "hello"})
	out, err := r.b.readJournal("my first memory", r.b.Now())
	if err != nil {
		t.Fatal(err)
	}
	es := out["entries"].([]map[string]string)
	if len(es) == 0 || !strings.Contains(es[0]["entry"], "Night A") {
		t.Fatalf("not the first entry: %+v", es)
	}
	if out["that_is"] != "26 days ago" {
		t.Fatalf("age: %v", out["that_is"])
	}
	out, _ = r.b.readJournal("latest", r.b.Now())
	es = out["entries"].([]map[string]string)
	if !strings.Contains(es[len(es)-1]["entry"], "Night Z") {
		t.Fatalf("not the latest: %+v", es)
	}
	day := start.Add(23 * time.Hour).Format("2006-01-02")
	out, _ = r.b.readJournal(day, r.b.Now())
	es = out["entries"].([]map[string]string)
	if len(es) != 1 || !strings.Contains(es[0]["entry"], "Night A") {
		t.Fatalf("by date %s: %+v", day, es)
	}
	if n := r.b.ageNote(r.b.Now()); !strings.Contains(n, "26 days") {
		t.Fatalf("age note: %q", n)
	}
}

func TestAsleepSheReadsAnOldPageAgainInTurn(t *testing.T) {
	r := newRig(t)
	now := r.b.Now()
	for _, d := range []struct {
		days int
		text string
	}{{20, "oldest"}, {15, "middle"}, {10, "newer"}, {2, "too new"}} {
		r.b.S.AddEvent(store.Event{At: now.Add(-time.Duration(d.days) * 24 * time.Hour), Kind: "journal", Text: d.text})
	}
	var got []string
	for k := 0; k < 4; k++ {
		p, ok := r.b.oldPage(now)
		if !ok {
			t.Fatal("no page")
		}
		got = append(got, p.Text)
	}
	// Oldest first, never one under a week old, then round again.
	if want := "oldest,middle,newer,oldest"; strings.Join(got, ",") != want {
		t.Fatalf("read %v, want %s", got, want)
	}
}
