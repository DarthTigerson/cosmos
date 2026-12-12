package brain

import (
	"context"
	"testing"
	"time"
)

// A message to her goes before an outside request that is waiting, and an
// outside request that gives up leaves the model alone.
func TestTakeModelLetsAMessageGoFirst(t *testing.T) {
	r := newRig(t)
	b := r.b
	b.lockForMessage() // she is answering
	got := make(chan func(), 1)
	go func() {
		release, err := b.TakeModel(context.Background())
		if err != nil {
			t.Error(err)
		}
		got <- release
	}()
	time.Sleep(60 * time.Millisecond)
	select {
	case <-got:
		t.Fatal("the model was given away while she was answering")
	default:
	}
	// A message arrives while she is still busy; when she lets go it goes
	// first, and the outside request waits for it too.
	b.wanted.Add(1)
	b.turn.Unlock()
	time.Sleep(60 * time.Millisecond)
	select {
	case <-got:
		t.Fatal("an outside request took the model ahead of a waiting message")
	default:
	}
	b.wanted.Add(-1)
	select {
	case release := <-got:
		release()
	case <-time.After(time.Second):
		t.Fatal("the outside request never got the model")
	}
}

func TestTakeModelGivesUpWhenAsked(t *testing.T) {
	r := newRig(t)
	r.b.lockForMessage()
	defer r.b.turn.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if _, err := r.b.TakeModel(ctx); err == nil {
		t.Error("it took the model that was held")
	}
}

func TestBridgeLessonsNameWhoTaughtThem(t *testing.T) {
	r := newRig(t)
	if r.b.BridgeLessons(context.Background(), "anything") != "" {
		t.Error("a note with no lessons")
	}
}
