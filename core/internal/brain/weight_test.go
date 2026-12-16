package brain

import (
	"context"
	"strings"
	"testing"
)

func TestMovingThingsTakesFreeHandsAndTiresHerByWeight(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	move := func(name, place string) (map[string]any, error) {
		out, err := r.b.runTool(ctx, StepCall{Tool: "room.move", Name: name, Place: place})
		if err != nil {
			return nil, err
		}
		return out.(map[string]any), nil
	}
	// Mug in hand: no moving furniture.
	r.b.makeCoffee()
	if _, err := move("radio", "back-left"); err == nil || !strings.Contains(err.Error(), "mug is in your hand") {
		t.Fatalf("moved with a mug in hand: %v", err)
	}
	r.b.moveMug("desk")
	before := r.b.Mood().Energy
	out, err := move("radio", "back-left")
	if err != nil || out["how"] != "carry" {
		t.Fatalf("radio: %v %v", out, err)
	}
	light := before - r.b.Mood().Energy
	before = r.b.Mood().Energy
	out, err = move("bed", "front-middle")
	if err != nil || out["how"] != "drag" || !strings.Contains(out["effort"].(string), "wardrobe") {
		t.Fatalf("bed: %v %v", out, err)
	}
	if heavy := before - r.b.Mood().Energy; heavy <= light*3 {
		t.Fatalf("the bed and wardrobe cost %.3f energy, the radio %.3f", heavy, light)
	}
	// Worn out, she cannot drag the wardrobe back; the radio still goes.
	for r.b.Mood().Energy >= dragEnergy {
		r.b.feel(Appraisal{Energy: -1, Intensity: 1})
	}
	if _, err := move("wardrobe", "front-middle"); err == nil || !strings.Contains(err.Error(), "too worn out") {
		t.Fatalf("dragged it worn out: %v", err)
	}
	if _, err := move("radio", "front-left"); err != nil {
		t.Fatal(err)
	}
	if note := r.b.roomNote(); !strings.Contains(note, "Bed") || !strings.Contains(note, "very heavy (65 kg)") {
		t.Fatalf("note:\n%s", note)
	}
}
