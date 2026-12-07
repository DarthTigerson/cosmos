package brain

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/url"
	"path"
	"strings"
	"sync"
	"time"

	"cosmos/core/internal/mcp"
)

// Screenshots of a page she built. The universe server has no screenshot
// tool, so Cosmos draws the page itself: the core reads the page's files
// out of the universe and asks the app (as with her eyes in the room) to
// draw them in a hidden, sealed window, then waits for the picture.

const (
	pageShotTotal = 2 << 20 // bytes of files sent to the app
	pageShotWait  = 20 * time.Second
)

// PageFile is one file of a page, as the app is given it.
type PageFile struct {
	Path   string `json:"path"`
	Base64 string `json:"base64"`
}

type pageShotReq struct {
	files []PageFile
	done  chan pageShotAnswer
}

type pageShotAnswer struct {
	image string
	err   string
}

type pageShots struct {
	mu      sync.Mutex
	next    int64
	waiting map[int64]*pageShotReq
}

// PageShotFiles is the app asking for the files of a page to draw.
func (b *Brain) PageShotFiles(id int64) ([]PageFile, bool) {
	b.shots.mu.Lock()
	defer b.shots.mu.Unlock()
	r, ok := b.shots.waiting[id]
	if !ok {
		return nil, false
	}
	return r.files, true
}

// PageShotDone is the app handing back the picture (a PNG data: address),
// or saying why it could not draw the page.
func (b *Brain) PageShotDone(id int64, image, problem string) bool {
	b.shots.mu.Lock()
	defer b.shots.mu.Unlock()
	r, ok := b.shots.waiting[id]
	if !ok {
		return false
	}
	if !strings.HasPrefix(image, "data:image/") && problem == "" {
		return false
	}
	r.done <- pageShotAnswer{image: image, err: problem}
	delete(b.shots.waiting, id)
	return true
}

// pageOf is the file a screenshot address points at, within the universe.
func pageOf(raw string) string {
	p := ""
	if u, err := url.Parse(strings.TrimSpace(raw)); err == nil {
		p = u.Path
	}
	p = strings.TrimPrefix(path.Clean("/"+p), "/")
	if p == "" || !strings.Contains(path.Base(p), ".") {
		p = path.Join(p, "index.html")
	}
	return p
}

// readPageFiles takes the page's files out of the universe: html, css, js
// and small pictures, up to pageShotTotal bytes.
func readPageFiles(ctx context.Context, u Universe, name string) ([]PageFile, error) {
	res, err := u.Exec(ctx, name, `find . -type f -size -2000k -not -path './.git/*' -not -path './node_modules/*' \( -iname '*.html' -o -iname '*.htm' -o -iname '*.css' -o -iname '*.js' -o -iname '*.mjs' -o -iname '*.json' -o -iname '*.svg' -o -iname '*.png' -o -iname '*.jpg' -o -iname '*.jpeg' -o -iname '*.gif' -o -iname '*.webp' \) | sed 's|^\./||' | sort | head -200`)
	if err != nil {
		return nil, err
	}
	var files []PageFile
	total := 0
	for _, l := range strings.Split(res.Output, "\n") {
		l = strings.TrimSpace(l)
		if l == "" || strings.Contains(l, "'") || strings.Contains(l, "..") || strings.HasPrefix(l, "/") {
			continue
		}
		var data []byte
		switch strings.ToLower(path.Ext(l)) {
		case ".png", ".jpg", ".jpeg", ".gif", ".webp":
			r, err := u.Exec(ctx, name, "base64 < './"+l+"' | tr -d '\\n'")
			if err != nil {
				return nil, err
			}
			if r.Code != 0 {
				continue
			}
			data, err = base64.StdEncoding.DecodeString(strings.TrimSpace(r.Output))
			if err != nil {
				continue
			}
		default:
			text, err := u.ReadFile(ctx, name, l)
			if err != nil {
				if errors.Is(err, ErrNoUniverse) {
					return nil, err
				}
				continue
			}
			data = []byte(text)
		}
		if total+len(data) > pageShotTotal {
			continue
		}
		total += len(data)
		files = append(files, PageFile{Path: l, Base64: base64.StdEncoding.EncodeToString(data)})
	}
	return files, nil
}

// RenderPage draws a page of the universe by way of the app.
func (b *Brain) RenderPage(ctx context.Context, u Universe, name string, o ShotOptions) (Shot, error) {
	files, err := readPageFiles(ctx, u, name)
	if err != nil {
		return Shot{}, err
	}
	page := pageOf(o.URL)
	found := false
	for _, f := range files {
		found = found || f.Path == page
	}
	if !found {
		return Shot{}, fmt.Errorf("there is no page %s in the universe to take a picture of", page)
	}
	b.shots.mu.Lock()
	if b.shots.waiting == nil {
		b.shots.waiting = map[int64]*pageShotReq{}
	}
	b.shots.next++
	n, req := b.shots.next, &pageShotReq{files: files, done: make(chan pageShotAnswer, 1)}
	b.shots.waiting[n] = req
	b.shots.mu.Unlock()
	defer func() {
		b.shots.mu.Lock()
		delete(b.shots.waiting, n)
		b.shots.mu.Unlock()
	}()
	b.Bus.Publish("page_shot", map[string]any{"id": n, "page": page, "width": o.Width, "height": o.Height, "full_page": o.FullPage, "wait_ms": o.WaitMs})

	select {
	case a := <-req.done:
		if a.err != "" {
			return Shot{}, errors.New("the page could not be drawn: " + a.err)
		}
		head, data, _ := strings.Cut(a.image, ",")
		mime := strings.TrimSuffix(strings.TrimPrefix(head, "data:"), ";base64")
		if _, err := base64.StdEncoding.DecodeString(data); err != nil || mime == "" {
			return Shot{}, errors.New("the picture that came back was not readable")
		}
		return Shot{Text: "screenshot of " + page + " (drawn from its own files, with no network)", Images: []mcp.Image{{Data: data, MimeType: mime}}}, nil
	case <-time.After(pageShotWait + time.Duration(o.WaitMs)*time.Millisecond):
		return Shot{}, errors.New("screenshots are not available now: the app is not open to draw the page. Say so in your next step and go on without looking at it; judge the page by its code")
	case <-ctx.Done():
		return Shot{}, ctx.Err()
	}
}
