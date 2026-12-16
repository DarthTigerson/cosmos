package brain

import (
	"context"
	"encoding/base64"
	"strings"
	"testing"

	"cosmos/core/internal/store"
)

func TestAMomentShownThroughTheCameraIsKeptWithThePerson(t *testing.T) {
	r := newRig(t)
	r.b.SightDir = t.TempDir()
	cfg := r.b.Cfg.Get()
	link, err := r.b.S.SavePerson(store.Person{Name: "Link", Relationship: "son"}, r.now)
	if err != nil {
		t.Fatal(err)
	}
	seen := "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString([]byte(strings.Repeat("j", 200)))
	// Not showing anyone: nothing kept.
	r.b.keepMoment(context.Background(), cfg, "what time is it", seen, 0)
	if _, ok := r.b.momentOf(link.ID); ok {
		t.Fatal("kept a moment from an ordinary message")
	}
	r.b.keepMoment(context.Background(), cfg, "Nova, look at my boy Link!", seen, 0)
	m, ok := r.b.momentOf(link.ID)
	if !ok || m.Name != "Link" {
		t.Fatalf("not kept: %+v", m)
	}
	evs, _ := r.b.S.RecentEvents(3, "noticed")
	if len(evs) == 0 || !strings.Contains(evs[len(evs)-1].Text, "showed me Link") {
		t.Fatalf("no event: %+v", evs)
	}
	out, err := r.b.peoplePicture("Link")
	if err != nil || out["taken"] == nil || !strings.Contains(out["note"].(string), "showed them to you") {
		t.Fatalf("people.picture: %v %v", out, err)
	}
}
