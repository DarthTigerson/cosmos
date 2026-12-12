package mcp

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

// errSessionGone means the server forgot the session it gave us, so the
// connection has to be made again from the greeting.
var errSessionGone = errors.New("the server dropped the session")

// webLink speaks to one server over MCP's Streamable HTTP: every message
// is a POST to one address, answered either with plain JSON or with an
// event stream holding the answer.
type webLink struct {
	url   string
	token string
	hc    *http.Client
	mu    sync.Mutex
	// session is what the server asked us to send back on every request.
	session string
}

func newWebLink(cfg Server) *webLink {
	// No overall timeout: each call carries its own context.
	return &webLink{url: strings.TrimSpace(cfg.URL), token: cfg.Token, hc: &http.Client{}}
}

func (w *webLink) post(ctx context.Context, m message) (*http.Response, error) {
	raw, err := json.Marshal(m)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, w.url, bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	if w.token != "" {
		req.Header.Set("Authorization", "Bearer "+w.token)
	}
	w.mu.Lock()
	if w.session != "" {
		req.Header.Set("Mcp-Session-Id", w.session)
	}
	w.mu.Unlock()
	res, err := w.hc.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, errors.New("it took too long to answer")
		}
		return nil, fmt.Errorf("could not reach it: %w", err)
	}
	if id := res.Header.Get("Mcp-Session-Id"); id != "" {
		w.mu.Lock()
		w.session = id
		w.mu.Unlock()
	}
	return res, nil
}

// failure turns a bad status into words, keeping what the server said.
func failure(res *http.Response) error {
	body, _ := io.ReadAll(io.LimitReader(res.Body, 300))
	text := strings.TrimSpace(string(body))
	switch res.StatusCode {
	case http.StatusUnauthorized, http.StatusForbidden:
		return fmt.Errorf("it refused the token (%d)", res.StatusCode)
	case http.StatusNotFound:
		return fmt.Errorf("%w (404)", errSessionGone)
	}
	return fmt.Errorf("it answered %d: %s", res.StatusCode, text)
}

// notify sends a message that expects no answer; the server says 202.
func (w *webLink) notify(ctx context.Context, m message) error {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	res, err := w.post(ctx, m)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	io.Copy(io.Discard, io.LimitReader(res.Body, 1<<20))
	if res.StatusCode != http.StatusAccepted && res.StatusCode != http.StatusOK {
		return failure(res)
	}
	return nil
}

// request sends one call and returns the answer with the same id.
func (w *webLink) request(ctx context.Context, m message) (message, error) {
	res, err := w.post(ctx, m)
	if err != nil {
		return message{}, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return message{}, failure(res)
	}
	if strings.HasPrefix(res.Header.Get("Content-Type"), "text/event-stream") {
		return readEvents(res.Body, *m.ID)
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, 16<<20))
	if err != nil {
		return message{}, err
	}
	var out message
	if err := json.Unmarshal(data, &out); err != nil {
		return message{}, fmt.Errorf("it sent unreadable JSON: %w", err)
	}
	return out, nil
}

// readEvents finds the answer to one call in an event stream. Servers
// may send notifications first; those are skipped.
func readEvents(body io.Reader, id int64) (message, error) {
	sc := bufio.NewScanner(body)
	sc.Buffer(make([]byte, 64*1024), 16<<20)
	var data []string
	flush := func() (message, bool) {
		if len(data) == 0 {
			return message{}, false
		}
		payload := strings.Join(data, "\n")
		data = nil
		var m message
		if json.Unmarshal([]byte(payload), &m) != nil || m.Method != "" || m.ID == nil || *m.ID != id {
			return message{}, false
		}
		return m, true
	}
	for sc.Scan() {
		line := strings.TrimRight(sc.Text(), "\r")
		if line == "" {
			if m, ok := flush(); ok {
				return m, nil
			}
			continue
		}
		if rest, ok := strings.CutPrefix(line, "data:"); ok {
			data = append(data, strings.TrimPrefix(rest, " "))
		}
	}
	if m, ok := flush(); ok {
		return m, nil
	}
	if err := sc.Err(); err != nil {
		return message{}, err
	}
	return message{}, errors.New("the stream ended without an answer")
}

// close ends the session politely; a server that does not support that
// answers 405, which does not matter.
func (w *webLink) close() {
	w.mu.Lock()
	session := w.session
	w.mu.Unlock()
	if session == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, w.url, nil)
	if err != nil {
		return
	}
	req.Header.Set("Mcp-Session-Id", session)
	if w.token != "" {
		req.Header.Set("Authorization", "Bearer "+w.token)
	}
	if res, err := w.hc.Do(req); err == nil {
		res.Body.Close()
	}
}
