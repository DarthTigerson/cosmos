package brain

import (
	"time"

	"cosmos/core/internal/store"
)

// Writing back. A typed reply is typed somewhere in her home: at her
// keyboard when she is at her desk, otherwise on her phone, wherever she
// is. Either way it takes her hands, so a mug in her hand is put down on
// the nearest surface first (where there is none, the nearest in the next
// room). A spoken reply on a call needs no typing.

// typingStays is how long a place she went to holds once she writes from
// it.
const typingStays = 20 * time.Minute

// typeSurface is where her mug goes when she needs her hands, by the room
// she is in.
var typeSurface = map[string]string{
	"study":    "desk",
	"bedroom":  "nightstand",
	"living":   "tv",
	"kitchen":  "windowsill",
	"workshop": "windowsill",
	"hall":     "desk",
	"garden":   "tv",
}

// startTyping is a typed reply beginning: she gets her hands free and
// takes up her keyboard or her phone.
func (b *Brain) startTyping() {
	b.typing.Add(1)
	// Talking keeps her where she went: she answers on her phone there, and
	// the place she chose does not run out under her mid-conversation.
	if went := b.roomChoice(herAtKey); went != "" {
		b.setRoomChoice(herAtKey, went, typingStays)
	}
	if b.mug().Spot != "hand" {
		return
	}
	v := b.HerRoom()
	spot := "desk"
	if v.Clarke.At != "computer" {
		if s, ok := typeSurface[v.Clarke.Room]; ok {
			spot = s
		}
	}
	if _, err := b.moveMug(spot); err != nil {
		return
	}
	cfg := b.Cfg.Get()
	b.S.AddEvent(store.Event{At: b.Now(), Kind: "system", Actor: cfg.CompanionName, Importance: 1,
		Text: "Put my mug down " + mugWords(spot) + " to type a reply to " + cfg.UserName + "."})
	b.Bus.Publish("room", nil)
}

func (b *Brain) stopTyping() {
	b.typing.Add(-1)
	b.Bus.Publish("room", nil)
}

// phoneUse is what her phone is doing in her hand, for the app: "typing",
// "call", or "".
func (b *Brain) phoneUse(at string) string {
	if b.Call() != nil {
		return "call"
	}
	if b.typing.Load() > 0 && at != "computer" {
		return "typing"
	}
	return ""
}
