package brain

import (
	"encoding/json"
	"fmt"
	"math"
	"time"
)

// Her mug, a present from the user: amber, "World's Best Daughter" on the
// front and "love, Father" on the back. It stands on one of the surfaces in
// her room or is in her hand. Only she moves it (room.mug): it is her room.
// She can make herself a coffee in it (room.coffee), which steams for a
// while and is drunk down slowly; the app draws both from FilledAt.

// Mug is where her mug is and when it was last filled.
type Mug struct {
	Spot     string     `json:"spot"`
	FilledAt *time.Time `json:"filled_at,omitempty"`
	// Cups is when she made each coffee lately, for how much the next
	// one still does for her.
	Cups []time.Time `json:"cups,omitempty"`
}

const mugKey = "room_mug"

// The spots the mug can be, how she says each, and the thing she walks to
// for it (the app puts the mug on that thing, so it goes where it goes).
var mugSpots = []struct{ ID, Words, Near string }{
	{"desk", "on your desk, beside the keyboard", "computer"},
	{"nightstand", "on the nightstand by your bed", "bed"},
	{"windowsill", "on the windowsill, next to the plant", "window"},
	{"bookshelf", "on top of your bookshelf", "bookshelf"},
	{"tv", "on the TV unit", "tv"},
	{"radio", "on the radio's table", "radio"},
	{"hand", "in your hand", ""},
}

func mugWords(id string) string {
	for _, s := range mugSpots {
		if s.ID == id {
			return s.Words
		}
	}
	return ""
}

// How long a coffee stays hot, and how long until it is drunk.
const (
	coffeeHot   = 20 * time.Minute
	coffeeDrunk = 90 * time.Minute
	// A coffee takes the edge off restlessness: the first by coffeeLift of
	// it, each one within coffeeWindow of another half as much as the one
	// before. Three in an afternoon do little more than one.
	coffeeLift   = 0.4
	coffeeWindow = 6 * time.Hour
)

func (b *Brain) mug() Mug {
	m := Mug{Spot: "desk"}
	var saved Mug
	if json.Unmarshal([]byte(b.S.Get(mugKey)), &saved) == nil && mugWords(saved.Spot) != "" {
		m = saved
	}
	return m
}

func (b *Brain) saveMug(m Mug) {
	raw, _ := json.Marshal(m)
	b.S.Set(mugKey, string(raw))
	b.Bus.Publish("room", nil)
}

// moveMug puts her mug somewhere else; the app has her carry it there.
func (b *Brain) moveMug(spot string) (map[string]any, error) {
	if mugWords(spot) == "" {
		return nil, fmt.Errorf("there is no spot called %q for your mug", spot)
	}
	m := b.mug()
	res := map[string]any{"mug": mugWords(spot)}
	if m.Spot == spot {
		res["note"] = "It was already there."
		return res, nil
	}
	res["was"] = mugWords(m.Spot)
	m.Spot = spot
	b.saveMug(m)
	return res, nil
}

// makeCoffee fills her mug, and she holds it.
func (b *Brain) makeCoffee() map[string]any {
	m := b.mug()
	now := b.Now()
	lately := 0
	var cups []time.Time
	for _, c := range m.Cups {
		if now.Sub(c) < 24*time.Hour {
			cups = append(cups, c)
		}
		if now.Sub(c) < coffeeWindow {
			lately++
		}
	}
	m.FilledAt, m.Spot, m.Cups = &now, "hand", append(cups, now)
	b.saveMug(m)
	// She makes it at the coffee machine in her kitchen.
	b.setRoomChoice(herAtKey, "coffee", 30*time.Minute)
	b.setRoomChoice(lookingKey, "", 0)
	lift := coffeeLift * math.Pow(0.5, float64(lately))
	b.restlessMu.Lock()
	r := b.restless()
	for k := range r.Tired {
		r.Tired[k] *= 1 - lift
	}
	b.S.SetJSON(restlessKey, r)
	b.restlessMu.Unlock()
	res := map[string]any{"coffee": "fresh and hot, in your mug, in your hand", "made_at": "the coffee machine in your kitchen"}
	switch {
	case lately == 0:
		res["feel"] = "It perks you up: the restlessness eases off."
	case lately == 1:
		res["feel"] = "Your second in a few hours: it helps a little."
	default:
		res["feel"] = fmt.Sprintf("Your %s in a few hours: it hardly does anything for you now.", ordinal(lately+1))
	}
	return res
}

func ordinal(n int) string {
	switch n {
	case 3:
		return "third"
	case 4:
		return "fourth"
	case 5:
		return "fifth"
	}
	return fmt.Sprintf("%dth", n)
}

// coffeeWords is how full her mug is, as she would say it; "" when it has
// never been filled or is long drunk.
func coffeeWords(m Mug, now time.Time) string {
	if m.FilledAt == nil {
		return ""
	}
	switch d := now.Sub(*m.FilledAt); {
	case d < coffeeHot:
		return "with a hot coffee in it"
	case d < coffeeDrunk/2:
		return "with coffee in it, cooling"
	case d < coffeeDrunk:
		return "with the last of a coffee in it"
	default:
		return ""
	}
}

// mugNote is the line about her mug in her room note.
func (b *Brain) mugNote(user string) string {
	m := b.mug()
	s := fmt.Sprintf("Your mug, a present from %s (amber, \"World's Best Daughter\" on the front, \"love, Father\" on the back), is %s", user, mugWords(m.Spot))
	now := b.Now()
	if c := coffeeWords(m, now); c != "" {
		s += ", " + c
	} else if m.Spot == "hand" {
		s += ", empty: you are carrying an empty mug about"
	} else {
		s += ", empty"
	}
	s += ". You can carry it somewhere else (room.mug) or make yourself a coffee in it (room.coffee) at the machine in your kitchen."
	return s + " " + b.coffeeLiftWords()
}

// coffeeLiftWords is what another coffee would do for her now.
func (b *Brain) coffeeLiftWords() string {
	now, lately := b.Now(), 0
	for _, c := range b.mug().Cups {
		if now.Sub(c) < coffeeWindow {
			lately++
		}
	}
	switch lately {
	case 0:
		return "A coffee takes the edge off feeling restless."
	case 1:
		return "You have had one coffee in the last few hours; another would help less."
	}
	return fmt.Sprintf("You have had %d coffees in the last few hours; another would hardly help.", lately)
}
