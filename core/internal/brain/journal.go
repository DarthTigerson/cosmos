package brain

import (
	"fmt"
	"strings"
	"time"
)

// Her journal: the diary entry she writes each night as she falls asleep
// (sleep.go keeps it as a "journal" event). memory.search finds what she
// remembers; this reads what she wrote, from the very first night on, so
// "what was your first memory?" can be answered from her own words.

const journalShown = 4

// firstDay is the day she came to be: the first thing in her history.
func (b *Brain) firstDay() time.Time {
	return b.S.FirstEventAt()
}

// ageWords is how long she has been, in words: "26 days".
func ageWords(first, now time.Time) string {
	days := int(now.Sub(first).Hours() / 24)
	switch days {
	case 0:
		return "less than a day"
	case 1:
		return "1 day"
	}
	return fmt.Sprintf("%d days", days)
}

// ageNote is what she knows of her own beginning, for the writer; "" when
// there is no history yet.
func (b *Brain) ageNote(now time.Time) string {
	first := b.firstDay()
	if first.IsZero() {
		return ""
	}
	return "You came to be on " + first.In(now.Location()).Format("2 January 2006") + ", " + ageWords(first, now) +
		" ago; your journal (memory.journal) goes back to then, one entry for each night you slept."
}

// readJournal is memory.journal. which is "first" (her earliest entries),
// "latest", a date (2006-01-02), or words to find.
func (b *Brain) readJournal(which string, now time.Time) (map[string]any, error) {
	all, err := b.S.RecentEvents(2000, "journal") // oldest first
	if err != nil {
		return nil, err
	}
	first := b.firstDay()
	out := map[string]any{"entries_in_all": len(all)}
	if !first.IsZero() {
		out["you_came_to_be"] = first.In(now.Location()).Format("Monday 2 January 2006")
		out["that_is"] = ageWords(first, now) + " ago"
	}
	if len(all) == 0 {
		out["entries"] = []any{}
		out["note"] = "You have not written in your journal yet: you write an entry each night as you fall asleep."
		return out, nil
	}
	pick := all
	q := strings.TrimSpace(strings.ToLower(which))
	padded := " " + norm(q) + " "
	has := func(ws ...string) bool {
		for _, w := range ws {
			if strings.Contains(padded, " "+w+" ") {
				return true
			}
		}
		return false
	}
	switch {
	case has("first", "earliest", "oldest", "beginning", "start"):
		pick = all[:min(journalShown, len(all))]
		out["showing"] = "your first entries, oldest first"
	case q == "" || has("latest", "last", "newest", "recent", "yesterday"):
		pick = all[max(0, len(all)-journalShown):]
		out["showing"] = "your latest entries"
	default:
		if d, err := time.ParseInLocation("2006-01-02", q, now.Location()); err == nil {
			pick = nil
			for _, e := range all {
				// An entry is written as she falls asleep, so the night of
				// a day can fall after midnight.
				at := e.At.In(now.Location())
				if at.Format("2006-01-02") == q || at.Add(-6*time.Hour).Format("2006-01-02") == q {
					pick = append(pick, e)
				}
			}
			out["showing"] = "what you wrote the night of " + d.Format("Monday 2 January")
			break
		}
		words := tokens(q)
		pick = nil
		for _, e := range all {
			text := norm(e.Text)
			for _, w := range words {
				if strings.Contains(text, w) {
					pick = append(pick, e)
					break
				}
			}
		}
		if len(pick) > journalShown {
			pick = pick[len(pick)-journalShown:]
		}
		out["showing"] = "entries that mention " + q
	}
	entries := []map[string]string{}
	for _, e := range pick {
		entries = append(entries, map[string]string{"written": e.At.In(now.Location()).Format("Monday 2 January 2006, 15:04"), "entry": e.Text})
	}
	out["entries"] = entries
	if len(entries) == 0 {
		out["note"] = "No entry matches. Try \"first\", \"latest\", a date, or other words."
	}
	return out, nil
}
