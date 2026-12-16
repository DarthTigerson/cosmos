package brain

import (
	"context"
	"strings"
	"testing"

	"cosmos/core/internal/store"
)

func TestSheChoosesWhichBooksGoOnHerDesk(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	for _, title := range []string{"Dune", "Emma", "Ulysses", "Middlemarch"} {
		if _, err := r.b.S.AddBook(store.Book{Title: title, Status: "done"}); err != nil {
			t.Fatal(err)
		}
	}
	book := func(title, place string) error {
		_, err := r.b.runTool(ctx, StepCall{Tool: "room.book", Title: title, Place: place})
		return err
	}
	onDesk := func() []string {
		var out []string
		for _, bk := range r.b.HerRoom().Shelf {
			if bk.OnDesk {
				out = append(out, bk.Title)
			}
		}
		return out
	}
	if len(onDesk()) != 0 {
		t.Fatalf("books on the desk before she chose any: %v", onDesk())
	}
	for _, title := range []string{"dune", "Emma", "ulysses"} {
		if err := book(title, "desk"); err != nil {
			t.Fatalf("%s: %v", title, err)
		}
	}
	if err := book("middlemarch", "desk"); err == nil || !strings.Contains(err.Error(), "take one back") {
		t.Fatalf("a fourth book fitted on the desk: %v", err)
	}
	if err := book("emma", "shelf"); err != nil {
		t.Fatal(err)
	}
	if got := onDesk(); len(got) != 2 || strings.Contains(strings.Join(got, ","), "Emma") {
		t.Fatalf("on the desk: %s", got)
	}
	if err := book("Moby Dick", "desk"); err == nil || !strings.Contains(err.Error(), "Middlemarch") {
		t.Fatalf("an unknown book: %v", err)
	}
	if st := r.b.shelfStatus(0); !strings.Contains(st, "2 books on the shelf") || !strings.Contains(st, "On your desk:") || !strings.Contains(st, "Dune") {
		t.Fatalf("shelf status: %s", r.b.shelfStatus(0))
	}
}

func TestLearnLaterPutsATopicOnHerOwnList(t *testing.T) {
	r := newRig(t)
	if _, err := r.b.runTool(context.Background(), StepCall{Tool: "learn.later", Query: "how to decorate a small study", Brief: "my study feels bare"}); err != nil {
		t.Fatal(err)
	}
	var list []toLearn
	r.b.S.GetJSON(learnKey, &list)
	if len(list) == 0 || list[0].Topic != "how to decorate a small study" {
		t.Fatalf("list: %+v", list)
	}
}
