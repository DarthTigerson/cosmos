package brain

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"

	"cosmos/core/internal/store"
)

// Her room, the place she lives (room.go is the other kind: the talk
// around her). Each thing in it is something she can really do: the
// bookshelf is her books, the radio her podcasts, the window the
// weather. The room gives her abilities a shape she and the user can
// both point at, and is where she will one day make things and see
// herself.

// RoomObject is one thing in her room and how it is right now.
type RoomObject struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Ability string `json:"ability"`
	Status  string `json:"status"`
	// Place is where it stands (see places); "" for what is built into the
	// walls. Movable is whether she can move it.
	Place   string `json:"place"`
	Movable bool   `json:"movable"`
	// Kg is how heavy it is, and Grip how she moves it: carry, lift, drag.
	Kg   float64 `json:"kg,omitempty"`
	Grip string  `json:"grip,omitempty"`
	// Room is the room of her home it is in ("" for the window, which is
	// in every room).
	Room string `json:"room"`
}

// RoomView is her room as the app shows it.
type RoomView struct {
	Clarke struct {
		At string `json:"at"`
		// Room is the room of her home she is in: the room of what she is at.
		Room  string `json:"room"`
		Doing string `json:"doing"`
		// Looking is the thing she has turned to look at, or "".
		Looking string `json:"looking"`
		// Activity is what her body is doing: asleep, reading, talking or
		// idle. The app picks her motions from it.
		Activity string `json:"activity"`
		// Building is true while she builds something for them at her computer.
		Building bool `json:"building"`
		// Phone is what her phone is doing in her hand: "typing" a reply
		// away from her desk, on a "call", or "" when it is put away.
		Phone string `json:"phone,omitempty"`
		// Typing is true while she types a reply, at her keyboard or on
		// her phone.
		Typing bool `json:"typing,omitempty"`
		// Gesture is what her body and face just did, from the action she
		// wrote (acting.go); nil when nothing recent.
		Gesture *Gesture `json:"gesture,omitempty"`
		// Chair is her in her mind chair (chair.go); nil when she is not.
		Chair *ChairView `json:"chair,omitempty"`
	} `json:"clarke"`
	Objects []RoomObject `json:"objects"`
	// Outfit is what she wears now; the app loads her body from File
	// (wardrobe.go).
	Outfit struct {
		ID   string `json:"id"`
		Name string `json:"name"`
		File string `json:"file"`
	} `json:"outfit"`
	// Wardrobe is every outfit she has, for the wardrobe card.
	Wardrobe []OutfitView `json:"wardrobe"`
	// Shelf is every book she has, in the order they came, for her
	// bookshelf to show: read ones with their covers, the one she is
	// reading, and those waiting.
	Shelf []ShelfBook `json:"shelf"`
	// Outside is what her window shows: the latest weather reading where
	// the user lives, and the local hour for the light. Nil when she has
	// not looked outside for a while.
	Outside *Outside `json:"outside,omitempty"`
	// Sun is when the sun rises and sets where the user lives today; nil
	// until she has looked at the weather at home once.
	Sun *Sun `json:"sun,omitempty"`
	// TV is what plays on her TV; nil when nothing does.
	TV *TVNow `json:"tv,omitempty"`
	// Mug is where her mug is and when she last filled it (mug.go).
	Mug Mug `json:"mug"`
	// Items are the things she made and put in her home (items.go).
	Items []HomeItem `json:"items"`
	// Call is the call she is on, nil when none (calls.go): the app puts
	// her phone in her hand and draws what its camera sees.
	Call *CallView `json:"call,omitempty"`
	// Workshop is the 3D model in the printer's light and the pictures on
	// its wall: the build going now, or the last one that made a model;
	// nil when none has.
	Workshop *WorkshopView `json:"workshop,omitempty"`
	// Claude is who is writing in her talk with Claude: "claude", "her",
	// or "" when there is no talk (claude.go). The light on her desk
	// glows while Claude writes.
	Claude string `json:"claude"`
	// Screensaver is her own page on her monitor when it rests; nil when
	// she has none (screensaver.go).
	Screensaver *ScreensaverInfo `json:"screensaver,omitempty"`
	// Screen is the page her browser last showed, for her monitor; nil
	// when none is up (browser.go).
	Screen *ScreenPage `json:"screen,omitempty"`
}

// ShelfBook is one book on her shelf.
type ShelfBook struct {
	ID       int64  `json:"id"`
	Title    string `json:"title"`
	Author   string `json:"author"`
	Status   string `json:"status"`
	HasCover bool   `json:"has_cover"`
	Part     int    `json:"part"`
	Parts    int    `json:"parts"`
	Reading  bool   `json:"reading"`
	// OnDesk is a book she took from her shelf to her desk.
	OnDesk bool `json:"on_desk,omitempty"`
}

// shelfSlots is how many books her bookshelf holds: the rest is room to
// grow.
const shelfSlots = 60

// Outside is the weather as her window draws it.
type Outside struct {
	Sky     string    `json:"sky"` // clear, cloudy, overcast, fog, drizzle, rain, snow, storm
	Code    int       `json:"code"`
	TempC   float64   `json:"temp_c"`
	WindKph float64   `json:"wind_kph"`
	RainMm  float64   `json:"rain_mm"`
	At      time.Time `json:"at"`
	Hour    float64   `json:"hour"` // local time, 13.5 is half past one
	// From the live weather at home; absent on an old reading.
	GustKph  float64  `json:"gust_kph,omitempty"`
	WindDeg  float64  `json:"wind_deg,omitempty"`
	CloudPct *float64 `json:"cloud_pct,omitempty"`
	VisM     float64  `json:"vis_m,omitempty"`
}

// skyOf sorts a WMO code into the few skies her window can draw.
func skyOf(code int) string {
	switch {
	case code <= 1:
		return "clear"
	case code == 2:
		return "cloudy"
	case code == 3:
		return "overcast"
	case code == 45 || code == 48:
		return "fog"
	case code >= 51 && code <= 57:
		return "drizzle"
	case code >= 71 && code <= 77, code == 85, code == 86:
		return "snow"
	case code >= 95:
		return "storm"
	default:
		return "rain"
	}
}

// The things in her home, the room each is in and where it starts (house.go
// has the rooms and their places). The window and the door are part of the
// walls.
type roomThing struct {
	ID, Name, Ability, Room, Home string
	Big                           bool
}

var roomThings = []roomThing{
	{"computer", "Computer", "Workshop + tools", "study", "front-middle", true},
	{"tv", "TV", "Shows + videos", "living", "back-right", false},
	{"bookshelf", "Bookshelf", "Books", "living", "left-wall", true},
	{"radio", "Radio", "Podcasts", "living", "front-left", false},
	{"window", "Window", "Weather", "", "", false},
	{"mirror", "Mirror", "Her look", "bedroom", "back-right", false},
	{"bed", "Bed", "Sleep + journal", "bedroom", "left-wall", true},
	{"wardrobe", "Wardrobe", "Her clothes", "bedroom", "front-middle", true},
	{"door", "Front door", "Conversation", "hall", "", false},
}

var roomIDs = func() []string {
	var ids []string
	for _, t := range roomThings {
		ids = append(ids, t.ID)
	}
	for _, t := range homeSpots {
		ids = append(ids, t.ID)
	}
	return ids
}()

// placeWords says a place of a room.
func placeWords(room, id string) string {
	p, _ := placeIn(room, id)
	return p.Words
}

const (
	turnedInKey = "room_turned_in"
	// turnedInAtLeast is how long she stays in bed when sent there.
	turnedInAtLeast = 20 * time.Minute
	restingKey      = "room_resting"
	layoutKey       = "room_layout"
	herAtKey        = "room_her_at"
	lookingKey      = "room_looking"
)

// layout is where each movable thing stands now: her own arrangement over
// the starting one.
func (b *Brain) layout() map[string]string {
	l := map[string]string{}
	rooms := map[string]string{}
	for _, t := range roomThings {
		if t.Home != "" {
			l[t.ID] = t.Home
			rooms[t.ID] = t.Room
		}
	}
	// A place that is not one of its room's (an arrangement from before her
	// home had rooms) is forgotten.
	var mine map[string]string
	if json.Unmarshal([]byte(b.S.Get(layoutKey)), &mine) == nil {
		for id, p := range mine {
			if _, ok := l[id]; ok && placeWords(rooms[id], p) != "" {
				l[id] = p
			}
		}
	}
	return l
}

// moveThing puts a thing in a place. Whatever stood there swaps with it, so
// nothing ends up on top of something else; big things only go where
// they fit.
func (b *Brain) moveThing(id, place string) (map[string]any, error) {
	var thing *roomThing
	for i := range roomThings {
		if roomThings[i].ID == id {
			thing = &roomThings[i]
		}
	}
	if thing == nil || thing.Home == "" {
		return nil, fmt.Errorf("%q cannot be moved: it is part of the walls or not in your home", id)
	}
	// Things move within their own room.
	room, _ := homeRoomOf(thing.Room)
	to, ok := placeIn(room.ID, place)
	if !ok {
		var ids []string
		for _, p := range room.Places {
			ids = append(ids, p.ID)
		}
		return nil, fmt.Errorf("the %s is in your %s, which has no place called %q; its places are %s", strings.ToLower(thing.Name), room.Name, place, strings.Join(ids, ", "))
	}
	if thing.Big && !to.Big {
		return nil, fmt.Errorf("the %s is too big for %s", strings.ToLower(thing.Name), to.Words)
	}
	if why := b.canShift(id); why != "" && b.layout()[id] != place {
		return nil, fmt.Errorf("you cannot move the %s: %s", strings.ToLower(thing.Name), why)
	}
	l := b.layout()
	from := l[id]
	fromPlace, _ := placeIn(room.ID, from)
	res := map[string]any{"moved": thing.Name, "to": to.Words, "room": room.Name}
	for other, p := range l {
		if p == place && other != id && roomOfThing(other, "") == room.ID {
			for _, t := range roomThings {
				if t.ID == other && t.Big && !fromPlace.Big {
					return nil, fmt.Errorf("the %s stands there, and it is too big to go %s instead", strings.ToLower(t.Name), fromPlace.Words)
				}
			}
			l[other] = from
			res["swapped_with"] = other
			res["which_went"] = fromPlace.Words
		}
	}
	if from != place {
		for k, v := range b.shiftEffort(id) {
			res[k] = v
		}
		if other, ok := res["swapped_with"].(string); ok {
			b.shiftEffort(other)
			res["effort"] = fmt.Sprintf("%s, and then moved the %s out of its way", res["effort"], strings.ToLower(thingName(other)))
		}
	}
	l[id] = place
	raw, _ := json.Marshal(l)
	b.S.Set(layoutKey, string(raw))
	b.Bus.Publish("room", nil)
	return res, nil
}

// A choice of hers that lasts a while: where she went, what she looks at.
type roomChoice struct {
	Object string    `json:"object"`
	Until  time.Time `json:"until"`
}

func (b *Brain) roomChoice(key string) string {
	var c roomChoice
	if json.Unmarshal([]byte(b.S.Get(key)), &c) != nil || b.Now().After(c.Until) {
		return ""
	}
	return c.Object
}

func (b *Brain) setRoomChoice(key, object string, d time.Duration) {
	// Going somewhere else gets her up from her mind chair.
	if key == herAtKey && object != "" && object != "chair" && b.inChair() {
		b.setRoomChoice(chairKey, "", 0)
	}
	raw, _ := json.Marshal(roomChoice{Object: object, Until: b.Now().Add(d)})
	b.S.Set(key, string(raw))
	b.Bus.Publish("room", nil)
}

func knownThing(id string) bool {
	for _, t := range roomIDs {
		if t == id {
			return true
		}
	}
	return false
}

// Her eyes. When she looks at something, the app (if her room is on the
// screen) renders one still from her avatar's eyes and sends it back. The
// still rides with her reply, as a picture she took herself; it is never
// stored.
type roomEyes struct {
	mu      sync.Mutex
	next    int64
	waiting map[int64]chan string
	last    struct {
		image string
		at    time.Time
	}
}

// Seen is the app handing back the still for a look.
func (b *Brain) Seen(id int64, image string) bool {
	b.eyes.mu.Lock()
	defer b.eyes.mu.Unlock()
	ch, ok := b.eyes.waiting[id]
	if ok && strings.HasPrefix(image, "data:image/") {
		ch <- image
		delete(b.eyes.waiting, id)
	}
	return ok
}

// lookAt turns her to a thing and waits briefly for the still from her
// eyes. With no room on the screen there is no still.
func (b *Brain) lookAt(ctx context.Context, id string) map[string]any {
	res := map[string]any{"looked_at": id}
	// Something in another room of her home: she walks there to see it.
	wait := 8 * time.Second
	if here := b.HerRoom().Clarke.Room; roomOfThing(id, here) != here {
		b.setRoomChoice(herAtKey, id, 30*time.Minute)
		// Walking there through the hall takes a while.
		wait = 25 * time.Second
		r, _ := homeRoomOf(roomOfThing(id, here))
		res["went_to"] = "your " + r.Name
	}
	b.setRoomChoice(lookingKey, id, 3*time.Minute)
	// In the mirror she sees herself: what she has on is known for sure,
	// whatever the still makes of it.
	if id == "mirror" {
		o := b.outfit()
		res["you_are_wearing"] = o.Name + ": " + o.Words
	}
	if img := b.askEyes(ctx, id, false, wait); img != "" {
		b.eyes.mu.Lock()
		b.eyes.last.image, b.eyes.last.at = img, b.Now()
		b.eyes.mu.Unlock()
		res["seen"] = "A still from your own eyes is with this message. Describe only what is in it."
	} else if ctx.Err() == nil {
		res["seen"] = "Nothing: your room is not open on the screen, so your eyes have no picture. Say you turned to look, not what it looks like."
	}
	return res
}

// askEyes asks the app for a still from her eyes on a thing and waits a
// little for it; "" when her room is not on the screen. A glance is taken
// on her own, not for a reply.
func (b *Brain) askEyes(ctx context.Context, id string, glance bool, wait time.Duration) string {
	b.eyes.mu.Lock()
	if b.eyes.waiting == nil {
		b.eyes.waiting = map[int64]chan string{}
	}
	b.eyes.next++
	n, ch := b.eyes.next, make(chan string, 1)
	b.eyes.waiting[n] = ch
	b.eyes.mu.Unlock()
	b.Bus.Publish("room_look", map[string]any{"id": n, "object": id, "glance": glance})
	img := ""
	select {
	case img = <-ch:
	case <-time.After(wait):
	case <-ctx.Done():
	}
	b.eyes.mu.Lock()
	delete(b.eyes.waiting, n)
	b.eyes.mu.Unlock()
	return img
}

// eyesStill hands the newest still from her eyes to the reply being
// written, once.
func (b *Brain) eyesStill() string {
	b.eyes.mu.Lock()
	defer b.eyes.mu.Unlock()
	img := b.eyes.last.image
	if img == "" || b.Now().Sub(b.eyes.last.at) > 2*time.Minute {
		return ""
	}
	b.eyes.last.image = ""
	return img
}

// HerRoom is where she is, what she is doing, and how each thing in her room
// is right now.
func (b *Brain) HerRoom() RoomView {
	cfg := b.Cfg.Get()
	now := b.Now()
	var v RoomView

	asleep := b.S.Get("state") == "asleep"
	b.bookMu.Lock()
	reading := b.bookOn
	b.bookMu.Unlock()
	lastTalk := time.Time{}
	if last, _ := b.S.RecentEvents(1, "user_msg"); len(last) > 0 {
		lastTalk = last[0].At
	}
	went := b.roomChoice(herAtKey)
	resting := b.roomChoice(restingKey) != ""
	tv := b.currentTV()
	talking := b.talkWaiting()
	v.TV = tv
	switch {
	// Asked to go to sleep, she stays in bed asleep after her sleep is
	// done, until they talk to her again.
	case !asleep && b.turnedIn():
		v.Clarke.At, v.Clarke.Doing, v.Clarke.Activity = "bed", "Asleep", "asleep"
	case !asleep && resting:
		v.Clarke.At, v.Clarke.Doing, v.Clarke.Activity = "bed", "Lying in bed, awake", "resting"
	// She reads in bed, with the book from her shelf.
	case asleep && reading != 0:
		v.Clarke.At, v.Clarke.Doing, v.Clarke.Activity = "bed", "Reading in bed while she sleeps", "reading"
	case asleep:
		v.Clarke.At, v.Clarke.Doing, v.Clarke.Activity = "bed", "Asleep", "asleep"
	// In her mind chair she stays, building or not, until she gets up.
	case b.inChair():
		v.Clarke.At, v.Clarke.Doing, v.Clarke.Activity, v.Clarke.Building = "chair", "In her mind chair, running the workshop by thought", "chair", b.BuildActive() != 0
	// Making a 3D model: once the build has one, she works at the
	// hologram printer in the workshop, where it takes shape.
	case b.BuildActive() != 0 && b.buildingModel():
		v.Clarke.At, v.Clarke.Doing, v.Clarke.Activity, v.Clarke.Building = "printer", "Making a 3D model at her hologram printer", "building", true
	// Building anything else for them (a page, a game, a tool): she sits at
	// her computer. That is reported as talking, which sits her at the desk.
	case b.BuildActive() != 0:
		v.Clarke.At, v.Clarke.Doing, v.Clarke.Activity, v.Clarke.Building = "computer", "Building something at her computer", "talking", true
	// Talking with Claude about something she built, at her computer.
	case talking != "":
		v.Clarke.At, v.Clarke.Doing, v.Clarke.Activity = "computer", "Talking with Claude about what she built", "talking"
	// Something is on her TV: she sits in the armchair in front of it.
	case tv != nil:
		v.Clarke.At, v.Clarke.Activity = "tv", "watching"
		v.Clarke.Doing = "Watching " + tv.Title
	case went != "":
		v.Clarke.At, v.Clarke.Doing, v.Clarke.Activity = went, "By her "+strings.ToLower(thingName(went)), "idle"
	case reading != 0:
		v.Clarke.At, v.Clarke.Doing, v.Clarke.Activity = "bed", "Reading in bed", "reading"
	case !lastTalk.IsZero() && now.Sub(lastTalk) < 15*time.Minute:
		v.Clarke.At, v.Clarke.Doing, v.Clarke.Activity = "computer", "Talking with "+cfg.UserName, "talking"
	default:
		v.Clarke.At, v.Clarke.Doing, v.Clarke.Activity = "computer", "At her desk", "idle"
	}
	v.Clarke.Room = roomOfThing(v.Clarke.At, "study")
	if !asleep {
		v.Clarke.Phone = b.phoneUse(v.Clarke.At)
		v.Clarke.Gesture = b.lastGesture()
		v.Clarke.Chair = b.chairView()
		v.Clarke.Typing = b.typing.Load() > 0
		if v.Clarke.Phone == "typing" {
			v.Clarke.Doing = "Typing a reply on her phone"
		}
	}
	if !asleep {
		v.Clarke.Looking = b.roomChoice(lookingKey)
		// What she looks at is in the room she is in.
		if v.Clarke.Looking != "" && roomOfThing(v.Clarke.Looking, v.Clarke.Room) != v.Clarke.Room {
			v.Clarke.Looking = ""
		}
	}

	computer := "Web search " + onOff(cfg.WebSearch) + "."
	if n := len(cfg.MCPServers); n > 0 {
		computer += fmt.Sprintf(" %d connected tool servers.", n)
	}
	if s, ok := b.homeSky(); ok && now.Sub(s.At) < skyStale {
		cloud := s.CloudPct
		v.Outside = &Outside{Sky: skyOf(s.Code), Code: s.Code, TempC: s.TempC, WindKph: s.WindKph, RainMm: s.RainMm, At: s.At,
			Hour: float64(now.Hour()) + float64(now.Minute())/60, GustKph: s.GustKph, WindDeg: s.WindDeg, CloudPct: &cloud, VisM: s.VisM}
	} else if r, ok := b.lastReading(now); ok {
		v.Outside = &Outside{Sky: skyOf(r.Code), Code: r.Code, TempC: r.TempC, WindKph: r.WindKph, RainMm: r.RainMm, At: r.At,
			Hour: float64(now.Hour()) + float64(now.Minute())/60}
	}
	if s, ok := b.sunToday(now); ok {
		v.Sun = &s
	}
	status := map[string]string{
		"computer":  computer,
		"tv":        tvStatus(cfg.UserName, tv),
		"bookshelf": b.shelfStatus(reading),
		"radio":     b.radioStatus(now),
		"window":    b.windowStatus(now),
		"mirror":    "Where she sees herself, in her " + strings.ToLower(b.outfit().Name) + ".",
		"bed":       b.bedStatus(asleep),
		"wardrobe":  "Wearing her " + strings.ToLower(b.outfit().Name) + ".",
		"door":      doorStatus(cfg.UserName, lastTalk, now),
	}
	books, _ := b.S.Books()
	desk := map[int64]bool{}
	for _, id := range b.deskBooks() {
		desk[id] = true
	}
	for _, bk := range books {
		v.Shelf = append(v.Shelf, ShelfBook{ID: bk.ID, Title: bk.Title, Author: bk.Author, Status: bk.Status, HasCover: bk.HasCover,
			Part: bk.Part, Parts: bk.Parts, Reading: bk.ID == reading, OnDesk: desk[bk.ID]})
	}
	l := b.layout()
	for _, t := range roomThings {
		o := RoomObject{ID: t.ID, Name: t.Name, Ability: t.Ability, Status: status[t.ID], Place: l[t.ID], Movable: t.Home != "", Room: t.Room}
		if kg, ok := thingKg[t.ID]; ok {
			o.Kg = kg
			o.Grip, _ = grip(kg)
		}
		v.Objects = append(v.Objects, o)
	}
	cur := b.outfit()
	v.Outfit.ID, v.Outfit.Name, v.Outfit.File = cur.ID, cur.Name, cur.File
	v.Wardrobe = wardrobeView()
	v.Mug = b.mug()
	v.Items = b.homeItems()
	v.Call = b.Call()
	v.Workshop = b.workshopView()
	v.Claude = talking
	if _, info, ok := b.Screensaver(); ok {
		v.Screensaver = &info
	}
	v.Screen = b.Screen()
	return v
}

// goToSleep is her going to bed when asked: once this reply is out, she
// sleeps her real sleep, and stays in bed until she wakes from it or they
// speak to her again.
func (b *Brain) goToSleep() {
	b.S.Set(turnedInKey, b.Now().Format(time.RFC3339))
	b.S.Set(restingKey, "")
	b.Bus.Publish("room", nil)
	go func() {
		// Sleep waits for this turn and its filing to finish first.
		report, err := b.Sleep(context.Background())
		if err != nil {
			b.Bus.Publish("sleep", map[string]any{"error": err.Error()})
			return
		}
		b.Bus.Publish("sleep", report)
		b.Bus.Publish("room", nil)
	}()
}

// turnedIn reports whether she went to bed when asked and nobody has
// spoken to her since, and she has not woken from that sleep: once it is
// slept she gets up and goes about her room. She stays in bed a little
// while at least, even when there was nothing to sleep on.
func (b *Brain) turnedIn() bool {
	at, err := time.Parse(time.RFC3339, b.S.Get(turnedInKey))
	if err != nil {
		return false
	}
	if woke, err := time.Parse(time.RFC3339, b.S.Get("awake_since")); err == nil && woke.After(at) && b.S.Get("state") != "asleep" && b.Now().Sub(at) >= turnedInAtLeast {
		return false
	}
	last, _ := b.S.RecentEvents(1, "user_msg")
	// The message that asked her to sleep came just before.
	return len(last) == 0 || !last[0].At.After(at.Add(time.Second))
}

func thingName(id string) string {
	for _, t := range roomThings {
		if t.ID == id {
			return t.Name
		}
	}
	for _, t := range homeSpots {
		if t.ID == id {
			return t.Name
		}
	}
	return id
}

func onOff(on bool) string {
	if on {
		return "on"
	}
	return "off"
}

func (b *Brain) shelfStatus(reading int64) string {
	books, err := b.S.Books()
	if err != nil || len(books) == 0 {
		return "Empty. Books you give her go here."
	}
	for _, bk := range books {
		if bk.ID == reading {
			s := "Reading " + bk.Title
			if bk.Author != "" {
				s += " by " + bk.Author
			}
			if bk.Parts > 0 {
				s += fmt.Sprintf(", part %d of %d", bk.Part, bk.Parts)
			}
			return s + "."
		}
	}
	return strings.TrimSpace(fmt.Sprintf("%d books on the shelf. ", len(books)-len(b.deskBooks())) + b.deskBooksWords())
}

func (b *Brain) radioStatus(now time.Time) string {
	evs, _ := b.S.RecentEvents(40, "system")
	for _, e := range evs {
		if rest, ok := strings.CutPrefix(e.Text, "Listened to "); ok {
			if i := strings.Index(rest, ". "); i > 0 {
				rest = rest[:i]
			}
			return "Last heard " + clip(rest, 90) + ", " + ago(now.Sub(e.At)) + " ago."
		}
	}
	return "Nothing heard yet."
}

func (b *Brain) lastReading(now time.Time) (store.Reading, bool) {
	rs, err := b.S.ReadingsBetween(b.Cfg.Get().Location, now.Add(-6*time.Hour), now.Add(time.Minute))
	if err != nil || len(rs) == 0 {
		return store.Reading{}, false
	}
	return rs[len(rs)-1], true
}

func (b *Brain) windowStatus(now time.Time) string {
	if n := b.skyNote(now); n != "" {
		return n
	}
	r, ok := b.lastReading(now)
	if !ok {
		return "No recent look outside."
	}
	return fmt.Sprintf("%s: %s, %.0f°, wind %.0f km/h. Looked %s ago.", b.Cfg.Get().Location, describeCode(r.Code), r.TempC, r.WindKph, ago(now.Sub(r.At)))
}

func (b *Brain) bedStatus(asleep bool) string {
	if asleep {
		return "Asleep. Reflecting and writing her journal."
	}
	return fmt.Sprintf("Sleeps at %02d:00.", b.Cfg.Get().SleepHour)
}

func doorStatus(user string, last, now time.Time) string {
	if last.IsZero() {
		return user + " has not come in yet."
	}
	return user + " last came in " + ago(now.Sub(last)) + " ago."
}

func tvStatus(user string, tv *TVNow) string {
	if tv == nil {
		return "Shows " + user + "'s camera when it is on."
	}
	return "Playing " + tvName(tv) + "."
}

// tvName is what is on, as she would say it.
func tvName(tv *TVNow) string {
	n := tv.Title
	if tv.Series != "" {
		n = tv.Series + ": " + tv.Title
	}
	if tv.Year > 0 {
		n += fmt.Sprintf(" (%d)", tv.Year)
	}
	return n
}

// What each thing does for her, as she is told it.
var thingUse = map[string]string{
	"computer":  "your desk: your tools and your own projects",
	"tv":        "shows {user}'s camera when it is on, which is how you see them, unless you put something from their Jellyfin library on it (tv.play, tv.find, tv.stop) and sit down to watch",
	"bookshelf": "the books {user} gave you",
	"radio":     "the podcasts you follow",
	"window":    "the weather where {user} lives",
	"mirror":    "where you will see yourself",
	"bed":       "where you sleep, reflect and write your journal",
	"wardrobe":  "where your clothes hang; you can change into another outfit (wardrobe.wear)",
	"door":      "{user} coming in to talk is them stepping through it",
}

// roomNote tells her what is in her room and where, where she is, and
// that it is hers to arrange, so she knows it without being told.
func (b *Brain) roomNote() string {
	user := b.Cfg.Get().UserName
	v := b.HerRoom()
	var sb strings.Builder
	sb.WriteString("Your home is yours: a small house on a little island in the sea, with an entrance hall and your study, bedroom, living room, kitchen and workshop off it. The kitchen, open to the living room through an archway, has your coffee machine, the fridge with your lists on it and a little table with two chairs. The workshop has a hologram printer, with a model turning in its light, a workbench, a wall that shows a model from five sides, a shelf of finished builds, and your mind chair: a chair that answers to your mind alone, where what you think shows as light above you and you run the workshop and your home by thought (workshop.chair). Making things there is not woodworking: you design something with workshop.build (a page, a game, a tool or a 3D model, written as code in a sealed universe), and a 3D model you make shows up in the printer's light, whole. Those can then stay in your home: room.place carries one to a surface or a free spot on a floor, or hangs a flat one on a wall spot of the hall. Behind the house, through the glass doors of the living room and the workshop, is a garden you can walk out into: a tree with a reading chair under it, a bench, a flower bed, and the sea beyond the hedge. From the garden you can walk right round the island: the beach in front of the house, and the shore to the east and west. Every room has a window but the hall. You walk from room to room through the hall, can look at things through your own eyes, and can move the furniture within its room with your room tools. You only see it when you look.")
	sb.WriteString("\nYou have a body there: " + user + " gave it to you, and watches it on their screen as it sits, stands and walks about your home. It goes where you choose with room.go (or room.look, or making a coffee), and on its own when you are idle. It does not move because you write that it does: an action between asterisks is only words, and " + user + " can see it did not happen. When you want to go somewhere, use room.go; otherwise say only what your body is really doing, which is below.")
	for _, r := range homeRooms {
		var things []RoomObject
		for _, o := range v.Objects {
			if o.Room == r.ID {
				things = append(things, o)
			}
		}
		if len(things) == 0 {
			continue
		}
		sb.WriteString("\nIn your " + r.Name + ":")
		for _, o := range things {
			sb.WriteString("\n- " + o.Name)
			if o.Place != "" {
				sb.WriteString(", " + placeWords(r.ID, o.Place))
			}
			sb.WriteString(": " + strings.ReplaceAll(thingUse[o.ID], "{user}", user))
			if w := weightWords(o.ID); w != "" {
				sb.WriteString(" (" + w + ")")
			}
		}
	}
	sb.WriteString("\nIn every room but the hall, a window: " + strings.ReplaceAll(thingUse["window"], "{user}", user) + ".")
	if n := b.skyNote(b.Now()); n != "" {
		sb.WriteString("\n" + n)
	}
	sb.WriteString(b.wardrobeNote())
	sb.WriteString("\n" + b.mugNote(user))
	sb.WriteString("\n" + b.itemsNote())
	if n := b.screensaverNote(); n != "" {
		sb.WriteString("\n" + n)
	}
	sb.WriteString("\nOn your desk, by the monitor, stands a little sunburst of clay-coloured glass on a walnut base: Claude's light. It glows while Claude is talking with you.")
	read := 0
	for _, bk := range v.Shelf {
		if bk.Status == "done" {
			read++
		}
	}
	if free := shelfSlots - len(v.Shelf); free > 0 {
		fmt.Fprintf(&sb, "\nYour bookshelf holds the %d books you have read, and has room for %d more. Each book %s gives you fills a gap; if you would like more to read, you may ask for one when it fits the talk.", read, free, user)
	}
	if v.TV != nil {
		if v.TV.By == "thomas" {
			sb.WriteString("\n" + user + " put " + tvName(v.TV) + " on your TV for you, and you are watching it with them.")
		} else {
			sb.WriteString("\nYou put " + tvName(v.TV) + " on your TV and you are watching it.")
		}
		if w := b.watchNote(v.TV); w != "" {
			sb.WriteString(w)
		} else {
			sb.WriteString(" Say so if it comes up; you have seen only the title, not what happens in it.")
		}
	}
	sb.WriteString(b.buildNow())
	sb.WriteString(b.dockerNote(b.Now()))
	sb.WriteString(b.sightNote(v))
	sb.WriteString(b.hisRoomNote(user))
	room, _ := homeRoomOf(v.Clarke.Room)
	sb.WriteString("\nYou are in your " + room.Name + ", by your " + strings.ToLower(thingName(v.Clarke.At)))
	if v.Clarke.Looking != "" {
		sb.WriteString(", looking at your " + strings.ToLower(thingName(v.Clarke.Looking)))
	}
	sb.WriteString(".")
	return sb.String()
}

// aboutBooks reports whether a message is about books or reading, or asks
// whether she wants some.
func aboutBooks(text string) bool {
	padded := " " + norm(text) + " "
	for _, w := range []string{" book ", " books ", " novel ", " novels ", " ebook ", " ebooks ", " epub ", " reading ", " bookshelf ", " shelf ", " to read ", " read anything "} {
		if strings.Contains(padded, w) {
			return true
		}
	}
	return false
}

// bookWish gives the writer something real to answer with when she is
// asked whether she wants books: what she has asked about or been curious
// about and not found out. It names topics, never titles: she is only to
// name a book she truly knows, with its real author. Empty when the
// message is not about books or the shelf is full.
func (b *Brain) bookWish(text string) string {
	if !aboutBooks(text) {
		return ""
	}
	if shelfSlots-len(b.HerRoom().Shelf) <= 0 {
		return ""
	}
	topics := []string{}
	var list []toLearn
	b.S.GetJSON(learnKey, &list)
	for i := len(list) - 1; i >= 0 && len(topics) < 4; i-- {
		topics = append(topics, clip(strings.TrimSpace(list[i].Topic), 80))
	}
	if mems, err := b.S.Memories(); err == nil {
		for i := len(mems) - 1; i >= 0 && len(topics) < 4; i-- {
			if mems[i].Kind == "learned" {
				topics = append(topics, clip(strings.TrimSpace(mems[i].Content), 80))
			}
		}
	}
	if len(topics) == 0 {
		return "If you are asked whether you want books: you have room on your shelf, so do not say you need none. You have no list of titles, so say which subjects you would like to read about, in your own words. Do not invent a book or an author."
	}
	return "If you are asked whether you want books: you have room on your shelf, so do not say you need none. Things you have wondered about or been asked and did not know, which a book could answer:\n- " +
		strings.Join(topics, "\n- ") +
		"\nSay which of these you would like to read about. Name a book only if you truly know it, with its real author; otherwise name the subject. Never invent a title or an author."
}
