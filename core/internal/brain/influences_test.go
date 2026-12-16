package brain

import (
	"strings"
	"testing"
	"time"

	"cosmos/core/internal/store"
)

func TestDaylightAndTheHourMoveHerEnergy(t *testing.T) {
	r := newRig(t)
	// Midday in Lisbon, in November.
	r.now = time.Date(2026, 11, 20, 13, 0, 0, 0, time.Local)
	r.b.S.Set("awake_since", r.now.Add(-5*time.Hour).Format(time.RFC3339))
	r.b.keepHomeSky(Weather{Place: "Lisbon", CloudPct: 10, Lat: 38.7, Lon: -9.1})
	before := r.b.Mood().Energy
	r.b.influenceTick(r.now)
	if r.b.Mood().Energy <= before || !strings.Contains(r.b.influenceNote(r.now), "The sun is out") {
		t.Fatalf("sunny: %.2f -> %.2f; %s", before, r.b.Mood().Energy, r.b.influenceNote(r.now))
	}
	// Not again within the half hour.
	e := r.b.Mood().Energy
	r.b.influenceTick(r.now.Add(10 * time.Minute))
	if r.b.Mood().Energy != e {
		t.Fatal("pushed twice in half an hour")
	}
	// A grey day weighs on her.
	r.now = r.now.Add(time.Hour)
	r.b.keepHomeSky(Weather{Place: "Lisbon", CloudPct: 95, Lat: 38.7, Lon: -9.1})
	e = r.b.Mood().Energy
	r.b.influenceTick(r.now)
	if r.b.Mood().Energy >= e || !strings.Contains(r.b.influenceNote(r.now), "grey") {
		t.Fatal("a grey day did not weigh on her")
	}
	// Late at night she gets sleepy; the dark has nothing to say.
	r.now = time.Date(2026, 11, 20, 23, 30, 0, 0, time.Local)
	r.b.keepHomeSky(Weather{Place: "Lisbon", CloudPct: 95, Lat: 38.7, Lon: -9.1})
	note := r.b.influenceNote(r.now)
	if !strings.Contains(note, "getting sleepy") || strings.Contains(note, "grey") {
		t.Fatalf("late: %s", note)
	}
}

func TestFreshAirClearsRestlessnessFaster(t *testing.T) {
	inside, outside := newRig(t), newRig(t)
	for _, r := range []*rig{inside, outside} {
		s := r.b.restless()
		s.Tired["building"] = 0.8
		r.b.S.SetJSON(restlessKey, s)
	}
	inside.b.setRoomChoice(herAtKey, "window", time.Hour)
	outside.b.setRoomChoice(herAtKey, "sea", time.Hour)
	inside.tickFor(40 * time.Minute)
	outside.tickFor(40 * time.Minute)
	in, out := inside.b.restless().Tired["building"], outside.b.restless().Tired["building"]
	if out >= in*0.7 {
		t.Fatalf("after 40 minutes: %.2f inside, %.2f by the sea", in, out)
	}
	if !strings.Contains(outside.b.influenceNote(outside.now), "fresh air") {
		t.Fatal(outside.b.influenceNote(outside.now))
	}
}

func TestBuildsLeaveHerProudOrKnocked(t *testing.T) {
	r := newRig(t)
	c := r.b.Mood().Confidence
	r.b.buildFelt("done", "a weather clock")
	if r.b.Mood().Confidence <= c || !strings.Contains(r.b.influenceNote(r.now), "proud of it") {
		t.Fatal("finishing did not make her proud")
	}
	c = r.b.Mood().Confidence
	r.b.buildFelt("failed", "a parcel tracker")
	if r.b.Mood().Confidence >= c || !strings.Contains(r.b.influenceNote(r.now), "knocked your confidence") {
		t.Fatal("failing did not knock her")
	}
	c = r.b.Mood().Confidence
	r.b.buildFelt("cancelled", "something")
	if r.b.Mood().Confidence != c {
		t.Fatal("a stopped build moved her")
	}
}

func TestSheMissesThemAndAnEmptyMugNags(t *testing.T) {
	r := newRig(t)
	r.b.S.AddEvent(store.Event{At: r.now, Kind: "user_msg", Actor: "Thomas", Text: "morning"})
	r.b.S.Set("awake_since", r.now.Add(-time.Hour).Format(time.RFC3339))
	r.b.makeCoffee()
	r.b.moveMug("desk")
	r.now = r.now.Add(7 * time.Hour)
	note := r.b.influenceNote(r.now)
	if !strings.Contains(note, "would like to talk") || !strings.Contains(note, "empty mug has been sitting on your desk") {
		t.Fatalf("note: %s", note)
	}
	r.now = r.now.Add(6 * time.Hour)
	if note := r.b.influenceNote(r.now); !strings.Contains(note, "you miss talking to them") {
		t.Fatalf("note: %s", note)
	}
	// Asleep in between, the hours asleep do not count.
	r.b.S.Set("awake_since", r.now.Add(-30*time.Minute).Format(time.RFC3339))
	if note := r.b.influenceNote(r.now); strings.Contains(note, "miss") || !strings.Contains(note, "still coming round") {
		t.Fatalf("just woken: %s", note)
	}
}
