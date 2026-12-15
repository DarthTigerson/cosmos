package brain

import (
	"fmt"
	"strings"
	"time"
)

// Her wardrobe: the outfits she can wear. The app loads the body from File
// (under its public folder); the core only remembers which one she has on.

type outfit struct {
	ID, Name, Words, File string
}

var outfits = []outfit{
	{"space-suit", "Space suit", "the white space suit, the first thing she ever wore", "./nova.vrm"},
	{"outfit-1105", "White coat", "a long, soft white coat over dark trousers, hair in a side ponytail", "./bodies/outfit-1105.vrm"},
	{"outfit-25", "Black jacket", "a black jacket with straps and buckles, dark leggings and boots; a bit tough, a bit street", "./bodies/outfit-25.vrm"},
	{"long-hair", "White and gold gown", "a flowing white gown with gold leaves at the hems and wide sleeves, hair long and loose", "./bodies/long-hair.vrm"},
	{"dress", "Red dress", "a short red party dress with a big bow and a rose at the waist, a black choker and red shoes", "./bodies/dress.vrm"},
}

const outfitKey = "outfit"

// outfitByID finds an outfit; ok is false for an unknown id.
func outfitByID(id string) (outfit, bool) {
	for _, o := range outfits {
		if o.ID == id {
			return o, true
		}
	}
	return outfit{}, false
}

// outfit is what she wears now: the default when none is stored or the
// stored one is no longer in the wardrobe.
func (b *Brain) outfit() outfit {
	if o, ok := outfitByID(b.S.Get(outfitKey)); ok {
		return o
	}
	return outfits[0]
}

// OutfitFile is the body file (like "./nova.vrm") of what she wears now.
func (b *Brain) OutfitFile() string {
	return b.outfit().File
}

// wearOutfit changes her into an outfit from her wardrobe and remembers it.
func (b *Brain) wearOutfit(id string) (map[string]any, error) {
	o, ok := outfitByID(id)
	if !ok {
		var ids []string
		for _, x := range outfits {
			ids = append(ids, x.ID)
		}
		return nil, fmt.Errorf("there is no outfit %q in your wardrobe; you have %s", id, strings.Join(ids, ", "))
	}
	was := b.outfit()
	b.setRoomChoice(herAtKey, "wardrobe", 30*time.Minute)
	if was.ID == o.ID {
		return map[string]any{"now_wearing": o.Name, "changed": false, "note": "you are already wearing it"}, nil
	}
	b.S.Set(outfitKey, o.ID)
	b.Bus.Publish("room", nil)
	return map[string]any{"now_wearing": o.Name, "was": was.Name}, nil
}

// Wear changes her into an outfit because Thomas picked it in the app.
func (b *Brain) Wear(id string) error {
	_, err := b.wearOutfit(id)
	return err
}

// OutfitView is one outfit as the app's wardrobe card lists it.
type OutfitView struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Words string `json:"words"`
}

func wardrobeView() []OutfitView {
	var v []OutfitView
	for _, o := range outfits {
		v = append(v, OutfitView{o.ID, o.Name, o.Words})
	}
	return v
}

// wardrobeNote tells her what she wears and what else hangs in her wardrobe.
func (b *Brain) wardrobeNote() string {
	now := b.outfit()
	s := "\nYou are wearing: " + now.Name + " (" + now.Words + "). Also in your wardrobe:"
	for _, o := range outfits {
		if o.ID != now.ID {
			s += "\n- " + o.Name + ": " + o.Words
		}
	}
	return s + "\nYou change with wardrobe.wear."
}
