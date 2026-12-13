package brain

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"cosmos/core/internal/llm"
	"cosmos/core/internal/store"
	"cosmos/core/internal/voice"
)

// She watches what plays on her TV, the way she listens to a podcast:
// what is said comes from the episode's subtitles, or else Whisper writes
// it out from its sound; what is seen comes from a frame every few
// seconds, which a small vision model on this computer puts into a line
// of words (voice.Eyes). Both go into one timeline of the item, kept in
// WatchDir so watching it again costs nothing. Her room note carries the
// timeline only up to where the video is now (the app reports it), so she
// never knows what comes next, and a part skipped over is a part she
// missed. Nothing of it leaves this computer.

const (
	// A frame every so many seconds, of which only the changed ones are
	// looked at properly.
	watchEvery = 3.0
	// How different a frame must be from the last one looked at.
	watchChange = 0.06
	// The eyes stay at most this far ahead of the video.
	watchAhead = 240.0
	// A jump forward of more than this is a part she missed.
	watchSkip = 20.0
	// Her note carries the last so many seconds line by line, and what
	// came before as a few sentences for each part of this length.
	watchRecent = 150.0
	watchPart   = 240.0
	watchLines  = 40
)

// TVLine is one thing seen or heard at a moment of what plays.
type TVLine struct {
	At   float64 `json:"at"`   // seconds in
	Kind string  `json:"kind"` // "said" or "seen"
	Text string  `json:"text"`
}

// TVTimeline is everything she took in of one item.
type TVTimeline struct {
	ItemID string   `json:"item_id"`
	Name   string   `json:"name"`
	Lines  []TVLine `json:"lines"`
	// Heard is how the words were had: "subtitles", "whisper" or "".
	Heard string `json:"heard,omitempty"`
	// Seen is how far in the frames have been looked at; SeenAll when all.
	Seen    float64 `json:"seen"`
	SeenAll bool    `json:"seen_all,omitempty"`
	Problem string  `json:"problem,omitempty"`
	// Parts are what she made of each part once it was behind her, by
	// part number (watchPart seconds each).
	Parts map[int]string `json:"parts,omitempty"`
}

// SoundTagger names the sounds in a recording (voice.Senses).
type SoundTagger interface {
	Sounds(ctx context.Context, wav []byte) ([]voice.Sound, error)
	CanHearSounds() bool
}

// Seer turns a picture into a line of words (voice.Eyes).
type Seer interface {
	Describe(ctx context.Context, picture []byte, ask string) (string, error)
}

// TimedTranscriber writes out the words of a recording with their times,
// as SRT.
type TimedTranscriber interface {
	TranscribeTimed(ctx context.Context, audio, outBase string) (string, error)
}

type tvWatchState struct {
	mu     sync.Mutex
	cancel context.CancelFunc
	tl     *TVTimeline
	// Where the video is: at seconds in, as of when.
	pos   float64
	posAt time.Time
	// Parts skipped over, as [from, to] seconds.
	missed [][2]float64
	// The latest frames, so a moment that matters can be shown to her
	// main model as it is.
	frames []tvFrame
}

type tvFrame struct {
	at  float64
	pic []byte
}

// watchFrames is how many recent frames are kept (watchEvery apart).
const watchFrames = 120

// ---- starting and stopping ----

// startWatching begins taking in what was just put on her TV.
func (b *Brain) startWatching(n TVNow) {
	b.stopWatching()
	if b.WatchDir == "" {
		return
	}
	tl := b.loadTimeline(n.ItemID)
	tl.Name = tvName(&n)
	ctx, cancel := context.WithCancel(context.Background())
	b.watch.mu.Lock()
	b.watch.cancel, b.watch.tl = cancel, tl
	b.watch.pos, b.watch.posAt, b.watch.missed = 0, b.Now(), nil
	b.watch.mu.Unlock()
	go func() {
		// The player gets the server to itself while it starts.
		select {
		case <-ctx.Done():
			return
		case <-time.After(watchSettle):
		}
		go b.hearTV(ctx, n, tl)
		go b.seeTV(ctx, n, tl)
		go b.sumTV(ctx, tl)
	}()
}

// How long after something is put on her senses start reading it (a
// variable for tests).
var watchSettle = 20 * time.Second

func (b *Brain) stopWatching() {
	b.stopWatchingFor(nil)
}

// stopWatchingFor stops taking it in, and when tv is what played and she
// took in enough of it, thinks it over and keeps it.
func (b *Brain) stopWatchingFor(tv *TVNow) {
	if tv != nil {
		if tl, now, _ := b.Timeline(); tl != nil && tl.ItemID == tv.ItemID && watchedEnough(tl, now, tv.DurationSec) {
			go b.keepWatched(context.Background(), *tv, tl, now)
		}
	}
	b.watch.mu.Lock()
	cancel := b.watch.cancel
	b.watch.cancel, b.watch.tl, b.watch.frames = nil, nil, nil
	b.watch.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

// TVPosition is the app saying where the video is.
func (b *Brain) TVPosition(itemID string, at float64) {
	b.watch.mu.Lock()
	defer b.watch.mu.Unlock()
	if b.watch.tl == nil || b.watch.tl.ItemID != itemID || at < 0 {
		return
	}
	expected := b.watch.pos + b.Now().Sub(b.watch.posAt).Seconds()
	if at > expected+watchSkip {
		b.watch.missed = append(b.watch.missed, [2]float64{expected, at})
	}
	b.watch.pos, b.watch.posAt = at, b.Now()
}

// playhead is where the video is now, as best known.
func (b *Brain) playhead() float64 {
	b.watch.mu.Lock()
	defer b.watch.mu.Unlock()
	return b.watch.pos + b.Now().Sub(b.watch.posAt).Seconds()
}

// ---- keeping the timeline ----

func (b *Brain) timelinePath(itemID string) string {
	return filepath.Join(b.WatchDir, itemID+".json")
}

func (b *Brain) loadTimeline(itemID string) *TVTimeline {
	tl := &TVTimeline{ItemID: itemID}
	if raw, err := os.ReadFile(b.timelinePath(itemID)); err == nil {
		json.Unmarshal(raw, tl)
	}
	tl.ItemID = itemID
	// A problem belongs to the last try; this one starts clean.
	tl.Problem = ""
	return tl
}

func (b *Brain) addLines(tl *TVTimeline, lines []TVLine, change func(*TVTimeline)) {
	b.watch.mu.Lock()
	tl.Lines = append(tl.Lines, lines...)
	sort.SliceStable(tl.Lines, func(i, j int) bool { return tl.Lines[i].At < tl.Lines[j].At })
	if change != nil {
		change(tl)
	}
	raw, _ := json.Marshal(tl)
	b.watch.mu.Unlock()
	os.MkdirAll(b.WatchDir, 0o700)
	os.WriteFile(b.timelinePath(tl.ItemID), raw, 0o600)
}

// Timeline is what she has taken in of what plays now, up to where the
// video is; nil when nothing plays or nothing has been taken in.
func (b *Brain) Timeline() (*TVTimeline, float64, [][2]float64) {
	b.watch.mu.Lock()
	defer b.watch.mu.Unlock()
	tl := b.watch.tl
	if tl == nil {
		return nil, 0, nil
	}
	now := b.watch.pos + b.Now().Sub(b.watch.posAt).Seconds()
	c := *tl
	c.Lines = nil
	c.Parts = map[int]string{}
	for k, v := range tl.Parts {
		c.Parts[k] = v
	}
	for _, l := range tl.Lines {
		if l.At <= now && !inSpans(l.At, b.watch.missed) {
			c.Lines = append(c.Lines, l)
		}
	}
	return &c, now, append([][2]float64(nil), b.watch.missed...)
}

func inSpans(at float64, spans [][2]float64) bool {
	for _, s := range spans {
		if at > s[0] && at < s[1] {
			return true
		}
	}
	return false
}

// ---- ears ----

func (b *Brain) hearTV(ctx context.Context, n TVNow, tl *TVTimeline) {
	if tl.Heard != "" {
		return
	}
	lines, err := b.tvSubtitles(ctx, n.ItemID)
	how := "subtitles"
	if err != nil || len(lines) == 0 {
		how = "whisper"
		lines, err = b.tvWhisper(ctx, n.ItemID)
	}
	if ctx.Err() != nil {
		return
	}
	if err != nil {
		b.Log.Printf("watching: no words for %q: %v", n.Title, err)
		b.addLines(tl, nil, func(t *TVTimeline) { t.Problem = "could not hear it: " + err.Error() })
		return
	}
	b.Log.Printf("watching: %d lines of %q from %s", len(lines), n.Title, how)
	b.addLines(tl, lines, func(t *TVTimeline) {
		t.Heard = how
		if strings.HasPrefix(t.Problem, "could not hear") {
			t.Problem = ""
		}
	})
}

// tvSubtitles reads a text subtitle track of the item from Jellyfin,
// English first.
func (b *Brain) tvSubtitles(ctx context.Context, itemID string) ([]TVLine, error) {
	if b.TVSubtitles != nil {
		return b.TVSubtitles(ctx, itemID)
	}
	it, err := b.jfItem(ctx, itemID)
	if err != nil {
		return nil, err
	}
	if len(it.MediaSources) == 0 {
		return nil, errors.New("the item has no media")
	}
	src := it.MediaSources[0]
	best, bestScore := -1, -1
	for _, s := range src.MediaStreams {
		if s.Type != "Subtitle" || !s.IsTextSubtitleStream {
			continue
		}
		score := 1
		if s.Language == "eng" || s.Language == "en" {
			score = 3
		}
		if strings.Contains(strings.ToLower(s.DisplayTitle), "sign") {
			score-- // signs and songs only
		}
		if score > bestScore {
			best, bestScore = s.Index, score
		}
	}
	if best < 0 {
		return nil, errors.New("no text subtitles")
	}
	msID := src.ID
	if msID == "" {
		msID = itemID
	}
	res, err := b.jfOpen(ctx, &http.Client{Timeout: 3 * time.Minute}, fmt.Sprintf("/Videos/%s/%s/Subtitles/%d/0/Stream.srt", itemID, msID, best), nil, http.Header{jfDeviceHeader: {"senses"}})
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("Jellyfin answered %d for the subtitles", res.StatusCode)
	}
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	return parseSRT(string(raw)), nil
}

func (b *Brain) tvWhisper(ctx context.Context, itemID string) ([]TVLine, error) {
	tt, ok := b.Transcribe.(TimedTranscriber)
	if !ok || b.Transcribe.Ready() != "" {
		return nil, errors.New("Whisper is not set up")
	}
	dir, err := os.MkdirTemp("", "cosmos-tv-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	wav := filepath.Join(dir, "sound.wav")
	if err := b.tvAudio(ctx, itemID, wav); err != nil {
		return nil, err
	}
	srt, err := tt.TranscribeTimed(ctx, wav, filepath.Join(dir, "words"))
	if err != nil {
		return nil, err
	}
	raw, err := os.ReadFile(srt)
	if err != nil {
		return nil, err
	}
	return parseSRT(string(raw)), nil
}

var (
	srtTime = regexp.MustCompile(`(\d+):(\d+):(\d+)[,.](\d+)\s*-->`)
	srtTags = regexp.MustCompile(`\{[^}]*\}|<[^>]*>`)
)

// parseSRT reads subtitles: each cue's start and its words on one line.
// Styling is dropped, and a cue that repeats the one before is left out.
func parseSRT(s string) []TVLine {
	var out []TVLine
	for _, block := range regexp.MustCompile(`\r?\n\s*\r?\n`).Split(s, -1) {
		m := srtTime.FindStringSubmatchIndex(block)
		if m == nil {
			continue
		}
		num := func(i int) float64 { v, _ := strconv.Atoi(block[m[2*i]:m[2*i+1]]); return float64(v) }
		at := num(1)*3600 + num(2)*60 + num(3) + num(4)/1000
		rest := block[m[1]:]
		if i := strings.IndexByte(rest, '\n'); i >= 0 {
			rest = rest[i+1:]
		} else {
			rest = ""
		}
		text := strings.Join(strings.Fields(srtTags.ReplaceAllString(strings.ReplaceAll(rest, `\N`, " "), "")), " ")
		if text == "" || voice.Cleaned(text) == "" || len(out) > 0 && out[len(out)-1].Text == text {
			continue
		}
		out = append(out, TVLine{At: at, Kind: "said", Text: text})
	}
	return out
}

// TranscribeTimed writes out a recording as SRT, with the times of what
// is said.
func (w *WhisperCLI) TranscribeTimed(ctx context.Context, audio, outBase string) (string, error) {
	if missing := w.Ready(); missing != "" {
		return "", errors.New(missing)
	}
	cmd := exec.CommandContext(ctx, w.binary(), "-m", w.model(), "-f", audio, "-osrt", "-of", outBase, "-np", "-l", "auto", "-t", "8", "-bs", "1", "-bo", "1")
	var problems bytes.Buffer
	cmd.Stderr = &problems
	if err := cmd.Run(); err != nil {
		return "", fmt.Errorf("whisper failed: %w (%s)", err, clip(strings.TrimSpace(problems.String()), 200))
	}
	return outBase + ".srt", nil
}

// ---- eyes ----

func (b *Brain) seeTV(ctx context.Context, n TVNow, tl *TVTimeline) {
	if b.Eyes == nil || tl.SeenAll {
		return
	}
	from := tl.Seen
	var last voice.Glance
	have := false
	// No title: told it, the model names characters it cannot know. The
	// names come from what is said.
	ask := "This is a frame from a TV show. In one short sentence of at most 20 words, say who is there and what they are doing. Describe people by how they look; never guess names. Only what you can see."
	lastSound := map[string]float64{}
	err := b.tvFrames(ctx, n.ItemID, func(at float64, pic, sound []byte) error {
		if at < from {
			return nil
		}
		// Never far ahead of the video.
		for at > b.playhead()+watchAhead {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(2 * time.Second):
			}
		}
		b.watch.mu.Lock()
		b.watch.frames = append(b.watch.frames, tvFrame{at, pic})
		if len(b.watch.frames) > watchFrames {
			b.watch.frames = b.watch.frames[len(b.watch.frames)-watchFrames:]
		}
		b.watch.mu.Unlock()
		b.quietWhileAnswering(ctx)
		var add []TVLine
		if heard := b.soundsIn(ctx, sound, at, lastSound); heard != "" {
			add = append(add, TVLine{At: math.Max(0, at-watchEvery/2), Kind: "heard", Text: heard})
		}
		g, ok := voice.GlanceAt(pic)
		if !ok || have && g.Differs(last) < watchChange {
			b.addLines(tl, add, func(t *TVTimeline) { t.Seen = at })
			return nil
		}
		last, have = g, true
		line, err := b.Eyes.Describe(ctx, pic, ask)
		if err != nil {
			return err
		}
		if line != "" {
			add = append(add, TVLine{At: at, Kind: "seen", Text: line})
		}
		b.addLines(tl, add, func(t *TVTimeline) {
			t.Seen = at
			// Seeing again: an old failure to see no longer holds.
			if strings.HasPrefix(t.Problem, "could not see") {
				t.Problem = ""
			}
		})
		return nil
	})
	if ctx.Err() != nil {
		return
	}
	if err != nil {
		b.Log.Printf("watching: could not see %q: %v", n.Title, err)
		b.addLines(tl, nil, func(t *TVTimeline) { t.Problem = "could not see it: " + err.Error() })
		return
	}
	b.addLines(tl, nil, func(t *TVTimeline) { t.SeenAll = true })
}

// Sounds that say nothing about the moment: talk is in the dialogue, and
// a show is full of music.
var plainSounds = map[string]bool{
	"Speech": true, "Music": true, "Silence": true, "Narration, monologue": true, "Conversation": true,
	"Male speech, man speaking": true, "Female speech, woman speaking": true, "Child speech, kid speaking": true,
	"Speech synthesizer": true, "Inside, small room": true, "Inside, large room or hall": true, "Animal": true,
	"Background music": true, "Soundtrack music": true, "Theme music": true, "Video game music": true, "Television": true,
}

// soundsIn names the sounds worth noting in the few seconds of a WAV,
// leaving out what was noted in the last ten seconds; "" when none.
func (b *Brain) soundsIn(ctx context.Context, wav []byte, at float64, last map[string]float64) string {
	if b.Sounds == nil || len(wav) == 0 || !b.Sounds.CanHearSounds() {
		return ""
	}
	got, err := b.Sounds.Sounds(ctx, wav)
	if err != nil {
		return ""
	}
	var names []string
	for _, s := range got {
		if s.Prob < 0.4 || plainSounds[s.Name] || strings.Contains(strings.ToLower(s.Name), "music") {
			continue
		}
		if t, ok := last[s.Name]; ok && at-t < 10 {
			last[s.Name] = at
			continue
		}
		last[s.Name] = at
		names = append(names, strings.ToLower(s.Name))
	}
	return strings.Join(names, ", ")
}

// ---- the media, through ffmpeg ----

// tvFrames gives a frame every watchEvery seconds, with the sound of the
// seconds before it as a WAV (nil when there is no sound).
func (b *Brain) tvFrames(ctx context.Context, itemID string, fn func(at float64, pic, sound []byte) error) error {
	if b.TVFrames != nil {
		return b.TVFrames(ctx, itemID, watchEvery, fn)
	}
	src, stop, err := b.tvMedia(ctx, itemID)
	if err != nil {
		return err
	}
	defer stop()
	// The sound comes out beside the pictures, as raw 16 kHz mono samples
	// on a third pipe, read as it comes so neither holds the other up.
	pr, pw, err := os.Pipe()
	if err != nil {
		return err
	}
	defer pr.Close()
	cmd := exec.CommandContext(ctx, "ffmpeg", "-hide_banner", "-loglevel", "error", "-i", src,
		"-map", "0:v:0", "-vf", fmt.Sprintf("fps=1/%g,scale=448:-2", watchEvery), "-q:v", "5", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1",
		"-map", "0:a:0?", "-ac", "1", "-ar", "16000", "-f", "s16le", "pipe:3")
	cmd.ExtraFiles = []*os.File{pw}
	out, err := cmd.StdoutPipe()
	if err != nil {
		pw.Close()
		return err
	}
	pcm := &soundTrack{}
	go pcm.read(pr)
	var problems bytes.Buffer
	cmd.Stderr = &problems
	if err := cmd.Start(); err != nil {
		pw.Close()
		return fmt.Errorf("ffmpeg would not start: %w", err)
	}
	pw.Close() // ffmpeg has its own copy
	r := bufio.NewReaderSize(out, 1<<20)
	i := 0
	var ferr error
	for {
		pic, err := nextJPEG(r)
		if err != nil {
			break
		}
		at := float64(i) * watchEvery
		if ferr = fn(at, pic, pcm.wav(at-watchEvery, at)); ferr != nil {
			break
		}
		i++
	}
	cmd.Process.Kill()
	cmd.Wait()
	if ferr != nil {
		return ferr
	}
	if i == 0 {
		return fmt.Errorf("no frames came out (%s)", clip(strings.TrimSpace(problems.String()), 200))
	}
	return nil
}

// soundTrack is the sound of what plays as it comes out of ffmpeg: the
// last few minutes of 16 kHz mono samples.
type soundTrack struct {
	mu    sync.Mutex
	buf   []byte  // s16le
	start float64 // seconds in at buf[0]
}

const soundKeep = 300 * 16000 * 2

func (s *soundTrack) read(r io.Reader) {
	chunk := make([]byte, 64<<10)
	for {
		n, err := r.Read(chunk)
		if n > 0 {
			s.mu.Lock()
			s.buf = append(s.buf, chunk[:n]...)
			if over := len(s.buf) - soundKeep; over > 0 {
				over -= over % 2
				s.buf = s.buf[over:]
				s.start += float64(over) / 32000
			}
			s.mu.Unlock()
		}
		if err != nil {
			return
		}
	}
}

// wav is the sound from one time to another, as a WAV; nil when that part
// has not come out (or is long gone).
func (s *soundTrack) wav(from, to float64) []byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	a, z := int((from-s.start)*16000)*2, int((to-s.start)*16000)*2
	if a < 0 || z > len(s.buf) || z-a < 16000 {
		return nil
	}
	return wavOf(s.buf[a:z], 16000)
}

func wavOf(pcm []byte, rate int) []byte {
	var h bytes.Buffer
	w32 := func(v int) { h.Write([]byte{byte(v), byte(v >> 8), byte(v >> 16), byte(v >> 24)}) }
	w16 := func(v int) { h.Write([]byte{byte(v), byte(v >> 8)}) }
	h.WriteString("RIFF")
	w32(36 + len(pcm))
	h.WriteString("WAVEfmt ")
	w32(16)
	w16(1)
	w16(1)
	w32(rate)
	w32(rate * 2)
	w16(2)
	w16(16)
	h.WriteString("data")
	w32(len(pcm))
	h.Write(pcm)
	return h.Bytes()
}

// nextJPEG reads one picture from a stream of JPEGs, from its start mark
// to its end mark.
func nextJPEG(r *bufio.Reader) ([]byte, error) {
	var pic []byte
	var prev byte
	started := false
	for {
		c, err := r.ReadByte()
		if err != nil {
			return nil, err
		}
		if !started {
			if prev == 0xFF && c == 0xD8 {
				started = true
				pic = append(pic, 0xFF, 0xD8)
			}
			prev = c
			continue
		}
		pic = append(pic, c)
		if prev == 0xFF && c == 0xD9 {
			return pic, nil
		}
		prev = c
	}
}

func (b *Brain) tvAudio(ctx context.Context, itemID, wav string) error {
	if b.TVAudio != nil {
		return b.TVAudio(ctx, itemID, wav)
	}
	src, stop, err := b.tvMedia(ctx, itemID)
	if err != nil {
		return err
	}
	defer stop()
	cmd := exec.CommandContext(ctx, "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", src, "-vn", "-ac", "1", "-ar", "16000", wav)
	var problems bytes.Buffer
	cmd.Stderr = &problems
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("ffmpeg could not take the sound: %w (%s)", err, clip(strings.TrimSpace(problems.String()), 200))
	}
	return nil
}

// tvMedia makes the item's file, as it is on the server, readable by
// ffmpeg at a local address that only lives until stop is called. ffmpeg
// can seek in it there (an mp4 often keeps its index at the end), and the
// Jellyfin login never shows in ffmpeg's arguments. The file is read as a
// device of its own, so the player's stream is left alone.
func (b *Brain) tvMedia(ctx context.Context, itemID string) (addr string, stop func(), err error) {
	if !jfID.MatchString(itemID) {
		return "", nil, errors.New("that is not a Jellyfin item")
	}
	secret := make([]byte, 16)
	rand.Read(secret)
	path := "/" + hex.EncodeToString(secret)
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return "", nil, err
	}
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != path {
			http.NotFound(w, r)
			return
		}
		h := http.Header{jfDeviceHeader: {"senses"}}
		if rg := r.Header.Get("Range"); rg != "" {
			h.Set("Range", rg)
		}
		res, err := b.jfOpen(r.Context(), &http.Client{}, "/Videos/"+itemID+"/stream", url.Values{"static": {"true"}}, h)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		defer res.Body.Close()
		for _, k := range []string{"Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"} {
			if v := res.Header.Get(k); v != "" {
				w.Header().Set(k, v)
			}
		}
		w.WriteHeader(res.StatusCode)
		io.Copy(w, res.Body)
	})}
	go srv.Serve(l)
	stop = func() { srv.Close() }
	go func() {
		<-ctx.Done()
		stop()
	}()
	return "http://" + l.Addr().String() + path, stop, nil
}

// ---- what she makes of it ----

// How often she looks back over what is behind her (a variable for tests).
var watchSumEvery = 15 * time.Second

// sumTV sums up each part of what plays once it is behind her, so her note
// stays short: the last minutes line by line, before them a few sentences
// a part. It waits for the talk: a reply always comes first.
func (b *Brain) sumTV(ctx context.Context, tl *TVTimeline) {
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(watchSumEvery):
		}
		snap, now, _ := b.Timeline()
		if snap == nil {
			return
		}
		for k := 0; float64(k+1)*watchPart <= now-watchRecent; k++ {
			if _, done := snap.Parts[k]; done {
				continue
			}
			var text strings.Builder
			for _, l := range snap.Lines {
				if l.At >= float64(k)*watchPart && l.At < float64(k+1)*watchPart {
					fmt.Fprintf(&text, "%s %s: %s\n", clock(l.At), l.Kind, l.Text)
				}
			}
			sum := ""
			if text.Len() > 0 {
				var err error
				if sum, err = b.sumPart(ctx, snap.Name, text.String()); err != nil {
					if ctx.Err() == nil {
						b.Log.Printf("watching: part %d of %q: %v", k+1, snap.Name, err)
					}
					break
				}
			}
			b.addLines(tl, nil, func(t *TVTimeline) {
				if t.Parts == nil {
					t.Parts = map[int]string{}
				}
				t.Parts[k] = sum
			})
		}
	}
}

func (b *Brain) sumPart(ctx context.Context, name, lines string) (string, error) {
	b.lockForBackground()
	defer b.turn.Unlock()
	var out struct {
		Summary string `json:"summary"`
	}
	err := b.ask(ctx, llm.Request{
		Tier: "worker", Role: "tv-part",
		System: strings.Join([]string{
			"You keep notes on a show for someone who is watching it: " + name + ".",
			"Below is a few minutes of it, by time. \"seen\" lines are what a small vision model made of a frame every few seconds, and it is sometimes wrong; \"said\" lines are the dialogue; \"heard\" lines name other sounds.",
			"In two to four plain sentences, say what happened in these minutes: who was there, what they did and said, and how it felt. Use the names the dialogue gives; describe the others by how they look.",
			"Only what the lines say. Do not add what you know of the show from elsewhere.",
		}, "\n"),
		Messages: []llm.Message{{Role: "user", Content: lines}},
		Schema:   tvPartSchema, MaxTokens: 300,
	}, &out)
	return strings.TrimSpace(out.Summary), err
}

// clock is seconds in as m:ss, or h:mm:ss.
func clock(sec float64) string {
	t := int(sec)
	if t >= 3600 {
		return fmt.Sprintf("%d:%02d:%02d", t/3600, t/60%60, t%60)
	}
	return fmt.Sprintf("%d:%02d", t/60, t%60)
}

// watchNote is what her room note says of what she has taken in of what
// plays on her TV; "" when she has no way to take anything in.
func (b *Brain) watchNote(tv *TVNow) string {
	tl, now, missed := b.Timeline()
	if tl == nil || tl.ItemID != tv.ItemID || b.Eyes == nil && tl.Heard == "" {
		return ""
	}
	var sb strings.Builder
	fmt.Fprintf(&sb, " You are taking it in as it plays: you are %s in", clock(now))
	if tv.DurationSec > 0 {
		fmt.Fprintf(&sb, " of %s", clock(float64(tv.DurationSec)))
	}
	sb.WriteString(", and you know nothing of what comes after that.")
	how := "the picture, as your eyes make it out every few seconds (they are quick and sometimes wrong)"
	switch tl.Heard {
	case "subtitles":
		how += ", and the dialogue from its subtitles"
	case "whisper":
		how += ", and the dialogue as written out from its sound by machine (some words misheard)"
	default:
		how += "; you have not heard its dialogue yet"
	}
	if b.Sounds != nil && b.Sounds.CanHearSounds() {
		how += "; \"heard\" lines name other sounds, like a door or laughter"
	}
	if b.Eyes == nil {
		how = "only the dialogue, not the picture"
	}
	sb.WriteString(" What you have is " + how + ".")
	if tl.Problem != "" {
		sb.WriteString(" Something went wrong with your senses (you " + clip(tl.Problem, 60) + "); say so plainly if it comes up.")
	}
	for _, m := range missed {
		fmt.Fprintf(&sb, " The video was skipped ahead from %s to %s, so you missed that part.", clock(m[0]), clock(m[1]))
	}
	recentFrom := now - watchRecent
	// Earlier parts, as she summed them up, or as lines while she has not.
	var earlier []string
	var raw []TVLine
	for k := 0; float64(k)*watchPart < recentFrom; k++ {
		from, to := float64(k)*watchPart, math.Min(float64(k+1)*watchPart, recentFrom)
		if sum, ok := tl.Parts[k]; ok {
			if sum != "" {
				earlier = append(earlier, clock(from)+" to "+clock(float64(k+1)*watchPart)+": "+sum)
			}
			continue
		}
		for _, l := range tl.Lines {
			if l.At >= from && l.At < to {
				raw = append(raw, l)
			}
		}
	}
	if len(earlier) > 0 {
		sb.WriteString("\nEarlier, in short:\n" + strings.Join(earlier, "\n"))
	}
	var recent []TVLine
	for _, l := range tl.Lines {
		if l.At >= recentFrom {
			recent = append(recent, l)
		}
	}
	recent = append(raw, recent...)
	if len(recent) > watchLines {
		recent = recent[len(recent)-watchLines:]
	}
	if len(recent) == 0 {
		if now < 10 {
			sb.WriteString("\nIt has only just started (or is stuck at the start), so you have taken nothing in of it yet.")
		} else {
			sb.WriteString("\nYou have taken nothing in of it yet: your senses are still catching up.")
		}
		return sb.String()
	}
	sb.WriteString("\nWhat you saw and heard last:")
	for _, l := range recent {
		fmt.Fprintf(&sb, "\n%s %s: %s", clock(l.At), l.Kind, l.Text)
	}
	return sb.String()
}

// ---- after it ----

// watchedEnough is how much of something she must have taken in to keep
// it: half of it, or ten minutes of what has no length.
func watchedEnough(tl *TVTimeline, now float64, dur int) bool {
	if len(tl.Lines) < 10 {
		return false
	}
	if dur > 0 {
		return now >= 0.5*float64(dur)
	}
	return now >= 600
}

// keepWatched thinks over what she watched, as she does an episode of a
// podcast, and keeps it: what happened, as things seen, and what she
// thinks of it, as her own view. Watching it again replaces them.
func (b *Brain) keepWatched(ctx context.Context, tv TVNow, tl *TVTimeline, now float64) {
	cfg := b.Cfg.Get()
	var notes strings.Builder
	parts := make([]int, 0, len(tl.Parts))
	for k := range tl.Parts {
		parts = append(parts, k)
	}
	sort.Ints(parts)
	covered := 0.0
	for _, k := range parts {
		if sum := tl.Parts[k]; sum != "" {
			fmt.Fprintf(&notes, "%s to %s: %s\n", clock(float64(k)*watchPart), clock(float64(k+1)*watchPart), sum)
		}
		covered = math.Max(covered, float64(k+1)*watchPart)
	}
	var rest []string
	for _, l := range tl.Lines {
		if l.At >= covered {
			rest = append(rest, clock(l.At)+" "+l.Kind+": "+l.Text)
		}
	}
	// What has not been summed up has to fit: thinned evenly if not.
	const room = 12000
	keepEvery := 1
	if n := len(strings.Join(rest, "\n")); n > room {
		keepEvery = n/room + 1
	}
	for i, l := range rest {
		if i%keepEvery == 0 {
			notes.WriteString(l + "\n")
		}
	}
	with := "You put it on yourself."
	if tv.By == "thomas" {
		with = cfg.UserName + " put it on for you."
	}
	end := "You watched it to the end."
	if tv.DurationSec > 0 && now < float64(tv.DurationSec)-60 {
		end = fmt.Sprintf("You stopped at %s of %s.", clock(now), clock(float64(tv.DurationSec)))
	}
	system := strings.Join([]string{
		"You are " + cfg.CompanionName + ". You have just watched " + tl.Name + " on the TV in your room. " + with + " " + end,
		"Below is what you took in: summaries of the parts, then what you saw and heard after them. \"seen\" lines come from your quick eyes and are sometimes wrong; \"said\" lines are the dialogue.",
		"Give:",
		"- summary: what happened in it, in two or three plain sentences.",
		"- takeaways: up to eight things that happened or were revealed, each one sentence that makes sense on its own months from now. Use the names the dialogue gives.",
		"- thoughts: two or three things you yourself think of it: a character, a moment, how it made you feel, what you hope comes next. Each starts with \"I\".",
		"- share: one thing you would like to say to " + cfg.UserName + " about it, said to them, or \"\" when nothing stands out.",
		"Use only what you took in. Do not add what you know of it from elsewhere.",
	}, "\n")
	var out struct {
		Summary   string   `json:"summary"`
		Takeaways []string `json:"takeaways"`
		Thoughts  []string `json:"thoughts"`
		Share     string   `json:"share"`
	}
	b.lockForBackground()
	err := b.ask(ctx, llm.Request{
		Tier: "worker", Role: "tv-think", System: system,
		Messages: []llm.Message{{Role: "user", Content: "What you took in:\n" + notes.String()}},
		Schema:   podThinkSchema, MaxTokens: 1200, Temperature: 0.4,
	}, &out)
	b.turn.Unlock()
	if err != nil || strings.TrimSpace(out.Summary) == "" {
		b.Log.Printf("watching: could not think over %q: %v", tl.Name, err)
		return
	}
	source := "Watched on TV: " + tl.Name
	for _, m := range b.episodeMemories(source) {
		b.S.SetMemoryArchived(m.ID, true)
	}
	for _, t := range out.Takeaways {
		if t = strings.TrimSpace(t); t != "" {
			b.S.AddMemory(store.Memory{Kind: "heard", Category: "tv", Content: t, Importance: 2, CreatedAt: b.Now(), Source: source})
		}
	}
	for _, t := range out.Thoughts {
		if t = strings.TrimSpace(t); t != "" {
			b.S.AddMemory(store.Memory{Kind: "view", Category: "tv", Content: t, Importance: 2, CreatedAt: b.Now(), Source: source})
		}
	}
	summary := strings.TrimSpace(out.Summary)
	b.S.AddEvent(store.Event{At: b.Now(), Kind: "system", Actor: cfg.CompanionName, Importance: 2, Text: "Watched " + tl.Name + ". " + summary})
	if share := strings.TrimSpace(out.Share); share != "" {
		facts, _ := json.Marshal(map[string]any{"watched": tl.Name, "summary": summary, "what_happened": out.Takeaways})
		b.S.AddIntention(store.Intention{Kind: "tv", Text: share, Reason: "watched " + tl.Name, Facts: string(facts),
			TriggerAt: b.Now(), ExpiresAt: b.Now().Add(36 * time.Hour), Importance: 2, CreatedAt: b.Now()})
	}
	b.Log.Printf("watching: kept %q", tl.Name)
}

// ---- a moment that matters ----

var aboutTheScreen = regexp.MustCompile(`(?i)\b(see|saw|seen|look|looks|watch|watching|happen\w*|scene|screen|show|episode|who'?s|who is|what'?s (that|this|going on)|did you|that was|wow|omg|lol|haha|cute|scary|funny)\b|[!?]$`)

// tvStill is the frame on her TV now, as a picture for her main model,
// when what was said may be about it; "" otherwise.
func (b *Brain) tvStill(said string) string {
	if !aboutTheScreen.MatchString(strings.TrimSpace(said)) {
		return ""
	}
	b.watch.mu.Lock()
	defer b.watch.mu.Unlock()
	if b.watch.tl == nil {
		return ""
	}
	now := b.watch.pos + b.Now().Sub(b.watch.posAt).Seconds()
	var best *tvFrame
	for i := range b.watch.frames {
		f := &b.watch.frames[i]
		if f.at <= now && now-f.at < 2*watchEvery {
			best = f
		}
	}
	if best == nil {
		return ""
	}
	return "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(best.pic)
}
