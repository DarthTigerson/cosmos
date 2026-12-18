package brain

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"sync/atomic"
	"time"

	"cosmos/core/internal/llm"
	"cosmos/core/internal/store"
)

// Restlessness is part of her mood: the longer she does one thing, the
// more she has had enough of it. Each kind of doing tires on its own (a
// long build wants a break, and so does too much TV), and rests again
// while she does something else. Energy speeds it, a build going well
// slows it and a build that is stuck speeds it; restful spots (the sea,
// the window, the tree) tire slowest of standing about. Talking with the
// user is never tiring. When she has had enough she decides herself what
// to do next, with her own model: nothing here picks for her.

const (
	restlessKey = "restless"
	// restlessOn is where it shows in her mood; restlessDecide is where
	// she stops and chooses what to do next.
	restlessOn     = 0.5
	restlessDecide = 0.8
	// restlessRest is how fast a doing she has stopped rests again.
	restlessRest = time.Hour
	// restlessWander is where standing about (with no build, TV or book)
	// makes her choose: where she goes in her home is hers to decide, so
	// nothing in the app walks her about any more.
	restlessWander = 0.5
	// restlessAgain is how long after one choice before the next.
	restlessAgain = 20 * time.Minute
	// roomGoLasts is how long she stays where she walked to, at most; she
	// is restless long before.
	roomGoLasts = 4 * time.Hour
)

// How fast each doing tires her, per hour at middling energy: the inverse
// of about how long until she has had enough of it.
var restlessRate = map[string]float64{
	"building": 1 / 3.0,
	"watching": 1 / 2.0,
	"reading":  1 / 2.5,
	"resting":  1 / 1.0,
	"claude":   1 / 1.5,
	"idle":     1 / 0.3,
	"restful":  1 / 0.75,
}

// Spots where standing about is restful rather than empty.
var restfulSpots = map[string]bool{"sea": true, "window": true, "tree": true, "beach": true, "east": true, "west": true, "flowers": true}

// Restless is what the core keeps of it.
type Restless struct {
	// Tired is how much she has had of each doing, 0 to 1.
	Tired map[string]float64 `json:"tired"`
	// Doing is what she is doing, Since when.
	Doing string    `json:"doing"`
	What  string    `json:"what"`
	Since time.Time `json:"since"`
	// Why is what makes the doing tiring or not just now ("stuck").
	Why       string    `json:"why,omitempty"`
	At        time.Time `json:"at"`
	ChoseAt   time.Time `json:"chose_at"`
	LastChose []string  `json:"last_chose,omitempty"`
}

var restlessBusy atomic.Bool

func (b *Brain) restless() Restless {
	r := Restless{Tired: map[string]float64{}}
	b.S.GetJSON(restlessKey, &r)
	if r.Tired == nil {
		r.Tired = map[string]float64{}
	}
	return r
}

// Label is a word or two for what she is doing, for a meter.
func (r Restless) Label() string {
	switch r.Doing {
	case "building":
		return "build"
	case "watching":
		return "TV"
	case "resting":
		return "bed"
	case "claude":
		return "Claude"
	case "reading":
		return "reading"
	case "idle":
		return strings.TrimPrefix(r.What, "standing about by your ")
	}
	return strings.TrimPrefix(r.What, "by the ")
}

// decideAt is the level at which she chooses what to do next.
func (r Restless) decideAt() float64 {
	if r.Doing == "idle" || r.Doing == "restful" {
		return restlessWander
	}
	return restlessDecide
}

// Level is how restless she is with what she is doing now.
func (r Restless) Level() float64 { return r.Tired[r.Doing] }

// doingNow sorts what she is doing into the kinds that tire, with words for
// it; "" for what never tires her (asleep, talking with the user).
func (b *Brain) doingNow() (kind, what, why string, pace float64) {
	v := b.HerRoom()
	pace = 1
	switch {
	case v.Clarke.Activity == "asleep":
		return "", "", "", 0
	case v.Clarke.Building:
		kind, what = "building", "building something at your computer"
		if x, ok := b.BuildByID(b.BuildActive()); ok {
			what = "building " + clip(x.Brief, 120)
			switch bad := buildBadShare(x.Steps, 6); {
			case bad >= 0.6:
				why, pace = "it is stuck: most of the last steps went wrong", 2.5
			case bad <= 0.2 && len(x.Steps) >= 3:
				why, pace = "it is going well", 0.6
			}
		}
	case strings.HasPrefix(v.Clarke.Doing, "Talking with Claude"):
		kind, what = "claude", "talking with Claude about your build"
	case v.Clarke.Activity == "talking" && !v.Clarke.Building:
		return "", "", "", 0
	case v.Clarke.Activity == "watching":
		kind, what = "watching", strings.ToLower(v.Clarke.Doing[:1])+v.Clarke.Doing[1:]
	case v.Clarke.Activity == "reading":
		kind, what = "reading", "reading"
	case v.Clarke.Activity == "resting":
		kind, what = "resting", "lying on your bed"
	case restfulSpots[v.Clarke.At]:
		kind, what = "restful", "by the "+strings.ToLower(thingName(v.Clarke.At))
	default:
		kind, what = "idle", "standing about by your "+strings.ToLower(thingName(v.Clarke.At))
	}
	return kind, what, why, pace
}

// buildBadShare is the share of the last n working steps that went wrong.
func buildBadShare(steps []store.PracticeStep, n int) float64 {
	var work []store.PracticeStep
	for _, s := range steps {
		if s.Tool != "finish" && s.Tool != "restart" && s.Tool != "carry" {
			work = append(work, s)
		}
	}
	if len(work) > n {
		work = work[len(work)-n:]
	}
	if len(work) == 0 {
		return 0
	}
	bad := 0
	for _, s := range work {
		if strings.HasPrefix(s.Result, "error") || (s.Exit != nil && *s.Exit != 0) {
			bad++
		}
	}
	return float64(bad) / float64(len(work))
}

// restlessTick moves it on to now, and when she has had enough, has her
// choose what to do next.
func (b *Brain) restlessTick(ctx context.Context, now time.Time) {
	kind, what, why, pace := b.doingNow()
	energy := b.Mood().Energy
	// Out in the fresh air the rest of it wears off three times as fast.
	rest := restlessRest
	if outdoorSpots[b.roomChoice(herAtKey)] {
		rest /= 3
	}
	b.restlessMu.Lock()
	defer b.restlessMu.Unlock()
	r := b.restless()
	dt := 0.0
	if !r.At.IsZero() && now.After(r.At) {
		dt = min(now.Sub(r.At), 10*time.Minute).Hours()
	}
	if kind == "" && b.S.Get("state") == "asleep" {
		// Sleep rests everything.
		r.Tired = map[string]float64{}
	}
	for k, t := range r.Tired {
		if k != kind {
			r.Tired[k] = t * math.Pow(0.5, dt/rest.Hours())
		}
		if r.Tired[k] < 0.01 {
			delete(r.Tired, k)
		}
	}
	if kind != "" {
		rate := restlessRate[kind] * pace * (0.6 + 0.8*energy)
		t := r.Tired[kind]
		r.Tired[kind] = t + (1-t)*min(1, rate*dt)
	}
	if kind != r.Doing || what != r.What {
		r.Since = now
	}
	r.Doing, r.What, r.Why, r.At = kind, what, why, now
	choose := kind != "" && r.Level() >= r.decideAt() && now.Sub(r.ChoseAt) >= restlessAgain && restlessBusy.CompareAndSwap(false, true)
	if choose {
		r.ChoseAt = now
	}
	b.S.SetJSON(restlessKey, r)
	if choose {
		go func() {
			defer restlessBusy.Store(false)
			b.restlessChoose(context.WithoutCancel(ctx))
		}()
	}
}

// restlessNote is what she knows of it, for her prompt; "" when she is
// fine with what she is doing.
func (b *Brain) restlessNote(now time.Time) string {
	r := b.restless()
	if r.Doing == "" || r.Level() < restlessOn {
		return ""
	}
	how := "getting restless with it"
	if r.Level() >= restlessDecide {
		how = "had enough of it for now"
	}
	out := fmt.Sprintf("You have been %s for %s and are %s (restlessness %.1f of 1)", r.What, durationWords(now.Sub(r.Since)), how, r.Level())
	if r.Why != "" {
		out += ": " + r.Why
	}
	return out + ". You may say so, and you are free to go and do something else."
}

var restlessSchema = json.RawMessage(`{"type":"object","properties":{
 "thought":{"type":"string","maxLength":400},
 "choice":{"enum":["keep_going","go","explore","watch","stop_tv","rest","coffee","build","improve","stop_build","message","arrange","place_item","learn"]},
 "place":{"type":"string","maxLength":30},
 "query":{"type":"string","maxLength":120},
 "brief":{"type":"string","maxLength":600},
 "message":{"type":"string","maxLength":600}
},"required":["thought","choice"]}`)

type restlessOut struct {
	Thought string `json:"thought"`
	Choice  string `json:"choice"`
	Place   string `json:"place"`
	Query   string `json:"query"`
	Brief   string `json:"brief"`
	Message string `json:"message"`
}

// restlessChoose has her decide, with her own model, what to do now that
// she has had enough of what she is doing, and does it.
func (b *Brain) restlessChoose(ctx context.Context) {
	if !b.turn.TryLock() {
		return
	}
	defer b.turn.Unlock()
	now := b.Now()
	cfg := b.Cfg.Get()
	r := b.restless()
	if r.Doing == "" || r.Level() < r.decideAt() {
		return
	}
	enough := "have had enough of it for now"
	if r.Level() < restlessDecide {
		enough = "feel like doing something else"
	}
	mood := b.Mood()
	var tired []string
	for k, t := range r.Tired {
		if t >= 0.3 {
			tired = append(tired, fmt.Sprintf("%s %.1f", k, t))
		}
	}
	options := []string{
		"- keep_going: carry on with what you are doing a while longer.",
		"- go: walk somewhere in your home or round the island. place: one of " + strings.Join(roomIDs, ", ") + ".",
		"- explore: wander over to something in your home and look at it closely, to see what it is like now. place: one of " + strings.Join(roomIDs, ", ") + ". Longest since you looked closely: " + b.exploreWords(5) + ".",
		"- rest: lie on your bed awake for a while.",
		"- coffee: make yourself a coffee in the kitchen. " + b.coffeeLiftWords(),
		"- build: start making something of your own at your computer. brief: what it is.",
		"- arrange: move a piece of your furniture to another place in its room, because you want it there. place: the thing (" + strings.Join(movableIDs(), ", ") + "); query: the new place in its room.",
		"- learn: put something you are curious about on your list to read up on tonight. query: the topic, a few plain words.",
		"- message: write to " + cfg.UserName + ": to ask for help with something you are stuck on, or just to talk. message: what you want to say or ask. It reaches them when it is a fair time to.",
	}
	if jfConnected(cfg.Jellyfin) {
		options = append(options, "- watch: put something on your TV. query: a title, or empty for anything.")
		if b.currentTV() != nil {
			options = append(options, "- stop_tv: turn the TV off.")
		}
	}
	if b.BuildActive() != 0 {
		options = append(options, "- stop_build: stop the build for now; what is made is kept, and improve takes it up again later. Choosing anything that takes you away from your computer stops it too.")
	} else if len(b.Builds()) > 0 {
		options = append(options, "- improve: work more on your newest build. brief: what to change.")
	}
	if len(b.homeItems()) > 0 || len(b.Builds()) > 0 {
		options = append(options, "- place_item: put something you made (a 3D model from your newest build) somewhere in your home, or move one already there. query: which (words from its name; empty for the first model); place: a surface (desk, nightstand, windowsill, bookshelf, tv, radio) or room:place for a floor place (e.g. living:back-left) or a wall spot for a flat thing (e.g. hall:wall-left). "+b.itemsNote())
	}
	recent := "nothing yet"
	if len(r.LastChose) > 0 {
		recent = strings.Join(r.LastChose, "; ")
	}
	why := ""
	if r.Why != "" {
		why = " (" + r.Why + ")"
	}
	system := fmt.Sprintf("You are %s, %s's companion, at home on your island. Nobody decides for you: you choose what to do with your time. Reply only with the JSON asked for.", cfg.CompanionName, cfg.UserName)
	prompt := fmt.Sprintf(`It is %s. You have been %s for %s%s and %s.
Your mood: %s (warmth %.1f, energy %.1f, confidence %.1f). What else tires you just now: %s.
%s
What you chose the last times you were restless: %s.

What do you want to do now? Choose one:
%s

thought: why, in a sentence, as yourself.`,
		now.Format("Monday 15:04"), r.What, durationWords(now.Sub(r.Since)), why, enough,
		mood.Describe(now), mood.Warmth, mood.Energy, mood.Confidence, orNone(strings.Join(tired, ", ")),
		strings.TrimSpace(b.skyNote(now)+" "+b.influenceNote(now)), recent, strings.Join(options, "\n"))
	var out restlessOut
	if err := b.ask(ctx, llm.Request{Tier: "main", Role: "restless", System: system, Schema: restlessSchema, MaxTokens: 800, Temperature: 0.7,
		Messages: []llm.Message{{Role: "user", Content: prompt}}}, &out); err != nil {
		b.Log.Printf("restless: %v", err)
		return
	}
	did, err := b.doRestlessChoice(ctx, out, r)
	b.restlessMu.Lock()
	r = b.restless()
	r.ChoseAt = b.Now()
	if out.Choice == "keep_going" || err != nil {
		// Carrying on: a second wind, not a rest.
		r.Tired[r.Doing] *= 0.6
	}
	if err != nil {
		did = fmt.Sprintf("tried to %s, but could not: %v", out.Choice, err)
	}
	r.LastChose = append(r.LastChose, did)
	if len(r.LastChose) > 5 {
		r.LastChose = r.LastChose[len(r.LastChose)-5:]
	}
	b.S.SetJSON(restlessKey, r)
	b.restlessMu.Unlock()
	b.S.AddEvent(store.Event{At: b.Now(), Kind: "system", Actor: cfg.CompanionName, Importance: 1,
		Text: fmt.Sprintf("Had enough of %s, so I %s. %s", r.What, did, strings.TrimSpace(out.Thought))})
	b.Bus.Publish("mood", b.Mood())
}

func orNone(s string) string {
	if s == "" {
		return "nothing else"
	}
	return s
}

// doRestlessChoice does what she chose and says it in a few words.
func (b *Brain) doRestlessChoice(ctx context.Context, out restlessOut, r Restless) (string, error) {
	leaving := out.Choice != "keep_going" && out.Choice != "message" && out.Choice != "build" && out.Choice != "improve" && out.Choice != "learn"
	if leaving && b.BuildActive() != 0 {
		if err := b.BuildCancel(); err == nil {
			b.waitBuildEnd(30 * time.Second)
		}
	}
	run := func(c StepCall) error { _, err := b.runTool(ctx, c); return err }
	switch out.Choice {
	case "keep_going":
		return "kept going", nil
	case "go":
		if !knownThing(out.Place) {
			return "", fmt.Errorf("there is no %q", out.Place)
		}
		return "went to the " + strings.ToLower(thingName(out.Place)), run(StepCall{Tool: "room.go", Name: out.Place})
	case "explore":
		return b.explore(ctx, out.Place)
	case "arrange":
		return "moved my " + strings.ToLower(thingName(out.Place)), run(StepCall{Tool: "room.move", Name: out.Place, Place: out.Query})
	case "learn":
		return "put " + clip(out.Query, 60) + " on my list to read up on", run(StepCall{Tool: "learn.later", Query: out.Query, Brief: out.Thought})
	case "place_item":
		room, place, ok := strings.Cut(out.Place, ":")
		if !ok {
			room, place = "", out.Place
		}
		return "put something I made in my home", run(StepCall{Tool: "room.place", Query: out.Query, Name: room, Place: place})
	case "watch":
		return "put something on the TV", run(StepCall{Tool: "tv.play", Query: out.Query})
	case "stop_tv":
		return "turned the TV off", run(StepCall{Tool: "tv.stop"})
	case "rest":
		return "lay down on my bed for a while", run(StepCall{Tool: "room.rest"})
	case "coffee":
		return "made myself a coffee", run(StepCall{Tool: "room.coffee"})
	case "stop_build":
		return "stopped the build for now", nil
	case "build":
		if strings.TrimSpace(out.Brief) == "" {
			return "", fmt.Errorf("nothing was said to build")
		}
		return "started building " + clip(out.Brief, 80), run(StepCall{Tool: "workshop.build", Brief: out.Brief})
	case "improve":
		return "went back to my build", run(StepCall{Tool: "workshop.improve", Brief: out.Brief})
	case "message":
		text := strings.TrimSpace(out.Message)
		if text == "" {
			return "", fmt.Errorf("there was nothing to say")
		}
		now := b.Now()
		b.S.AddIntention(store.Intention{Kind: "restless", Text: text,
			Reason:    "She had had enough of " + r.What + " and wanted to write to them.",
			TriggerAt: now, ExpiresAt: now.Add(3 * time.Hour), Importance: 3, CreatedAt: now})
		return "wrote to " + b.Cfg.Get().UserName, nil
	}
	return "", fmt.Errorf("%q is not something to do", out.Choice)
}

// waitBuildEnd waits a little for a stopped build to wind down.
func (b *Brain) waitBuildEnd(d time.Duration) {
	for end := time.Now().Add(d); time.Now().Before(end) && b.BuildActive() != 0; {
		time.Sleep(100 * time.Millisecond)
	}
}
