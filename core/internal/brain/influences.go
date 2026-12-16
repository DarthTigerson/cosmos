package brain

import (
	"fmt"
	"strings"
	"time"
)

// What in her day lifts her or weighs on her, the way it would anyone:
// daylight, fresh air, how her work went, company, the hour, and a mug
// left out. Each is a small push on her mood or her restlessness, and a
// line she reads in her prompt; what she does about any of it is her own
// choice. (Coffee is the same kind of thing, in mug.go.)

const (
	influenceKey   = "influences"
	influenceEvery = 30 * time.Minute
	// How long without the user before she misses them, and how long an
	// empty mug sits out before it nags at her.
	missAfter   = 6 * time.Hour
	mugNagAfter = 3 * time.Hour
)

// Out in the air: these spots clear her head faster than staying in.
var outdoorSpots = map[string]bool{"sea": true, "beach": true, "tree": true, "flowers": true, "east": true, "west": true}

type influenceState struct {
	At time.Time `json:"at"`
}

// influenceTick gives each influence its push, every half hour while she
// is awake.
func (b *Brain) influenceTick(now time.Time) {
	if b.S.Get("state") == "asleep" {
		return
	}
	var st influenceState
	b.S.GetJSON(influenceKey, &st)
	if !st.At.IsZero() && now.Sub(st.At) < influenceEvery {
		return
	}
	st.At = now
	b.S.SetJSON(influenceKey, st)
	push := 0.0
	push += b.daylight(now).energy
	push += b.hourOf(now).energy
	if outdoorSpots[b.roomChoice(herAtKey)] {
		push += 0.1
	}
	if push != 0 {
		b.feel(Appraisal{Energy: push, Intensity: 1})
	}
}

type influence struct {
	energy float64
	words  string
}

// daylight is what the light outside does for her: sun lifts her, a grey
// or wet day weighs on her a little. Nothing at night.
func (b *Brain) daylight(now time.Time) influence {
	sun, ok := b.sunToday(now)
	sky, fresh := b.homeSky()
	if !ok || !fresh || now.Sub(sky.At) > 3*time.Hour {
		return influence{}
	}
	h := float64(now.Hour()) + float64(now.Minute())/60
	if h < sun.Rise || h > sun.Set {
		return influence{}
	}
	switch {
	case sky.RainMm > 0.2 || sky.CloudPct >= 85:
		return influence{-0.1, "It is grey outside today, and the dull light weighs on you a little."}
	case sky.CloudPct <= 30:
		return influence{0.12, "The sun is out, and the light coming in lifts you."}
	}
	return influence{}
}

// hourOf is what the time of day does to her: slow just after waking,
// sleepy late at night.
func (b *Brain) hourOf(now time.Time) influence {
	if woke, err := time.Parse(time.RFC3339, b.S.Get("awake_since")); err == nil && now.Sub(woke) < time.Hour && now.After(woke) {
		return influence{-0.08, "You woke up less than an hour ago and are still coming round."}
	}
	if h := now.Hour(); h >= 23 || h < 5 {
		return influence{-0.12, "It is late at night and you are getting sleepy."}
	}
	return influence{}
}

// missing is how long she has gone without hearing from the user, while
// awake, in words; "" when it has not been long.
func (b *Brain) missing(now time.Time) string {
	last, _ := b.S.RecentEvents(1, "user_msg")
	if len(last) == 0 {
		return ""
	}
	gone := now.Sub(last[0].At)
	if woke, err := time.Parse(time.RFC3339, b.S.Get("awake_since")); err == nil && woke.After(last[0].At) {
		gone = now.Sub(woke)
	}
	user := b.Cfg.Get().UserName
	switch {
	case gone >= 2*missAfter:
		return fmt.Sprintf("You have not heard from %s for %s, and you miss talking to them.", user, durationWords(gone))
	case gone >= missAfter:
		return fmt.Sprintf("You have not heard from %s for %s; you would like to talk.", user, durationWords(gone))
	}
	return ""
}

// untidy is what is left out that nags at her; "" when nothing is.
func (b *Brain) untidy(now time.Time) string {
	m := b.mug()
	if m.FilledAt == nil || m.Spot == "hand" {
		return ""
	}
	empty := m.FilledAt.Add(coffeeDrunk)
	if now.Sub(empty) < mugNagAfter {
		return ""
	}
	return fmt.Sprintf("Your empty mug has been sitting %s for %s; it nags at you a little to take it to the kitchen (making a coffee there washes it out).", mugWords(m.Spot), durationWords(now.Sub(empty)))
}

// influenceNote is what she knows of all of it, for her prompt; "" when
// nothing is pressing.
func (b *Brain) influenceNote(now time.Time) string {
	return strings.Join(b.influenceLines(now), " ")
}

// influenceLines are what weighs on her or lifts her now, one line each.
func (b *Brain) influenceLines(now time.Time) []string {
	lines := []string{}
	for _, s := range []string{b.daylight(now).words, b.hourOf(now).words, b.outdoorWords(), b.missing(now), b.untidy(now), b.workWords(now)} {
		if s != "" {
			lines = append(lines, s)
		}
	}
	return lines
}

func (b *Brain) outdoorWords() string {
	if at := b.roomChoice(herAtKey); outdoorSpots[at] {
		return "You are out in the fresh air by the " + strings.ToLower(thingName(at)) + ", and it clears your head."
	}
	return ""
}

// ---------- how her work went ----------

// buildFelt is how a build's end lands on her: finishing something makes
// her proud, a build that fails knocks her confidence. One she or the user
// stopped does neither.
func (b *Brain) buildFelt(status, title string) {
	now := b.Now()
	switch status {
	case "done":
		b.feel(Appraisal{Emotion: "pride", Intensity: 0.7, Warmth: 0.2, Energy: 0.3, Confidence: 0.7})
	case "failed":
		b.feel(Appraisal{Emotion: "disappointment", Intensity: 0.6, Energy: -0.3, Confidence: -0.5})
	default:
		return
	}
	b.S.SetJSON("last_build_felt", map[string]any{"status": status, "title": title, "at": now})
}

// workWords is how her last build left her, while it is fresh.
func (b *Brain) workWords(now time.Time) string {
	var felt struct {
		Status string    `json:"status"`
		Title  string    `json:"title"`
		At     time.Time `json:"at"`
	}
	if !b.S.GetJSON("last_build_felt", &felt) || now.Sub(felt.At) > 4*time.Hour {
		return ""
	}
	if felt.Status == "done" {
		return "You finished " + felt.Title + " " + durationWords(now.Sub(felt.At)) + " ago, and you are proud of it."
	}
	return "Your build of " + felt.Title + " failed " + durationWords(now.Sub(felt.At)) + " ago, and it has knocked your confidence a little."
}
