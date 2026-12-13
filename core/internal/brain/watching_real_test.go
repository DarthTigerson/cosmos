package brain

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"cosmos/core/internal/config"
	"cosmos/core/internal/voice"
)

// With COSMOS_WATCH_ITEM set to a Jellyfin item, her real setup (the
// Jellyfin login in her config, ffmpeg, the eyes in ~/models/eyes) takes
// in its first COSMOS_WATCH_SECS seconds (default 60) and prints them.
func TestWatchARealItem(t *testing.T) {
	item := os.Getenv("COSMOS_WATCH_ITEM")
	if item == "" {
		t.Skip("set COSMOS_WATCH_ITEM to watch a real item")
	}
	secs := 60.0
	fmt.Sscan(os.Getenv("COSMOS_WATCH_SECS"), &secs)
	home, _ := os.UserHomeDir()
	real, err := config.Load(filepath.Join(home, "Library", "Application Support", "cosmos", "config.json"))
	if err != nil {
		t.Fatal(err)
	}
	r := newRig(t)
	c := r.b.Cfg.Get()
	c.Jellyfin = real.Get().Jellyfin
	r.b.Cfg.Set(c)
	r.b.WatchDir = t.TempDir()
	eyes := &voice.Eyes{}
	defer eyes.Stop()
	r.b.Eyes = eyes
	senses := voice.DefaultSenses(filepath.Join(home, "Library", "Application Support", "cosmos", "voice"))
	senses.FaceModel, senses.VoiceModel = "", ""
	defer senses.Stop()
	r.b.Sounds = senses
	if _, err := r.b.TVPlay(context.Background(), item, "thomas"); err != nil {
		t.Fatal(err)
	}
	defer r.b.TVStop()
	r.b.TVPosition(item, 1e6) // no waiting for the video
	began := time.Now()
	for time.Since(began) < 10*time.Minute {
		r.b.watch.mu.Lock()
		seen, heard, problem := r.b.watch.tl.Seen, r.b.watch.tl.Heard, r.b.watch.tl.Problem
		r.b.watch.mu.Unlock()
		if problem != "" {
			t.Fatal(problem)
		}
		if seen >= secs && heard != "" {
			break
		}
		time.Sleep(time.Second)
	}
	took := time.Since(began)
	r.b.watch.mu.Lock()
	defer r.b.watch.mu.Unlock()
	tl := r.b.watch.tl
	t.Logf("%.0f s of video seen in %s (heard by %s)", tl.Seen, took.Round(time.Second), tl.Heard)
	for _, l := range tl.Lines {
		if l.At <= secs {
			t.Logf("%5.1f %s %s", l.At, l.Kind, l.Text)
		}
	}
}
