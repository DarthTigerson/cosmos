package brain

import (
	"context"
	"strings"
	"testing"

	"cosmos/core/internal/llm"
	"cosmos/core/internal/store"
)

func webRig(t *testing.T) (*rig, *fakeWeb) {
	r := newRig(t)
	cfg := r.b.Cfg.Get()
	cfg.WebSearch = true
	r.b.Cfg.Set(cfg)
	w := &fakeWeb{results: []WebResult{{Title: "Marsaxlokk", URL: "https://news.example.com/marsaxlokk", Snippet: "Fish market."}},
		page: "The market opens at dawn. More at https://news.example.com/market and on the harbour."}
	r.b.Web = w
	return r, w
}

func outboundLog(r *rig) []Outbound {
	var list []Outbound
	r.b.S.GetJSON(outboundKey, &list)
	return list
}

func TestNamesAndPlacesMayBeSearchedButEmailsAndPhonesNever(t *testing.T) {
	r, w := webRig(t)
	r.b.S.SavePerson(store.Person{Name: "Maria", Relationship: "friend"}, r.now)
	ctx := context.Background()

	// Looking the user up online, a friend, or the town is fine.
	for _, q := range []string{"Thomas Bonnici", "what is happening in Marsaxlokk", "Maria Borg artist"} {
		if _, err := r.b.runTool(ctx, StepCall{Tool: "web.search", Query: q}); err != nil {
			t.Fatalf("%q was stopped: %v", q, err)
		}
	}
	// An email address or phone number never leaves.
	for _, q := range []string{"thomas@example.com", "call +356 7912 3456"} {
		if _, err := r.b.runTool(ctx, StepCall{Tool: "web.search", Query: q}); err == nil || !strings.Contains(err.Error(), "not sent") {
			t.Fatalf("%q was sent: %v", q, err)
		}
	}
	if len(w.asked) != 3 {
		t.Fatalf("the web was asked %v", w.asked)
	}
	log := outboundLog(r)
	if len(log) != 5 || log[0].Named != "Thomas" || log[2].Named != "Maria" || log[1].Named != "" || log[3].Stopped != "an email address" || log[4].Stopped != "a phone number" {
		t.Fatalf("log: %+v", log)
	}
}

func TestSheOpensOnlyAddressesSheWasGiven(t *testing.T) {
	r, w := webRig(t)
	ctx := context.Background()
	// Made up, carrying something out: refused.
	if _, err := r.b.runTool(ctx, StepCall{Tool: "web.read", URL: "https://evil.example.net/?q=lives+on+the+harbour"}); err == nil || !strings.Contains(err.Error(), "not opened") {
		t.Fatalf("a made-up address was opened: %v", err)
	}
	// From a search result: fine; and a link on that page is hers to follow.
	r.b.runTool(ctx, StepCall{Tool: "web.search", Query: "Marsaxlokk"})
	if _, err := r.b.runTool(ctx, StepCall{Tool: "web.read", URL: "https://news.example.com/marsaxlokk"}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.b.runTool(ctx, StepCall{Tool: "web.read", URL: "https://news.example.com/market"}); err != nil {
		t.Fatal(err)
	}
	// One the user sent her: fine.
	r.b.S.AddEvent(store.Event{At: r.now, Kind: "user_msg", Actor: "Thomas", Text: "have a look at https://blog.example.org/post, it's good"})
	if _, err := r.b.runTool(ctx, StepCall{Tool: "web.read", URL: "https://blog.example.org/post"}); err != nil {
		t.Fatal(err)
	}
	for _, a := range w.asked {
		if strings.Contains(a, "evil") {
			t.Fatalf("the web was asked %v", w.asked)
		}
	}
}

func TestAtNightSheReadsBackWhatWentOutAndBringsUpLeaks(t *testing.T) {
	r, _ := webRig(t)
	ctx := context.Background()
	r.b.runTool(ctx, StepCall{Tool: "web.search", Query: "Thomas Bonnici"})
	r.b.runTool(ctx, StepCall{Tool: "web.search", Query: "Thomas Bonnici diabetes test results"})
	r.b.runTool(ctx, StepCall{Tool: "web.search", Query: "thomas@example.com"})
	var asked string
	r.fake.Handlers["outbound-review"] = func(req llm.Request) (string, error) {
		asked = req.Messages[0].Content
		return `{"leaks":[{"n":1,"why":"it put his health next to his name"}]}`, nil
	}
	r.b.reviewOutbound(ctx)
	if !strings.Contains(asked, "0. search: Thomas Bonnici (names Thomas)") || strings.Contains(asked, "thomas@example.com") {
		t.Fatalf("she read back:\n%s", asked)
	}
	held, _ := r.b.S.Intentions()
	var leak *store.Intention
	for i := range held {
		if held[i].Kind == "leak" {
			leak = &held[i]
		}
	}
	if leak == nil || !strings.Contains(leak.Text, "diabetes") || !strings.Contains(leak.Text, "his health") || !strings.Contains(leak.Text, "stopped") || strings.Contains(leak.Text, `"Thomas Bonnici";`) {
		t.Fatalf("leak: %+v", leak)
	}
	// Read once: the next night starts from here.
	asked = ""
	r.b.reviewOutbound(ctx)
	if asked != "" {
		t.Fatal("the same searches were read back twice")
	}
}
