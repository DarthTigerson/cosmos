package brain

// Her home: a few rooms off an entrance hall, each with its own things and
// its own places for them to stand (the app's room/house.ts has the same
// rooms, and where each place is on the floor). The window is in whichever
// room she is in; the door is the front door, in the hall.

type homePlace struct {
	ID, Words string
	// Big is whether a big thing (the desk, the bookshelf, the bed) fits.
	Big bool
}

type homeRoom struct {
	ID, Name string
	Places   []homePlace
}

var homeRooms = []homeRoom{
	{"study", "study", []homePlace{
		{"back-left", "by the window, on the left", true},
		{"under-window", "under the window", false},
		{"back-right", "by the window, on the right", true},
		{"right-side", "against the right wall, by the window", false},
		{"front-middle", "against the wall across from the window", true},
	}},
	{"bedroom", "bedroom", []homePlace{
		{"left-wall", "against the left wall", true},
		{"back-left", "against the back wall, on the left", false},
		{"back-right", "in the back right corner", false},
		{"front-middle", "at the front, in the middle", true},
	}},
	{"living", "living room", []homePlace{
		{"back-left", "against the back wall, on the left", true},
		{"back-right", "against the back wall, on the right", true},
		{"left-wall", "against the left wall", true},
		{"front-left", "at the front, on the left", false},
		{"front-middle", "at the front, in the middle", true},
	}},
	{"hall", "entrance hall", nil},
	{"kitchen", "kitchen", nil},
	{"workshop", "workshop", nil},
	{"garden", "garden", nil},
}

// The spots of her home she can go to that are built in, not furniture:
// the app's FIXED in room/house.ts has where each is on the floor.
type homeSpot struct{ ID, Name, Room string }

var homeSpots = []homeSpot{
	{"coffee", "Coffee machine", "kitchen"},
	{"fridge", "Fridge", "kitchen"},
	{"printer", "Hologram printer", "workshop"},
	{"workbench", "Workbench", "workshop"},
	{"builds", "Shelf of builds", "workshop"},
	{"chair", "Mind chair", "workshop"},
	{"pictures", "Pictures in the hall", "hall"},
	{"tree", "Reading chair under the tree", "garden"},
	{"flowers", "Flower bed", "garden"},
	{"sea", "Hedge above the sea", "garden"},
	{"beach", "Beach in front of the house", "garden"},
	{"east", "East shore of the island", "garden"},
	{"west", "West shore of the island", "garden"},
}

// homeRoomOf is the room by its id.
func homeRoomOf(id string) (homeRoom, bool) {
	for _, r := range homeRooms {
		if r.ID == id {
			return r, true
		}
	}
	return homeRoom{}, false
}

// placeIn is a place of a room, by its id.
func placeIn(room, id string) (homePlace, bool) {
	r, _ := homeRoomOf(room)
	for _, p := range r.Places {
		if p.ID == id {
			return p, true
		}
	}
	return homePlace{}, false
}

// allPlaceIDs is every place name in any room, for the tool's schema.
func allPlaceIDs() []string {
	seen := map[string]bool{}
	var out []string
	for _, r := range homeRooms {
		for _, p := range r.Places {
			if !seen[p.ID] {
				seen[p.ID] = true
				out = append(out, p.ID)
			}
		}
	}
	return out
}

// roomOfThing is the room a thing is in; the window is in the room she is in.
func roomOfThing(id, current string) string {
	if id == "window" {
		if current == "hall" || current == "garden" || current == "" {
			return "study"
		}
		return current
	}
	for _, t := range roomThings {
		if t.ID == id {
			return t.Room
		}
	}
	for _, t := range homeSpots {
		if t.ID == id {
			return t.Room
		}
	}
	return ""
}
