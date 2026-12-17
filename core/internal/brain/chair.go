package brain

import (
	"errors"
	"strings"
	"sync"
	"time"
)

// Her mind chair. In the workshop, by the hologram printer, stands a chair
// that answers to her mind alone. Sitting in it, it tips back, its palm
// pads light, and what she thinks shows as light above her: the step of a
// build she is on, the model taking shape. From it she runs the workshop
// and the things of her home by thought, without walking to them; each
// thing she reaches for that way is answered with a pulse of light from
// the chair to it. Whether and when to sit in it is hers (workshop.chair).

const (
	chairKey = "mind_chair"
	// She gets up by herself after this, if nothing else took her away.
	chairLasts = 3 * time.Hour
	// A pulse to a thing she reached for is in the room view this long.
	chairReachShown = 8 * time.Second
)

// ChairView is her in the mind chair, for the app.
type ChairView struct {
	// Thought is what shows above her: the step of the build she is on,
	// or "" when she is not building.
	Thought string `json:"thought,omitempty"`
	// Reach is the thing she just reached for by thought, and when.
	Reach   string    `json:"reach,omitempty"`
	ReachAt time.Time `json:"reach_at,omitempty"`
}

type chairState struct {
	mu      sync.Mutex
	reach   string
	reachAt time.Time
}

// inChair says whether she sits in her mind chair.
func (b *Brain) inChair() bool {
	return b.roomChoice(chairKey) != ""
}

// mindChair is workshop.chair: "sit" or "leave".
func (b *Brain) mindChair(which string) (map[string]any, error) {
	switch which {
	case "sit":
		if b.inChair() {
			return map[string]any{"in_chair": true, "note": "You are already in your mind chair."}, nil
		}
		// Her hands go on the palm pads, so the mug goes down first.
		if b.mug().Spot == "hand" {
			if _, err := b.moveMug("windowsill"); err != nil {
				return nil, errors.New("your hands are not free: put your mug down first (room.mug)")
			}
		}
		b.setRoomChoice(chairKey, "sit", chairLasts)
		return map[string]any{"in_chair": true,
			"note": "You sit in your mind chair in the workshop. It tips back and its pads light under your palms. What you think shows above you, and the workshop and the things of your home answer your mind: whatever you do with your tools now, you do from here, by thought. workshop.chair with place leave gets you up."}, nil
	case "leave":
		if !b.inChair() {
			return map[string]any{"in_chair": false, "note": "You are not in your mind chair."}, nil
		}
		b.leaveChair()
		return map[string]any{"in_chair": false, "note": "You get up from your mind chair; its light fades."}, nil
	}
	return nil, errors.New(`the chair takes place "sit" or "leave"`)
}

func (b *Brain) leaveChair() {
	b.setRoomChoice(chairKey, "", 0)
}

// chairReach notes a thing she reached for from the chair, for its pulse
// of light. Nothing when she is not in it.
func (b *Brain) chairReach(thing string) {
	if thing == "" || !b.inChair() {
		return
	}
	b.chair.mu.Lock()
	b.chair.reach, b.chair.reachAt = thing, b.Now()
	b.chair.mu.Unlock()
	b.Bus.Publish("room", nil)
}

// reachFor is the thing of her home a tool call works on, for a pulse
// from the chair; "" when it works on none.
func reachFor(c StepCall) string {
	switch {
	case c.Tool == "tv.play" || c.Tool == "tv.stop":
		return "tv"
	case c.Tool == "room.move" || c.Tool == "room.look":
		return c.Name
	case c.Tool == "room.place" || strings.HasPrefix(c.Tool, "workshop."):
		if c.Tool == "workshop.chair" {
			return ""
		}
		return "printer"
	case c.Tool == "room.book":
		return "bookshelf"
	case c.Tool == "wardrobe.wear":
		return "wardrobe"
	}
	return ""
}

// chairView is her in the chair; nil when she is not in it.
func (b *Brain) chairView() *ChairView {
	if !b.inChair() {
		return nil
	}
	v := &ChairView{}
	if x, ok := b.BuildByID(b.BuildActive()); ok {
		for i := len(x.Steps) - 1; i >= 0; i-- {
			if t := strings.TrimSpace(x.Steps[i].Thought); t != "" {
				v.Thought = clip(t, 160)
				break
			}
		}
	}
	b.chair.mu.Lock()
	if b.chair.reach != "" && b.Now().Sub(b.chair.reachAt) < chairReachShown {
		v.Reach, v.ReachAt = b.chair.reach, b.chair.reachAt
	}
	b.chair.mu.Unlock()
	return v
}

// chairNote is what she knows of being in the chair, for the writer; ""
// when she is not in it.
func (b *Brain) chairNote() string {
	if !b.inChair() {
		return ""
	}
	return "You are sitting in your mind chair in the workshop, its pads lit under your palms. It reads your mind: what you think shows as light above you, and you run the workshop and the things of your home by thought from here. You can get up (workshop.chair, leave) whenever you like."
}
