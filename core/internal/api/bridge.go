package api

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"sort"
	"strings"
	"time"

	"cosmos/core/internal/brain"
	"cosmos/core/internal/mcp"
)

// The Bridge: her main model offered under /v1 as an ordinary
// OpenAI-style server, so the user's coding tools can use it. It has its
// own key, separate from the app's token, and takes turns with her.

const (
	bridgeDefaultPort = "7718"
	bridgeBodyLimit   = 64 << 20
)

func bridgeError(w http.ResponseWriter, status int, kind, msg string) {
	writeJSON(w, status, map[string]any{"error": map[string]any{"message": msg, "type": kind}})
}

// modelSlug is the name her model goes by outside: her own name, lower
// case, with anything but letters and digits turned into dashes.
func modelSlug(name string) string {
	var sb strings.Builder
	dash := true
	for _, r := range strings.ToLower(name) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			sb.WriteRune(r)
			dash = false
		} else if !dash {
			sb.WriteByte('-')
			dash = true
		}
	}
	if slug := strings.Trim(sb.String(), "-"); slug != "" {
		return slug
	}
	return "companion"
}

// bridgeRoutes registers the routes the Bridge answers, on the main
// listener and on the extra one.
func (s *Server) bridgeRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/models", s.bridgeAuth(s.bridgeModels))
	mux.HandleFunc("POST /v1/chat/completions", s.bridgeAuth(s.bridgeChat))
	// llama.cpp tells how long a prompt may be here; vIDE asks for it.
	mux.HandleFunc("GET /props", s.bridgeAuth(s.bridgeProps))
}

// bridgeHandler is the extra listener's handler: the Bridge's routes and
// nothing else.
func (s *Server) bridgeHandler() http.Handler {
	mux := http.NewServeMux()
	s.bridgeRoutes(mux)
	return mux
}

func (s *Server) bridgeAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		got, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		key := s.B.Cfg.Get().BridgeKey
		// With no key made yet nothing gets in: an empty key must not match
		// an empty header.
		if key == "" || subtle.ConstantTimeCompare([]byte(got), []byte(key)) != 1 {
			bridgeError(w, http.StatusUnauthorized, "invalid_api_key", "missing or wrong key")
			return
		}
		s.B.S.Set("bridge_last_used", s.B.Now().Format(time.RFC3339))
		next(w, r)
	}
}

func (s *Server) bridgeModels(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, map[string]any{"object": "list", "data": []map[string]any{{
		"id": modelSlug(s.B.Cfg.Get().CompanionName), "object": "model", "created": 0, "owned_by": "cosmos",
	}}})
}

func (s *Server) bridgeProps(w http.ResponseWriter, r *http.Request) {
	ep := s.B.Cfg.Get().Tier("main")
	base := strings.TrimSuffix(strings.TrimRight(ep.BaseURL, "/"), "/v1")
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/props", nil)
	if err != nil {
		bridgeError(w, 404, "not_found", "no props")
		return
	}
	if ep.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+ep.APIKey)
	}
	res, err := s.bridgeCli.Do(req)
	if err != nil || res.StatusCode != 200 {
		if res != nil {
			res.Body.Close()
		}
		bridgeError(w, 404, "not_found", "the model server does not say")
		return
	}
	defer res.Body.Close()
	w.Header().Set("Content-Type", "application/json")
	io.Copy(w, io.LimitReader(res.Body, 1<<20))
}

// lastUserText is what the latest messages from the user say, for finding
// the lessons that bear on them.
func lastUserText(messages []any) string {
	var parts []string
	for i := len(messages) - 1; i >= 0 && len(parts) < 2; i-- {
		m, _ := messages[i].(map[string]any)
		if m["role"] != "user" {
			continue
		}
		switch c := m["content"].(type) {
		case string:
			parts = append(parts, c)
		case []any:
			for _, p := range c {
				if pm, ok := p.(map[string]any); ok {
					if t, ok := pm["text"].(string); ok {
						parts = append(parts, t)
					}
				}
			}
		}
	}
	text := strings.Join(parts, "\n")
	if r := []rune(text); len(r) > 1500 {
		text = string(r[:1500])
	}
	return text
}

// withLessons puts a note in front of the request: in its system message
// when it has one (some chat templates take only one, first), else as a
// new one.
func withLessons(messages []any, note string) []any {
	if note == "" {
		return messages
	}
	if len(messages) > 0 {
		if first, ok := messages[0].(map[string]any); ok && first["role"] == "system" {
			if text, ok := first["content"].(string); ok {
				first["content"] = note + "\n\n" + text
				return messages
			}
		}
	}
	return append([]any{map[string]any{"role": "system", "content": note}}, messages...)
}

func (s *Server) bridgeChat(w http.ResponseWriter, r *http.Request) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, bridgeBodyLimit))
	if err != nil {
		bridgeError(w, 400, "invalid_request_error", "unreadable request: "+err.Error())
		return
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber() // numbers are passed on exactly as they came
	var req map[string]any
	if err := dec.Decode(&req); err != nil {
		bridgeError(w, 400, "invalid_request_error", "unreadable request: "+err.Error())
		return
	}
	cfg := s.B.Cfg.Get()
	if messages, ok := req["messages"].([]any); ok && cfg.BridgeLessons {
		req["messages"] = withLessons(messages, s.B.BridgeLessons(r.Context(), lastUserText(messages)))
	}

	// Her own work goes first; this waits for the model like a background job.
	release, err := s.B.TakeModel(r.Context())
	if err != nil {
		if errors.Is(err, brain.ErrAsleep) {
			bridgeError(w, 503, "unavailable", err.Error())
		}
		return // the caller went away
	}
	defer release()
	ep := cfg.Tier("main")
	if s.B.Prepare != nil {
		tier, done, err := s.B.Prepare(r.Context(), "main")
		if err != nil {
			bridgeError(w, 503, "unavailable", "the model server is not available: "+err.Error())
			return
		}
		defer done()
		ep = cfg.Tier(tier)
	}
	if ep.BaseURL == "" {
		bridgeError(w, 503, "unavailable", "no model endpoint configured")
		return
	}
	req["model"] = ep.Model
	body, err := json.Marshal(req)
	if err != nil {
		bridgeError(w, 400, "invalid_request_error", err.Error())
		return
	}
	up, err := http.NewRequestWithContext(r.Context(), http.MethodPost, strings.TrimRight(ep.BaseURL, "/")+"/chat/completions", bytes.NewReader(body))
	if err != nil {
		bridgeError(w, 500, "server_error", err.Error())
		return
	}
	up.Header.Set("Content-Type", "application/json")
	if ep.APIKey != "" {
		up.Header.Set("Authorization", "Bearer "+ep.APIKey)
	}
	res, err := s.bridgeCli.Do(up)
	if err != nil {
		if r.Context().Err() == nil {
			bridgeError(w, 502, "server_error", "the model server did not answer: "+err.Error())
		}
		return
	}
	defer res.Body.Close()
	for _, h := range []string{"Content-Type", "Cache-Control"} {
		if v := res.Header.Get(h); v != "" {
			w.Header().Set(h, v)
		}
	}
	w.WriteHeader(res.StatusCode)
	// What comes back is passed on as it comes, so a streamed reply (and
	// the tool calls in it) arrives piece by piece and unchanged.
	flusher, _ := w.(http.Flusher)
	buf := make([]byte, 8192)
	for {
		n, err := res.Body.Read(buf)
		if n > 0 {
			if _, werr := w.Write(buf[:n]); werr != nil {
				return
			}
			if flusher != nil {
				flusher.Flush()
			}
		}
		if err != nil {
			return
		}
	}
}

// ---------- the extra listener ----------

// bridgeListenAddress turns the setting into an address to listen on, or
// says why it cannot be one: it must be an address of this computer, not
// the loopback one (already served) and not "everywhere".
func bridgeListenAddress(setting string) (string, error) {
	setting = strings.TrimSpace(setting)
	if setting == "" {
		return "", nil
	}
	host, port, err := net.SplitHostPort(setting)
	if err != nil {
		host, port = setting, bridgeDefaultPort
	}
	ip := net.ParseIP(host)
	if ip == nil || ip.To4() == nil {
		return "", errors.New("that is not an IPv4 address")
	}
	if ip.IsLoopback() || ip.IsUnspecified() {
		return "", errors.New("pick an address other computers can reach, not this computer's own or \"everywhere\"")
	}
	for _, a := range localAddresses() {
		if a.IP == ip.String() {
			return net.JoinHostPort(ip.String(), port), nil
		}
	}
	return "", errors.New("that address does not belong to this computer")
}

// ApplyBridgeListener makes the extra listener match the setting: started,
// moved, or stopped. Only the Bridge's routes are served there.
func (s *Server) ApplyBridgeListener() {
	want, err := bridgeListenAddress(s.B.Cfg.Get().ListenBridge)
	s.extraMu.Lock()
	defer s.extraMu.Unlock()
	if err != nil {
		want = ""
	}
	s.extraErr = ""
	if err != nil {
		s.extraErr = err.Error()
	}
	if want == s.extraOn {
		return
	}
	if s.extra != nil {
		s.extra.Close()
		s.extra, s.extraOn = nil, ""
	}
	if want == "" {
		return
	}
	ln, err := net.Listen("tcp", want)
	if err != nil {
		s.extraErr = "could not listen there: " + err.Error()
		return
	}
	srv := &http.Server{Handler: s.bridgeHandler()}
	s.extra, s.extraOn = srv, want
	go srv.Serve(ln)
}

// StopBridgeListener closes the extra listener when the core stops.
func (s *Server) StopBridgeListener() {
	s.extraMu.Lock()
	defer s.extraMu.Unlock()
	if s.extra != nil {
		s.extra.Close()
		s.extra, s.extraOn = nil, ""
	}
}

// ---------- the Connect screen ----------

type localAddress struct {
	Name        string `json:"name"`
	IP          string `json:"ip"`
	Thunderbolt bool   `json:"thunderbolt"` // macOS's Thunderbolt Bridge is bridge0
}

// localAddresses lists this computer's IPv4 addresses other than the
// loopback one, the Thunderbolt Bridge first.
func localAddresses() []localAddress {
	out := []localAddress{}
	ifaces, _ := net.Interfaces()
	for _, ifc := range ifaces {
		if ifc.Flags&net.FlagUp == 0 || ifc.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := ifc.Addrs()
		for _, a := range addrs {
			if ipn, ok := a.(*net.IPNet); ok && ipn.IP.To4() != nil && !ipn.IP.IsLoopback() {
				out = append(out, localAddress{Name: ifc.Name, IP: ipn.IP.String(), Thunderbolt: ifc.Name == "bridge0"})
			}
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Thunderbolt != out[j].Thunderbolt {
			return out[i].Thunderbolt
		}
		return out[i].Name < out[j].Name
	})
	return out
}

func newBridgeKey() string {
	raw := make([]byte, 24)
	rand.Read(raw)
	return "cosmos-" + hex.EncodeToString(raw)
}

type universeView struct {
	Name      string `json:"name"`
	URL       string `json:"url"`
	HasToken  bool   `json:"has_token"`
	Connected bool   `json:"connected"`
	Error     string `json:"error"`
	Tools     int    `json:"tools"`
}

func (s *Server) universeView() universeView {
	cfg := s.B.Cfg.Get()
	v := universeView{Name: cfg.PracticeServer}
	for _, sv := range cfg.MCPServers {
		if sv.Name == cfg.PracticeServer {
			v.URL, v.HasToken = sv.URL, sv.Token != ""
		}
	}
	if s.B.MCP != nil {
		st := s.B.MCP.Status(cfg.PracticeServer)
		if st.Running && len(st.Tools) == 0 {
			// Asked while it was waking: ask again before saying so.
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			if s.B.MCP.Refresh(ctx, cfg.PracticeServer) == nil {
				st = s.B.MCP.Status(cfg.PracticeServer)
			}
			cancel()
		}
		v.Connected, v.Error, v.Tools = st.Running, st.Error, len(st.Tools)
	}
	return v
}

// connect is the Connect screen: what a coding tool needs to use her, and
// the universe she practises in.
func (s *Server) connect(w http.ResponseWriter, r *http.Request) {
	cfg := s.B.Cfg.Get()
	if cfg.BridgeKey == "" {
		cfg.BridgeKey = newBridgeKey()
		if err := s.B.Cfg.Set(cfg); err != nil {
			fail(w, 500, err.Error())
			return
		}
	}
	s.extraMu.Lock()
	listening, listenErr := s.extraOn, s.extraErr
	s.extraMu.Unlock()
	var last string
	if t, err := time.Parse(time.RFC3339, s.B.S.Get("bridge_last_used")); err == nil {
		last = t.Format(time.RFC3339)
	}
	addr := s.Addr
	if addr == "" {
		addr = "127.0.0.1:7717"
	}
	writeJSON(w, 200, map[string]any{
		"key":            cfg.BridgeKey,
		"model":          modelSlug(cfg.CompanionName),
		"local_endpoint": "http://" + addr + "/v1",
		"addresses":      localAddresses(),
		"listen":         cfg.ListenBridge,
		"listening":      listening, // the address the extra listener is on now; empty when off
		"listen_error":   listenErr,
		"default_port":   bridgeDefaultPort,
		"lessons":        cfg.BridgeLessons,
		"last_used":      last,
		"universe":       s.universeView(),
	})
}

func (s *Server) putConnect(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Lessons *bool   `json:"lessons"`
		Listen  *string `json:"listen"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<12)).Decode(&in); err != nil {
		fail(w, 400, "unreadable: "+err.Error())
		return
	}
	cfg := s.B.Cfg.Get()
	if in.Lessons != nil {
		cfg.BridgeLessons = *in.Lessons
	}
	if in.Listen != nil {
		if _, err := bridgeListenAddress(*in.Listen); err != nil {
			fail(w, 400, err.Error())
			return
		}
		cfg.ListenBridge = strings.TrimSpace(*in.Listen)
	}
	if err := s.B.Cfg.Set(cfg); err != nil {
		fail(w, 500, err.Error())
		return
	}
	s.ApplyBridgeListener()
	s.connect(w, r)
}

func (s *Server) newBridgeKey(w http.ResponseWriter, r *http.Request) {
	cfg := s.B.Cfg.Get()
	cfg.BridgeKey = newBridgeKey()
	if err := s.B.Cfg.Set(cfg); err != nil {
		fail(w, 500, err.Error())
		return
	}
	s.connect(w, r)
}

// universeInput reads the address and token for the universe server. An
// empty token keeps the one already saved, since the screen never has it.
func (s *Server) universeInput(w http.ResponseWriter, r *http.Request) (mcp.Server, bool) {
	var in struct {
		URL   string `json:"url"`
		Token string `json:"token"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<12)).Decode(&in); err != nil {
		fail(w, 400, "unreadable: "+err.Error())
		return mcp.Server{}, false
	}
	cfg := s.B.Cfg.Get()
	sv := mcp.Server{Name: cfg.PracticeServer, URL: strings.TrimSpace(in.URL), Token: in.Token, Enabled: true, AllowChanges: true}
	if sv.Name == "" {
		sv.Name = "universe"
	}
	if !strings.HasPrefix(sv.URL, "http://") && !strings.HasPrefix(sv.URL, "https://") {
		fail(w, 400, "the address must start with http:// or https://")
		return mcp.Server{}, false
	}
	if sv.Token == "" {
		for _, have := range cfg.MCPServers {
			if have.Name == sv.Name {
				sv.Token = have.Token
			}
		}
	}
	return sv, true
}

// saveUniverse writes the universe's connection into the tool servers and
// connects.
func (s *Server) saveUniverse(w http.ResponseWriter, r *http.Request) {
	sv, ok := s.universeInput(w, r)
	if !ok {
		return
	}
	cfg := s.B.Cfg.Get()
	kept := []mcp.Server{}
	for _, have := range cfg.MCPServers {
		if have.Name != sv.Name {
			kept = append(kept, have)
		}
	}
	cfg.MCPServers = append(kept, sv)
	if err := s.B.Cfg.Set(cfg); err != nil {
		fail(w, 500, err.Error())
		return
	}
	if s.B.MCP != nil {
		s.B.MCP.Sync(brain.WithUniverse(cfg.MCPServers, cfg.PracticeServer))
	}
	writeJSON(w, 200, s.universeView())
}

// testUniverse tries the settings without saving them.
func (s *Server) testUniverse(w http.ResponseWriter, r *http.Request) {
	sv, ok := s.universeInput(w, r)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	tools, err := mcp.Probe(ctx, sv)
	if err != nil {
		writeJSON(w, 200, map[string]any{"ok": false, "error": err.Error(), "tools": 0, "missing": []string{}})
		return
	}
	// The practice tools it must offer.
	have := map[string]bool{}
	for _, t := range tools {
		have[t.Name] = true
	}
	missing := []string{}
	for _, name := range []string{"universe_create", "universe_exec", "universe_read_file", "universe_write_file", "universe_destroy"} {
		if !have[name] {
			missing = append(missing, name)
		}
	}
	writeJSON(w, 200, map[string]any{"ok": len(missing) == 0, "error": "", "tools": len(tools), "missing": missing})
}
