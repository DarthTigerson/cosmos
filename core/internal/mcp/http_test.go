package mcp

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

// fakeServer is a small MCP server over Streamable HTTP. It records the
// headers it was sent and can answer as an event stream.
type fakeServer struct {
	mu       sync.Mutex
	token    string
	events   bool
	sessions []string // Mcp-Session-Id on each request
	methods  []string
	notified int
	dropAt   int // after this many requests the session is forgotten (0 = never)
	seen     int
}

func (f *fakeServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if r.Method == http.MethodDelete {
		w.WriteHeader(http.StatusOK)
		return
	}
	if f.token != "" && r.Header.Get("Authorization") != "Bearer "+f.token {
		http.Error(w, "no", http.StatusUnauthorized)
		return
	}
	body, _ := io.ReadAll(r.Body)
	var m message
	json.Unmarshal(body, &m)
	f.seen++
	f.sessions = append(f.sessions, r.Header.Get("Mcp-Session-Id"))
	f.methods = append(f.methods, m.Method)
	if f.dropAt > 0 && f.seen > f.dropAt {
		http.Error(w, "unknown session", http.StatusNotFound)
		return
	}
	if m.ID == nil {
		f.notified++
		w.WriteHeader(http.StatusAccepted)
		return
	}
	var result any
	switch m.Method {
	case "initialize":
		w.Header().Set("Mcp-Session-Id", "abc123")
		result = map[string]any{"protocolVersion": "2025-03-26"}
	case "tools/list":
		result = map[string]any{"tools": []map[string]any{
			{"name": "list_things", "description": "lists", "inputSchema": map[string]any{"type": "object"}},
			{"name": "change_thing", "description": "changes", "inputSchema": map[string]any{"type": "object"}},
			{"name": "snap", "description": "a picture", "inputSchema": map[string]any{"type": "object"}},
		}}
	case "tools/call":
		params, _ := m.Params.(map[string]any)
		if params["name"] == "snap" {
			result = map[string]any{"content": []map[string]any{
				{"type": "image", "data": "aGVsbG8=", "mimeType": "image/png"},
				{"type": "text", "text": "took it"},
			}}
		} else if params["name"] == "change_thing" {
			result = map[string]any{"isError": true, "content": []map[string]any{{"type": "text", "text": "nope"}}}
		} else {
			result = map[string]any{"content": []map[string]any{{"type": "text", "text": "things"}}}
		}
	}
	raw, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": *m.ID, "result": result})
	if f.events {
		w.Header().Set("Content-Type", "text/event-stream")
		// A notification comes first; it must be skipped.
		io.WriteString(w, "event: message\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/message\"}\n\n")
		io.WriteString(w, "event: message\ndata: "+string(raw)+"\n\n")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Write(raw)
}

func syncOne(t *testing.T, f *fakeServer, allow bool) (*Manager, *httptest.Server) {
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	m := NewManager()
	t.Cleanup(m.Stop)
	m.Sync([]Server{{Name: "web", URL: srv.URL, Token: f.token, Enabled: true, AllowChanges: allow}})
	return m, srv
}

func TestHTTPLifecycleAndSession(t *testing.T) {
	f := &fakeServer{token: "s3cret"}
	m, _ := syncOne(t, f, false)
	st := m.Status("web")
	if !st.Running || len(st.Tools) != 3 {
		t.Fatalf("status = %+v", st)
	}
	out, err := m.Call(context.Background(), "mcp.web.list_things", nil)
	if err != nil || out != "things" {
		t.Fatalf("call = %q, %v", out, err)
	}
	if f.notified != 1 {
		t.Errorf("notifications sent = %d, want 1", f.notified)
	}
	want := []string{"initialize", "notifications/initialized", "tools/list", "tools/call"}
	if strings.Join(f.methods, ",") != strings.Join(want, ",") {
		t.Errorf("methods = %v", f.methods)
	}
	if f.sessions[0] != "" || f.sessions[1] != "abc123" || f.sessions[3] != "abc123" {
		t.Errorf("session ids sent = %v", f.sessions)
	}
	// A tool that changes things is held back until changes are allowed.
	if _, err := m.Call(context.Background(), "mcp.web.change_thing", nil); err == nil {
		t.Error("a changing tool ran without permission")
	}
}

func TestHTTPToolErrorAndEventStream(t *testing.T) {
	f := &fakeServer{events: true}
	m, _ := syncOne(t, f, true)
	if out, err := m.Call(context.Background(), "mcp.web.list_things", nil); err != nil || out != "things" {
		t.Fatalf("event stream call = %q, %v", out, err)
	}
	_, err := m.Call(context.Background(), "mcp.web.change_thing", nil)
	if err == nil || err.Error() != "nope" {
		t.Errorf("isError result = %v", err)
	}
}

func TestHTTPWrongTokenIsReported(t *testing.T) {
	f := &fakeServer{token: "right"}
	srv := httptest.NewServer(f)
	defer srv.Close()
	m := NewManager()
	defer m.Stop()
	m.Sync([]Server{{Name: "web", URL: srv.URL, Token: "wrong", Enabled: true}})
	st := m.Status("web")
	if st.Running || !strings.Contains(st.Error, "token") {
		t.Errorf("status = %+v", st)
	}
}

func TestHTTPUnreachable(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	url := srv.URL
	srv.Close()
	m := NewManager()
	defer m.Stop()
	m.Sync([]Server{{Name: "web", URL: url, Enabled: true}})
	if st := m.Status("web"); st.Running || st.Error == "" {
		t.Errorf("status = %+v", st)
	}
}

func TestHTTPDroppedSessionRestartsOnSync(t *testing.T) {
	f := &fakeServer{dropAt: 4}
	srv := httptest.NewServer(f)
	defer srv.Close()
	m := NewManager()
	defer m.Stop()
	servers := []Server{{Name: "web", URL: srv.URL, Enabled: true}}
	m.Sync(servers)
	if _, err := m.Call(context.Background(), "mcp.web.list_things", nil); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Call(context.Background(), "mcp.web.list_things", nil); err == nil {
		t.Fatal("expected the dropped session to fail the call")
	}
	// The server remembers nothing now; a fresh connection works again.
	f.mu.Lock()
	f.dropAt, f.seen = 0, 0
	f.mu.Unlock()
	m.Sync(servers)
	if out, err := m.Call(context.Background(), "mcp.web.list_things", nil); err != nil || out != "things" {
		t.Errorf("after sync: %q, %v", out, err)
	}
}

func TestHTTPChangedAddressIsRestarted(t *testing.T) {
	f := &fakeServer{}
	m, srv := syncOne(t, f, false)
	g := &fakeServer{}
	other := httptest.NewServer(g)
	defer other.Close()
	m.Sync([]Server{{Name: "web", URL: other.URL, Enabled: true}})
	if g.seen == 0 {
		t.Error("the new address was never contacted")
	}
	_ = srv
	m.Sync([]Server{{Name: "web", URL: other.URL, Enabled: false}})
	if m.Status("web").Running {
		t.Error("a switched-off server kept running")
	}
}

func TestToolPicturesAreKept(t *testing.T) {
	m, _ := syncOne(t, &fakeServer{}, true)
	res, err := m.CallResult(context.Background(), "mcp.web.snap", nil)
	if err != nil || res.Text != "took it" || len(res.Images) != 1 || res.Images[0].MimeType != "image/png" || res.Images[0].Data != "aGVsbG8=" {
		t.Fatalf("result = %+v, %v", res, err)
	}
	// The plain call still gives just the words.
	if out, _ := m.Call(context.Background(), "mcp.web.snap", nil); out != "took it" {
		t.Errorf("call = %q", out)
	}
}
