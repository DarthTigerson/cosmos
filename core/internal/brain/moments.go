package brain

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"strings"
	"time"

	"cosmos/core/internal/config"
	"cosmos/core/internal/store"
)

// Moments the user shows her. When they hold someone up to the camera and
// name them ("look, this is my boy, Link"), the picture that came with the
// message is kept, with her own words for it, as a moment with that
// person: the first time she saw them. It is filed under them, so when
// asked what they look like she has her own picture even if the face
// tracker never caught them. Only on this computer, like every picture.

const momentsKey = "moments"

type moment struct {
	Image  int64     `json:"image"`
	Person int64     `json:"person"`
	Name   string    `json:"name"`
	Saw    string    `json:"saw,omitempty"`
	At     time.Time `json:"at"`
}

// shows reports whether a message is the user showing her something
// through the camera.
func shows(text string) bool {
	padded := " " + norm(text) + " "
	for _, w := range []string{" look ", " see this ", " see him ", " see her ", " meet ", " this is ", " here is ", " here s ", " say hi ", " say hello ", " showing you ", " show you "} {
		if strings.Contains(padded, w) {
			return true
		}
	}
	return false
}

// keepMoment keeps the camera's picture of someone the user showed her.
func (b *Brain) keepMoment(ctx context.Context, cfg config.Config, text, seen string, sessionID int64) {
	if seen == "" || !shows(text) {
		return
	}
	name := ""
	people, _ := b.S.People()
	padded := " " + norm(text) + " "
	var who store.Person
	for _, p := range people {
		for _, n := range append([]string{p.Name}, p.Aliases...) {
			if k := norm(n); k != "" && k != norm(cfg.UserName) && strings.Contains(padded, " "+k+" ") {
				who, name = p, p.Name
			}
		}
	}
	if name == "" {
		return
	}
	_, data, ok := strings.Cut(seen, ";base64,")
	if !ok {
		return
	}
	pic, err := base64.StdEncoding.DecodeString(data)
	if err != nil {
		return
	}
	now := b.Now()
	img, err := b.keepPicture("moment", pic, now)
	if err != nil {
		b.Log.Printf("moment: %v", err)
		return
	}
	saw := ""
	if b.Eyes != nil {
		if line, err := b.Eyes.Describe(ctx, pic, "This is a webcam picture. Someone is showing a person called "+name+" to the camera. In one or two short sentences, say what "+name+" looks like and what is happening. Only what you can see."); err == nil {
			saw = strings.TrimSpace(line)
		}
	}
	var list []moment
	b.S.GetJSON(momentsKey, &list)
	list = append(list, moment{Image: img.ID, Person: who.ID, Name: name, Saw: saw, At: now})
	if len(list) > 200 {
		list = list[len(list)-200:]
	}
	b.S.SetJSON(momentsKey, list)
	line := cfg.UserName + " showed me " + name + " through the camera."
	if saw != "" {
		line += " " + saw
	}
	meta, _ := json.Marshal(map[string]any{"image_id": img.ID, "person_id": who.ID})
	b.S.AddEvent(store.Event{At: now, Kind: "noticed", Actor: cfg.CompanionName, Importance: 4, Text: line, Meta: meta, SessionID: sessionID})
}

// momentOf is the newest moment kept with a person, if any.
func (b *Brain) momentOf(person int64) (moment, bool) {
	var list []moment
	b.S.GetJSON(momentsKey, &list)
	for i := len(list) - 1; i >= 0; i-- {
		if list[i].Person == person {
			return list[i], true
		}
	}
	return moment{}, false
}
