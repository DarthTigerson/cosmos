package brain

import (
	"context"
	"strings"
	"time"

	"cosmos/core/internal/llm"
	"cosmos/core/internal/store"
)

// What she did not know, she looks up at night. Saying "I don't know
// much about Gran Turismo 7" is honest; it is also where learning starts.

// toLearn is something she was asked about and did not know.
type toLearn struct {
	Topic string    `json:"topic"`
	At    time.Time `json:"at"`
}

const learnKey = "to_learn"

// learnPerNight is how many topics she looks up each night.
const learnPerNight = 3

// notKnowing spots a reply that says she does not know something.
func notKnowing(draft string) bool {
	d := " " + norm(strings.ReplaceAll(draft, "’", "'")) + " "
	for _, w := range []string{" i don t know ", " i do not know ", " i m not sure ", " i am not sure ", " i couldn t find ", " i could not find ", " not much about ", " don t know much "} {
		if strings.Contains(d, w) {
			return true
		}
	}
	return false
}

// wantToLearn keeps what they asked about when her reply did not know it.
func (b *Brain) wantToLearn(said, draft string) {
	if !notKnowing(draft) || len(tokens(said)) < 2 {
		return
	}
	var list []toLearn
	b.S.GetJSON(learnKey, &list)
	for _, l := range list {
		if norm(l.Topic) == norm(said) {
			return
		}
	}
	list = append(list, toLearn{Topic: clip(said, 160), At: b.Now()})
	if len(list) > 10 {
		list = list[len(list)-10:]
	}
	b.S.SetJSON(learnKey, list)
}

// learnAsleep looks up a few of the things she did not know, and keeps
// what the results say as things she learned herself.
func (b *Brain) learnAsleep(ctx context.Context) {
	if b.Web == nil || !b.Cfg.Get().WebSearch {
		return
	}
	var list []toLearn
	if !b.S.GetJSON(learnKey, &list) || len(list) == 0 {
		return
	}
	done := 0
	for len(list) > 0 && done < learnPerNight && b.wanted.Load() == 0 && ctx.Err() == nil {
		topic := list[0].Topic
		list = list[1:]
		done++
		found, err := b.Web.Search(ctx, topic)
		if err != nil || len(found) == 0 {
			b.Log.Printf("learn: nothing found for %q: %v", topic, err)
			continue
		}
		if len(found) > 5 {
			found = found[:5]
		}
		var results strings.Builder
		sources := []string{}
		for _, r := range found {
			results.WriteString("- " + r.Title + ": " + r.Snippet + " (" + r.URL + ")\n")
			sources = append(sources, r.URL)
		}
		res, err := b.L.Complete(ctx, llm.Request{
			Tier: "sleeper", Role: "learn",
			System:    "You are looking something up for yourself. From the search results only, write up to three plain facts that answer the question, one sentence each, one per line, no numbering. Nothing that is not in the results. If they do not answer it, write nothing.",
			Messages:  []llm.Message{{Role: "user", Content: "Question: " + topic + "\n\nResults:\n" + results.String()}},
			MaxTokens: 300, Temperature: 0.2,
		})
		if err != nil {
			b.Log.Printf("learn: %q: %v", topic, err)
			continue
		}
		kept := 0
		for _, line := range strings.Split(res.Text, "\n") {
			line = strings.TrimSpace(strings.TrimLeft(line, "-•* "))
			if len(tokens(line)) < 3 {
				continue
			}
			b.S.AddMemory(store.Memory{Kind: "learned", Category: "research", Content: line, Importance: 2,
				CreatedAt: b.Now(), UpdatedAt: b.Now(), Source: "looked up: " + topic + " — " + strings.Join(sources, " ")})
			kept++
		}
		b.Log.Printf("learn: looked up %q, kept %d facts", topic, kept)
	}
	b.S.SetJSON(learnKey, list)
}

// learnedNotes are the things she looked up on her own that fit this
// message.
func (b *Brain) learnedNotes(mems []store.Memory, query string, now time.Time) string {
	learned := []store.Memory{}
	for _, m := range mems {
		if m.Kind == "learned" {
			learned = append(learned, m)
		}
	}
	learned = onTopic(learned, query)
	if len(learned) == 0 {
		return ""
	}
	if len(learned) > 3 {
		learned = b.rank(learned, query, now, 3)
	}
	lines := []string{"What you looked up on your own at night, from the web. If you use it, say you looked it up:"}
	for _, m := range learned {
		lines = append(lines, "- "+m.Content)
	}
	return strings.Join(lines, "\n")
}
