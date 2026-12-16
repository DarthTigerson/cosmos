package brain

import (
	"context"
	"encoding/base64"
	"strings"
	"sync"
	"time"
)

// Her sight of her own room. Now and then, when where she is or what she
// looks at has changed, the app (if her room is on the screen) renders a
// still from her eyes, the way it does when she turns to look at
// something, and her quick eyes (voice.Eyes) put it into a line of words.
// The line is in her room note while it still fits where she is, so she
// knows what is in front of her: what her monitor shows, the weather in
// the window, the steam off her mug. The still is never kept.

// roomSightAgain is how long a sight of the same thing stays good.
const roomSightAgain = 15 * time.Minute

type roomSight struct {
	mu   sync.Mutex
	key  string // what she was at and looking at
	line string
	at   time.Time
	busy bool
}

// roomSightTick takes a fresh sight of what is in front of her when it has
// changed, or has not been looked at for a while.
func (b *Brain) roomSightTick(ctx context.Context) {
	if b.Eyes == nil || b.S.Get("state") == "asleep" {
		return
	}
	v := b.HerRoom()
	object := v.Clarke.At
	if v.Clarke.Looking != "" {
		object = v.Clarke.Looking
	}
	if object == "" || v.Clarke.Activity == "asleep" {
		return
	}
	key := v.Clarke.At + "|" + object + "|" + v.Clarke.Activity
	b.sight.mu.Lock()
	if b.sight.busy || key == b.sight.key && b.Now().Sub(b.sight.at) < roomSightAgain {
		b.sight.mu.Unlock()
		return
	}
	b.sight.busy = true
	b.sight.mu.Unlock()
	defer func() {
		b.sight.mu.Lock()
		b.sight.busy = false
		b.sight.mu.Unlock()
	}()

	img := b.askEyes(ctx, object, true, 8*time.Second)
	if img == "" {
		return // her room is not on the screen
	}
	_, data, ok := strings.Cut(img, ";base64,")
	pic, err := base64.StdEncoding.DecodeString(data)
	if !ok || err != nil {
		return
	}
	where := "her home"
	if r, ok := homeRoomOf(v.Clarke.Room); ok {
		where = "her " + strings.ToLower(r.Name)
	}
	line, err := b.Eyes.Describe(ctx, pic, "This is what someone sees from her own eyes in "+where+", looking at her "+strings.ToLower(thingName(object))+". In one or two short sentences, say what is in view and anything on a screen or in the window. Only what you can see.")
	if err != nil || line == "" {
		if err != nil {
			b.Log.Printf("room sight: %v", err)
		}
		return
	}
	b.sight.mu.Lock()
	b.sight.key, b.sight.line, b.sight.at = key, line, b.Now()
	b.sight.mu.Unlock()
}

// sightNote is the line in her room note about what she last saw, while it
// still fits where she is; "" otherwise.
func (b *Brain) sightNote(v RoomView) string {
	object := v.Clarke.At
	if v.Clarke.Looking != "" {
		object = v.Clarke.Looking
	}
	key := v.Clarke.At + "|" + object + "|" + v.Clarke.Activity
	b.sight.mu.Lock()
	defer b.sight.mu.Unlock()
	if b.sight.line == "" || b.sight.key != key || b.Now().Sub(b.sight.at) > 2*roomSightAgain {
		return ""
	}
	return "\nA little while ago, looking at your " + strings.ToLower(thingName(object)) + ", your eyes saw: " + b.sight.line + " (Your quick eyes are sometimes wrong.)"
}
