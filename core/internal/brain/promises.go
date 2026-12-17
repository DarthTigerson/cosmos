package brain

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"cosmos/core/internal/config"
	"cosmos/core/internal/llm"
	"cosmos/core/internal/store"
)

// Keeping her word. When a reply says she will do something herself in a
// moment ("give me a minute, I'll check my printer"), that is written
// down as a promise. A little later, on her own, she does it with her
// tools, and then tells the user what she did and found. Nothing she says
// she will do is left hanging when the conversation stops.

const (
	// How long after the reply she gets on with it: long enough that the
	// conversation can go on first.
	promiseDelay = 2 * time.Minute
	// A promise not kept within this is let go.
	promiseLife = 24 * time.Hour
	// When she could not get on with it, she tries again after this.
	promiseRetry = 15 * time.Minute
)

var promiseSchema = json.RawMessage(`{"type":"object","properties":{
 "task":{"type":"string","maxLength":200}
},"required":["task"]}`)

// promises reports whether a reply sounds like she says she will do
// something later; only then is her inner voice asked what.
func promises(draft string) bool {
	padded := " " + norm(draft) + " "
	for _, w := range []string{" i ll ", " i will ", " let me ", " give me a ", " i m going to ", " i am going to ", " get back to you ", " before morning ", " in a bit ", " in a minute ", " in a moment ", " later ", " tonight "} {
		if strings.Contains(padded, w) {
			return true
		}
	}
	return false
}

// notePromise reads her reply for something she said she would do herself
// after it, and keeps it to do.
func (b *Brain) notePromise(ctx context.Context, cfg config.Config, userText, draft string, facts []Fact) {
	if !promises(draft) {
		return
	}
	system := strings.Join([]string{
		"You read a reply " + cfg.CompanionName + " just sent to " + cfg.UserName + ". Say whether, in it, she says she will do something herself after this reply: look something up, check something in her home or workshop, think something over and come back, make or fix something.",
		"Give that as a short task in her own terms, so she can do it later on her own: \"look at my hologram printer and workshop tools, then put the right topic on my read-up list\".",
		"Use \"\" when she promises nothing, when the thing is already done in the reply or by her tools, when it is a reminder or calendar entry, or when it is something only " + cfg.UserName + " can do.",
	}, "\n")
	user := cfg.UserName + " said:\n" + userText + "\n\nShe replied:\n" + draft
	if len(facts) > 0 {
		raw, _ := json.Marshal(facts)
		user += "\n\nWhat her tools already did:\n" + clip(string(raw), 1500)
	}
	var out struct {
		Task string `json:"task"`
	}
	if err := b.ask(ctx, llm.Request{
		Tier: "worker", Role: "promise", System: system,
		Messages: []llm.Message{{Role: "user", Content: user}},
		Schema:   promiseSchema, MaxTokens: 120,
	}, &out); err != nil {
		b.Log.Printf("promise: %v", err)
		return
	}
	task := strings.TrimSpace(out.Task)
	if task == "" {
		return
	}
	open, _ := b.S.Intentions("open")
	for _, i := range open {
		if i.Kind == "promise" && norm(i.Text) == norm(task) {
			return
		}
	}
	now := b.Now()
	b.S.AddIntention(store.Intention{
		Kind: "promise", Text: clip(task, 200), Reason: clip(draft, 400), Importance: 4,
		TriggerAt: now.Add(promiseDelay), ExpiresAt: now.Add(promiseLife), CreatedAt: now,
	})
	b.Log.Printf("promise: %q", task)
}

// keepPromises does, with her tools, each thing she said she would do
// whose time has come. What she did and found is then hers to tell (a
// "kept" reach-out). It runs inside Tick, which holds the turn.
func (b *Brain) keepPromises(ctx context.Context, cfg config.Config, now time.Time) {
	open, _ := b.S.Intentions("open")
	for _, i := range open {
		if i.Kind != "promise" || i.TriggerAt.After(now) {
			continue
		}
		b.keepPromise(ctx, cfg, i)
		return // one at a time
	}
}

func (b *Brain) keepPromise(ctx context.Context, cfg config.Config, i store.Intention) {
	started := time.Now()
	text := "Earlier you told " + cfg.UserName + ": \"" + clip(i.Reason, 300) + "\" Now do what you said, on your own: " + i.Text + "."
	recent, _ := b.S.RecentEvents(6, "user_msg", "nova_msg", "initiative")
	t := &trace{b: b}
	var p plan
	if err := t.step("route", "worker", func() (string, error) {
		var err error
		p, err = b.route(ctx, cfg, text, recent, "This is not a message from "+cfg.UserName+": it is something "+cfg.CompanionName+" said she would do, and is now doing herself. Plan the tool steps that do it.")
		return p.Intent, err
	}); err != nil {
		// Nothing was done, so nothing is told: she tries again a little
		// later, until the promise runs out.
		b.Log.Printf("promise: %v", err)
		now := b.Now()
		b.S.SetIntentionStatus(i.ID, "done", now)
		if next := now.Add(promiseRetry); next.Before(i.ExpiresAt) {
			i.ID, i.TriggerAt, i.Status = 0, next, ""
			b.S.AddIntention(i)
		}
		return
	}
	facts := b.execute(ctx, t, cfg, b.planningMode(cfg, p), p, text, "")
	b.S.AddRun(store.Run{At: b.Now(), Request: clip("kept her word: "+i.Text, 300), Intent: p.Intent, Steps: t.steps, Millis: time.Since(started).Milliseconds()})
	now := b.Now()
	b.S.SetIntentionStatus(i.ID, "done", now)
	raw, _ := json.Marshal(facts)
	b.S.AddIntention(store.Intention{
		Kind: "kept", Text: i.Text, Reason: i.Reason, Facts: string(raw), Importance: 4,
		TriggerAt: now, ExpiresAt: now.Add(promiseLife), CreatedAt: now,
	})
	b.S.AddEvent(store.Event{At: now, Kind: "system", Actor: cfg.CompanionName, Importance: 2, Text: "Kept my word: " + i.Text})
}
