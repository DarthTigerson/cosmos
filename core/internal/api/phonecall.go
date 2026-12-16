package api

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"golang.org/x/net/websocket"

	"cosmos/core/internal/store"
)

// A call from the phone: the same call as the desk's (call.go), over the
// phone's listener. A paired phone is the user, so she takes everything
// said as for her, without her name and without asking whose voice it
// was. Each call leaves a mark in the thread where it happened: a "call"
// event, voice or video and how long, which is shown but never read to
// her as something said.

type phoneCalls struct {
	mu   sync.Mutex
	byID map[string]*callMark
	// model is her 3D body, when not where the app keeps it (tests).
	model string
	// The model's tag, kept while the file is unchanged.
	tagFor string
	tag    string
}

// callMark is one call as the thread shows it. A call that loses its
// connection and comes back is the same call: its time adds up.
type callMark struct {
	at    time.Time
	spent time.Duration
	video bool
	event int64
	last  time.Time
}

// phoneCall is GET /api/call on the phone's listener. A browser sends its
// key in the address (a WebSocket cannot carry a header); the page must
// be the phone app itself, so no other site can open a call with it.
func (s *Server) phoneCall(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(r) {
		fail(w, http.StatusForbidden, "calls come only from the phone's own page")
		return
	}
	srv := websocket.Server{
		Handshake: func(*websocket.Config, *http.Request) error { return nil },
		Handler:   func(ws *websocket.Conn) { s.runCall(ws, true) },
	}
	srv.ServeHTTP(w, r)
}

// sameOrigin says whether the request came from a page of this listener.
func sameOrigin(r *http.Request) bool {
	u, err := url.Parse(r.Header.Get("Origin"))
	if err != nil || u.Host == "" {
		return false
	}
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	return u.Scheme == scheme && strings.EqualFold(u.Host, r.Host)
}

// phoneControl takes the phone's own messages.
func (c *call) phoneControl(m upMsg) {
	switch m.Type {
	case "call":
		c.mu.Lock()
		if c.callID == "" && m.Call != "" && len(m.Call) <= 64 {
			c.callID = m.Call
		}
		if m.Kind == "video" {
			c.video = true
		}
		c.mu.Unlock()
		if m.Kind == "video" {
			c.s.B.SetCall(true, true)
		}
	case "end":
		c.s.endPhoneCall(c)
		c.send(map[string]string{"type": "ended"})
	}
}

// endPhoneCall puts this connection's time into the call's mark, once.
func (s *Server) endPhoneCall(c *call) {
	c.mu.Lock()
	if c.recorded || c.callID == "" {
		c.mu.Unlock()
		return
	}
	c.recorded = true
	id, video, spent := c.callID, c.video, time.Since(c.opened)
	c.mu.Unlock()
	s.markCall(id, video, spent)
}

// markCall adds to the call's mark in the thread, or leaves one.
func (s *Server) markCall(id string, video bool, spent time.Duration) {
	s.calls.mu.Lock()
	defer s.calls.mu.Unlock()
	if s.calls.byID == nil {
		s.calls.byID = map[string]*callMark{}
	}
	for k, m := range s.calls.byID {
		if time.Since(m.last) > 12*time.Hour {
			delete(s.calls.byID, k)
		}
	}
	m := s.calls.byID[id]
	if m == nil {
		m = &callMark{at: s.B.Now().Add(-spent)}
		s.calls.byID[id] = m
	}
	m.spent += spent
	m.video = m.video || video
	m.last = time.Now()
	kind := "voice"
	if m.video {
		kind = "video"
	}
	secs := int(m.spent / time.Second)
	text := callText(kind, secs)
	meta, _ := json.Marshal(map[string]any{"call": kind, "seconds": secs})
	if m.event != 0 {
		s.B.S.SetEventText(m.event, text)
		s.B.S.SetEventMeta(m.event, meta)
		if ev, ok := s.B.S.GetEvent(m.event); ok {
			s.B.Bus.Publish("message", ev)
		}
		return
	}
	sess, ok := s.B.ChatSession()
	if !ok {
		sess = s.B.NewSession()
	}
	ev, err := s.B.S.AddEvent(store.Event{At: m.at, Kind: "call", Actor: s.B.Cfg.Get().UserName, Text: text, Meta: meta, SessionID: sess.ID})
	if err != nil {
		s.B.Log.Printf("call: could not keep the call in the thread: %v", err)
		return
	}
	m.event = ev.ID
	s.B.Bus.Publish("message", ev)
}

// callText is the call as the thread names it: "Voice call · 04:12".
func callText(kind string, secs int) string {
	name := "Voice call"
	if kind == "video" {
		name = "Video call"
	}
	if secs >= 3600 {
		return fmt.Sprintf("%s · %d:%02d:%02d", name, secs/3600, secs/60%60, secs%60)
	}
	return fmt.Sprintf("%s · %02d:%02d", name, secs/60, secs%60)
}

// ---------- her body, for a video call ----------

// herModelPath finds her 3D model where the app keeps it, beside the
// core's own folder in the project, or next to the core when packaged.
func (s *Server) herModelPath() string {
	if s.calls.model != "" {
		return s.calls.model
	}
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	if real, err := filepath.EvalSymlinks(exe); err == nil {
		exe = real
	}
	dir := filepath.Dir(exe)
	// The outfit she wears now, then the one she has always worn.
	files := []string{"nova.vrm"}
	if s.B != nil {
		if f := strings.TrimPrefix(s.B.OutfitFile(), "./"); f != "" && f != "nova.vrm" {
			files = []string{f, "nova.vrm"}
		}
	}
	for _, f := range files {
		for _, p := range []string{
			filepath.Join(dir, "..", "..", "app", "dist", f),
			filepath.Join(dir, "..", "..", "app", "public", f),
			filepath.Join(dir, f),
		} {
			if st, err := os.Stat(p); err == nil && !st.IsDir() {
				return p
			}
		}
	}
	return ""
}

// herModel hands the paired phone her body. It is tagged by its contents,
// so the phone keeps its copy and fetches it again only when it changed.
func (s *Server) herModel(w http.ResponseWriter, r *http.Request) {
	path := s.herModelPath()
	f, err := os.Open(path)
	if err != nil {
		fail(w, 404, "her model is not on this Mac")
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		fail(w, 500, err.Error())
		return
	}
	stamp := fmt.Sprintf("%s|%d|%d", path, st.Size(), st.ModTime().UnixNano())
	s.calls.mu.Lock()
	tag := s.calls.tag
	if s.calls.tagFor != stamp {
		h := sha256.New()
		if _, err := io.Copy(h, f); err != nil {
			s.calls.mu.Unlock()
			fail(w, 500, err.Error())
			return
		}
		tag = `"` + hex.EncodeToString(h.Sum(nil)[:12]) + `"`
		s.calls.tagFor, s.calls.tag = stamp, tag
	}
	s.calls.mu.Unlock()
	w.Header().Set("Content-Type", "model/gltf-binary")
	w.Header().Set("ETag", tag)
	http.ServeContent(w, r, "", time.Time{}, f)
}
