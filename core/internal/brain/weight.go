package brain

import (
	"fmt"
	"math"
)

// How heavy the things in her home are, and what moving them takes. She is
// a small figure: the radio or the mirror she carries in her arms, the TV
// and the desk she lifts and walks over with slowly, and the bed, the
// bookshelf and the wardrobe she has to drag across the floor. Either way
// her hands must be free (her mug put down first), and the effort costs her
// energy, so moving the bed when she is worn out is not a light choice.

// thingKg is each movable thing's weight, with what is on or in it.
var thingKg = map[string]float64{
	"radio":     6,
	"mirror":    10,
	"tv":        22,
	"computer":  30, // the desk and her iMac on it
	"bookshelf": 55, // full of books
	"bed":       65,
	"wardrobe":  70, // full of her clothes
}

const (
	// Up to this she carries a thing in her arms; up to liftKg she lifts it
	// and walks over with it slowly; anything heavier she drags.
	carryKg = 12
	liftKg  = 35
	// Below this energy she is too worn out to shift something she would
	// have to drag.
	dragEnergy = 0.25
)

// grip is how she moves a thing of that weight, in words for the app
// ("carry", "lift", "drag") and for her.
func grip(kg float64) (string, string) {
	switch {
	case kg <= carryKg:
		return "carry", "you picked it up and carried it over"
	case kg <= liftKg:
		return "lift", "you lifted it and walked it over slowly; it was heavy"
	}
	return "drag", "you dragged it across the floor bit by bit; it was hard work and you are out of breath"
}

// weightWords is how a thing's weight reads in her room note.
func weightWords(id string) string {
	kg, ok := thingKg[id]
	if !ok {
		return ""
	}
	how, _ := grip(kg)
	switch how {
	case "carry":
		return fmt.Sprintf("light (%.0f kg): you can carry it", kg)
	case "lift":
		return fmt.Sprintf("heavy (%.0f kg): you can lift it, slowly", kg)
	}
	return fmt.Sprintf("very heavy (%.0f kg): you would have to drag it", kg)
}

// canShift says why she cannot move a thing just now, or "" when she can.
func (b *Brain) canShift(id string) string {
	if b.mug().Spot == "hand" {
		return "your hands are not free: your mug is in your hand. Put it down somewhere first (room.mug)"
	}
	if kg := thingKg[id]; kg > liftKg && b.Mood().Energy < dragEnergy {
		return "you are too worn out to drag something that heavy just now"
	}
	return ""
}

// shiftEffort is what moving a thing costs her: the heavier, the more
// energy it takes out of her.
func (b *Brain) shiftEffort(id string) map[string]any {
	kg := thingKg[id]
	how, words := grip(kg)
	b.feel(Appraisal{Energy: -math.Min(0.8, kg/80), Intensity: 1})
	return map[string]any{"how": how, "effort": words, "weight_kg": kg}
}

// movableIDs are the things she can move about her rooms.
func movableIDs() []string {
	var ids []string
	for _, t := range roomThings {
		if t.Home != "" {
			ids = append(ids, t.ID)
		}
	}
	return ids
}
