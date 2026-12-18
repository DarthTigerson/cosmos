package brain

import (
	"context"
	"regexp"
	"strings"
	"sync"
	"time"

	"cosmos/core/internal/config"
	"cosmos/core/internal/llm"
)

// Doing what she writes. A reply may open with what she does, as a line in
// asterisks: "*carries the mug out of the study, into the kitchen*". In
// her home that is only true when her tools do it, so the line is planned
// as room steps and done. A gesture with nothing to do in the house
// ("*raises an eyebrow*") stays as it is, and her body and face do it. An
// action that cannot be done, or that her body and face cannot show, is
// taken out of the reply, so she never says she did what did not happen.

// actingNote tells her what a line in asterisks does, so she writes only
// what her body will really do.
const actingNote = "A line of your reply in asterisks, on its own (*picks up the mug*), is what you do in your home, and your body really does it: your room tools do the walking, carrying, coffee and the rest, your face and head do a look or a nod, and you take a sip only from a mug at hand with coffee in it. What none of these can do is taken out of your reply, so write only what you are really doing, one action, short."

var actionLine = regexp.MustCompile(`^\*[^*\n]{3,200}\*$`)

// stageActions are the paragraphs of a reply that are only an action in
// asterisks.
func stageActions(draft string) []string {
	var out []string
	for _, para := range strings.Split(draft, "\n") {
		p := strings.TrimSpace(para)
		if actionLine.MatchString(p) {
			out = append(out, strings.Trim(p, "*"))
		}
	}
	return out
}

// withoutAction is the reply with an action paragraph taken out.
func withoutAction(draft, action string) string {
	var keep []string
	for _, para := range strings.Split(draft, "\n") {
		if strings.TrimSpace(para) == "*"+action+"*" && strings.TrimSpace(strings.Replace(draft, para, "", 1)) != "" {
			continue
		}
		keep = append(keep, para)
	}
	return strings.TrimSpace(strings.Join(keep, "\n"))
}

// Gesture is what her body and face do for an action she wrote that has
// nothing to do in the house: "*raises an eyebrow*" lifts her brows.
type Gesture struct {
	// Move is a head move (nod, shake_head, tilt_head) or a body one (wave,
	// yawn, stretch, look_around, think; standing only), or "".
	Move string `json:"move,omitempty"`
	// Face is a look held for a few seconds over her mood, or "".
	Face string    `json:"face,omitempty"`
	At   time.Time `json:"at"`
}

type gestureState struct {
	mu   sync.Mutex
	last *Gesture
}

// gestureShown is how long a gesture is in the room view.
const gestureShown = 20 * time.Second

func (b *Brain) lastGesture() *Gesture {
	b.gesture.mu.Lock()
	defer b.gesture.mu.Unlock()
	if b.gesture.last == nil || b.Now().Sub(b.gesture.last.At) > gestureShown {
		return nil
	}
	g := *b.gesture.last
	return &g
}

// gestureFor turns an action she wrote into what her body and face do;
// her inner voice reads it. It says whether that shows all of the action:
// when it does not (she wrote that she walks, fetches, picks up or uses
// something her body did not), the action is not true and is taken out.
func (b *Brain) gestureFor(ctx context.Context, cfg config.Config, act string) bool {
	var out struct {
		ShowsAll bool   `json:"shows_all"`
		Move     string `json:"move"`
		Face     string `json:"face"`
	}
	m := b.mug()
	cup := "Her mug is " + mugWords(m.Spot)
	if c := coffeeWords(m, b.Now()); c != "" {
		cup += ", " + c + "."
	} else {
		cup += ", empty."
	}
	if err := b.ask(ctx, llm.Request{
		Tier: "worker", Role: "gesture",
		System:   "You turn a short action " + cfg.CompanionName + " wrote about herself into what her body and face do, where she is, without going anywhere. move: nod, shake_head, tilt_head, wave, yawn, stretch, look_around (glancing about), think (a thinking pose), sip (a sip from her mug: only when it is in her hand or on the desk and has coffee in it), or none. face: smile, grin, smirk, soft (a gentle look), raised_brow, surprised, wide_eyes, frown, sad, or none. Pick what the words show; none when they show nothing of that kind. shows_all: true only when the move and face you picked show everything the action says. False when it says she walks or goes somewhere, stands up or sits down, picks up, carries, fetches, makes, fills, puts down or uses a thing, or anything else those cannot show; false for a sip when the mug is not at hand or is empty. " + cup,
		Messages: []llm.Message{{Role: "user", Content: act}},
		Schema:   gestureSchema, MaxTokens: 60,
	}, &out); err != nil {
		b.Log.Printf("gesture: %v", err)
		return false
	}
	g := &Gesture{At: b.Now()}
	if out.Move != "none" {
		g.Move = out.Move
	}
	if out.Face != "none" {
		g.Face = out.Face
	}
	if g.Move == "" && g.Face == "" {
		return out.ShowsAll
	}
	b.gesture.mu.Lock()
	b.gesture.last = g
	b.gesture.mu.Unlock()
	b.Bus.Publish("room", nil)
	return out.ShowsAll
}

// actTools are the tools that do something in her home.
func actTool(tool string) bool {
	for _, p := range []string{"room.", "wardrobe.", "tv.play", "tv.stop"} {
		if strings.HasPrefix(tool, p) {
			return true
		}
	}
	return false
}
