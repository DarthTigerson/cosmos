package brain

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"cosmos/core/internal/config"
)

// Improving a build: a new build that starts from the files of her
// newest one, with what came of it (her summary, Claude's review and what
// the user said), so feedback is worked into what she made instead of
// her starting over.

const (
	// buildCarryMax is the most of the old build's files carried over.
	buildCarryMax = 2 << 20
	// claudeReviewMax is how much of Claude's review she is given.
	claudeReviewMax = 1500
)

// improveBuilding is the workshop.improve tool: the newest build, or the
// one numbered id.
func (b *Brain) improveBuilding(ctx context.Context, brief string, id int64, hours float64) (any, error) {
	if b.BuildActive() != 0 {
		// Changes to what she is making now go into it.
		return b.startBuilding(ctx, brief, hours)
	}
	prev, ok := b.buildToShow(id)
	if !ok {
		if id != 0 {
			return nil, fmt.Errorf("there is no finished build %d to improve", id)
		}
		return nil, errors.New("you have no finished build to improve; start one with workshop.build")
	}
	if b.Univ == nil || prev.Universe == "" {
		return nil, errors.New("that build's universe has been put away, so its files are gone; start a new build with workshop.build")
	}
	run, err := b.buildStart(ctx, brief, prev.ID)
	if err != nil {
		return nil, fmt.Errorf("I cannot start building: %w", err)
	}
	run = b.setBuildLimit(run.ID, hours)
	return map[string]any{
		"started":  true,
		"build_id": run.ID,
		"improves": prev.ID,
		"brief":    run.Brief,
		"limit":    buildLimitWords(run),
		"note":     "You are working on what you built before: its files, Claude's review and what they said come with it. Say plainly that you have started on the changes and will show it in this chat when it is done. Do not describe it as finished.",
	}, nil
}

// carryBuild copies the files of the build this one improves into its
// universe, and says what came over.
func (b *Brain) carryBuild(ctx context.Context, run Build) string {
	prev, ok := b.BuildByID(run.From)
	if !ok || prev.Universe == "" {
		return "The build I meant to improve is gone, so this one starts from nothing."
	}
	carried, total := []string{}, 0
	for _, f := range b.buildFiles(ctx, prev.Universe) {
		text, err := b.Univ.ReadFile(ctx, prev.Universe, f)
		if err != nil || !utf8.ValidString(text) || total+len(text) > buildCarryMax {
			continue
		}
		if err := b.Univ.WriteFile(ctx, run.Universe, f, text, false); err != nil {
			continue
		}
		total += len(text)
		carried = append(carried, f)
	}
	if len(carried) == 0 {
		return fmt.Sprintf("No files could be brought over from build %d, so this one starts from nothing.", prev.ID)
	}
	return fmt.Sprintf("Brought over the files of build %d, to improve rather than start over: %s.", prev.ID, strings.Join(carried, ", "))
}

// buildFromNote tells a build that improves another what came of that one.
func (b *Brain) buildFromNote(cfg config.Config, run Build) string {
	if run.From == 0 {
		return ""
	}
	prev, ok := b.BuildByID(run.From)
	if !ok {
		return ""
	}
	var sb strings.Builder
	fmt.Fprintf(&sb, "\n\nThis build improves your build %d (%s). Its files are already in /workspace. Do not start over: read plan.md and the files first, keep what works, and change what the review and %s's notes below ask for, one point at a time, looking again after each.", prev.ID, clip(prev.Brief, 160), cfg.UserName)
	if s := strings.TrimSpace(prev.Summary); s != "" {
		sb.WriteString("\nWhat you said of it when it was done: " + clip(s, 600))
	}
	if r := b.claudeReview(prev.ID); r != "" {
		sb.WriteString("\nClaude's review of it (Claude talks like Rocky; it means what it says, and its numbers are worth taking):\n" + r)
	}
	for _, n := range prev.Notes {
		sb.WriteString(fmt.Sprintf("\n%s said while you built it: %s", cfg.UserName, n.Text))
	}
	return sb.String()
}

// claudeReview is what Claude said in the newest talk about a build.
func (b *Brain) claudeReview(buildID int64) string {
	list := b.claudeTalks()
	for i := len(list) - 1; i >= 0; i-- {
		if list[i].BuildID != buildID {
			continue
		}
		said := []string{}
		for _, l := range list[i].Lines {
			if l.Who == "claude" {
				said = append(said, strings.TrimSpace(l.Text))
			}
		}
		if len(said) == 0 {
			continue
		}
		text := strings.Join(said, "\n\n")
		if len(text) > claudeReviewMax {
			text = clip(text, claudeReviewMax)
		}
		return text
	}
	return ""
}

// lastBuildNote tells her, when nothing is being built, about her newest
// builds and what Claude said of the newest it reviewed, so she can answer
// from it and knows to improve one rather than start over.
func (b *Brain) lastBuildNote() string {
	shown := []Build{}
	for _, x := range b.Builds() { // newest first
		if len(shown) == 3 {
			break
		}
		if (x.Status == "done" || x.Status == "cancelled") && len(x.Files) > 0 && b.Now().Sub(x.FinishedAt) <= 24*time.Hour {
			shown = append(shown, x)
		}
	}
	if len(shown) == 0 {
		return ""
	}
	var sb strings.Builder
	sb.WriteString("\nYour newest builds, newest first:")
	review, of := "", int64(0)
	for _, x := range shown {
		fmt.Fprintf(&sb, "\n- build %d (%s): %s", x.ID, x.Status, clip(x.Brief, 120))
		if r := b.claudeReview(x.ID); r != "" {
			sb.WriteString(" Claude reviewed it.")
			if review == "" {
				review, of = r, x.ID
			}
		}
	}
	if review != "" {
		fmt.Fprintf(&sb, "\nClaude's review of build %d:\n%s", of, clip(review, 700))
	}
	sb.WriteString("\nTo work on one more, use workshop.improve (the newest, or another by its number when they say so); it starts from that build's files with its review. workshop.build starts something new from nothing.")
	return sb.String()
}
