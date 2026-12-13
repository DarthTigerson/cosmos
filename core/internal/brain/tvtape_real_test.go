package brain

import (
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"cosmos/core/internal/config"
)

// With COSMOS_TAPE_ITEM set to a Jellyfin item that is transcoded, the
// tape is served for COSMOS_TAPE_SECS seconds (default 300) on
// 127.0.0.1:7798 with a page that plays it, to try in a real browser;
// every request the player makes is printed.
func TestRealTapeInABrowser(t *testing.T) {
	item := os.Getenv("COSMOS_TAPE_ITEM")
	if item == "" {
		t.Skip("set COSMOS_TAPE_ITEM to serve a real transcode")
	}
	secs := 300.0
	fmt.Sscan(os.Getenv("COSMOS_TAPE_SECS"), &secs)
	home, _ := os.UserHomeDir()
	real, err := config.Load(filepath.Join(home, "Library", "Application Support", "cosmos", "config.json"))
	if err != nil {
		t.Fatal(err)
	}
	r := newRig(t)
	c := r.b.Cfg.Get()
	c.Jellyfin = real.Get().Jellyfin
	r.b.Cfg.Set(c)
	defer r.b.dropTape()
	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, req *http.Request) {
		io.WriteString(w, `<!doctype html><video id=v src="/v" autoplay muted controls style="width:640px"></video>`)
	})
	mux.HandleFunc("/v", func(w http.ResponseWriter, req *http.Request) {
		began := time.Now()
		t.Logf("%s %s range %q", time.Now().Format("15:04:05"), req.Method, req.Header.Get("Range"))
		if !r.b.ServeTranscode(w, req, item, 0) {
			t.Error("that item plays as it is; pick one that is transcoded")
		}
		t.Logf("%s   done after %s (range %q)", time.Now().Format("15:04:05"), time.Since(began).Round(time.Second), req.Header.Get("Range"))
	})
	l, err := net.Listen("tcp", "127.0.0.1:7798")
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: mux}
	go srv.Serve(l)
	defer srv.Close()
	time.Sleep(time.Duration(secs * float64(time.Second)))
}
