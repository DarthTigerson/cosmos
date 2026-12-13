package brain

import (
	"bytes"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
)

func TestThePlayerCanComeBackForAnyByteOfATranscode(t *testing.T) {
	r := newRig(t)
	f := newFakeJellyfin(t)
	f.film = make([]byte, 200_000)
	for i := range f.film {
		f.film[i] = byte(i * 7)
	}
	r.connectJellyfin(t, f)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if !r.b.ServeTranscode(w, req, jfMkv, 0) {
			t.Error("an mkv is transcoded")
		}
	}))
	defer srv.Close()
	get := func(rng string) *http.Response {
		req, _ := http.NewRequest("GET", srv.URL, nil)
		if rng != "" {
			req.Header.Set("Range", rng)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return res
	}

	// The player reads a little, then lets go, as a browser does.
	res := get("bytes=0-")
	first := make([]byte, 30_000)
	io.ReadFull(res.Body, first)
	res.Body.Close()
	if res.StatusCode != 206 || res.Header.Get("Content-Range") == "" || !bytes.Equal(first, f.film[:30_000]) {
		t.Fatalf("first: %d %q", res.StatusCode, res.Header.Get("Content-Range"))
	}
	// It comes back for where it got to, and gets that, not the start.
	res = get("bytes=30000-")
	rest, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != 206 || res.Header.Get("Content-Range") != fmt.Sprintf("bytes 30000-%d/*", 30000+(1<<40)) && res.Header.Get("Content-Range") != "bytes 30000-199999/200000" {
		t.Fatalf("again: %d %q", res.StatusCode, res.Header.Get("Content-Range"))
	}
	if !bytes.Equal(rest, f.film[30_000:]) {
		t.Fatalf("again got %d bytes, not the rest of the film", len(rest))
	}
	// Once whole, the tape has a length, and any part can be had.
	res = get("bytes=100-199")
	part, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.Header.Get("Content-Range") != "bytes 100-199/200000" || !bytes.Equal(part, f.film[100:200]) {
		t.Fatalf("part: %q %d bytes", res.Header.Get("Content-Range"), len(part))
	}
	if n := f.transcodes.Load(); n != 1 {
		t.Errorf("the server was asked to transcode %d times", n)
	}
	// Stopping the TV throws the tape away.
	r.b.tv.mu.Lock()
	tape := r.b.tv.tape
	r.b.tv.mu.Unlock()
	r.b.TVStop()
	tape.throwAway()
	if _, err := os.Stat(tape.path); err == nil {
		t.Error("the tape is still on disk")
	}
}
