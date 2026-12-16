package brain

import (
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"
)

// Calls, as she lives them. While the user calls her she takes her phone
// out in her home. On a video call they see what its camera sees: her
// face (the selfie camera) or, when she turns it round with phone.camera,
// something in her home she wants to show them. The app draws that view
// from her real home and sends it down the call (api: /api/call/frame).

// CallView is the call she is on, for the app: nil when none.
type CallView struct {
	Video bool `json:"video"`
	// Camera is "selfie" or "world"; At is the thing the world camera
	// shows, or "" for whatever she faces.
	Camera string    `json:"camera"`
	At     string    `json:"at,omitempty"`
	Since  time.Time `json:"since"`
}

type callState struct {
	mu sync.Mutex
	on *CallView
}

// SetCall is the core's call server saying a call began, turned into a
// video call, or ended.
func (b *Brain) SetCall(on, video bool) {
	b.call.mu.Lock()
	switch {
	case !on:
		b.call.on = nil
	case b.call.on == nil:
		b.call.on = &CallView{Video: video, Camera: "selfie", Since: b.Now()}
	default:
		b.call.on.Video = b.call.on.Video || video
	}
	b.call.mu.Unlock()
	b.Bus.Publish("room", nil)
}

// Call is the call she is on, or nil.
func (b *Brain) Call() *CallView {
	b.call.mu.Lock()
	defer b.call.mu.Unlock()
	if b.call.on == nil {
		return nil
	}
	c := *b.call.on
	return &c
}

// phoneCamera is phone.camera: which way her phone's camera faces.
func (b *Brain) phoneCamera(which, at string) (map[string]any, error) {
	b.call.mu.Lock()
	c := b.call.on
	if c == nil || !c.Video {
		b.call.mu.Unlock()
		return nil, errors.New("you are not on a video call, so nobody sees your phone's camera")
	}
	switch which {
	case "selfie":
		c.Camera, c.At = "selfie", ""
	case "world":
		if at != "" && !knownThing(at) {
			b.call.mu.Unlock()
			return nil, fmt.Errorf("there is no %q in your home to show", at)
		}
		c.Camera, c.At = "world", at
	default:
		b.call.mu.Unlock()
		return nil, fmt.Errorf("the camera is \"selfie\" or \"world\", not %q", which)
	}
	b.call.mu.Unlock()
	user := b.Cfg.Get().UserName
	if which == "selfie" {
		b.Bus.Publish("room", nil)
		return map[string]any{"camera": "selfie", "note": user + " sees your face again."}, nil
	}
	what := "what is in front of you"
	if at != "" {
		// She turns to it, and walks over when it is across the room.
		b.setRoomChoice(herAtKey, at, 30*time.Minute)
		b.setRoomChoice(lookingKey, at, 5*time.Minute)
		what = "your " + strings.ToLower(thingName(at))
	}
	b.Bus.Publish("room", nil)
	return map[string]any{"camera": "world", "showing": what, "note": user + " now sees " + what + " through your phone, not your face."}, nil
}

// callNote is what she knows of the call she is on; "" when none.
func (b *Brain) callNote() string {
	c := b.Call()
	if c == nil {
		return ""
	}
	user := b.Cfg.Get().UserName
	if !c.Video {
		return "You are on a voice call with " + user + ", your phone in your hand at home."
	}
	s := "You are on a video call with " + user + ", holding your phone up at home. "
	if c.Camera == "selfie" {
		return s + "They see your face through its front camera. You can turn it round to show them something in your home (phone.camera)."
	}
	if c.At != "" {
		return s + "Its camera is turned round: they see your " + strings.ToLower(thingName(c.At)) + ", not you. phone.camera turns it back to your face."
	}
	return s + "Its camera is turned round: they see what is in front of you, not you. phone.camera turns it back to your face."
}
