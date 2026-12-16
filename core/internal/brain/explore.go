package brain

import (
	"context"
	"encoding/base64"
	"fmt"
	"math/rand/v2"
	"sort"
	"strings"
	"time"

	"cosmos/core/internal/store"
)

// Exploring her home. When she feels like it (a restless choice), she
// wanders over to something and looks at it closely: she walks there, her
// eyes take a still, and her quick eyes put it into words. What she saw is
// kept per thing, so the next time she can tell what has changed, and it
// goes into her day as something she noticed herself. Which thing, and
// whether to explore at all, is hers to choose.

const exploredKey = "explored"

// seenThing is what she last saw of a thing, looking at it closely.
type seenThing struct {
	At  time.Time `json:"at"`
	Saw string    `json:"saw,omitempty"`
}

func (b *Brain) explored() map[string]seenThing {
	m := map[string]seenThing{}
	b.S.GetJSON(exploredKey, &m)
	return m
}

// exploreWords lists the things she has looked at closely least lately,
// for her to choose from.
func (b *Brain) exploreWords(n int) string {
	seen, now := b.explored(), b.Now()
	// Shuffled first, so of the things never looked at she is not always
	// offered the same few.
	ids := append([]string{}, roomIDs...)
	rand.Shuffle(len(ids), func(i, j int) { ids[i], ids[j] = ids[j], ids[i] })
	sort.SliceStable(ids, func(i, j int) bool { return seen[ids[i]].At.Before(seen[ids[j]].At) })
	var out []string
	for _, id := range ids {
		if len(out) == n {
			break
		}
		if s, ok := seen[id]; ok {
			out = append(out, fmt.Sprintf("%s (looked at closely %s ago)", id, durationWords(now.Sub(s.At))))
		} else {
			out = append(out, id+" (never looked at closely)")
		}
	}
	return strings.Join(out, ", ")
}

// explore has her walk over to a thing and look at it closely.
func (b *Brain) explore(ctx context.Context, id string) (string, error) {
	if !knownThing(id) {
		return "", fmt.Errorf("there is no %q in your home", id)
	}
	name := strings.ToLower(thingName(id))
	wait := 10 * time.Second
	here := b.HerRoom().Clarke.Room
	room := roomOfThing(id, here)
	if room != here {
		wait = 30 * time.Second
	}
	b.setRoomChoice(herAtKey, id, 30*time.Minute)
	b.setRoomChoice(lookingKey, id, 3*time.Minute)
	seen := b.explored()
	before := seen[id]
	now := b.Now()
	saw := ""
	if b.Eyes != nil {
		if img := b.askEyes(ctx, id, false, wait); img != "" {
			if _, data, ok := strings.Cut(img, ";base64,"); ok {
				if pic, err := base64.StdEncoding.DecodeString(data); err == nil {
					where := "her home"
					if r, ok := homeRoomOf(room); ok {
						where = "her " + strings.ToLower(r.Name)
					}
					ask := "This is what someone sees from her own eyes in " + where + ", having walked over to look closely at her " + name + ". In two or three short sentences, say what is there: what it is like, what is on or in it, anything small worth noticing. Only what you can see."
					if line, err := b.Eyes.Describe(ctx, pic, ask); err == nil {
						saw = strings.TrimSpace(line)
					} else {
						b.Log.Printf("explore: %v", err)
					}
				}
			}
		}
	}
	seen[id] = seenThing{At: now, Saw: saw}
	b.S.SetJSON(exploredKey, seen)
	did := "went over and looked closely at the " + name
	if saw == "" {
		return did, nil
	}
	text := "Looked closely at my " + name + ": " + saw
	if before.Saw != "" {
		text += fmt.Sprintf(" (The last time, %s ago, I saw: %s)", durationWords(now.Sub(before.At)), before.Saw)
	}
	b.S.AddEvent(store.Event{At: now, Kind: "noticed", Actor: b.Cfg.Get().CompanionName, Importance: 2, Text: text})
	return did + ": " + clip(saw, 200), nil
}
