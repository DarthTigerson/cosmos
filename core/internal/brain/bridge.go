package brain

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
)

// The Bridge lets the user's coding tools (vIDE) use her main model as an
// ordinary OpenAI-style server. The model is shared, so a request from
// outside waits its turn like her own background work: a message to her
// goes first, and there are never two generations at once.

// ErrAsleep is what a request gets while she sleeps: the main model is put
// away then, and sleep can last the night.
var ErrAsleep = errors.New("she is asleep right now; try again when she wakes")

// TakeModel waits until the main model is free and no message is waiting
// for it, and holds it until the returned release is called. It gives up
// when ctx ends.
func (b *Brain) TakeModel(ctx context.Context) (func(), error) {
	for {
		if b.S.Get("state") == "asleep" {
			return nil, ErrAsleep
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if b.wanted.Load() == 0 && b.turn.TryLock() {
			if b.wanted.Load() == 0 {
				return b.turn.Unlock, nil
			}
			b.turn.Unlock()
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(20 * time.Millisecond):
		}
	}
}

// BridgeLessons is a short note of what she has learned from practising
// that bears on a request, each lesson credited to where it came from, to
// put in front of the request. Empty when there is none.
func (b *Brain) BridgeLessons(ctx context.Context, query string) string {
	lessons := b.practiceLessonsFor(ctx, "", query, 5)
	if len(lessons) == 0 {
		return ""
	}
	cfg := b.Cfg.Get()
	var sb strings.Builder
	fmt.Fprintf(&sb, "What %s has learned from practising on code, from %s's reviews and from checks. Use it where it applies:\n", cfg.CompanionName, cfg.UserName)
	for _, l := range lessons {
		fmt.Fprintf(&sb, "- %s (%s)\n", l.Text, lessonCredit(l, cfg.UserName))
	}
	return strings.TrimSpace(sb.String())
}
