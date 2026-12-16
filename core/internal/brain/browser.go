package brain

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"golang.org/x/net/html"
)

// Her own browser: a sealed, headless Chromium (app/electron/browser.cjs,
// run by the app's own Electron) that she reads pages with. It renders what
// a plain fetch cannot (pages built by JavaScript), sees a page's pictures,
// and takes a picture of the page for her desk monitor and for her to look
// at. It only reads: no logins, forms or clicks, a throwaway profile, and
// only the public internet. It is started when she first reads something
// and quits by itself after a few idle minutes.

// PageBrowser reads pages in her browser. Nil on the Brain means she has
// none, and pages are read plainly.
type PageBrowser interface {
	Read(ctx context.Context, address string) (BrowsedPage, error)
	// Picture fetches one picture from the web as a JPEG.
	Picture(ctx context.Context, address string) ([]byte, error)
}

// BrowsedPage is a page as her browser saw it.
type BrowsedPage struct {
	URL   string
	Title string
	// HTML is the page as it stood once it had settled.
	HTML     string
	Pictures []WebPicture
	// Shot is a picture of the page as it showed, a JPEG.
	Shot []byte
	// XML is true when the address was a feed or other XML, not a page.
	XML bool
}

// WebPicture is a picture on a page: the one the page names for link
// previews first, then the big ones on it.
type WebPicture struct {
	URL    string `json:"url"`
	Alt    string `json:"alt"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

// Browser runs browser.cjs in Electron and talks to it a JSON line at a time.
type Browser struct {
	Electron string
	Script   string

	mu      sync.Mutex
	cmd     *exec.Cmd
	in      io.WriteCloser
	next    int64
	waiting map[int64]chan browserAnswer
	ready   chan struct{}
}

type browserAnswer struct {
	ID       int64        `json:"id"`
	OK       bool         `json:"ok"`
	Error    string       `json:"error"`
	Ready    bool         `json:"ready"`
	URL      string       `json:"url"`
	Title    string       `json:"title"`
	HTML     string       `json:"html"`
	Pictures []WebPicture `json:"pictures"`
	Shot     string       `json:"shot"`
	XML      bool         `json:"xml"`
	Picture  string       `json:"picture"`
}

// FindBrowser finds Electron and browser.cjs: from COSMOS_ELECTRON and
// COSMOS_BROWSER when the app sets them, otherwise beside this program in
// the source tree (core/bin/cosmos-core next to app/). Nil when either is
// missing.
func FindBrowser() *Browser {
	electron, script := os.Getenv("COSMOS_ELECTRON"), os.Getenv("COSMOS_BROWSER")
	if electron == "" || script == "" {
		exe, err := os.Executable()
		if err != nil {
			return nil
		}
		app := filepath.Join(filepath.Dir(exe), "..", "..", "app")
		electron = filepath.Join(app, "node_modules", "electron", "dist", "Electron.app", "Contents", "MacOS", "Electron")
		script = filepath.Join(app, "electron", "browser.cjs")
	}
	for _, p := range []string{electron, script} {
		if _, err := os.Stat(p); err != nil {
			return nil
		}
	}
	return &Browser{Electron: electron, Script: script}
}

// start runs the browser if it is not running. Called with mu held.
func (br *Browser) start() error {
	if br.cmd != nil {
		return nil
	}
	cmd := exec.Command(br.Electron, br.Script)
	env := []string{}
	for _, e := range os.Environ() {
		if !strings.HasPrefix(e, "ELECTRON_RUN_AS_NODE=") {
			env = append(env, e)
		}
	}
	cmd.Env = env
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("her browser would not start: %w", err)
	}
	br.cmd, br.in, br.ready = cmd, in, make(chan struct{})
	if br.waiting == nil {
		br.waiting = map[int64]chan browserAnswer{}
	}
	ready := br.ready
	go func() {
		sc := bufio.NewScanner(out)
		sc.Buffer(make([]byte, 1<<20), 64<<20)
		for sc.Scan() {
			var a browserAnswer
			if json.Unmarshal(sc.Bytes(), &a) != nil {
				continue
			}
			if a.Ready {
				close(ready)
				continue
			}
			br.mu.Lock()
			ch := br.waiting[a.ID]
			delete(br.waiting, a.ID)
			br.mu.Unlock()
			if ch != nil {
				ch <- a
			}
		}
		cmd.Wait()
		// It quit (idle, or it broke): whoever waits is told, and the
		// next read starts it again.
		br.mu.Lock()
		if br.cmd == cmd {
			br.cmd, br.in = nil, nil
		}
		for id, ch := range br.waiting {
			ch <- browserAnswer{ID: id, Error: "her browser stopped"}
			delete(br.waiting, id)
		}
		br.mu.Unlock()
	}()
	return nil
}

func (br *Browser) ask(ctx context.Context, op, address string, limit time.Duration) (browserAnswer, error) {
	br.mu.Lock()
	if err := br.start(); err != nil {
		br.mu.Unlock()
		return browserAnswer{}, err
	}
	ready := br.ready
	br.next++
	id := br.next
	ch := make(chan browserAnswer, 1)
	br.waiting[id] = ch
	line, _ := json.Marshal(map[string]any{"id": id, "op": op, "url": address})
	in := br.in
	br.mu.Unlock()
	forget := func() {
		br.mu.Lock()
		delete(br.waiting, id)
		br.mu.Unlock()
	}
	timer := time.NewTimer(limit)
	defer timer.Stop()
	select {
	case <-ready:
	case <-timer.C:
		forget()
		return browserAnswer{}, errors.New("her browser did not start in time")
	case <-ctx.Done():
		forget()
		return browserAnswer{}, ctx.Err()
	}
	if _, err := in.Write(append(line, '\n')); err != nil {
		forget()
		return browserAnswer{}, fmt.Errorf("her browser is not answering: %w", err)
	}
	select {
	case a := <-ch:
		if !a.OK {
			if a.Error == "" {
				a.Error = "her browser could not do it"
			}
			return a, errors.New(a.Error)
		}
		return a, nil
	case <-timer.C:
		forget()
		return browserAnswer{}, errors.New("the page took too long")
	case <-ctx.Done():
		forget()
		return browserAnswer{}, ctx.Err()
	}
}

// Read loads a page and gives it back as it showed.
func (br *Browser) Read(ctx context.Context, address string) (BrowsedPage, error) {
	a, err := br.ask(ctx, "read", address, 45*time.Second)
	if err != nil {
		return BrowsedPage{}, err
	}
	return BrowsedPage{URL: a.URL, Title: a.Title, HTML: a.HTML, Pictures: a.Pictures, Shot: dataBytes(a.Shot), XML: a.XML}, nil
}

// Picture fetches one picture as a JPEG.
func (br *Browser) Picture(ctx context.Context, address string) ([]byte, error) {
	a, err := br.ask(ctx, "picture", address, 30*time.Second)
	if err != nil {
		return nil, err
	}
	data := dataBytes(a.Picture)
	if len(data) == 0 {
		return nil, errors.New("the picture came back empty")
	}
	return data, nil
}

// Stop ends the browser, when the core shuts down.
func (br *Browser) Stop() {
	br.mu.Lock()
	defer br.mu.Unlock()
	if br.in != nil {
		br.in.Close()
	}
	if br.cmd != nil && br.cmd.Process != nil {
		br.cmd.Process.Kill()
	}
}

// dataBytes decodes a data: address; nil when it is not one.
func dataBytes(uri string) []byte {
	_, enc, ok := strings.Cut(uri, ",")
	if !ok {
		return nil
	}
	data, err := base64.StdEncoding.DecodeString(enc)
	if err != nil {
		return nil
	}
	return data
}

// readPage reads a page: in her browser when she has one, the words and
// links taken out of what it rendered as for any page, so a page built by
// JavaScript reads too; plainly when there is no browser, when it fails,
// or for a feed.
func (b *Brain) readPage(ctx context.Context, by, address string) (page WebPage, seen *BrowsedPage, err error) {
	// Only an address she was given is opened, and the links on what she
	// reads are hers to follow next (outbound.go).
	if err := b.checkRead(by, address); err != nil {
		return WebPage{}, nil, err
	}
	defer func() {
		if err == nil {
			b.pageLinks(page)
		}
	}()
	if b.Browser != nil {
		p, err := b.Browser.Read(ctx, address)
		if err == nil && !p.XML {
			base, _ := url.Parse(p.URL)
			if doc, perr := html.Parse(bytes.NewReader([]byte(p.HTML))); perr == nil && base != nil {
				title, text := readable(doc, base)
				feeds := feedLinks(doc, base)
				if title == "" {
					title = p.Title
				}
				if text != "" || len(feeds) > 0 {
					return WebPage{Title: title, URL: p.URL, Text: text, Feeds: feeds}, &p, nil
				}
			}
		} else if err != nil && ctx.Err() == nil {
			b.Log.Printf("browser: %s: %v; reading it plainly", siteOf(address), err)
		}
	}
	page, err = b.Web.Read(ctx, address)
	return page, nil, err
}

// What her browser last showed, for her desk monitor and for her to look
// at: the page and its picture, kept in memory only.
type onScreen struct {
	mu    sync.Mutex
	title string
	url   string
	shot  []byte
	at    time.Time
}

// ScreenPage is the page on her monitor, as the room is told it.
type ScreenPage struct {
	Title string    `json:"title"`
	Site  string    `json:"site"`
	URL   string    `json:"url"`
	At    time.Time `json:"at"`
}

// screenFor is how long a page stays on her monitor after she read it.
const screenFor = 10 * time.Minute

// showPage puts a page she read on her monitor.
func (b *Brain) showPage(p *BrowsedPage, title string) {
	if p == nil || len(p.Shot) == 0 {
		return
	}
	now := b.Now()
	b.screen.mu.Lock()
	b.screen.title, b.screen.url, b.screen.shot, b.screen.at = title, p.URL, p.Shot, now
	b.screen.mu.Unlock()
	b.Bus.Publish("browse", ScreenPage{Title: title, Site: siteOf(p.URL), URL: p.URL, At: now})
}

// Screen is the page on her monitor now, nil when none is.
func (b *Brain) Screen() *ScreenPage {
	b.screen.mu.Lock()
	defer b.screen.mu.Unlock()
	if len(b.screen.shot) == 0 || b.Now().Sub(b.screen.at) > screenFor {
		return nil
	}
	return &ScreenPage{Title: b.screen.title, Site: siteOf(b.screen.url), URL: b.screen.url, At: b.screen.at}
}

// ScreenShot is the picture of the page on her monitor, a JPEG; nil when none.
func (b *Brain) ScreenShot() []byte {
	b.screen.mu.Lock()
	defer b.screen.mu.Unlock()
	if b.Now().Sub(b.screen.at) > screenFor {
		return nil
	}
	return b.screen.shot
}

// screenStill is the page she just read, for her to see as well as read,
// as a data: address; "" when there is none from this moment.
func (b *Brain) screenStill() string {
	b.screen.mu.Lock()
	defer b.screen.mu.Unlock()
	if len(b.screen.shot) == 0 || b.Now().Sub(b.screen.at) > 2*time.Minute {
		return ""
	}
	return "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(b.screen.shot)
}
