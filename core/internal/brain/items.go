package brain

import (
	"context"
	"errors"
	"fmt"
	"math"
	"path/filepath"
	"strings"
	"time"
)

// Things she made herself, in her home. A 3D model from her workshop
// (shapes JSON, OBJ or STL in a finished build) comes out of the hologram
// printer whole, and she carries it to where she wants it: a small thing
// on a surface (the desk, the nightstand, a windowsill, the top of the
// bookshelf, the TV unit, the radio's table), a bigger one on a free
// place on a room's floor. Like the furniture it has a weight, her hands
// must be free to move it, and the effort tires her. What to make, and
// where it goes, is hers to choose.

const (
	itemsKey = "her_items"
	// A thing up to this size (its longest side, in metres) stands on a
	// surface; anything bigger goes on the floor, up to itemMaxM.
	surfaceMaxM = 0.6
	itemMaxM    = 2.2
	itemsMax    = 24
	// wallDeepM is the deepest thing that hangs on a wall.
	wallDeepM = 0.35
)

// HomeItem is one thing she made and put in her home. Model is the id of
// the picture the model is kept under: the app loads its triangles from
// /api/images/{id}/model.
type HomeItem struct {
	Model int64  `json:"model"`
	Name  string `json:"name"`
	File  string `json:"file"`
	Room  string `json:"room"`
	// Spot is a surface (a mug spot: desk, nightstand, ...) or a place on
	// the room's floor.
	Spot    string `json:"spot"`
	Surface bool   `json:"surface"`
	// Wall is whether it hangs on a wall spot of the room (homeWalls).
	Wall bool       `json:"wall,omitempty"`
	Size [3]float64 `json:"size_m"` // width, height, depth
	// Scale turns the model's own units into metres.
	Scale float64   `json:"scale"`
	Kg    float64   `json:"kg"`
	Grip  string    `json:"grip"`
	At    time.Time `json:"at"`
}

func (b *Brain) homeItems() []HomeItem {
	var items []HomeItem
	b.S.GetJSON(itemsKey, &items)
	return items
}

// modelSize is a model's width, height and depth in its own units, with
// height along its up axis.
func modelSize(m *Model3D) [3]float64 {
	lo := [3]float64{math.Inf(1), math.Inf(1), math.Inf(1)}
	hi := [3]float64{math.Inf(-1), math.Inf(-1), math.Inf(-1)}
	for _, p := range m.Parts {
		for i := 0; i+2 < len(p.Positions); i += 3 {
			for k := 0; k < 3; k++ {
				v := float64(p.Positions[i+k])
				lo[k], hi[k] = math.Min(lo[k], v), math.Max(hi[k], v)
			}
		}
	}
	s := [3]float64{hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]}
	if m.Up == "z" {
		s = [3]float64{s[0], s[2], s[1]}
	}
	return s
}

// itemScale is what turns a model's units into metres: the size she asks
// for when she gives one (its longest side), otherwise metres, or
// centimetres or millimetres when the numbers are that big.
func itemScale(size [3]float64, cm float64) float64 {
	long := math.Max(size[0], math.Max(size[1], size[2]))
	if long <= 0 {
		return 1
	}
	if cm > 0 {
		return cm / 100 / long
	}
	switch {
	case long > 300:
		return 0.001
	case long > 3:
		return 0.01
	}
	return 1
}

// itemKg is a made thing's weight: mostly air inside a box of its size.
func itemKg(size [3]float64) float64 {
	return math.Round(math.Max(0.1, math.Min(90, size[0]*size[1]*size[2]*120))*10) / 10
}

// spotTaken says what already stands at a spot of a room, or "".
func (b *Brain) spotTaken(room, spot string, surface bool, skip int64) string {
	for _, it := range b.homeItems() {
		if it.Model != skip && it.Room == room && it.Spot == spot {
			return "your " + it.Name
		}
	}
	if surface {
		return ""
	}
	l := b.layout()
	for _, t := range roomThings {
		if t.Room == room && l[t.ID] == spot {
			return "your " + strings.ToLower(t.Name)
		}
	}
	return ""
}

// surfaceRoom is the room a surface is in; a windowsill is in the room
// she is in.
func (b *Brain) surfaceRoom(spot string) (string, bool) {
	for _, s := range mugSpots {
		if s.ID == spot && s.Near != "" {
			return roomOfThing(s.Near, b.HerRoom().Clarke.Room), true
		}
	}
	return "", false
}

// placeItem is room.place: a model from her newest build (or one already
// in her home) put somewhere, or taken back to the workshop ("away").
func (b *Brain) placeItem(ctx context.Context, which, room, spot string, cm float64) (map[string]any, error) {
	if b.mug().Spot == "hand" {
		return nil, errors.New("your hands are not free: your mug is in your hand. Put it down somewhere first (room.mug)")
	}
	items := b.homeItems()
	want := norm(which)
	idx := -1
	for i, it := range items {
		if want != "" && (strings.Contains(norm(it.Name), want) || strings.Contains(norm(it.File), want)) {
			idx = i
			break
		}
	}
	if spot == "away" {
		if idx < 0 {
			return nil, fmt.Errorf("nothing you made called %q is in your home", which)
		}
		it := items[idx]
		items = append(items[:idx], items[idx+1:]...)
		b.S.SetJSON(itemsKey, items)
		b.Bus.Publish("room", nil)
		return map[string]any{"took_away": it.Name, "now": "back on the shelf of builds in your workshop"}, nil
	}
	var it HomeItem
	if idx >= 0 {
		it = items[idx]
		if cm > 0 {
			s := itemScale(it.Size, cm)
			for k := range it.Size {
				it.Size[k] *= s
			}
			it.Scale *= s
		}
	} else {
		x, ok := b.buildToShow(0)
		if !ok {
			return nil, errors.New("you have no finished build with a model in it; make one in your workshop first (workshop.build)")
		}
		if b.Univ == nil || x.Universe == "" {
			return nil, errors.New("that build's universe has been put away, so its files are gone")
		}
		files := builtModels(x.Files, x.Steps)
		if len(files) == 0 {
			return nil, errors.New("your newest build has no 3D model in it (shapes JSON, OBJ or STL)")
		}
		file := files[0]
		for _, f := range files {
			if want != "" && strings.Contains(norm(f), want) {
				file = f
				break
			}
		}
		m, err := b.loadModel(ctx, x.Universe, file)
		if err != nil {
			return nil, err
		}
		id, _, err := b.keepModel(m, "three_quarter")
		if err != nil {
			return nil, err
		}
		raw := modelSize(m)
		s := itemScale(raw, cm)
		name := strings.TrimSpace(m.Name)
		if name == "" {
			base := filepath.Base(file)
			name = strings.TrimSuffix(base, filepath.Ext(base))
		}
		it = HomeItem{Model: id, Name: name, File: file, Scale: s, Size: [3]float64{raw[0] * s, raw[1] * s, raw[2] * s}}
		if len(items) >= itemsMax {
			return nil, fmt.Errorf("your home has %d things you made in it already; take one away first", itemsMax)
		}
	}
	long := math.Max(it.Size[0], math.Max(it.Size[1], it.Size[2]))
	if long > itemMaxM {
		return nil, fmt.Errorf("it is %.1f m across, too big for your home (up to %.1f m); give a smaller size_cm", long, itemMaxM)
	}
	if room == "" {
		for r, ws := range homeWalls {
			for _, w := range ws {
				if w.ID == spot {
					room = r
				}
			}
		}
	}
	surface, wall := false, false
	if w, ok := wallIn(room, spot); ok {
		switch {
		case it.Size[2] > wallDeepM:
			return nil, fmt.Errorf("it stands %.0f cm out from the wall, too deep to hang (up to %.0f cm); only flat things hang", it.Size[2]*100, wallDeepM*100)
		case it.Size[0] > w.Width:
			return nil, fmt.Errorf("it is %.0f cm wide and that wall spot takes up to %.0f cm; give a smaller size_cm or another spot", it.Size[0]*100, w.Width*100)
		case it.Size[1] > w.Tall:
			return nil, fmt.Errorf("it is %.0f cm tall and that wall spot takes up to %.0f cm; give a smaller size_cm or another spot", it.Size[1]*100, w.Tall*100)
		}
		wall = true
	} else if r, ok := b.surfaceRoom(spot); ok {
		if long > surfaceMaxM {
			return nil, fmt.Errorf("it is %.0f cm across, too big to stand %s (up to %.0f cm); put it on the floor of a room", long*100, mugWords(spot), surfaceMaxM*100)
		}
		room, surface = r, true
	} else {
		r, ok := homeRoomOf(room)
		if !ok || len(r.Places)+len(homeWalls[room]) == 0 {
			return nil, fmt.Errorf("%q is not a room it can go in: a surface (desk, nightstand, windowsill, bookshelf, tv, radio), or %s", room, placesWords())
		}
		if _, ok := placeIn(room, spot); !ok {
			var ps []string
			for _, p := range r.Places {
				ps = append(ps, p.ID)
			}
			for _, w := range homeWalls[room] {
				ps = append(ps, w.ID+" (hung on the wall)")
			}
			return nil, fmt.Errorf("the %s has no place %q; its places are %s", r.Name, spot, strings.Join(ps, ", "))
		}
	}
	if !surface && !wall {
		if why := floorTooTight(room, spot, it.Size); why != "" {
			return nil, errors.New(why)
		}
	}
	if what := b.spotTaken(room, spot, surface, it.Model); what != "" {
		return nil, fmt.Errorf("%s is already there; pick another spot", what)
	}
	it.Room, it.Spot, it.Surface, it.Wall, it.At = room, spot, surface, wall, b.Now()
	it.Kg = itemKg(it.Size)
	it.Grip, _ = grip(it.Kg)
	if it.Kg > liftKg && b.Mood().Energy < dragEnergy {
		return nil, errors.New("you are too worn out to drag something that heavy just now")
	}
	_, effort := grip(it.Kg)
	b.feel(Appraisal{Energy: -math.Min(0.8, it.Kg/80), Intensity: 1})
	if idx >= 0 {
		items[idx] = it
	} else {
		items = append(items, it)
	}
	b.S.SetJSON(itemsKey, items)
	b.Bus.Publish("room", nil)
	where := itemWhere(it)
	return map[string]any{"placed": it.Name, "where": where, "size_cm": [3]int{int(it.Size[0] * 100), int(it.Size[1] * 100), int(it.Size[2] * 100)},
		"weight_kg": it.Kg, "effort": effort}, nil
}

func itemWhere(it HomeItem) string {
	if it.Surface {
		w := mugWords(it.Spot)
		if it.Spot == "windowsill" {
			w = "on the windowsill"
		}
		if r, ok := homeRoomOf(it.Room); ok {
			return w + " in your " + r.Name
		}
		return w
	}
	if r, ok := homeRoomOf(it.Room); ok {
		if w, ok := wallIn(it.Room, it.Spot); ok {
			return "hung " + w.Words + " in your " + r.Name
		}
		return placeWords(it.Room, it.Spot) + " in your " + r.Name
	}
	return it.Spot
}

// placesWords is every room with places for a thing she made, and the
// places, for when she asks for one that is not there.
func placesWords() string {
	var rooms []string
	for _, r := range homeRooms {
		var ps []string
		for _, p := range r.Places {
			ps = append(ps, p.ID)
		}
		for _, w := range homeWalls[r.ID] {
			ps = append(ps, w.ID+" (hung on the wall)")
		}
		if len(ps) > 0 {
			rooms = append(rooms, r.ID+": "+strings.Join(ps, ", "))
		}
	}
	return "a room with one of its places (" + strings.Join(rooms, "; ") + ")"
}

// itemsNote is what she made and where it stands, for her room note; ""
// when nothing.
func (b *Brain) itemsNote() string {
	items := b.homeItems()
	if len(items) == 0 {
		return "Nothing you made yourself stands in your home yet: a 3D model from a finished build can come out of the printer and go where you want it (room.place)."
	}
	var parts []string
	for _, it := range items {
		parts = append(parts, fmt.Sprintf("%s, %s (%.1f kg)", it.Name, itemWhere(it), it.Kg))
	}
	return "Things you made yourself, in your home: " + strings.Join(parts, "; ") + "."
}

// floorTooTight says why a floor place cannot take a thing of that size
// without cutting off her way round her room ("" when it can). Found by
// walking her paths round big things in the app (room/paths.ts).
func floorTooTight(room, spot string, size [3]float64) string {
	wide := math.Max(size[0], size[2])
	switch {
	case room == "study" && spot == "under-window" && wide > 0.6:
		return "under the study window there is only room for something small; anything bigger keeps you from the window"
	case room == "bedroom" && spot == "back-right" && wide > 1.2:
		return fmt.Sprintf("the bedroom's back right corner takes things up to 1.2 m wide; at %.1f m it would cut the bed and the window off from the door", wide)
	}
	return ""
}
