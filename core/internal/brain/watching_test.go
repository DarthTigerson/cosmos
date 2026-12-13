package brain

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/jpeg"
	"io"
	"net/http"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"cosmos/core/internal/llm"
	"cosmos/core/internal/voice"
)

// The senses start straight away in tests.
func init() { watchSettle = 0 }

func shade(t *testing.T, v uint8) []byte {
	t.Helper()
	img := image.NewGray(image.Rect(0, 0, 32, 24))
	for i := range img.Pix {
		img.Pix[i] = v
	}
	var b bytes.Buffer
	jpeg.Encode(&b, img, nil)
	return b.Bytes()
}

type fakeEyes struct {
	mu   sync.Mutex
	seen int
}

func (f *fakeEyes) Describe(_ context.Context, pic []byte, ask string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.seen++
	if strings.Contains(ask, "Severance") {
		return "", nil // told the title, it would guess names
	}
	return "Someone stands in a white corridor.", nil
}

func waitFor(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(3 * time.Second); time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatalf("timed out waiting for %s", what)
}

func TestSubtitlesAreReadFromJellyfin(t *testing.T) {
	r := newRig(t)
	f := newFakeJellyfin(t)
	r.connectJellyfin(t, f)
	lines, err := r.b.tvSubtitles(context.Background(), jfEpisode)
	if err != nil {
		t.Fatal(err)
	}
	// The full English track, not the signs-only one.
	if !strings.Contains(f.lastPath, "/Videos/"+jfEpisode+"/ms2/Subtitles/3/0/Stream.srt") {
		t.Errorf("asked for %s", f.lastPath)
	}
	// Asked as a device of its own, never the player's.
	if !strings.Contains(f.lastAuth, `-senses"`) || !strings.Contains(f.lastAuth, `Token="tok-123"`) {
		t.Errorf("authorization: %s", f.lastAuth)
	}
	if len(lines) != 2 || lines[0].At != 5.2 || lines[0].Text != "Who are you?" || lines[1].Text != "It was me all along." || lines[1].At != 100 {
		t.Fatalf("lines = %+v", lines)
	}
}

func TestSheWatchesOnlyUpToWhereTheVideoIs(t *testing.T) {
	r := newRig(t)
	f := newFakeJellyfin(t)
	r.connectJellyfin(t, f)
	r.b.WatchDir = t.TempDir()
	eyes := &fakeEyes{}
	r.b.Eyes = eyes
	frames := []struct {
		at  float64
		pic []byte
	}{{0, shade(t, 20)}, {3, shade(t, 21)}, {6, shade(t, 220)}, {300, shade(t, 90)}}
	r.b.TVFrames = func(ctx context.Context, itemID string, every float64, fn func(float64, []byte, []byte) error) error {
		for _, fr := range frames {
			if err := fn(fr.at, fr.pic, nil); err != nil {
				return err
			}
		}
		return nil
	}
	if _, err := r.b.TVPlay(context.Background(), jfEpisode, "clarke"); err != nil {
		t.Fatal(err)
	}
	defer r.b.TVStop()
	raw := func() *TVTimeline {
		r.b.watch.mu.Lock()
		defer r.b.watch.mu.Unlock()
		c := *r.b.watch.tl
		c.Lines = append([]TVLine(nil), c.Lines...)
		return &c
	}
	waitFor(t, "the words and the first frames", func() bool { tl := raw(); return tl.Heard == "subtitles" && tl.Seen >= 6 })
	// The frame at 300 s waits: it is more than four minutes ahead.
	if eyes.seen != 2 {
		t.Errorf("looked properly at %d frames, want 2 (one was the same as the one before)", eyes.seen)
	}

	r.b.TVPosition(jfEpisode, 10)
	tl, at, _ := r.b.Timeline()
	if at != 10 {
		t.Errorf("playhead = %v", at)
	}
	var got []string
	for _, l := range tl.Lines {
		got = append(got, l.Kind+":"+l.Text)
	}
	joined := strings.Join(got, "|")
	if !strings.Contains(joined, "said:Who are you?") || !strings.Contains(joined, "seen:Someone stands") || strings.Contains(joined, "all along") {
		t.Fatalf("at 10 s she has %s", joined)
	}

	note := r.b.roomNote()
	for _, want := range []string{"you are 0:10 in of 30:00", "you know nothing of what comes after", "dialogue from its subtitles", "0:05 said: Who are you?", "0:06 seen: Someone stands in a white corridor."} {
		if !strings.Contains(note, want) {
			t.Errorf("her note lacks %q:\n%s", want, note)
		}
	}
	if strings.Contains(note, "all along") || strings.Contains(note, "only the title") {
		t.Errorf("her note says too much or too little:\n%s", note)
	}

	// Skipped ahead: what was skipped over is missed, and the eyes go on.
	r.b.TVPosition(jfEpisode, 150)
	tl, _, missed := r.b.Timeline()
	if len(missed) != 1 || missed[0] != [2]float64{10, 150} {
		t.Errorf("missed = %v", missed)
	}
	for _, l := range tl.Lines {
		if l.At > 10 && l.At < 150 {
			t.Errorf("she has a line from the part she missed: %+v", l)
		}
	}
	waitFor(t, "all the frames", func() bool { return raw().SeenAll })
	if tl, _, _ := r.b.Timeline(); len(tl.Lines) != 3 {
		t.Errorf("at 150 s, lines = %+v", tl.Lines)
	}

	// Kept: watching it again looks at nothing new.
	if _, err := os.Stat(r.b.timelinePath(jfEpisode)); err != nil {
		t.Fatal(err)
	}
	r.b.TVStop()
	before := eyes.seen
	r.b.TVPlay(context.Background(), jfEpisode, "clarke")
	time.Sleep(50 * time.Millisecond)
	if eyes.seen != before {
		t.Error("it was looked at again")
	}
	if tl, _, _ := r.b.Timeline(); tl == nil || tl.Heard != "subtitles" {
		t.Error("the kept timeline was not used")
	}
}

func TestWhatIsBehindHerIsSummedUp(t *testing.T) {
	r := newRig(t)
	f := newFakeJellyfin(t)
	r.connectJellyfin(t, f)
	r.b.WatchDir = t.TempDir()
	r.b.Eyes = &fakeEyes{}
	var asked string
	r.fake.Handlers["tv-part"] = func(req llm.Request) (string, error) {
		asked = req.Messages[0].Content
		return `{"summary":"A woman wakes in a white room and is asked who she is."}`, nil
	}
	old := watchSumEvery
	watchSumEvery = 10 * time.Millisecond
	defer func() { watchSumEvery = old }()
	r.b.TVSubtitles = func(context.Context, string) ([]TVLine, error) {
		return []TVLine{{At: 5, Kind: "said", Text: "Who are you?"}, {At: 500, Kind: "said", Text: "Lunch is at noon."}}, nil
	}
	r.b.TVFrames = func(ctx context.Context, _ string, _ float64, fn func(float64, []byte, []byte) error) error {
		return nil
	}
	if _, err := r.b.TVPlay(context.Background(), jfEpisode, "clarke"); err != nil {
		t.Fatal(err)
	}
	defer r.b.TVStop()
	r.b.TVPosition(jfEpisode, 0)
	r.now = r.now.Add(520 * time.Second) // played on without a seek
	waitFor(t, "the first part summed up", func() bool {
		tl, _, _ := r.b.Timeline()
		_, ok := tl.Parts[0]
		return ok
	})
	if !strings.Contains(asked, "0:05 said: Who are you?") {
		t.Errorf("asked about %q", asked)
	}
	note := r.b.roomNote()
	if !strings.Contains(note, "0:00 to 4:00: A woman wakes in a white room") || !strings.Contains(note, "8:20 said: Lunch is at noon.") || strings.Contains(note, "0:05 said") {
		t.Errorf("note:\n%s", note)
	}
}

func TestWhatSheWatchedIsKept(t *testing.T) {
	r := newRig(t)
	f := newFakeJellyfin(t)
	r.connectJellyfin(t, f)
	r.b.WatchDir = t.TempDir()
	r.b.Eyes = &fakeEyes{}
	var lines []TVLine
	for i := 0; i < 20; i++ {
		lines = append(lines, TVLine{At: float64(i * 60), Kind: "said", Text: fmt.Sprintf("Line %d.", i)})
	}
	r.b.TVSubtitles = func(context.Context, string) ([]TVLine, error) { return lines, nil }
	r.b.TVFrames = func(ctx context.Context, _ string, _ float64, fn func(float64, []byte, []byte) error) error {
		return nil
	}
	var system string
	r.fake.Handlers["tv-part"] = func(llm.Request) (string, error) { return `{"summary":"Things happened."}`, nil }
	r.fake.Handlers["tv-think"] = func(req llm.Request) (string, error) {
		system = req.System
		return `{"summary":"Mark joins Lumon.","takeaways":["Mark works on the severed floor."],"thoughts":["I want to know who Helly was."],"share":"That ending got me!"}`, nil
	}
	if _, err := r.b.TVPlay(context.Background(), jfEpisode, "thomas"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "the words", func() bool { tl, _, _ := r.b.Timeline(); return tl.Heard != "" })

	// Stopped a minute in: not enough to keep.
	r.b.TVPosition(jfEpisode, 60)
	r.b.TVStop()
	time.Sleep(50 * time.Millisecond)
	if system != "" {
		t.Fatal("kept after a minute")
	}

	r.b.TVPlay(context.Background(), jfEpisode, "thomas")
	waitFor(t, "the words", func() bool { tl, _, _ := r.b.Timeline(); return tl != nil && tl.Heard != "" })
	// Played to the end, not skipped there.
	r.now = r.now.Add(1790 * time.Second)
	r.b.TVPosition(jfEpisode, 1790)
	r.b.TVEnded(jfEpisode)
	waitFor(t, "thinking it over", func() bool {
		mems := r.b.episodeMemories("Watched on TV: Severance S1E1: Pilot (2022)")
		return len(mems) == 2
	})
	if !strings.Contains(system, "Thomas put it on for you.") || !strings.Contains(system, "You watched it to the end.") {
		t.Errorf("system: %s", system)
	}
}

func TestTheFrameOnHerTVGoesWithTalkAboutIt(t *testing.T) {
	r := newRig(t)
	f := newFakeJellyfin(t)
	r.connectJellyfin(t, f)
	r.b.WatchDir = t.TempDir()
	r.b.Eyes = &fakeEyes{}
	r.b.TVSubtitles = func(context.Context, string) ([]TVLine, error) { return nil, nil }
	r.b.TVFrames = func(ctx context.Context, _ string, _ float64, fn func(float64, []byte, []byte) error) error {
		for i := 0; i < 5; i++ {
			if err := fn(float64(i*3), shade(t, uint8(i*50)), nil); err != nil {
				return err
			}
		}
		return nil
	}
	if _, err := r.b.TVPlay(context.Background(), jfEpisode, "thomas"); err != nil {
		t.Fatal(err)
	}
	defer r.b.TVStop()
	waitFor(t, "the frames", func() bool { r.b.watch.mu.Lock(); defer r.b.watch.mu.Unlock(); return len(r.b.watch.frames) == 5 })
	r.b.TVPosition(jfEpisode, 7)
	if pic := r.b.tvStill("did you see that?"); !strings.HasPrefix(pic, "data:image/jpeg;base64,") {
		t.Fatalf("no frame: %.40q", pic)
	}
	if pic := r.b.tvStill("remind me to buy milk tomorrow"); pic != "" {
		t.Error("a frame went with talk about something else")
	}
	r.b.TVPosition(jfEpisode, 900)
	if pic := r.b.tvStill("who's that"); pic != "" {
		t.Error("an old frame was shown as the one on now")
	}
}

type fakeTagger struct{ got []voice.Sound }

func (f fakeTagger) Sounds(context.Context, []byte) ([]voice.Sound, error) { return f.got, nil }
func (f fakeTagger) CanHearSounds() bool                                   { return true }

func TestOnlySoundsWorthNotingAreKept(t *testing.T) {
	r := newRig(t)
	r.b.Sounds = fakeTagger{[]voice.Sound{{Name: "Speech", Prob: 0.9}, {Name: "Laughter", Prob: 0.7}, {Name: "Door", Prob: 0.2}}}
	last := map[string]float64{}
	if got := r.b.soundsIn(context.Background(), []byte("wav"), 3, last); got != "laughter" {
		t.Errorf("at 3 s: %q", got)
	}
	if got := r.b.soundsIn(context.Background(), []byte("wav"), 6, last); got != "" {
		t.Errorf("the same laughter again: %q", got)
	}
	if got := r.b.soundsIn(context.Background(), nil, 30, last); got != "" {
		t.Errorf("no sound: %q", got)
	}
}

func TestTheFileIsReadThroughASeekableLocalAddress(t *testing.T) {
	r := newRig(t)
	f := newFakeJellyfin(t)
	r.connectJellyfin(t, f)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	addr, stop, err := r.b.tvMedia(ctx, jfEpisode)
	if err != nil {
		t.Fatal(err)
	}
	defer stop()
	if !strings.HasPrefix(addr, "http://127.0.0.1:") || strings.Contains(addr, "tok-123") {
		t.Fatalf("address %s", addr)
	}
	req, _ := http.NewRequest("GET", addr, nil)
	req.Header.Set("Range", "bytes=0-3")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != 206 || string(body) != "abcd" || res.Header.Get("Content-Range") == "" || f.lastRange != "bytes=0-3" || f.lastQuery != "static=true" {
		t.Errorf("status %d body %q range %q query %q", res.StatusCode, body, f.lastRange, f.lastQuery)
	}
	if !strings.Contains(f.lastAuth, `-senses"`) {
		t.Errorf("the player's device was used: %s", f.lastAuth)
	}
	// Anything but the secret path is not found.
	if res, err := http.Get(addr[:strings.LastIndex(addr, "/")] + "/nope"); err != nil || res.StatusCode != 404 {
		t.Errorf("a guessed address was served")
	}
}

func TestAnOldProblemIsNotCarriedIntoTheNextWatch(t *testing.T) {
	r := newRig(t)
	r.b.WatchDir = t.TempDir()
	r.b.addLines(&TVTimeline{ItemID: "item1"}, []TVLine{{At: 3, Kind: "seen", Text: "A ship."}}, func(tl *TVTimeline) { tl.Problem = "could not see it: partial file" })
	tl := r.b.loadTimeline("item1")
	if tl.Problem != "" || len(tl.Lines) != 1 {
		t.Errorf("problem %q, %d lines", tl.Problem, len(tl.Lines))
	}
}
