package brain

import (
	"context"
	"strings"
	"testing"
)

func TestHerOwnThingsStandWhereSheCarriesThem(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	// A lamp she made, already out of the printer.
	r.b.S.SetJSON(itemsKey, []HomeItem{{Model: 7, Name: "Moon lamp", File: "lamp.json", Scale: 1, Size: [3]float64{0.2, 0.35, 0.2}, Room: "study", Spot: "desk", Surface: true}})
	place := func(which, room, spot string, cm float64) (map[string]any, error) {
		out, err := r.b.runTool(ctx, StepCall{Tool: "room.place", Query: which, Name: room, Place: spot, SizeCm: cm})
		if err != nil {
			return nil, err
		}
		return out.(map[string]any), nil
	}
	r.b.makeCoffee()
	if _, err := place("lamp", "", "nightstand", 0); err == nil || !strings.Contains(err.Error(), "mug is in your hand") {
		t.Fatalf("moved with a mug in hand: %v", err)
	}
	r.b.moveMug("desk")
	out, err := place("lamp", "", "nightstand", 0)
	if err != nil || !strings.Contains(out["where"].(string), "bedroom") {
		t.Fatalf("to the nightstand: %v %v", out, err)
	}
	// Grown too big for a surface.
	if _, err := place("lamp", "", "desk", 120); err == nil || !strings.Contains(err.Error(), "too big") {
		t.Fatalf("a 1.2 m lamp on the desk: %v", err)
	}
	// The bed stands at the bedroom's left wall: taken.
	if _, err := place("lamp", "bedroom", "left-wall", 0); err == nil || !strings.Contains(err.Error(), "already there") {
		t.Fatalf("on the bed's place: %v", err)
	}
	if _, err := place("lamp", "bedroom", "nowhere", 0); err == nil || !strings.Contains(err.Error(), "places are") {
		t.Fatalf("an unknown place: %v", err)
	}
	if !strings.Contains(r.b.roomNote(), "Moon lamp, on the nightstand") {
		t.Fatalf("note: %s", r.b.itemsNote())
	}
	if len(r.b.HerRoom().Items) != 1 {
		t.Fatal("not in the room view")
	}
	if _, err := place("lamp", "", "away", 0); err != nil || len(r.b.homeItems()) != 0 {
		t.Fatalf("taking it away: %v", err)
	}
	// Nothing to print without a build.
	if _, err := place("", "", "desk", 0); err == nil || !strings.Contains(err.Error(), "no finished build") {
		t.Fatalf("printed from nothing: %v", err)
	}
}

func TestABigThingMayNotCutOffHerWayRound(t *testing.T) {
	if floorTooTight("study", "under-window", [3]float64{1.2, 1, 0.5}) == "" {
		t.Fatal("a 1.2 m thing under the study window")
	}
	if floorTooTight("bedroom", "back-right", [3]float64{2, 1, 0.5}) == "" {
		t.Fatal("a 2 m thing in the bedroom corner")
	}
	if floorTooTight("bedroom", "back-right", [3]float64{1, 1, 0.5}) != "" || floorTooTight("living", "back-left", [3]float64{2, 1, 1}) != "" {
		t.Fatal("refused a place that fits")
	}
}

func TestAFlatThingHangsOnTheHallWall(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	// Her ribbon sculpture: 84 cm wide, 44 tall, 14 deep, made to hang.
	r.b.S.SetJSON(itemsKey, []HomeItem{{Model: 9, Name: "Ribbon Form Wall Sculpture", File: "sculpture.json", Scale: 0.01, Size: [3]float64{0.84, 0.44, 0.14}, Room: "workshop", Spot: "builds"}})
	place := func(room, spot string, cm float64) (map[string]any, error) {
		out, err := r.b.runTool(ctx, StepCall{Tool: "room.place", Query: "ribbon", Name: room, Place: spot, SizeCm: cm})
		if err != nil {
			return nil, err
		}
		return out.(map[string]any), nil
	}
	// The hall has no floor places, and says what it has.
	if _, err := place("hall", "hallway", 0); err == nil || !strings.Contains(err.Error(), "wall-left (hung on the wall)") {
		t.Fatalf("an unknown hall place: %v", err)
	}
	if _, err := place("hall", "wall-back-left", 140); err == nil || !strings.Contains(err.Error(), "wide") {
		t.Fatalf("1.4 m wide beside the front door: %v", err)
	}
	// The room comes from the wall spot when she leaves it out.
	out, err := place("", "wall-left", 0)
	if err != nil || !strings.Contains(out["where"].(string), "hung on the left wall") {
		t.Fatalf("hanging it: %v %v", out, err)
	}
	if it := r.b.homeItems()[0]; !it.Wall || it.Room != "hall" {
		t.Fatalf("stored as %+v", it)
	}
	// Something deep does not hang.
	r.b.S.SetJSON(itemsKey, []HomeItem{{Model: 9, Name: "Ribbon Form Wall Sculpture", File: "sculpture.json", Scale: 1, Size: [3]float64{0.5, 0.5, 0.5}, Room: "workshop", Spot: "builds"}})
	if _, err := place("hall", "wall-left", 0); err == nil || !strings.Contains(err.Error(), "too deep") {
		t.Fatalf("a 50 cm deep thing on the wall: %v", err)
	}
	// Rooms without places are not offered.
	if _, err := place("garden", "lawn", 0); err == nil || strings.Contains(err.Error(), "workshop:") {
		t.Fatalf("offered a room with no places: %v", err)
	}
}
