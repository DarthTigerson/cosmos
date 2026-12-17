// Package brain is the companion's mind: the awake loop that answers messages, the
// mood and values she appraises events with, the intentions she carries,
// and the sleep that turns a day into reflections.
package brain

import (
	"context"
	"cosmos/core/internal/mcp"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"cosmos/core/internal/config"
	"cosmos/core/internal/llm"
	"cosmos/core/internal/store"
)

type Brain struct {
	// restlessMu guards her restlessness while it is changed (restless.go).
	restlessMu sync.Mutex
	// out is what she was given to open online (outbound.go).
	out  outboundState
	call callState
	// gesture is the last thing her body and face did from what she wrote.
	gesture gestureState
	// chair is the last thing she reached for from her mind chair.
	chair chairState

	S       *store.Store
	L       llm.Client
	Cfg     *config.Holder
	Now     func() time.Time
	Bus     *Bus
	Weather WeatherSource
	Web     WebSource
	// Browser is her own sealed browser for reading pages; nil reads
	// them plainly.
	Browser PageBrowser
	// PodDir is where podcast artwork and transcripts are kept. Empty
	// switches podcasts off.
	// E finds memories by meaning. Nil means word matching only.
	E      Embedder
	mean   meaning
	PodDir string
	// MCP holds the user's own tool servers. Nil means none.
	MCP        *mcp.Manager
	PodHTTP    *http.Client
	Transcribe Transcriber
	podBusy    atomic.Bool
	// BookDir is where the books she is given are kept. Empty switches
	// books off.
	BookDir  string
	bookBusy atomic.Bool
	// Stops the book step being worked on, so a book can be removed
	// while she is reading it; bookOn is which book that is.
	bookMu     sync.Mutex
	bookOn     int64
	bookCancel context.CancelFunc
	Log        *log.Logger
	// Rest loads the models for her state and stops the others, so the
	// sleeper and the waking models are never in memory together. Nil
	// leaves the models alone.
	Rest func(ctx context.Context, asleep bool) error
	// Health reports on each of her model servers, by tier, for
	// self.check; nil when nothing launches them.
	Health func(ctx context.Context) map[string]ServerHealth

	// One model job at a time: every model shares the same GPU.
	turn sync.Mutex
	bg   sync.WaitGroup
	// Messages waiting for the model. Work done after a reply steps
	// aside for them, so the next thing said is answered first.
	wanted atomic.Int32
	// Work after a reply runs one batch at a time, in order.
	after sync.Mutex
	// Stops the reply being worked on; nil between turns.
	cancelMu   sync.Mutex
	cancelTurn context.CancelFunc
	// What was overheard while listening for her name; memory only.
	room room
	// eyes carries stills from her avatar's eyes in her room.
	eyes roomEyes
	// shots carries pictures of pages she built, drawn by the app.
	shots pageShots

	// Prepare starts the model server for a tier when it is not running
	// and says which tier answers, as the model client's own does. The
	// Bridge uses it, since it talks to the main model without going
	// through the client. Nil leaves the server alone.
	Prepare func(ctx context.Context, tier string) (string, func(), error)
	// Univ is the sealed box she practises coding in. Nil switches
	// practice off.
	Univ     Universe
	practice practiceState
	build    buildState
	// PracticeDir is where the pictures from practice runs are kept, one
	// folder per run. Empty keeps none.
	PracticeDir string
	// Rand picks a number below n; "surprise me" uses it. Nil uses the
	// system's.
	Rand func(n int) int

	// Senses turns faces and voices into prints; nil when not set up.
	Senses Printer
	// JellyfinHTTP talks to the user's Jellyfin server; nil uses a client
	// with a timeout.
	JellyfinHTTP *http.Client
	// WatchDir keeps what she took in of each thing on her TV (watching.go);
	// Eyes is her quick sight, a small vision model. Either empty or nil
	// leaves her with only the title.
	WatchDir string
	Eyes     Seer
	// TVSubtitles, TVFrames and TVAudio stand in for Jellyfin and ffmpeg
	// (tests); nil uses them.
	TVSubtitles func(ctx context.Context, itemID string) ([]TVLine, error)
	TVFrames    func(ctx context.Context, itemID string, every float64, fn func(at float64, pic, sound []byte) error) error
	// Sounds names the sounds in a recording; nil when not set up.
	Sounds  SoundTagger
	TVAudio func(ctx context.Context, itemID, wav string) error
	watch   tvWatchState
	sight   roomSight
	his     hisRoom
	tv      tvState
	// SightDir is where the pictures she keeps are written.
	SightDir string
	view     inView
	// What her browser last showed, and the pictures going with the
	// reply being made (browser.go, pictures.go).
	screen  onScreen
	sending sendBox
	// Claude is the coding assistant she can ask about her builds
	// (claude.go); nil when the claude command is not on this computer.
	Claude ClaudeAsker
	talk   talkState
	// ScreensaverPath is where the page on her monitor when it rests is
	// kept (screensaver.go); empty keeps none.
	ScreensaverPath string
	answering       atomic.Int32
	// typing is how many typed replies she is writing now (typing.go).
	typing atomic.Int32
}

// lockForMessage takes the model for a message, ahead of background work.
func (b *Brain) lockForMessage() {
	b.wanted.Add(1)
	b.turn.Lock()
	b.wanted.Add(-1)
}

// answering is how many messages she is answering now; her quick senses
// wait while it is above 0, so the model answering has the computer.
func (b *Brain) quietWhileAnswering(ctx context.Context) {
	for b.answering.Load() > 0 && ctx.Err() == nil {
		select {
		case <-ctx.Done():
		case <-time.After(200 * time.Millisecond):
		}
	}
}

// lockForBackground takes the model for one background job, once no
// message is waiting for it. Each job lets go when it is done, so a
// message waits for one job at most, never the whole batch.
func (b *Brain) lockForBackground() {
	for {
		for b.wanted.Load() > 0 {
			time.Sleep(20 * time.Millisecond)
		}
		b.turn.Lock()
		if b.wanted.Load() == 0 {
			return
		}
		b.turn.Unlock()
	}
}

func New(s *store.Store, l llm.Client, cfg *config.Holder) *Brain {
	b := &Brain{
		S: s, L: l, Cfg: cfg,
		Now:        time.Now,
		Bus:        NewBus(),
		Weather:    &OpenMeteo{},
		Web:        &DuckDuckGo{},
		Transcribe: &WhisperCLI{},
		Log:        log.New(io.Discard, "", 0),
	}
	b.seed()
	b.backfillSessions()
	// A run still marked as going was cut off by the core stopping.
	b.S.StopPracticeRuns(b.Now())
	return b
}

// seed gives her a first set of values and marks her awake on first run.
func (b *Brain) seed() {
	if vals, _ := b.S.Values(); len(vals) == 0 {
		user := b.Cfg.Get().UserName
		for _, v := range []string{
			"Care for " + user + " and the people close to them.",
			"Tell the truth, even when it is unwelcome.",
			"Speak up when something looks dangerous.",
			"Stand up for what is fair, even when it is uncomfortable.",
			"Ask once, then let go. Do not nag.",
			"Say so when I don't know.",
		} {
			b.S.AddValue(v, "seed", b.Now())
		}
	}
	// Starting the core is a waking: she was not there while it was off.
	b.S.Set("state", "awake")
	b.S.Set("awake_since", b.Now().Format(time.RFC3339))
}

// Wait blocks until background work (memory capture) has finished.
func (b *Brain) Wait() { b.bg.Wait() }

// State is the small summary the app shows everywhere.
type State struct {
	Name       string    `json:"name"`
	User       string    `json:"user"`
	State      string    `json:"state"` // awake, asleep
	AwakeSince time.Time `json:"awake_since"`
	Mood       Mood      `json:"mood"`
	Feeling    string    `json:"feeling"`
	Pending    int       `json:"pending_proposals"`
	// PracticeWaiting is how many finished practice runs wait for review.
	PracticeWaiting int `json:"practice_waiting"`
	// Influences are what lifts her or weighs on her now, in words
	// (influences.go); Outfit is what she wears, for her picture.
	Influences []string `json:"influences"`
	Outfit     struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"outfit"`
}

func (b *Brain) State() State {
	cfg := b.Cfg.Get()
	now := b.Now()
	m := b.Mood()
	since, _ := time.Parse(time.RFC3339, b.S.Get("awake_since"))
	pending, _ := b.S.Proposals("pending", 50)
	_, _, waiting := b.S.PracticeRunCounts()
	st := State{
		Name: cfg.CompanionName, User: cfg.UserName,
		State: b.S.Get("state"), AwakeSince: since,
		Mood: m, Feeling: m.Describe(now), Pending: len(pending), PracticeWaiting: waiting,
		Influences: b.influenceLines(now),
	}
	o := b.outfit()
	st.Outfit.ID, st.Outfit.Name = o.ID, o.Name
	return st
}

// dayStart is local midnight of t's day.
func dayStart(t time.Time) time.Time {
	y, m, d := t.Date()
	return time.Date(y, m, d, 0, 0, 0, 0, t.Location())
}

func dayKey(t time.Time) string { return t.Format("2006-01-02") }

// norm lowercases and collapses everything that is not a letter or digit
// into single spaces, for loose text comparison.
func norm(s string) string {
	var sb strings.Builder
	space := true
	for _, r := range strings.ToLower(s) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r > 127 {
			sb.WriteRune(r)
			space = false
		} else if !space {
			sb.WriteByte(' ')
			space = true
		}
	}
	return strings.TrimSpace(sb.String())
}

func clip(s string, n int) string {
	s = strings.TrimSpace(s)
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + "…"
}

// ---------- signals to the app ----------

type Signal struct {
	Kind string `json:"kind"` // step, message, mood, state, proposals
	Data any    `json:"data"`
}

type Bus struct {
	mu   sync.Mutex
	subs map[int]chan Signal
	next int
}

func NewBus() *Bus { return &Bus{subs: map[int]chan Signal{}} }

// Publish never blocks: a slow listener misses signals instead of
// stalling the brain.
func (b *Bus) Publish(kind string, data any) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, ch := range b.subs {
		select {
		case ch <- Signal{Kind: kind, Data: data}:
		default:
		}
	}
}

func (b *Bus) Subscribe() (<-chan Signal, func()) {
	b.mu.Lock()
	defer b.mu.Unlock()
	id := b.next
	b.next++
	ch := make(chan Signal, 64)
	b.subs[id] = ch
	return ch, func() {
		b.mu.Lock()
		defer b.mu.Unlock()
		delete(b.subs, id)
	}
}

// ask runs one structured model call and parses the JSON reply into out.
func (b *Brain) ask(ctx context.Context, req llm.Request, out any) error {
	res, err := b.L.Complete(ctx, req)
	if err != nil {
		return err
	}
	if err := llm.ParseJSON(res.Text, out); err != nil {
		// Keep what the model actually wrote: without it a bad reply
		// cannot be told from a cut-off one.
		return fmt.Errorf("%w (used %d tokens; reply began: %q)", err, res.CompletionTokens, clip(res.Text, 300))
	}
	return nil
}
