package voice

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Eyes turns a picture into a line of words: a small vision model (in
// ~/models/eyes, a GGUF and its projector) run by llama.cpp's server on
// this computer. It is her quick sight, for what plays on her TV and what
// is around her; her main model only looks at a picture itself when a
// moment matters. Like Hearing, the server is started when it is first
// needed and stopped after it has been idle, so the model does not sit in
// memory all day. Nothing it is shown is kept.
type Eyes struct {
	// Endpoint, when set, is a server already running (tests).
	Endpoint string

	mu   sync.Mutex
	cmd  *exec.Cmd
	port int
	used time.Time
}

// EyesIdleFor is how long the server is kept with nothing to look at.
const EyesIdleFor = 5 * time.Minute

// EyesBinary finds llama-server, or "".
func EyesBinary() string {
	if p, err := exec.LookPath("llama-server"); err == nil {
		return p
	}
	for _, p := range []string{"/opt/homebrew/bin/llama-server", "/usr/local/bin/llama-server"} {
		if exists(p) {
			return p
		}
	}
	return ""
}

// EyesModel is the model and its projector in ~/models/eyes, or "", "".
func EyesModel() (model, proj string) {
	home, _ := os.UserHomeDir()
	found, _ := filepath.Glob(filepath.Join(home, "models", "eyes", "*.gguf"))
	for _, f := range found {
		if strings.HasPrefix(strings.ToLower(filepath.Base(f)), "mmproj") {
			proj = f
		} else if model == "" {
			model = f
		}
	}
	return model, proj
}

// Missing says what seeing still needs, or "".
func (e *Eyes) Missing() string {
	if e.Endpoint != "" {
		return ""
	}
	if EyesBinary() == "" {
		return "llama-server is not installed (brew install llama.cpp)"
	}
	if m, p := EyesModel(); m == "" || p == "" {
		return "no vision model (a GGUF and its mmproj) in ~/models/eyes"
	}
	return ""
}

func (e *Eyes) url() string {
	if e.Endpoint != "" {
		return e.Endpoint
	}
	return "http://127.0.0.1:" + strconv.Itoa(e.port)
}

func (e *Eyes) alive(ctx context.Context) bool {
	ctx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, e.url()+"/health", nil)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return false
	}
	res.Body.Close()
	return res.StatusCode == http.StatusOK
}

func (e *Eyes) ready(ctx context.Context) error {
	e.used = time.Now()
	if e.Endpoint != "" || e.cmd != nil {
		return nil
	}
	if missing := e.Missing(); missing != "" {
		return errors.New(missing)
	}
	model, proj := EyesModel()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return err
	}
	port := l.Addr().(*net.TCPAddr).Port
	l.Close()
	cmd := exec.Command(EyesBinary(), "-m", model, "--mmproj", proj, "--host", "127.0.0.1", "--port", strconv.Itoa(port),
		"-c", "4096", "-ngl", "99", "--log-disable")
	var problems bytes.Buffer
	cmd.Stderr = &problems
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("the vision model would not start: %w", err)
	}
	e.cmd, e.port = cmd, port
	exited := make(chan struct{})
	go func() {
		cmd.Wait()
		close(exited)
		e.mu.Lock()
		if e.cmd == cmd {
			e.cmd, e.port = nil, 0
		}
		e.mu.Unlock()
	}()
	go e.stopWhenIdle(cmd, exited)
	deadline := time.Now().Add(90 * time.Second)
	for time.Now().Before(deadline) {
		if e.alive(ctx) {
			return nil
		}
		select {
		case <-exited:
			e.cmd, e.port = nil, 0
			return fmt.Errorf("the vision model stopped: %s", lastLine(problems.String()))
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(250 * time.Millisecond):
		}
	}
	e.stop()
	return errors.New("the vision model did not become ready")
}

// Ready starts the server ahead of the first picture.
func (e *Eyes) Ready(ctx context.Context) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.ready(ctx)
}

// Describe returns one short line about a picture (JPEG or PNG). ask is
// what to look for, said plainly.
func (e *Eyes) Describe(ctx context.Context, picture []byte, ask string) (string, error) {
	e.mu.Lock()
	if err := e.ready(ctx); err != nil {
		e.mu.Unlock()
		return "", err
	}
	url := e.url()
	e.mu.Unlock()

	mime := "image/jpeg"
	if bytes.HasPrefix(picture, []byte("\x89PNG")) {
		mime = "image/png"
	}
	body, _ := json.Marshal(map[string]any{
		"messages": []map[string]any{{"role": "user", "content": []map[string]any{
			{"type": "image_url", "image_url": map[string]string{"url": "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(picture)}},
			{"type": "text", "text": ask},
		}}},
		"max_tokens":           60,
		"temperature":          0.2,
		"chat_template_kwargs": map[string]any{"enable_thinking": false},
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url+"/v1/chat/completions", bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("the vision model is not answering: %w", err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	var out struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if res.StatusCode != http.StatusOK || json.Unmarshal(raw, &out) != nil || len(out.Choices) == 0 {
		return "", fmt.Errorf("the vision model failed: %s", lastLine(string(raw)))
	}
	return OneLine(out.Choices[0].Message.Content), nil
}

// OneLine keeps the first sentence of what the model said, on one line.
func OneLine(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	for _, p := range []string{"In this frame, ", "In this image, ", "The image shows ", "This frame shows "} {
		if strings.HasPrefix(s, p) {
			s = strings.ToUpper(s[len(p):len(p)+1]) + s[len(p)+1:]
		}
	}
	if i := strings.Index(s, ". "); i > 0 {
		s = s[:i+1]
	}
	return s
}

func (e *Eyes) stopWhenIdle(cmd *exec.Cmd, exited chan struct{}) {
	tick := time.NewTicker(30 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-exited:
			return
		case <-tick.C:
			e.mu.Lock()
			if e.cmd == cmd && time.Since(e.used) > EyesIdleFor {
				e.stop()
			}
			e.mu.Unlock()
		}
	}
}

func (e *Eyes) stop() {
	if e.cmd != nil && e.cmd.Process != nil {
		e.cmd.Process.Kill()
	}
	e.cmd, e.port = nil, 0
}

// Stop shuts the server down.
func (e *Eyes) Stop() {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.stop()
}

// ---- the change gate ----

// Glance is a picture made tiny and grey, to tell whether anything has
// changed since the last one without looking properly.
type Glance [16 * 16]uint8

// GlanceAt makes the glance of a picture; false when it cannot be read.
func GlanceAt(picture []byte) (Glance, bool) {
	var g Glance
	img, _, err := image.Decode(bytes.NewReader(picture))
	if err != nil {
		return g, false
	}
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	if w == 0 || h == 0 {
		return g, false
	}
	for y := 0; y < 16; y++ {
		for x := 0; x < 16; x++ {
			var sum, n uint32
			// A few samples in each cell are enough.
			for sy := 0; sy < 4; sy++ {
				for sx := 0; sx < 4; sx++ {
					px := b.Min.X + (x*4+sx)*w/64
					py := b.Min.Y + (y*4+sy)*h/64
					r, gg, bb, _ := img.At(px, py).RGBA()
					sum += (299*r + 587*gg + 114*bb) / 1000 >> 8
					n++
				}
			}
			g[y*16+x] = uint8(sum / n)
		}
	}
	return g, true
}

// Differs is how different two glances are, 0 (the same) to 1.
func (g Glance) Differs(o Glance) float64 {
	var d int
	for i := range g {
		v := int(g[i]) - int(o[i])
		if v < 0 {
			v = -v
		}
		d += v
	}
	return float64(d) / float64(len(g)*255)
}
