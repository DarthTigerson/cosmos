package brain

import (
	"context"
	"strconv"
	"strings"
	"sync"
	"time"
)

// What she notices of the user's room through his camera and microphone,
// on her own, without being asked: when the picture changes enough (the
// app's sight worker decides), her quick eyes put it into a line; a sound
// that is not speech (the call's detector dropped it) is named by the
// sound tagger. Only these words are kept, and only in memory for a few
// minutes: never the picture, never the sound. They go into her notes so
// she can bring up what she noticed.

const (
	hisRoomKeep   = 10 * time.Minute
	hisRoomLines  = 8
	hisRoomGlance = 15 * time.Second
)

type hisRoomLine struct {
	at   time.Time
	kind string // "seen" or "heard"
	text string
}

type hisRoom struct {
	mu         sync.Mutex
	lines      []hisRoomLine
	lastGlance time.Time
	busy       bool
	sounds     map[string]float64
}

func (b *Brain) noteHisRoom(kind, text string) {
	b.his.mu.Lock()
	defer b.his.mu.Unlock()
	now := b.Now()
	keep := b.his.lines[:0]
	for _, l := range b.his.lines {
		if now.Sub(l.at) < hisRoomKeep {
			keep = append(keep, l)
		}
	}
	b.his.lines = append(keep, hisRoomLine{now, kind, text})
	if len(b.his.lines) > hisRoomLines {
		b.his.lines = b.his.lines[len(b.his.lines)-hisRoomLines:]
	}
}

// GlanceAtHisRoom is the app sending the camera's picture because it has
// changed. At most one every few seconds is looked at.
func (b *Brain) GlanceAtHisRoom(ctx context.Context, jpeg []byte) {
	if b.Eyes == nil {
		return
	}
	b.his.mu.Lock()
	if b.his.busy || b.Now().Sub(b.his.lastGlance) < hisRoomGlance {
		b.his.mu.Unlock()
		return
	}
	b.his.busy, b.his.lastGlance = true, b.Now()
	b.his.mu.Unlock()
	defer func() {
		b.his.mu.Lock()
		b.his.busy = false
		b.his.mu.Unlock()
	}()
	line, err := b.Eyes.Describe(ctx, jpeg, "This is a webcam picture of a room in someone's home. In one short sentence of at most 20 words, say who is there and what they are doing or holding up. Describe people by how they look; never guess names. Only what you can see.")
	if err != nil {
		b.Log.Printf("his room: %v", err)
		return
	}
	if line != "" {
		b.noteHisRoom("seen", line)
	}
}

// HeardInHisRoom is a sound from his microphone that was not speech.
func (b *Brain) HeardInHisRoom(ctx context.Context, wav []byte) {
	b.his.mu.Lock()
	if b.his.sounds == nil {
		b.his.sounds = map[string]float64{}
	}
	at := float64(b.Now().UnixMilli()) / 1000
	last := b.his.sounds
	b.his.mu.Unlock()
	// soundsIn reads and writes last; one sound is tagged at a time (the
	// call sends them one by one).
	if heard := b.soundsIn(ctx, wav, at, last); heard != "" {
		b.noteHisRoom("heard", heard)
	}
}

// hisRoomNote is what she noticed of his room in the last minutes; "" when
// nothing.
func (b *Brain) hisRoomNote(user string) string {
	b.his.mu.Lock()
	defer b.his.mu.Unlock()
	now := b.Now()
	var lines []string
	for _, l := range b.his.lines {
		if d := now.Sub(l.at); d < hisRoomKeep {
			ago := "just now"
			if m := int(d.Minutes()); m == 1 {
				ago = "a minute ago"
			} else if m > 1 {
				ago = strconv.Itoa(m) + " minutes ago"
			}
			lines = append(lines, "- "+ago+", "+map[string]string{"seen": "you saw: ", "heard": "you heard: "}[l.kind]+l.text)
		}
	}
	if len(lines) == 0 {
		return ""
	}
	return "\nWhat you noticed of " + user + "'s room on your own, through the camera and the microphone (your quick eyes and ears are sometimes wrong; nothing of it is kept). You may bring it up if it fits:\n" + strings.Join(lines, "\n")
}
