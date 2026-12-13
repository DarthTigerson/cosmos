package brain

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"sync"
	"time"
)

// The server's transcode comes as it is made: one long answer with no
// length, that cannot be asked for again from the middle (asked again, the
// server starts over from the beginning). A browser's player does not read
// that way: it lets go of the connection when it has enough, and asks again
// later from the byte it got to. So the core keeps the transcode as it
// arrives, on a tape in a file of its own, and the player reads the tape:
// any byte it has had, it can have again, and it waits at the end for more.
// The tape is thrown away when the film stops or another is asked for.

// How far ahead of the player the tape is filled before the core waits:
// the server waits with it, and the disk is spared a whole film.
var tapeAhead int64 = 512 << 20

type tvTape struct {
	item  string
	start float64
	path  string
	stop  context.CancelFunc

	mu   sync.Mutex
	size int64
	done bool
	err  error
	// read is the furthest the player has read.
	read int64
	// more is closed and replaced each time the tape grows or ends.
	more chan struct{}
}

func (t *tvTape) state() (size int64, done bool, err error, more chan struct{}) {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.size, t.done, t.err, t.more
}

func (t *tvTape) grew(n int64, done bool, err error) {
	t.mu.Lock()
	t.size += n
	if done {
		t.done, t.err = true, err
	}
	close(t.more)
	t.more = make(chan struct{})
	t.mu.Unlock()
}

func (t *tvTape) ahead() int64 {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.size - t.read
}

func (t *tvTape) reached(at int64) {
	t.mu.Lock()
	if at > t.read {
		t.read = at
	}
	t.mu.Unlock()
}

// record copies the server's transcode onto the tape until it ends or the
// tape is thrown away.
func (t *tvTape) record(ctx context.Context, body io.ReadCloser, f *os.File) {
	defer body.Close()
	defer f.Close()
	buf := make([]byte, 256<<10)
	for {
		for t.ahead() > tapeAhead && ctx.Err() == nil {
			select {
			case <-ctx.Done():
			case <-time.After(200 * time.Millisecond):
			}
		}
		if ctx.Err() != nil {
			t.grew(0, true, ctx.Err())
			return
		}
		n, err := body.Read(buf)
		if n > 0 {
			if _, werr := f.Write(buf[:n]); werr != nil {
				t.grew(0, true, werr)
				return
			}
			t.grew(int64(n), false, nil)
		}
		if err == io.EOF {
			t.grew(0, true, nil)
			return
		}
		if err != nil {
			t.grew(0, true, err)
			return
		}
	}
}

// tapeFor is the tape of this item from this point, started when there is
// none yet; any other tape is thrown away.
func (b *Brain) tapeFor(ctx context.Context, itemID string, start float64) (*tvTape, error) {
	// One tape is made at a time, so two requests at once share it.
	b.tv.taping.Lock()
	defer b.tv.taping.Unlock()
	b.tv.mu.Lock()
	t := b.tv.tape
	if t != nil && t.item == itemID && t.start == start {
		if _, _, err, _ := t.state(); err == nil || err == io.EOF {
			b.tv.mu.Unlock()
			return t, nil
		}
	}
	b.tv.tape = nil
	b.tv.mu.Unlock()
	if t != nil {
		t.throwAway()
	}

	// The transcode outlives the request that asked for it: the tape
	// keeps it until it is thrown away.
	rctx, stop := context.WithCancel(context.Background())
	res, err := b.jfTranscode(rctx, itemID, start)
	if err != nil {
		stop()
		return nil, err
	}
	dir := filepath.Join(os.TempDir(), "cosmos-tv")
	os.MkdirAll(dir, 0o700)
	f, err := os.CreateTemp(dir, "tape-*.mp4")
	if err != nil {
		res.Body.Close()
		stop()
		return nil, err
	}
	t = &tvTape{item: itemID, start: start, path: f.Name(), stop: stop, more: make(chan struct{})}
	go t.record(rctx, res.Body, f)
	b.tv.mu.Lock()
	b.tv.tape = t
	b.tv.mu.Unlock()
	return t, nil
}

func (t *tvTape) throwAway() {
	t.stop()
	// The recorder lets go of the file before it goes.
	for {
		if _, done, _, more := t.state(); done {
			break
		} else {
			select {
			case <-more:
			case <-time.After(2 * time.Second):
			}
		}
	}
	os.Remove(t.path)
}

// dropTape throws away whatever tape there is.
func (b *Brain) dropTape() {
	b.tv.mu.Lock()
	t := b.tv.tape
	b.tv.tape = nil
	b.tv.mu.Unlock()
	if t != nil {
		go t.throwAway()
	}
}

var byteRange = regexp.MustCompile(`^bytes=(\d+)-(\d*)$`)

// ServeTranscode answers the player from the tape of a transcoded item;
// false when the item plays as it is (the caller streams the file).
func (b *Brain) ServeTranscode(w http.ResponseWriter, r *http.Request, itemID string, start float64) bool {
	if !jfID.MatchString(itemID) {
		return false
	}
	b.tv.mu.Lock()
	direct, known := b.tv.direct[itemID]
	b.tv.mu.Unlock()
	if !known {
		it, err := b.jfItem(r.Context(), itemID)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return true
		}
		direct = it.browserPlayable()
	}
	if direct {
		return false
	}
	t, err := b.tapeFor(r.Context(), itemID, start)
	if err != nil {
		b.Log.Printf("tv: the transcode of %s failed: %v", itemID, err)
		http.Error(w, err.Error(), http.StatusBadGateway)
		return true
	}
	t.serve(w, r)
	return true
}

// serve sends the tape from the byte asked for. While the tape is still
// being made its length is not known, and the answer runs on as it grows.
func (t *tvTape) serve(w http.ResponseWriter, r *http.Request) {
	var from, to int64 = 0, -1
	ranged := false
	if m := byteRange.FindStringSubmatch(r.Header.Get("Range")); m != nil {
		ranged = true
		from, _ = strconv.ParseInt(m[1], 10, 64)
		if m[2] != "" {
			to, _ = strconv.ParseInt(m[2], 10, 64)
		}
	}
	size, done, _, _ := t.state()
	w.Header().Set("Content-Type", "video/mp4")
	w.Header().Set("Accept-Ranges", "bytes")
	w.Header().Set("Cache-Control", "no-store")
	if done {
		if from >= size && size > 0 {
			w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", size))
			w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
			return
		}
		if to < 0 || to >= size {
			to = size - 1
		}
	}
	end := to // -1: on to the end, wherever that turns out to be
	if ranged {
		total := "*"
		last := to
		if done {
			total = strconv.FormatInt(size, 10)
		}
		if last < 0 {
			// Not known yet: the answer runs on until the tape ends.
			last = from + (1 << 40)
		}
		w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%s", from, last, total))
		if done || to >= 0 {
			w.Header().Set("Content-Length", strconv.FormatInt(last-from+1, 10))
		}
		w.WriteHeader(http.StatusPartialContent)
	} else {
		if done {
			w.Header().Set("Content-Length", strconv.FormatInt(size, 10))
		}
		w.WriteHeader(http.StatusOK)
	}
	if r.Method == http.MethodHead {
		return
	}
	f, err := os.Open(t.path)
	if err != nil {
		return
	}
	defer f.Close()
	flusher, _ := w.(http.Flusher)
	buf := make([]byte, 256<<10)
	pos := from
	for end < 0 || pos <= end {
		size, done, _, more := t.state()
		if pos >= size {
			if done {
				return
			}
			select {
			case <-r.Context().Done():
				return
			case <-more:
			}
			continue
		}
		want := size - pos
		if end >= 0 && end-pos+1 < want {
			want = end - pos + 1
		}
		if want > int64(len(buf)) {
			want = int64(len(buf))
		}
		n, err := f.ReadAt(buf[:want], pos)
		if n > 0 {
			if _, werr := w.Write(buf[:n]); werr != nil {
				return
			}
			if flusher != nil {
				flusher.Flush()
			}
			pos += int64(n)
			t.reached(pos)
		}
		if err != nil && err != io.EOF {
			return
		}
	}
}
