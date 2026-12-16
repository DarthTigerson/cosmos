package brain

import (
	"sort"
	"strings"
)

// What she can and cannot do, from what she really has: her own tools as
// they are wired (toolHelp), the connected ones, and the things she has
// no way to do yet. When she is told she can do something, or is not
// sure, she checks here instead of taking it on trust or guessing.

// notYet is what she might think she can do but cannot, yet. Take a line
// out when it is built.
var notYet = []string{
	"Keep watching or tracking something over time: only reminders and calendar entries happen later, and things you said you would do in a moment.",
	"Go online beyond searching and reading pages: you cannot sign in anywhere, send email or messages, or buy anything.",
	"Make things that stay in your home: the hologram printer shows the 3D models you build in your workshop, but cannot yet put them in your rooms.",
}

// abilityAreas groups her tools by the first part of their name, in words.
var abilityAreas = map[string]string{
	"weather": "the weather", "memory": "your memory", "people": "the people they know",
	"calendar": "their calendar", "web": "the internet", "lists": "their lists",
	"podcasts": "podcasts", "books": "your books", "self": "yourself",
	"room": "your home and body", "wardrobe": "your home and body", "tv": "your TV",
	"sleep": "sleep", "workshop": "your workshop", "learn": "learning on your own",
}

func (b *Brain) abilities() map[string]any {
	can := map[string][]string{}
	for _, line := range strings.Split(toolHelp, "\n") {
		name, desc, ok := strings.Cut(strings.TrimPrefix(line, "- "), ": ")
		if !ok {
			continue
		}
		area := abilityAreas[strings.SplitN(name, ".", 2)[0]]
		if area == "" {
			area = "other"
		}
		// The first sentence says what it does; the rest is how to call it.
		if i := strings.Index(desc, ". "); i > 0 {
			desc = desc[:i+1]
		}
		can[area] = append(can[area], name+": "+desc)
	}
	out := map[string]any{"can": can, "cannot_yet": notYet,
		"note": "These are all the tools you have. Anything not here you cannot do yet, whatever you were told; say so, and you may ask for it."}
	var connected []string
	for _, t := range b.connected() {
		connected = append(connected, t.Name+": "+clip(t.Description, 140))
	}
	if len(connected) > 0 {
		sort.Strings(connected)
		out["connected_tools"] = connected
	}
	return out
}
