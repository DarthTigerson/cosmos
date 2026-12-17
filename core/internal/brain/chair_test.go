package brain

import (
	"context"
	"testing"
	"time"
)

func TestFromHerMindChairSheRunsThingsByThought(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	if _, err := r.b.runTool(ctx, StepCall{Tool: "workshop.chair", Place: "sit"}); err != nil {
		t.Fatal(err)
	}
	v := r.b.HerRoom()
	if v.Clarke.At != "chair" || v.Clarke.Room != "workshop" || v.Clarke.Activity != "chair" || v.Clarke.Chair == nil {
		t.Fatalf("not in the chair: %+v", v.Clarke)
	}
	if r.b.mug().Spot == "hand" {
		t.Fatal("her mug is still in her hand on the palm pads")
	}
	// What she does from it is reached by thought: a pulse to the TV.
	r.b.chairReach(reachFor(StepCall{Tool: "tv.stop"}))
	if c := r.b.HerRoom().Clarke.Chair; c == nil || c.Reach != "tv" {
		t.Fatalf("no reach: %+v", c)
	}
	r.now = r.now.Add(10 * time.Second)
	if c := r.b.HerRoom().Clarke.Chair; c == nil || c.Reach != "" {
		t.Fatalf("an old reach still shows: %+v", c)
	}
	if r.b.chairNote() == "" {
		t.Fatal("she does not know she is in it")
	}
	// Going somewhere else gets her up.
	r.b.setRoomChoice(herAtKey, "window", time.Hour)
	if r.b.inChair() || r.b.HerRoom().Clarke.At != "window" {
		t.Fatal("still in the chair after walking off")
	}
	// And she can get up herself.
	r.b.runTool(ctx, StepCall{Tool: "workshop.chair", Place: "sit"})
	r.b.runTool(ctx, StepCall{Tool: "workshop.chair", Place: "leave"})
	if r.b.inChair() {
		t.Fatal("did not get up")
	}
}
