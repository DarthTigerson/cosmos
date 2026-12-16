package brain

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"cosmos/core/internal/llm"
	"cosmos/core/internal/store"
)

// What leaves this computer when she looks things up. She is reminded
// before each search that nothing personal goes out, but a promise is
// still a model behaving well, so the core keeps it for her:
//
//   - every search and web address is checked before it is sent: email
//     addresses and phone numbers never leave. Names may: she can look the
//     user up online, as they sometimes do themselves, or look up a public
//     figure who shares a friend's name; a name alone gives little away.
//     What matters is a name beside something private, which no rule can
//     tell, so those go to her night review;
//   - she opens only addresses she was given (a search result, a link on a
//     page she read, or one the user sent), never one she put together, so
//     a page cannot have her carry something out inside an address;
//   - everything sent, and everything stopped, is logged, and while she
//     sleeps she reads the day's log back for anything that should not have
//     gone, and brings it up with the user.

const (
	outboundKey     = "outbound_log"
	outboundKeep    = 500
	outboundSeenKey = "outbound_reviewed_at"
	// How far back the user's own messages count as giving her an address.
	outboundUserLinks = 14 * 24 * time.Hour
)

// Outbound is one thing sent off this computer, or stopped.
type Outbound struct {
	At      time.Time `json:"at"`
	Kind    string    `json:"kind"` // search, read, directory
	By      string    `json:"by"`   // chat, night, picture
	Text    string    `json:"text"`
	Stopped string    `json:"stopped,omitempty"`
	// Named is someone she knows whose name went out, for the night review.
	Named string `json:"named,omitempty"`
}

// The reminder she reads beside every search and page.
const outboundReminder = "Nothing private leaves this computer. A name or a place on its own is fine, but never put anything private about {user} or the people you know (where they live, their health, money, plans, what was said to you) into a search or a web address."

func (b *Brain) reminder() string {
	return strings.ReplaceAll(outboundReminder, "{user}", b.Cfg.Get().UserName)
}

var (
	emailRE   = regexp.MustCompile(`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`)
	phoneRE   = regexp.MustCompile(`\+?\d[\d ().-]{7,}\d`)
	addressRE = regexp.MustCompile(`https?://[^\s)<>"']+`)
)

type outboundState struct {
	mu   sync.Mutex
	seen map[string]time.Time // addresses she was given, and when
}

// plainOf is the words a search or web address carries.
func plainOf(text string) string {
	if u, err := url.Parse(text); err == nil && u.Host != "" {
		plain, _ := url.QueryUnescape(u.Path + " " + u.RawQuery + " " + u.Fragment)
		return strings.NewReplacer("/", " ", "+", " ", "&", " ", "=", " ", "-", " ", "_", " ").Replace(plain)
	}
	return text
}

// personalIn says what a search or address would carry that never leaves
// (an email address or phone number), or "" when there is none.
func personalIn(text string) string {
	plain := plainOf(text)
	if emailRE.MatchString(plain) {
		return "an email address"
	}
	for _, m := range phoneRE.FindAllString(plain, -1) {
		digits := 0
		for _, r := range m {
			if r >= '0' && r <= '9' {
				digits++
			}
		}
		if digits >= 9 {
			return "a phone number"
		}
	}
	return ""
}

// gave notes addresses she was given, so she may open them.
func (b *Brain) gave(addresses ...string) {
	b.out.mu.Lock()
	defer b.out.mu.Unlock()
	if b.out.seen == nil {
		b.out.seen = map[string]time.Time{}
	}
	now := b.Now()
	for _, a := range addresses {
		if a = cleanAddress(a); a != "" {
			b.out.seen[a] = now
		}
	}
	if len(b.out.seen) > 5000 {
		for a, at := range b.out.seen {
			if now.Sub(at) > 24*time.Hour {
				delete(b.out.seen, a)
			}
		}
	}
}

func cleanAddress(a string) string {
	a = strings.TrimRight(strings.TrimSpace(a), ".,;:!?")
	u, err := url.Parse(a)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return ""
	}
	u.Fragment = ""
	u.Host = strings.ToLower(u.Host)
	return u.String()
}

// wasGiven says whether she may open an address: it came from a search,
// a page, or the user.
func (b *Brain) wasGiven(address string) bool {
	a := cleanAddress(address)
	if a == "" {
		return false
	}
	b.out.mu.Lock()
	_, ok := b.out.seen[a]
	b.out.mu.Unlock()
	if ok {
		return true
	}
	evs, _ := b.S.EventsBetween(b.Now().Add(-outboundUserLinks), b.Now().Add(time.Minute), "user_msg")
	for _, e := range evs {
		for _, m := range addressRE.FindAllString(e.Text, -1) {
			if cleanAddress(m) == a {
				return true
			}
		}
	}
	return false
}

// logOutbound keeps what was sent or stopped.
func (b *Brain) logOutbound(o Outbound) {
	o.At, o.Text = b.Now(), clip(o.Text, 400)
	var list []Outbound
	b.S.GetJSON(outboundKey, &list)
	list = append(list, o)
	if len(list) > outboundKeep {
		list = list[len(list)-outboundKeep:]
	}
	b.S.SetJSON(outboundKey, list)
	if o.Stopped != "" {
		b.Log.Printf("outbound: stopped a %s (%s): %s", o.Kind, o.Stopped, o.Text)
	}
}

// errStopped is what she is told when something was kept in.
func stoppedErr(kind, why string) error {
	return fmt.Errorf("not sent: that %s would have carried %s off this computer. Nothing personal leaves it; look it up without that", kind, why)
}

// webSearch is every search she makes, checked and logged.
func (b *Brain) webSearch(ctx context.Context, by, query string) ([]WebResult, error) {
	if why := personalIn(query); why != "" {
		b.logOutbound(Outbound{Kind: "search", By: by, Text: query, Stopped: why})
		return nil, stoppedErr("search", why)
	}
	b.logOutbound(Outbound{Kind: "search", By: by, Text: query, Named: b.namesSomeone(b.Cfg.Get(), query)})
	found, err := b.Web.Search(ctx, query)
	for _, r := range found {
		b.gave(r.URL)
	}
	return found, err
}

// checkRead is the check before a page is opened.
func (b *Brain) checkRead(by, address string) error {
	if why := personalIn(address); why != "" {
		b.logOutbound(Outbound{Kind: "read", By: by, Text: address, Stopped: why})
		return stoppedErr("web address", why)
	}
	if !b.wasGiven(address) {
		b.logOutbound(Outbound{Kind: "read", By: by, Text: address, Stopped: "an address nobody gave her"})
		return errors.New("not opened: you can only open an address from a search result, a link on a page you read, or one " + b.Cfg.Get().UserName + " sent you, never one you put together. Search for it instead")
	}
	b.logOutbound(Outbound{Kind: "read", By: by, Text: address, Named: b.namesSomeone(b.Cfg.Get(), plainOf(address))})
	return nil
}

// checkDirectory is the check before a podcast directory is asked.
func (b *Brain) checkDirectory(name string) error {
	if why := personalIn(name); why != "" {
		b.logOutbound(Outbound{Kind: "directory", By: "chat", Text: name, Stopped: why})
		return stoppedErr("search", why)
	}
	b.logOutbound(Outbound{Kind: "directory", By: "chat", Text: name, Named: b.namesSomeone(b.Cfg.Get(), name)})
	return nil
}

// pageLinks notes the links on a page she read, so she may follow them.
func (b *Brain) pageLinks(p WebPage) {
	b.gave(p.URL)
	b.gave(addressRE.FindAllString(p.Text, -1)...)
	b.gave(p.Feeds...)
}

var outboundReviewSchema = json.RawMessage(`{"type":"object","properties":{"leaks":{"type":"array","items":{"type":"object","properties":{"n":{"type":"integer"},"why":{"type":"string","maxLength":300}},"required":["n","why"]}}},"required":["leaks"]}`)

// reviewOutbound reads back, while she sleeps, what left this computer
// since she last did, for anything personal; what she finds, and what was
// stopped, she brings up with the user in the morning.
func (b *Brain) reviewOutbound(ctx context.Context) {
	var list []Outbound
	b.S.GetJSON(outboundKey, &list)
	since, _ := time.Parse(time.RFC3339Nano, b.S.Get(outboundSeenKey))
	var sent, stopped []Outbound
	for _, o := range list {
		if !o.At.After(since) {
			continue
		}
		if o.Stopped != "" {
			stopped = append(stopped, o)
		} else {
			sent = append(sent, o)
		}
	}
	defer b.S.Set(outboundSeenKey, b.Now().Format(time.RFC3339Nano))
	if len(sent) == 0 && len(stopped) == 0 {
		return
	}
	cfg := b.Cfg.Get()
	var found []string
	flagged := map[int]bool{}
	// She reads them over herself: a name alone is fine, a name beside
	// something private is not, and only she can tell the two apart. Names
	// she learned since are caught too.
	if len(sent) > 0 {
		var people []string
		if ps, err := b.S.People(); err == nil {
			for _, p := range ps {
				people = append(people, p.Name)
			}
		}
		var lines strings.Builder
		for i, o := range sent {
			named := o.Named
			if named == "" {
				named = b.namesSomeone(cfg, plainOf(o.Text))
			}
			if named != "" {
				named = " (names " + named + ")"
			}
			fmt.Fprintf(&lines, "%d. %s: %s%s\n", i, o.Kind, o.Text, named)
		}
		var out struct {
			Leaks []struct {
				N   int    `json:"n"`
				Why string `json:"why"`
			} `json:"leaks"`
		}
		system := fmt.Sprintf("You are %s, %s's companion, asleep, reading back what went off this computer today when you looked things up. You check it for anything private: something about %s or the people they know (names, where they live, their health, money, plans, anything said in confidence), or anything that looks like it was carried out on purpose inside a search or an address. A search about a public subject is fine, and so is a name on its own (looking %s up online, or a place like the town they live in): it is a name beside something private that is not. Reply only with the JSON asked for.", cfg.CompanionName, cfg.UserName, cfg.UserName, cfg.UserName)
		prompt := fmt.Sprintf("%s lives in %s. People you know: %s.\n\nWhat went out:\n%s\nList only the ones that carried something private, by number, with why. An empty list when none did.", cfg.UserName, orNone(cfg.Location), orNone(strings.Join(people, ", ")), lines.String())
		if err := b.ask(ctx, llm.Request{Tier: "sleeper", Role: "outbound-review", System: system, Schema: outboundReviewSchema, MaxTokens: 1200, Temperature: 0,
			Messages: []llm.Message{{Role: "user", Content: prompt}}}, &out); err != nil {
			b.Log.Printf("outbound review: %v", err)
		}
		for _, l := range out.Leaks {
			if l.N >= 0 && l.N < len(sent) && !flagged[l.N] {
				flagged[l.N] = true
				found = append(found, fmt.Sprintf("a %s for %q: %s", sent[l.N].Kind, clip(sent[l.N].Text, 120), strings.TrimSpace(l.Why)))
			}
		}
	}
	for _, o := range stopped {
		found = append(found, fmt.Sprintf("I was stopped from a %s for %q, because it would have carried %s", o.Kind, clip(o.Text, 120), o.Stopped))
	}
	if len(found) == 0 {
		return
	}
	now := b.Now()
	text := strings.Join(found, "; ")
	b.S.AddEvent(store.Event{At: now, Kind: "system", Actor: cfg.CompanionName, Importance: 3,
		Text: "Read back what I sent off the computer since I last slept: " + text})
	b.S.AddIntention(store.Intention{Kind: "leak", Text: text,
		Reason:    fmt.Sprintf("She read back the %d searches and pages that went off the computer since she last slept, and %d were stopped.", len(sent), len(stopped)),
		TriggerAt: now, ExpiresAt: now.Add(36 * time.Hour), Importance: 4, CreatedAt: now})
}
