package brain

import (
	"fmt"
	"strings"
	"time"
)

// The books on her desk are the ones she took there from her bookshelf
// (room.book): a few she wants to hand, while the rest stay on the shelf.
// Which, and when they go back, is hers to choose.

const (
	deskBooksKey = "desk_books"
	deskBooksMax = 3
)

func (b *Brain) deskBooks() []int64 {
	var ids []int64
	b.S.GetJSON(deskBooksKey, &ids)
	return ids
}

// moveBook takes a book from her shelf to her desk, or back.
func (b *Brain) moveBook(title, place string) (map[string]any, error) {
	if place != "desk" && place != "shelf" {
		return nil, fmt.Errorf("a book goes on your desk or back on your shelf, not %q", place)
	}
	books, _ := b.S.Books()
	want := norm(title)
	var id int64
	var name string
	for _, bk := range books {
		if want != "" && strings.Contains(norm(bk.Title), want) {
			id, name = bk.ID, bk.Title
			break
		}
	}
	if id == 0 {
		var titles []string
		for _, bk := range books {
			titles = append(titles, bk.Title)
		}
		return nil, fmt.Errorf("there is no book called %q on your shelf; your books are: %s", title, orNone(strings.Join(titles, "; ")))
	}
	ids := b.deskBooks()
	on := -1
	for i, d := range ids {
		if d == id {
			on = i
		}
	}
	if place == "desk" {
		if on >= 0 {
			return map[string]any{"book": name, "note": "It is already on your desk."}, nil
		}
		if len(ids) >= deskBooksMax {
			return nil, fmt.Errorf("your desk has room for %d books and they are all there; take one back to the shelf first", deskBooksMax)
		}
		ids = append(ids, id)
		b.setRoomChoice(herAtKey, "computer", 20*time.Minute)
	} else {
		if on < 0 {
			return map[string]any{"book": name, "note": "It is already on your shelf."}, nil
		}
		ids = append(ids[:on], ids[on+1:]...)
		b.setRoomChoice(herAtKey, "bookshelf", 20*time.Minute)
	}
	b.S.SetJSON(deskBooksKey, ids)
	b.Bus.Publish("room", nil)
	return map[string]any{"book": name, "now_on": "your " + place}, nil
}

// deskBooksWords says which books are on her desk; "" when none.
func (b *Brain) deskBooksWords() string {
	ids := b.deskBooks()
	if len(ids) == 0 {
		return ""
	}
	on := map[int64]bool{}
	for _, id := range ids {
		on[id] = true
	}
	books, _ := b.S.Books()
	var titles []string
	for _, bk := range books {
		if on[bk.ID] {
			titles = append(titles, bk.Title)
		}
	}
	if len(titles) == 0 {
		return ""
	}
	return "On your desk: " + strings.Join(titles, "; ") + "."
}
