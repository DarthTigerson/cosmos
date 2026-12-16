package brain

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestCoffeeEasesRestlessnessLessEachCup(t *testing.T) {
	r := newRig(t)
	tired := func(v float64) {
		s := r.b.restless()
		s.Tired["building"] = v
		r.b.S.SetJSON(restlessKey, s)
	}
	cup := func() (float64, string) {
		tired(0.8)
		out, err := r.b.runTool(context.Background(), StepCall{Tool: "room.coffee"})
		if err != nil {
			t.Fatal(err)
		}
		r.now = r.now.Add(time.Hour)
		return r.b.restless().Tired["building"], out.(map[string]any)["feel"].(string)
	}
	first, feel := cup()
	second, _ := cup()
	third, feel3 := cup()
	if first > 0.49 || first < 0.47 || second <= first || third <= second || !strings.Contains(feel, "perks") || !strings.Contains(feel3, "third") {
		t.Fatalf("after each cup: %.2f %.2f %.2f (%q, %q)", first, second, third, feel, feel3)
	}
	// A night's sleep later the first one works again.
	r.now = r.now.Add(10 * time.Hour)
	if again, _ := cup(); again > 0.49 {
		t.Fatalf("a fresh day's coffee left %.2f", again)
	}
}

func TestSheKnowsHerMugIsEmpty(t *testing.T) {
	r := newRig(t)
	if note := r.b.mugNote("Thomas"); !strings.Contains(note, "on your desk, beside the keyboard, empty.") {
		t.Fatal(note)
	}
	r.b.makeCoffee()
	if note := r.b.mugNote("Thomas"); !strings.Contains(note, "hot coffee") || !strings.Contains(note, "another would help less") {
		t.Fatal(note)
	}
	r.now = r.now.Add(2 * time.Hour)
	if note := r.b.mugNote("Thomas"); !strings.Contains(note, "carrying an empty mug about") {
		t.Fatal(note)
	}
}
