package api

import (
	"bufio"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"cosmos/core/internal/brain"
	"cosmos/core/internal/config"
	"cosmos/core/internal/llm"
	"cosmos/core/internal/mcp"
	"cosmos/core/internal/store"
)

// bridgeRig is a core whose main model is an httptest server.
type bridgeRig struct {
	s        *Server
	front    *httptest.Server // the Bridge, as the coding tool sees it
	upstream *httptest.Server
	mu       sync.Mutex
	got      []map[string]any // each request the model server received
	running  atomic.Int32
	peak     atomic.Int32
	reply    func(w http.ResponseWriter, r *http.Request)
}

func newBridgeRig(t *testing.T) *bridgeRig {
	t.Helper()
	r := &bridgeRig{}
	r.upstream = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path == "/props" {
			io.WriteString(w, `{"default_generation_settings":{"n_ctx":32768}}`)
			return
		}
		var body map[string]any
		json.NewDecoder(req.Body).Decode(&body)
		r.mu.Lock()
		r.got = append(r.got, body)
		r.mu.Unlock()
		n := r.running.Add(1)
		for {
			p := r.peak.Load()
			if n <= p || r.peak.CompareAndSwap(p, n) {
				break
			}
		}
		defer r.running.Add(-1)
		if r.reply != nil {
			r.reply(w, req)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"hi"}}]}`)
	}))
	t.Cleanup(r.upstream.Close)

	st, err := store.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	cfg, _ := config.Load("")
	c := cfg.Get()
	c.CompanionName, c.UserName = "Clarke Two", "Sam"
	c.Main = config.Endpoint{BaseURL: r.upstream.URL + "/v1", Model: "real-model-q4"}
	c.BridgeKey = "cosmos-testkey"
	cfg.Set(c)
	b := brain.New(st, &llm.Fake{}, cfg)
	r.s = &Server{B: b, Token: "app-token", Addr: "127.0.0.1:7717"}
	r.front = httptest.NewServer(r.s.Handler())
	t.Cleanup(r.front.Close)
	return r
}

func (r *bridgeRig) do(t *testing.T, method, path, key, body string) (*http.Response, string) {
	t.Helper()
	req, _ := http.NewRequest(method, r.front.URL+path, strings.NewReader(body))
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	return res, string(raw)
}

func (r *bridgeRig) requests() []map[string]any {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]map[string]any{}, r.got...)
}

func TestBridgeNeedsItsOwnKey(t *testing.T) {
	r := newBridgeRig(t)
	for _, key := range []string{"", "wrong", "app-token"} {
		if res, _ := r.do(t, "GET", "/v1/models", key, ""); res.StatusCode != 401 {
			t.Errorf("key %q: status %d, want 401", key, res.StatusCode)
		}
		if res, _ := r.do(t, "POST", "/v1/chat/completions", key, `{"messages":[]}`); res.StatusCode != 401 {
			t.Errorf("key %q: chat status %d, want 401", key, res.StatusCode)
		}
	}
	if len(r.requests()) != 0 {
		t.Error("an unauthorised request reached the model")
	}
	if res, _ := r.do(t, "GET", "/v1/models", "cosmos-testkey", ""); res.StatusCode != 200 {
		t.Errorf("right key: %d", res.StatusCode)
	}
	// The bridge key does not open the app's API, and the app's token does not open the bridge.
	if res, _ := r.do(t, "GET", "/api/state", "cosmos-testkey", ""); res.StatusCode != 401 {
		t.Errorf("bridge key on /api: %d", res.StatusCode)
	}
	// With no key made, nothing gets in, not even an empty key.
	c := r.s.B.Cfg.Get()
	c.BridgeKey = ""
	r.s.B.Cfg.Set(c)
	if res, _ := r.do(t, "GET", "/v1/models", "", ""); res.StatusCode != 401 {
		t.Errorf("no key set: %d", res.StatusCode)
	}
}

func TestBridgeModelIDIsHerNameAndIsRewrittenUpstream(t *testing.T) {
	r := newBridgeRig(t)
	_, body := r.do(t, "GET", "/v1/models", "cosmos-testkey", "")
	var list struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	json.Unmarshal([]byte(body), &list)
	if len(list.Data) != 1 || list.Data[0].ID != "clarke-two" {
		t.Fatalf("models = %s", body)
	}
	res, out := r.do(t, "POST", "/v1/chat/completions", "cosmos-testkey", `{"model":"clarke-two","messages":[{"role":"user","content":"hello"}],"max_tokens":12345678901}`)
	if res.StatusCode != 200 || !strings.Contains(out, `"hi"`) {
		t.Fatalf("chat = %d %s", res.StatusCode, out)
	}
	got := r.requests()
	if len(got) != 1 || got[0]["model"] != "real-model-q4" {
		t.Errorf("the model server was asked for %v", got)
	}
	// What she is called follows her settings.
	if modelSlug("Nova") != "nova" || modelSlug("  Ada  Lovelace! ") != "ada-lovelace" || modelSlug("!!!") != "companion" {
		t.Error("slug")
	}
}

func TestBridgePassesStreamsAndToolCallsThroughUnchanged(t *testing.T) {
	r := newBridgeRig(t)
	first := `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"read_file","arguments":"{\"path\":\"a\"}"}}]}}]}`
	second := `data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":5}}`
	proceed := make(chan struct{})
	r.reply = func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, first+"\n\n")
		w.(http.Flusher).Flush()
		<-proceed
		io.WriteString(w, second+"\n\ndata: [DONE]\n\n")
	}
	body := `{"model":"clarke-two","stream":true,"stream_options":{"include_usage":true},"tools":[{"type":"function","function":{"name":"read_file","parameters":{"type":"object"}}}],"messages":[{"role":"user","content":"go"}]}`
	req, _ := http.NewRequest("POST", r.front.URL+"/v1/chat/completions", strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer cosmos-testkey")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if !strings.HasPrefix(res.Header.Get("Content-Type"), "text/event-stream") {
		t.Errorf("content type = %q", res.Header.Get("Content-Type"))
	}
	// The first piece arrives while the model is still writing.
	br := bufio.NewReader(res.Body)
	line, _ := br.ReadString('\n')
	if strings.TrimSpace(line) != first {
		t.Errorf("first line = %q", line)
	}
	close(proceed)
	rest, _ := io.ReadAll(br)
	if !strings.Contains(string(rest), second) || !strings.Contains(string(rest), "[DONE]") {
		t.Errorf("rest = %q", rest)
	}
	got := r.requests()[0]
	if got["stream"] != true || got["stream_options"] == nil || got["tools"] == nil {
		t.Errorf("the request was changed on the way: %v", got)
	}
}

func TestBridgeTakesTurnsWithHerAndWithItself(t *testing.T) {
	r := newBridgeRig(t)
	// She is busy: the model is held.
	release, err := r.s.B.TakeModel(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	r.reply = func(w http.ResponseWriter, req *http.Request) {
		time.Sleep(60 * time.Millisecond)
		io.WriteString(w, `{"choices":[]}`)
	}
	var wg sync.WaitGroup
	for i := 0; i < 3; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r.do(t, "POST", "/v1/chat/completions", "cosmos-testkey", `{"messages":[{"role":"user","content":"x"}]}`)
		}()
	}
	time.Sleep(200 * time.Millisecond)
	if n := len(r.requests()); n != 0 {
		t.Fatalf("%d requests reached the model while she held it", n)
	}
	release()
	wg.Wait()
	if n := len(r.requests()); n != 3 {
		t.Errorf("requests = %d, want 3", n)
	}
	if r.peak.Load() != 1 {
		t.Errorf("%d generations ran at once on the main model", r.peak.Load())
	}
}

func TestBridgeWhileAsleep(t *testing.T) {
	r := newBridgeRig(t)
	r.s.B.S.Set("state", "asleep")
	res, out := r.do(t, "POST", "/v1/chat/completions", "cosmos-testkey", `{"messages":[]}`)
	if res.StatusCode != 503 || !strings.Contains(out, "asleep") {
		t.Errorf("status %d: %s", res.StatusCode, out)
	}
	if len(r.requests()) != 0 {
		t.Error("the model was used while she slept")
	}
}

func TestBridgeBringsWhatSheLearned(t *testing.T) {
	r := newBridgeRig(t)
	r.s.B.S.AddPracticeLesson(store.PracticeLesson{RunID: 4, Repo: "/code/shop", Text: "Sam on shop: Add a failing test before changing parse_price()", Source: "user", CreatedAt: time.Now()})
	r.s.B.S.AddPracticeLesson(store.PracticeLesson{RunID: 5, Repo: "/code/shop", Text: "shop: Rename helper — its check (make test) failed at first and passed only after a fix.", Source: "check", CreatedAt: time.Now()})

	ask := func(body string) map[string]any {
		before := len(r.requests())
		r.do(t, "POST", "/v1/chat/completions", "cosmos-testkey", body)
		got := r.requests()
		if len(got) != before+1 {
			t.Fatal("no request reached the model")
		}
		return got[len(got)-1]
	}
	// With a system message of its own, the note joins it, first.
	got := ask(`{"messages":[{"role":"system","content":"You are a coding agent."},{"role":"user","content":"Please change parse_price to handle commas"}]}`)
	msgs := got["messages"].([]any)
	if len(msgs) != 2 {
		t.Fatalf("messages = %v", msgs)
	}
	sys := msgs[0].(map[string]any)["content"].(string)
	for _, want := range []string{"Clarke Two has learned", "Sam's reviews", "Add a failing test before changing parse_price()", "(Sam's review)", "You are a coding agent."} {
		if !strings.Contains(sys, want) {
			t.Errorf("system message lacks %q:\n%s", want, sys)
		}
	}
	if strings.Index(sys, "Add a failing test") > strings.Index(sys, "You are a coding agent.") {
		t.Error("the note should come before the tool's own instructions")
	}
	// Without one, the note is a system message of its own, in front.
	got = ask(`{"messages":[{"role":"user","content":"parse_price is wrong"}]}`)
	msgs = got["messages"].([]any)
	if len(msgs) != 2 || msgs[0].(map[string]any)["role"] != "system" {
		t.Errorf("messages = %v", msgs)
	}
	// An unrelated request from nowhere near that project gets nothing, and so does a switched-off Bridge.
	got = ask(`{"messages":[{"role":"user","content":"What is the capital of Portugal?"}]}`)
	if len(got["messages"].([]any)) != 1 {
		t.Errorf("an unrelated request was given lessons: %v", got["messages"])
	}
	c := r.s.B.Cfg.Get()
	c.BridgeLessons = false
	r.s.B.Cfg.Set(c)
	got = ask(`{"messages":[{"role":"user","content":"parse_price is wrong"}]}`)
	if len(got["messages"].([]any)) != 1 {
		t.Errorf("lessons were added with the switch off: %v", got["messages"])
	}
	// Using a lesson counts.
	lessons, _ := r.s.B.PracticeLessons(false)
	used := 0
	for _, l := range lessons {
		used += l.UsedCount
	}
	if used == 0 {
		t.Error("used_count did not move")
	}
}

func TestBridgeProps(t *testing.T) {
	r := newBridgeRig(t)
	res, out := r.do(t, "GET", "/props", "cosmos-testkey", "")
	if res.StatusCode != 200 || !strings.Contains(out, "32768") {
		t.Errorf("props = %d %s", res.StatusCode, out)
	}
	if res, _ := r.do(t, "GET", "/props", "", ""); res.StatusCode != 401 {
		t.Errorf("props without a key: %d", res.StatusCode)
	}
}

func TestBridgeListenerServesOnlyTheBridgeRoutes(t *testing.T) {
	r := newBridgeRig(t)
	extra := httptest.NewServer(r.s.bridgeHandler())
	defer extra.Close()
	for _, path := range []string{"/api/state", "/api/config", "/api/connect", "/api/health"} {
		res, err := http.Get(extra.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != 404 {
			t.Errorf("%s on the extra listener: %d, want 404", path, res.StatusCode)
		}
	}
	req, _ := http.NewRequest("GET", extra.URL+"/v1/models", nil)
	req.Header.Set("Authorization", "Bearer cosmos-testkey")
	if res, _ := http.DefaultClient.Do(req); res.StatusCode != 200 {
		t.Errorf("/v1/models on the extra listener: %d", res.StatusCode)
	}
}

func TestBridgeListenAddressIsChecked(t *testing.T) {
	for _, bad := range []string{"127.0.0.1", "0.0.0.0:7718", "10.255.255.254", "not-an-ip", "::1"} {
		if _, err := bridgeListenAddress(bad); err == nil {
			t.Errorf("%q was accepted", bad)
		}
	}
	if got, err := bridgeListenAddress(""); got != "" || err != nil {
		t.Errorf("empty = %q, %v", got, err)
	}
	if addrs := localAddresses(); len(addrs) > 0 {
		got, err := bridgeListenAddress(addrs[0].IP)
		if err != nil || got != addrs[0].IP+":"+bridgeDefaultPort {
			t.Errorf("own address = %q, %v", got, err)
		}
	}
}

func TestExtraListenerStartsMovesAndStops(t *testing.T) {
	addrs := localAddresses()
	if len(addrs) == 0 {
		t.Skip("this computer has no non-loopback IPv4 address")
	}
	r := newBridgeRig(t)
	defer r.s.StopBridgeListener()
	c := r.s.B.Cfg.Get()
	c.ListenBridge = addrs[0].IP + ":0"
	r.s.B.Cfg.Set(c)
	r.s.ApplyBridgeListener()
	r.s.extraMu.Lock()
	on, errText := r.s.extraOn, r.s.extraErr
	r.s.extraMu.Unlock()
	if on == "" || errText != "" {
		t.Fatalf("listener = %q, error %q", on, errText)
	}
	c.ListenBridge = ""
	r.s.B.Cfg.Set(c)
	r.s.ApplyBridgeListener()
	if r.s.extraOn != "" {
		t.Error("the listener was not stopped")
	}
}

func TestConnectScreenKeyAndLastUsed(t *testing.T) {
	r := newBridgeRig(t)
	c := r.s.B.Cfg.Get()
	c.BridgeKey = ""
	r.s.B.Cfg.Set(c)
	view := func(method, path, body string) map[string]any {
		req, _ := http.NewRequest(method, r.front.URL+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer app-token")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var out map[string]any
		json.NewDecoder(res.Body).Decode(&out)
		return out
	}
	first := view("GET", "/api/connect", "")
	key, _ := first["key"].(string)
	if !strings.HasPrefix(key, "cosmos-") || len(key) < 30 {
		t.Fatalf("key = %q", key)
	}
	if again := view("GET", "/api/connect", ""); again["key"] != key {
		t.Error("the key changed on a second look")
	}
	if first["model"] != "clarke-two" || first["local_endpoint"] != "http://127.0.0.1:7717/v1" || first["last_used"] != "" {
		t.Errorf("view = %v", first)
	}
	if renewed := view("POST", "/api/connect/key", ""); renewed["key"] == key {
		t.Error("the key was not renewed")
	}
	// The old key stops working at once; the new one works and is noted as used.
	if res, _ := r.do(t, "GET", "/v1/models", key, ""); res.StatusCode != 401 {
		t.Errorf("old key: %d", res.StatusCode)
	}
	newKey := view("GET", "/api/connect", "")["key"].(string)
	r.do(t, "GET", "/v1/models", newKey, "")
	if last := view("GET", "/api/connect", "")["last_used"]; last == "" {
		t.Error("last use was not recorded")
	}
	// A settings page that was open before cannot bring the old key back.
	cfgReq, _ := http.NewRequest("GET", r.front.URL+"/api/config", nil)
	cfgReq.Header.Set("Authorization", "Bearer app-token")
	res, _ := http.DefaultClient.Do(cfgReq)
	var stale config.Config
	json.NewDecoder(res.Body).Decode(&stale)
	res.Body.Close()
	stale.BridgeKey = key
	raw, _ := json.Marshal(stale)
	put, _ := http.NewRequest("PUT", r.front.URL+"/api/config", strings.NewReader(string(raw)))
	put.Header.Set("Authorization", "Bearer app-token")
	http.DefaultClient.Do(put)
	if got := r.s.B.Cfg.Get().BridgeKey; got != newKey {
		t.Errorf("a settings save changed the bridge key to %q", got)
	}
	// The lessons switch.
	if v := view("PUT", "/api/connect", `{"lessons":false}`); v["lessons"] != false {
		t.Errorf("lessons = %v", v["lessons"])
	}
	if bad := view("PUT", "/api/connect", `{"listen":"127.0.0.1"}`); bad["error"] == nil {
		t.Errorf("a loopback listen address was accepted: %v", bad)
	}
}

// universeStub is a tiny MCP server for the Connect screen's Universe section.
func universeStub(t *testing.T, tools []string, token string) *httptest.Server {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if token != "" && r.Header.Get("Authorization") != "Bearer "+token {
			http.Error(w, "no", 401)
			return
		}
		var m struct {
			ID     *int64 `json:"id"`
			Method string `json:"method"`
		}
		json.NewDecoder(r.Body).Decode(&m)
		if m.ID == nil {
			w.WriteHeader(202)
			return
		}
		var result any = map[string]any{}
		if m.Method == "tools/list" {
			list := []map[string]any{}
			for _, n := range tools {
				list = append(list, map[string]any{"name": n, "inputSchema": map[string]any{"type": "object"}})
			}
			result = map[string]any{"tools": list}
		}
		json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": *m.ID, "result": result})
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestConnectScreenUniverse(t *testing.T) {
	r := newBridgeRig(t)
	r.s.B.MCP = mcp.NewManager()
	t.Cleanup(r.s.B.MCP.Stop)
	post := func(path, body string) map[string]any {
		req, _ := http.NewRequest("POST", r.front.URL+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer app-token")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var out map[string]any
		json.NewDecoder(res.Body).Decode(&out)
		return out
	}
	stub := universeStub(t, []string{"universe_create", "universe_exec", "universe_read_file", "universe_write_file", "universe_destroy"}, "sekret")

	// Test says whether it works, without saving anything.
	if out := post("/api/connect/universe/test", `{"url":"`+stub.URL+`","token":"wrong"}`); out["ok"] != false || !strings.Contains(out["error"].(string), "token") {
		t.Errorf("test with a wrong token = %v", out)
	}
	if out := post("/api/connect/universe/test", `{"url":"`+stub.URL+`","token":"sekret"}`); out["ok"] != true || out["tools"] != float64(5) {
		t.Errorf("test = %v", out)
	}
	if len(r.s.B.Cfg.Get().MCPServers) != 0 {
		t.Error("testing saved the server")
	}
	short := universeStub(t, []string{"universe_create"}, "")
	if out := post("/api/connect/universe/test", `{"url":"`+short.URL+`"}`); out["ok"] != false || len(out["missing"].([]any)) == 0 {
		t.Errorf("a server without the practice tools passed: %v", out)
	}
	// Save writes the HTTP server config under the practice server's name, and connects.
	v := post("/api/connect/universe", `{"url":"`+stub.URL+`","token":"sekret"}`)
	if v["name"] != "universe" || v["connected"] != true || v["has_token"] != true || v["tools"] != float64(5) {
		t.Errorf("saved = %v", v)
	}
	servers := r.s.B.Cfg.Get().MCPServers
	if len(servers) != 1 || servers[0].URL != stub.URL || servers[0].Token != "sekret" || !servers[0].AllowChanges || !servers[0].Enabled {
		t.Errorf("servers = %+v", servers)
	}
	// Saving again with no token keeps the one saved; the token is never sent back.
	v = post("/api/connect/universe", `{"url":"`+stub.URL+`"}`)
	if v["connected"] != true || r.s.B.Cfg.Get().MCPServers[0].Token != "sekret" {
		t.Errorf("re-save = %v", v)
	}
	if _, has := v["token"]; has {
		t.Error("the token was sent back")
	}
	if bad := post("/api/connect/universe", `{"url":"ftp://x"}`); bad["error"] == nil {
		t.Errorf("a bad address was accepted: %v", bad)
	}
}
