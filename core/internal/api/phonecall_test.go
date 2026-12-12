package api

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"golang.org/x/net/websocket"

	"cosmos/core/internal/llm"
	"cosmos/core/internal/store"
	"cosmos/core/internal/voice"
)

// dialCall opens a call on the phone's listener as a page from origin.
func (r *phoneRig) dialCall(t *testing.T, key, origin string) (*websocket.Conn, error) {
	t.Helper()
	addr := "ws" + strings.TrimPrefix(r.phone.URL, "http") + "/api/call"
	if key != "" {
		addr += "?key=" + key
	}
	cfg, err := websocket.NewConfig(addr, origin)
	if err != nil {
		t.Fatal(err)
	}
	return websocket.DialConfig(cfg)
}

// next reads the call's next text message of the given type.
func next(t *testing.T, ws *websocket.Conn, kind string) map[string]any {
	t.Helper()
	ws.SetReadDeadline(time.Now().Add(5 * time.Second))
	for {
		var raw []byte
		if err := websocket.Message.Receive(ws, &raw); err != nil {
			t.Fatalf("waiting for %q: %v", kind, err)
		}
		var m map[string]any
		if json.Unmarshal(raw, &m) == nil && m["type"] == kind {
			return m
		}
	}
}

func TestPhoneCallNeedsTheKeyAndItsOwnPage(t *testing.T) {
	r := newPhoneRig(t)
	_, key := r.pair(t, r.code(t))
	own := r.phone.URL
	if _, err := r.dialCall(t, "", own); err == nil {
		t.Error("a call without the key was taken")
	}
	if _, err := r.dialCall(t, "phone-wrong", own); err == nil {
		t.Error("a call with a wrong key was taken")
	}
	for _, origin := range []string{"https://evil.example", "http://evil.example", strings.Replace(own, "http://", "https://", 1)} {
		if _, err := r.dialCall(t, key, origin); err == nil {
			t.Errorf("a call from %s was taken", origin)
		}
	}
	ws, err := r.dialCall(t, key, own)
	if err != nil {
		t.Fatalf("a call from the phone's own page: %v", err)
	}
	defer ws.Close()
	next(t, ws, "ready")
	// The desk's call still takes only the app's token.
	if res, _ := r.do(t, "GET", "/api/call", key, ""); res.StatusCode != 401 {
		t.Errorf("phone key on the desk's call: %d, want 401", res.StatusCode)
	}
}

func TestPhoneCallSkipsTheNameGate(t *testing.T) {
	r := newPhoneRig(t)
	_, key := r.pair(t, r.code(t))
	ws, err := r.dialCall(t, key, r.phone.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	next(t, ws, "ready")
	// Asking to wait for her name changes nothing on the phone.
	websocket.JSON.Send(ws, map[string]any{"type": "mode", "by_name": true})
	websocket.JSON.Send(ws, map[string]any{"type": "her", "speaking": true})
	var c *call
	waitFor(t, "the phone's call", func() bool {
		r.s.callMu.Lock()
		defer r.s.callMu.Unlock()
		if r.s.current == nil {
			return false
		}
		c = r.s.current
		c.mu.Lock()
		defer c.mu.Unlock()
		return c.herSpeaking
	})
	c.mu.Lock()
	byName, phone := c.byName, c.phone
	needName := c.byName && !c.inWindow()
	c.mu.Unlock()
	if byName || !phone || needName {
		t.Fatalf("phone call: byName=%v phone=%v needName=%v", byName, phone, needName)
	}
	// Speaking over her stops her at once: no voiceprint is asked.
	c.confirmed(nil)
	next(t, ws, "cut")
	// What he says without her name is answered.
	gate := voice.Gate{ByName: byName}
	if v := gate.Decide(voice.Said{Words: "what should we cook tonight", Who: "you"}); v != voice.Answer {
		t.Errorf("verdict %q, want answer", v)
	}
}

func TestDeskCallStillWaitsForHerName(t *testing.T) {
	r := newPhoneRig(t)
	c := &call{s: r.s, byName: true, out: make(chan any, 4), hers: map[string]bool{}, timings: map[int64]*timing{}}
	c.control([]byte(`{"type":"call","call":"x","kind":"video"}`))
	if c.callID != "" || c.video {
		t.Error("the desk's call took the phone's messages")
	}
	if !c.byName || c.phone {
		t.Error("the desk's call changed")
	}
}

func TestPhoneCallLeavesItsMarkButNotForHer(t *testing.T) {
	r := newPhoneRig(t)
	_, key := r.pair(t, r.code(t))
	call := func(kind string) {
		ws, err := r.dialCall(t, key, r.phone.URL)
		if err != nil {
			t.Fatal(err)
		}
		defer ws.Close()
		next(t, ws, "ready")
		websocket.JSON.Send(ws, map[string]any{"type": "call", "call": "c1", "kind": "voice"})
		if kind == "video" {
			websocket.JSON.Send(ws, map[string]any{"type": "call", "call": "c1", "kind": "video"})
		}
		websocket.JSON.Send(ws, map[string]any{"type": "end"})
		next(t, ws, "ended")
	}
	call("voice")
	marks := func() []store.Event {
		_, body := r.onPhone(t, "GET", "/api/today", key, "")
		var out struct{ Messages []store.Event }
		json.Unmarshal([]byte(body), &out)
		got := []store.Event{}
		for _, m := range out.Messages {
			if m.Kind == "call" {
				got = append(got, m)
			}
		}
		return got
	}
	got := marks()
	if len(got) != 1 || got[0].Text != "Voice call · 00:00" || !strings.Contains(string(got[0].Meta), `"call":"voice"`) || got[0].SessionID == 0 {
		t.Fatalf("after a voice call: %+v", got)
	}
	// The same call, back after its connection dropped and switched to
	// video, is one mark.
	call("video")
	got = marks()
	if len(got) != 1 || !strings.HasPrefix(got[0].Text, "Video call · ") || !strings.Contains(string(got[0].Meta), `"call":"video"`) {
		t.Fatalf("after carrying on by video: %+v", got)
	}
	// The desk reads it back too.
	_, body := r.do(t, "GET", "/api/sessions/"+strconv.FormatInt(got[0].SessionID, 10), "app-token", "")
	if !strings.Contains(body, `"kind":"call"`) {
		t.Errorf("the session read back has no call: %s", body)
	}

	// What he says next goes to her without the call in it.
	fake := &llm.Fake{Handlers: map[string]func(llm.Request) (string, error){
		"route":   func(llm.Request) (string, error) { return `{"intent":"chat","mode":"once","steps":[]}`, nil },
		"claims":  func(llm.Request) (string, error) { return `{"invented":""}`, nil },
		"summary": func(llm.Request) (string, error) { return "A call.", nil },
		"notice":  func(llm.Request) (string, error) { return `{"emotion":"calm","intensity":0.1,"touches":"","warmth":0,"energy":0,"confidence":0,"importance":1,"follow_up":{"text":"","reason":"","when":"none"},"resolved":[]}`, nil },
		"writer":  func(llm.Request) (string, error) { return "It was.", nil },
		"verify":  func(llm.Request) (string, error) { return `{"ok":true,"reason":""}`, nil },
		"capture": func(llm.Request) (string, error) { return `{"changes":[],"people":[]}`, nil },
	}}
	r.s.B.L = fake
	if res, body := r.onPhone(t, "POST", "/api/message", key, `{"text":"that was a nice talk"}`); res.StatusCode != 200 {
		t.Fatalf("message: %d %s", res.StatusCode, body)
	}
	r.s.B.Wait()
	if fake.CallsFor("writer") == 0 {
		t.Fatal("the writer was not asked")
	}
	for _, req := range fake.Calls {
		if req.Role != "writer" && req.Role != "route" {
			continue
		}
		raw, _ := json.Marshal([]any{req.System, req.Messages})
		if strings.Contains(string(raw), "Video call ·") || strings.Contains(string(raw), "Voice call ·") {
			t.Errorf("the call reached the %s as something said: %s", req.Role, raw)
		}
	}
}

func TestHerModelNeedsTheKeyAndIsKept(t *testing.T) {
	r := newPhoneRig(t)
	_, key := r.pair(t, r.code(t))
	r.s.calls.model = filepath.Join(t.TempDir(), "her.vrm")
	os.WriteFile(r.s.calls.model, []byte("glTF her body"), 0o600)
	if res, _ := r.onPhone(t, "GET", "/api/her.vrm", "", ""); res.StatusCode != 401 {
		t.Errorf("without the key: %d", res.StatusCode)
	}
	res, body := r.onPhone(t, "GET", "/api/her.vrm", key, "")
	tag := res.Header.Get("ETag")
	if res.StatusCode != 200 || body != "glTF her body" || tag == "" {
		t.Fatalf("model: %d %q %q", res.StatusCode, body, tag)
	}
	req, _ := http.NewRequest("GET", r.phone.URL+"/api/her.vrm", nil)
	req.Header.Set("Authorization", "Bearer "+key)
	req.Header.Set("If-None-Match", tag)
	again, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	again.Body.Close()
	if again.StatusCode != 304 {
		t.Errorf("unchanged model fetched again: %d", again.StatusCode)
	}
}

func TestPhonePageMayOpenItsCall(t *testing.T) {
	r := newPhoneRig(t)
	res, _ := r.onPhone(t, "GET", "/", "", "")
	host := strings.TrimPrefix(r.phone.URL, "http://")
	if csp := res.Header.Get("Content-Security-Policy"); !strings.Contains(csp, "connect-src 'self' blob: ws://"+host+";") || !strings.Contains(csp, "default-src 'self'") {
		t.Errorf("CSP = %q", csp)
	}
	for _, path := range []string{"/call.js", "/avatar.js", "/mic-worklet.js", "/vendor/three-vrm-r169-3.4.0.js", "/vendor/LICENSE-three.txt", "/vendor/LICENSE-three-vrm.txt"} {
		if res, _ := r.onPhone(t, "GET", path, "", ""); res.StatusCode != 200 {
			t.Errorf("%s: %d", path, res.StatusCode)
		}
	}
	if res, _ := r.onPhone(t, "GET", "/vendor/three-vrm-r169-3.4.0.js", "", ""); !strings.Contains(res.Header.Get("Cache-Control"), "immutable") {
		t.Errorf("vendor caching: %q", res.Header.Get("Cache-Control"))
	}
}

func TestCallText(t *testing.T) {
	for secs, want := range map[int]string{0: "Voice call · 00:00", 252: "Voice call · 04:12", 3725: "Voice call · 1:02:05"} {
		if got := callText("voice", secs); got != want {
			t.Errorf("%d: %q, want %q", secs, got, want)
		}
	}
	if got := callText("video", 61); got != "Video call · 01:01" {
		t.Errorf("video: %q", got)
	}
}
