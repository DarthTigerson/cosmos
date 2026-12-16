package brain

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"sort"
	"strings"
	"sync"

	"cosmos/core/internal/config"
)

// Pictures she sends him with a reply: one she found online (web.picture)
// or one of someone she knows from her own memory (people.picture). Each
// is kept with the other pictures, shown in the chat under her words, and
// seen by her as she writes, so she says only what is in it.

type sendBox struct {
	mu   sync.Mutex
	ids  []int64
	seen []string
	from []string
	// models are the ids of pictures that show a model she made.
	models []int64
}

// sendsAtMost is how many pictures one reply may carry.
const sendsAtMost = 3

func (b *Brain) sendPicture(id int64, data []byte, from string) {
	b.sending.mu.Lock()
	defer b.sending.mu.Unlock()
	if len(b.sending.ids) >= sendsAtMost {
		return
	}
	b.sending.ids = append(b.sending.ids, id)
	b.sending.seen = append(b.sending.seen, "data:image/jpeg;base64,"+base64.StdEncoding.EncodeToString(data))
	b.sending.from = append(b.sending.from, from)
}

// sendModel sends the picture of a model she made, which opens in 3D.
func (b *Brain) sendModel(id int64, data []byte) {
	b.sendPicture(id, data, "")
	b.sending.mu.Lock()
	defer b.sending.mu.Unlock()
	for _, x := range b.sending.ids {
		if x == id {
			b.sending.models = append(b.sending.models, id)
		}
	}
}

// sentModels is which of the pictures this reply carries show a model.
func (b *Brain) sentModels() []int64 {
	b.sending.mu.Lock()
	defer b.sending.mu.Unlock()
	return append([]int64(nil), b.sending.models...)
}

// takeSent hands over what this reply carries, and empties the box.
func (b *Brain) takeSent() (ids []int64, seen, from []string) {
	b.sending.mu.Lock()
	defer b.sending.mu.Unlock()
	ids, seen, from = b.sending.ids, b.sending.seen, b.sending.from
	b.sending.ids, b.sending.seen, b.sending.from, b.sending.models = nil, nil, nil, nil
	return ids, seen, from
}

// namesSomeone is the user or a person they know named in text, or "":
// such text never goes online.
func (b *Brain) namesSomeone(cfg config.Config, text string) string {
	padded := " " + norm(text) + " "
	names := []string{cfg.UserName}
	if people, err := b.S.People(); err == nil {
		for _, p := range people {
			names = append(names, p.Name)
			names = append(names, p.Aliases...)
		}
	}
	for _, n := range names {
		if k := norm(n); k != "" && strings.Contains(padded, " "+k+" ") {
			return n
		}
	}
	return ""
}

// webPicture finds a picture of something online: it searches, reads the
// best pages in her browser, and keeps the first good picture one of them
// leads with.
func (b *Brain) webPicture(ctx context.Context, query string) (map[string]any, error) {
	cfg := b.Cfg.Get()
	if !cfg.WebSearch {
		return nil, errors.New("looking things up online is switched off in Settings")
	}
	if b.Browser == nil {
		return nil, errors.New("finding pictures online needs her browser, and it is not set up on this computer")
	}
	if who := b.namesSomeone(cfg, query); who != "" {
		return map[string]any{"not_searched": "A picture of " + who + " is never looked for online. Use people.picture for someone you know."}, nil
	}
	query = strings.TrimSpace(query)
	b.Bus.Publish("search", map[string]any{"query": query, "state": "running"})
	results, err := b.webSearch(ctx, "picture", query)
	if err != nil {
		b.Bus.Publish("search", map[string]any{"query": query, "state": "done", "ok": false, "results": []any{}})
		return nil, err
	}
	shown := []map[string]any{}
	for _, r := range results {
		shown = append(shown, map[string]any{"title": r.Title, "site": siteOf(r.URL), "snippet": r.Snippet})
	}
	b.Bus.Publish("search", map[string]any{"query": query, "state": "done", "ok": true, "results": shown})
	for n, r := range results {
		if n == 4 || ctx.Err() != nil {
			break
		}
		page, seen, err := b.readPage(ctx, "picture", r.URL)
		if err != nil || seen == nil {
			continue
		}
		b.showPage(seen, page.Title)
		for k, pic := range seen.Pictures {
			if k == 3 {
				break
			}
			data, err := b.Browser.Picture(ctx, pic.URL)
			if err != nil || len(data) < 8_000 {
				continue
			}
			img, err := b.keepPicture("web", data, b.Now())
			if err != nil {
				return nil, err
			}
			from := siteOf(page.URL)
			b.sendPicture(img.ID, data, from)
			out := map[string]any{"picture_of": query, "from": from, "page": page.Title,
				"note": "The picture is with your reply, under your words, and you can see it. Say only what is in it, and say it is from " + from + "."}
			if pic.Alt != "" {
				out["caption"] = pic.Alt
			}
			return out, nil
		}
	}
	return map[string]any{"picture_of": query, "found": false, "note": "No page that came up had a picture that could be fetched. Say so."}, nil
}

// peoplePicture sends one of her own pictures of someone she knows: the
// clearest face she has of them.
func (b *Brain) peoplePicture(name string) (map[string]any, error) {
	p, ok := b.findKnown(name)
	if !ok {
		return map[string]any{"known": false, "what_to_do": "You have not been told who " + strings.TrimSpace(name) + " is yet. Say you don't know them yet."}, nil
	}
	faces, err := b.S.FacesOf(p.ID)
	if err != nil {
		return nil, err
	}
	// Ones he confirmed first, then the surest matches, newest first.
	sort.SliceStable(faces, func(i, j int) bool {
		ci, cj := faces[i].Status == "confirmed", faces[j].Status == "confirmed"
		if ci != cj {
			return ci
		}
		if faces[i].Score != faces[j].Score {
			return faces[i].Score > faces[j].Score
		}
		return faces[i].At.After(faces[j].At)
	})
	for _, f := range faces {
		img, ok := b.S.GetImage(f.ImageID)
		if !ok {
			continue
		}
		data, err := os.ReadFile(img.Path)
		if err != nil {
			continue
		}
		b.sendPicture(img.ID, data, "your memory")
		return map[string]any{"picture_of": p.Name, "taken": f.At.Format("2 January 2006"),
			"note": fmt.Sprintf("Your own picture of %s, from when you saw them through the camera, is with your reply and you can see it. Say only what is in it.", p.Name)}, nil
	}
	// One the user showed her, when the face tracker never caught them.
	if m, ok := b.momentOf(p.ID); ok {
		if img, ok := b.S.GetImage(m.Image); ok {
			if data, err := os.ReadFile(img.Path); err == nil {
				b.sendPicture(img.ID, data, "your memory")
				return map[string]any{"picture_of": p.Name, "taken": m.At.Format("2 January 2006"),
					"note": fmt.Sprintf("Your own picture of %s, from when %s showed them to you through the camera, is with your reply and you can see it. Say only what is in it.", p.Name, b.Cfg.Get().UserName)}, nil
			}
		}
	}
	return map[string]any{"picture_of": p.Name, "found": false, "note": "You have no picture of " + p.Name + " yet: you have not seen them through the camera. Say so."}, nil
}

// keepWebPicture keeps the first good picture a page leads with; 0 when
// none could be fetched.
func (b *Brain) keepWebPicture(ctx context.Context, p *BrowsedPage) int64 {
	if b.Browser == nil {
		return 0
	}
	for k, pic := range p.Pictures {
		if k == 3 || ctx.Err() != nil {
			break
		}
		data, err := b.Browser.Picture(ctx, pic.URL)
		if err != nil || len(data) < 8_000 {
			continue
		}
		if img, err := b.keepPicture("web", data, b.Now()); err == nil {
			return img.ID
		}
	}
	return 0
}
