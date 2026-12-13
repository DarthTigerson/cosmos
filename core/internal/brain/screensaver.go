package brain

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Her screensaver: a page she built herself, drawn on her desk monitor when
// nobody is using it (workshop.screensaver). The page is copied out of the
// build's universe into her data folder, so it stays when the universe is
// put away. The app runs its script sealed in a Web Worker, drawing into a
// canvas the monitor shows; nothing else of the page is used.

const screensaverMax = 200 << 10

// ScreensaverInfo is the screensaver on her monitor, as the room is told it.
type ScreensaverInfo struct {
	At time.Time `json:"at"`
}

// Screensaver is the page on her monitor when it rests, and when it was put
// there; false when she has none.
func (b *Brain) Screensaver() ([]byte, ScreensaverInfo, bool) {
	if b.ScreensaverPath == "" {
		return nil, ScreensaverInfo{}, false
	}
	st, err := os.Stat(b.ScreensaverPath)
	if err != nil {
		return nil, ScreensaverInfo{}, false
	}
	page, err := os.ReadFile(b.ScreensaverPath)
	if err != nil {
		return nil, ScreensaverInfo{}, false
	}
	return page, ScreensaverInfo{At: st.ModTime()}, true
}

// useAsScreensaver is the workshop.screensaver tool: the newest build's
// page goes on her monitor.
func (b *Brain) useAsScreensaver(ctx context.Context, buildID int64) (any, error) {
	if b.ScreensaverPath == "" {
		return nil, errors.New("there is nowhere to keep a screensaver")
	}
	x, ok := b.buildToShow(buildID)
	if !ok {
		return nil, errors.New("you have no finished build to use as your screensaver")
	}
	if b.Univ == nil || x.Universe == "" {
		return nil, errors.New("that build's universe has been put away, so its page is gone")
	}
	file := ""
	for _, f := range x.Files {
		if f == "index.html" {
			file = f
			break
		}
		if file == "" && strings.HasSuffix(strings.ToLower(f), ".html") {
			file = f
		}
	}
	if file == "" {
		return nil, errors.New("that build has no page (.html) to show")
	}
	rctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	page, err := b.Univ.ReadFile(rctx, x.Universe, file)
	cancel()
	if err != nil {
		return nil, fmt.Errorf("could not read %s from the build: %w", file, err)
	}
	if len(page) > screensaverMax || !strings.Contains(strings.ToLower(page), "<canvas") {
		return nil, errors.New("only a page that draws on a canvas, in one file, can be a screensaver")
	}
	if err := os.MkdirAll(filepath.Dir(b.ScreensaverPath), 0o700); err != nil {
		return nil, err
	}
	if err := os.WriteFile(b.ScreensaverPath, []byte(page), 0o600); err != nil {
		return nil, err
	}
	b.Bus.Publish("screensaver", nil)
	b.Bus.Publish("room", nil)
	return map[string]any{
		"screensaver": "your page from build " + fmt.Sprint(x.ID) + " (" + clip(briefTitle(x.Brief), 60) + ")",
		"note":        "It is on your desk monitor now, and shows whenever nobody is using it.",
	}, nil
}

// screensaverNote is the line about it in her room note; "" when she has none.
func (b *Brain) screensaverNote() string {
	if _, info, ok := b.Screensaver(); ok {
		return "When nobody is using it, your desk monitor shows your own screensaver, a page you built (put there " + info.At.Format("2 January") + "). You can put a newer build there (workshop.screensaver)."
	}
	return ""
}
