package api

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"cosmos/core/internal/config"
	"cosmos/core/internal/store"
)

// Notifications on the phone. What goes through Apple carries nothing of
// hers: the Mac sends an empty Web Push, signed with its own VAPID key,
// and the phone's service worker then asks the Mac, over the tunnel, what
// she said (GET /api/notice). Off the tunnel it shows only that she wrote.

const (
	// The VAPID subject. Apple turns away "@localhost", so it is a
	// neutral address on a reserved domain, with nothing of the user's.
	vapidSubject = "mailto:cosmos-push@example.com"
	// A push Apple could not hand over in this long is dropped.
	pushTTL = 6 * time.Hour
	// A reply is pushed only when the phone's app has had no stream open
	// for this long, so not while he is looking at it.
	pushStreamGap  = 30 * time.Second
	noticeMaxRunes = 140
)

// pushDelay gathers messages close together into one push. The tests
// shorten it.
var pushDelay = 3 * time.Second

// pushTestOrigin lets the tests stand in for Apple; it is never set
// otherwise.
var pushTestOrigin string

// pushState is what the core keeps in memory about notifications, under
// its own lock.
type pushState struct {
	once    sync.Once
	mu      sync.Mutex
	key     *ecdsa.PrivateKey
	streams map[string]int         // open event streams per phone
	closed  map[string]time.Time   // when each phone's last stream ended
	notice  map[string]store.Event // the newest message not yet shown
	timers  map[string]*time.Timer // a push waiting to go
	client  http.Client
}

// pushEndpointOK lets the Mac post only to Apple's push service, so a
// stored subscription cannot send it anywhere else.
func pushEndpointOK(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil {
		return false
	}
	if pushTestOrigin != "" && u.Scheme+"://"+u.Host == pushTestOrigin {
		return true
	}
	host := u.Hostname()
	return u.Scheme == "https" && u.Port() == "" && (host == "push.apple.com" || strings.HasSuffix(host, ".push.apple.com"))
}

// ---------- the VAPID key ----------

// vapidKey is made once and kept with the phone's certificates.
func (s *Server) vapidKey() (*ecdsa.PrivateKey, error) {
	s.push.mu.Lock()
	defer s.push.mu.Unlock()
	if s.push.key != nil {
		return s.push.key, nil
	}
	dir := s.phoneDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	path := filepath.Join(dir, "vapid-key.pem")
	if raw, err := os.ReadFile(path); err == nil {
		if block, _ := pem.Decode(raw); block != nil {
			if key, err := x509.ParseECPrivateKey(block.Bytes); err == nil && key.Curve == elliptic.P256() {
				s.push.key = key
				return key, nil
			}
		}
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	der, _ := x509.MarshalECPrivateKey(key)
	if err := writePEM(path, "EC PRIVATE KEY", der); err != nil {
		return nil, err
	}
	s.push.key = key
	return key, nil
}

func vapidPublic(key *ecdsa.PrivateKey) string {
	pub, _ := key.PublicKey.ECDH()
	return base64.RawURLEncoding.EncodeToString(pub.Bytes())
}

// vapidJWT signs the claim that this Mac sends pushes to aud (ES256).
func vapidJWT(key *ecdsa.PrivateKey, aud string, now time.Time) (string, error) {
	enc := base64.RawURLEncoding
	head := enc.EncodeToString([]byte(`{"typ":"JWT","alg":"ES256"}`))
	claims, _ := json.Marshal(map[string]any{"aud": aud, "exp": now.Add(time.Hour).Unix(), "sub": vapidSubject})
	signed := head + "." + enc.EncodeToString(claims)
	sum := sha256.Sum256([]byte(signed))
	r, sig, err := ecdsa.Sign(rand.Reader, key, sum[:])
	if err != nil {
		return "", err
	}
	raw := make([]byte, 64)
	r.FillBytes(raw[:32])
	sig.FillBytes(raw[32:])
	return signed + "." + enc.EncodeToString(raw), nil
}

// ---------- the phone's routes ----------

type phoneCtxKey struct{}

// phoneOf is the paired phone phoneAuth let through.
func phoneOf(r *http.Request) config.Phone {
	p, _ := r.Context().Value(phoneCtxKey{}).(config.Phone)
	return p
}

// pushInfo gives the phone the Mac's public key and whether it is
// subscribed.
func (s *Server) pushInfo(w http.ResponseWriter, r *http.Request) {
	key, err := s.vapidKey()
	if err != nil {
		fail(w, 500, err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"key": vapidPublic(key), "on": phoneOf(r).Push != nil})
}

// putPush keeps the phone's subscription. Only the address is kept: the
// pushes are empty, so its encryption keys are never needed.
func (s *Server) putPush(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Endpoint string `json:"endpoint"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<13)).Decode(&in) != nil || in.Endpoint == "" {
		fail(w, 400, "send the subscription, {\"endpoint\": \"...\"}")
		return
	}
	if len(in.Endpoint) > 1024 || !pushEndpointOK(in.Endpoint) {
		fail(w, 400, "only Apple's push service is used")
		return
	}
	if err := s.setPhonePush(phoneOf(r).ID, &config.PushSub{Endpoint: in.Endpoint, Since: time.Now().UTC()}); err != nil {
		fail(w, 500, err.Error())
		return
	}
	writeJSON(w, 200, map[string]bool{"on": true})
}

func (s *Server) deletePush(w http.ResponseWriter, r *http.Request) {
	if err := s.setPhonePush(phoneOf(r).ID, nil); err != nil {
		fail(w, 500, err.Error())
		return
	}
	writeJSON(w, 200, map[string]bool{"on": false})
}

func (s *Server) setPhonePush(id string, sub *config.PushSub) error {
	cfg := s.B.Cfg.Get()
	// A copy: the list Get gave is shared with everyone else's.
	cfg.Phones = append([]config.Phone(nil), cfg.Phones...)
	found := false
	for i := range cfg.Phones {
		if cfg.Phones[i].ID == id {
			cfg.Phones[i].Push, found = sub, true
		}
	}
	if !found {
		return errors.New("no such phone")
	}
	if err := s.B.Cfg.Set(cfg); err != nil {
		return err
	}
	s.B.Bus.Publish("phones", nil)
	return nil
}

// notice is what the service worker shows: the newest of her messages
// not yet shown on this phone, once.
func (s *Server) notice(w http.ResponseWriter, r *http.Request) {
	id := phoneOf(r).ID
	s.push.mu.Lock()
	ev, ok := s.push.notice[id]
	delete(s.push.notice, id)
	s.push.mu.Unlock()
	if !ok {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	writeJSON(w, 200, map[string]any{"session_id": ev.SessionID, "title": s.B.Cfg.Get().CompanionName, "body": noticeLine(ev.Text)})
}

// noticeLine is the first line of a message, clipped.
func noticeLine(text string) string {
	text = strings.TrimSpace(text)
	if i := strings.IndexByte(text, '\n'); i >= 0 {
		text = strings.TrimSpace(text[:i])
	}
	if utf8.RuneCountInString(text) > noticeMaxRunes {
		r := []rune(text)
		text = strings.TrimSpace(string(r[:noticeMaxRunes-1])) + "…"
	}
	return text
}

// phoneEvents is the event stream, noting while it is open so her replies
// are not pushed to a phone that is showing them.
func (s *Server) phoneEvents(w http.ResponseWriter, r *http.Request) {
	id := phoneOf(r).ID
	s.push.mu.Lock()
	if s.push.streams == nil {
		s.push.streams, s.push.closed = map[string]int{}, map[string]time.Time{}
	}
	s.push.streams[id]++
	s.push.mu.Unlock()
	defer func() {
		s.push.mu.Lock()
		s.push.streams[id]--
		s.push.closed[id] = time.Now()
		s.push.mu.Unlock()
	}()
	s.events(w, r)
}

// phoneLooking says whether the phone's app has had a stream open lately.
func (s *Server) phoneLooking(id string) bool {
	s.push.mu.Lock()
	defer s.push.mu.Unlock()
	return s.push.streams[id] > 0 || time.Since(s.push.closed[id]) < pushStreamGap
}

// ---------- sending ----------

// watchForPushes runs once for the life of the core, turning her
// messages into pushes.
func (s *Server) watchForPushes() {
	s.push.once.Do(func() {
		ch, _ := s.B.Bus.Subscribe()
		go func() {
			for sig := range ch {
				if sig.Kind == "message" {
					if ev, ok := sig.Data.(store.Event); ok {
						s.pushFor(ev)
					}
				}
			}
		}()
	})
}

// pushFor decides which phones hear of a message: her reach-outs always
// (they were already held back in quiet hours where they were sent, all
// but a finished build, which waits for morning here), her replies only
// on a phone that is not open.
func (s *Server) pushFor(ev store.Event) {
	if ev.Kind != "nova_msg" && ev.Kind != "initiative" {
		return
	}
	cfg := s.B.Cfg.Get()
	if ev.Kind == "initiative" && !strings.Contains(string(ev.Meta), `"intention_id"`) && quietHour(cfg, time.Now()) {
		return
	}
	for _, p := range cfg.Phones {
		if p.Push == nil || (ev.Kind == "nova_msg" && s.phoneLooking(p.ID)) {
			continue
		}
		id := p.ID
		s.push.mu.Lock()
		if s.push.notice == nil {
			s.push.notice, s.push.timers = map[string]store.Event{}, map[string]*time.Timer{}
		}
		s.push.notice[id] = ev
		if s.push.timers[id] == nil {
			s.push.timers[id] = time.AfterFunc(pushDelay, func() {
				s.push.mu.Lock()
				delete(s.push.timers, id)
				s.push.mu.Unlock()
				s.sendPush(id)
			})
		}
		s.push.mu.Unlock()
	}
}

// quietHour is the same rule as the brain's quiet hours.
func quietHour(cfg config.Config, now time.Time) bool {
	h := now.Hour()
	if cfg.QuietFrom == cfg.QuietTo {
		return false
	}
	if cfg.QuietFrom < cfg.QuietTo {
		return h >= cfg.QuietFrom && h < cfg.QuietTo
	}
	return h >= cfg.QuietFrom || h < cfg.QuietTo
}

// sendPush posts one empty push to the phone's subscription. Apple
// saying it is gone (404, 410) ends the subscription.
func (s *Server) sendPush(id string) {
	var sub *config.PushSub
	for _, p := range s.B.Cfg.Get().Phones {
		if p.ID == id {
			sub = p.Push
		}
	}
	if sub == nil || !pushEndpointOK(sub.Endpoint) {
		return
	}
	key, err := s.vapidKey()
	if err != nil {
		s.B.Log.Printf("push: the VAPID key: %v", err)
		return
	}
	u, _ := url.Parse(sub.Endpoint)
	jwt, err := vapidJWT(key, u.Scheme+"://"+u.Host, time.Now())
	if err != nil {
		s.B.Log.Printf("push: signing: %v", err)
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "POST", sub.Endpoint, http.NoBody)
	req.Header.Set("Authorization", "vapid t="+jwt+", k="+vapidPublic(key))
	req.Header.Set("TTL", strconv.Itoa(int(pushTTL/time.Second)))
	req.Header.Set("Urgency", "high")
	req.ContentLength = 0
	res, err := s.push.client.Do(req)
	if err != nil {
		s.B.Log.Printf("push: %v", err)
		return
	}
	res.Body.Close()
	switch {
	case res.StatusCode == 404 || res.StatusCode == 410:
		s.B.Log.Printf("push: the phone's subscription is gone (%d); dropping it", res.StatusCode)
		s.setPhonePush(id, nil)
	case res.StatusCode >= 300:
		s.B.Log.Printf("push: Apple answered %s", res.Status)
	}
}
