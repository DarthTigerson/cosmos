package api

import (
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"cosmos/core/internal/store"
)

// phoneRig is a core with the phone's routes served by an httptest
// server (plain HTTP; the TLS listener has its own test).
type phoneRig struct {
	*bridgeRig
	phone *httptest.Server
}

func newPhoneRig(t *testing.T) *phoneRig {
	t.Helper()
	r := &phoneRig{bridgeRig: newBridgeRig(t)}
	r.s.DataDir = t.TempDir()
	// Pairing codes are only handed out while the listener is on.
	r.s.phoneOn, r.s.phoneAt = "192.0.2.1:7719", "192.0.2.1:7719"
	r.phone = httptest.NewServer(r.s.phoneHandler())
	t.Cleanup(r.phone.Close)
	return r
}

func (r *phoneRig) onPhone(t *testing.T, method, path, key, body string) (*http.Response, string) {
	t.Helper()
	req, _ := http.NewRequest(method, r.phone.URL+path, strings.NewReader(body))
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

func (r *phoneRig) code(t *testing.T) string {
	t.Helper()
	res, body := r.do(t, "POST", "/api/phone/code", "app-token", "")
	if res.StatusCode != 200 {
		t.Fatalf("code: %d %s", res.StatusCode, body)
	}
	var out struct{ Code string }
	json.Unmarshal([]byte(body), &out)
	return out.Code
}

func (r *phoneRig) pair(t *testing.T, code string) (int, string) {
	t.Helper()
	res, body := r.onPhone(t, "POST", "/pair", "", `{"code":"`+code+`","name":"iPhone"}`)
	var out struct{ Key string }
	json.Unmarshal([]byte(body), &out)
	return res.StatusCode, out.Key
}

func TestPhonePairsOnceWithItsCode(t *testing.T) {
	r := newPhoneRig(t)
	if status, _ := r.pair(t, "ABCD-EFGH"); status != 403 {
		t.Fatalf("with no code handed out: status %d, want 403", status)
	}
	code := r.code(t)
	if len(cleanPairCode(code)) != 8 {
		t.Fatalf("code %q", code)
	}
	// Typed in lower case and without the dash, it still works.
	status, key := r.pair(t, strings.ToLower(cleanPairCode(code)))
	if status != 200 || !strings.HasPrefix(key, "phone-") {
		t.Fatalf("pair: status %d key %q", status, key)
	}
	if status, _ := r.pair(t, code); status != 403 {
		t.Errorf("the same code twice: status %d, want 403", status)
	}
	phones := r.s.B.Cfg.Get().Phones
	if len(phones) != 1 || phones[0].Name != "iPhone" || phones[0].KeyHash == key || phones[0].KeyHash != hashPhoneKey(key) {
		t.Errorf("phones = %+v", phones)
	}
	if res, _ := r.onPhone(t, "GET", "/api/today", key, ""); res.StatusCode != 200 {
		t.Errorf("today with the phone's key: %d", res.StatusCode)
	}
}

func TestPhoneCodeIsThrownAwayAfterWrongTries(t *testing.T) {
	r := newPhoneRig(t)
	code := r.code(t)
	for i := 0; i < pairMaxMisses; i++ {
		r.pair(t, "WRNG-CODE")
	}
	if status, _ := r.pair(t, code); status != 403 {
		t.Errorf("right code after %d wrong tries: status %d, want 403", pairMaxMisses, status)
	}
}

func TestPhoneCodeRunsOut(t *testing.T) {
	r := newPhoneRig(t)
	code := r.code(t)
	r.s.phoneMu.Lock()
	r.s.pairUntil = time.Now().Add(-time.Second)
	r.s.phoneMu.Unlock()
	if status, _ := r.pair(t, code); status != 403 {
		t.Errorf("an old code: status %d, want 403", status)
	}
}

func TestPhoneReachesOnlyTheChat(t *testing.T) {
	r := newPhoneRig(t)
	_, key := r.pair(t, r.code(t))
	// The app's token and no key are turned away from the chat.
	for _, k := range []string{"", "app-token", "phone-wrong"} {
		if res, _ := r.onPhone(t, "GET", "/api/today", k, ""); res.StatusCode != 401 {
			t.Errorf("key %q: status %d, want 401", k, res.StatusCode)
		}
	}
	// The event stream takes the key in the address.
	req, _ := http.NewRequest("GET", r.phone.URL+"/api/events?key="+key, nil)
	res, err := http.DefaultClient.Do(req)
	if err != nil || res.StatusCode != 200 {
		t.Fatalf("events: %v %v", err, res)
	}
	res.Body.Close()
	// The Mac's own screens are not there, even with the phone's key:
	// settings, connections, pairing, models and the model server.
	for _, path := range []string{"/api/config", "/api/connect", "/api/phone", "/api/models", "/api/builds", "/v1/models"} {
		res, body := r.onPhone(t, "GET", path, key, "")
		if res.StatusCode != 404 || strings.Contains(body, "bridge_key") {
			t.Errorf("%s: status %d", path, res.StatusCode)
		}
	}
	// And the phone's key does nothing on the app's own listener.
	if res, _ := r.do(t, "GET", "/api/today", key, ""); res.StatusCode != 401 {
		t.Errorf("phone key on the app's listener: %d, want 401", res.StatusCode)
	}
}

func TestPhoneSaysWhatSheIsDoing(t *testing.T) {
	r := newPhoneRig(t)
	_, key := r.pair(t, r.code(t))
	if res, _ := r.onPhone(t, "GET", "/api/now", "", ""); res.StatusCode != 401 {
		t.Errorf("without a key: status %d, want 401", res.StatusCode)
	}
	res, body := r.onPhone(t, "GET", "/api/now", key, "")
	var out map[string]string
	json.Unmarshal([]byte(body), &out)
	if res.StatusCode != 200 || out["doing"] != r.s.B.HerRoom().Clarke.Doing || out["doing"] == "" || len(out) != 1 {
		t.Errorf("now: %d %s", res.StatusCode, body)
	}
}

func TestPhoneAppIsServedWithItsGuards(t *testing.T) {
	r := newPhoneRig(t)
	res, body := r.onPhone(t, "GET", "/", "", "")
	if res.StatusCode != 200 || !strings.Contains(body, "app.js") {
		t.Fatalf("index: %d", res.StatusCode)
	}
	if csp := res.Header.Get("Content-Security-Policy"); !strings.Contains(csp, "default-src 'self'") {
		t.Errorf("CSP = %q", csp)
	}
	res, _ = r.onPhone(t, "GET", "/manifest.webmanifest", "", "")
	if ct := res.Header.Get("Content-Type"); res.StatusCode != 200 || !strings.HasPrefix(ct, "application/manifest+json") {
		t.Errorf("manifest: %d %q", res.StatusCode, ct)
	}
	for _, path := range []string{"/icon-180.png", "/icon-512.png", "/her-96.png", "/her-192.png", "/fonts/inter.woff2", "/fonts/space-grotesk.woff2"} {
		if res, _ := r.onPhone(t, "GET", path, "", ""); res.StatusCode != 200 {
			t.Errorf("%s: %d", path, res.StatusCode)
		}
	}
}

func TestForgettingAPhoneTakesItsKeyBack(t *testing.T) {
	r := newPhoneRig(t)
	_, key := r.pair(t, r.code(t))
	id := r.s.B.Cfg.Get().Phones[0].ID
	if res, body := r.do(t, "DELETE", "/api/phone/"+id, "app-token", ""); res.StatusCode != 200 {
		t.Fatalf("forget: %d %s", res.StatusCode, body)
	}
	if res, _ := r.onPhone(t, "GET", "/api/today", key, ""); res.StatusCode != 401 {
		t.Errorf("forgotten phone: %d, want 401", res.StatusCode)
	}
	if res, _ := r.do(t, "DELETE", "/api/phone/"+id, "app-token", ""); res.StatusCode != 404 {
		t.Errorf("forgetting twice: %d, want 404", res.StatusCode)
	}
}

func TestSettingsPageCannotChangeThePhones(t *testing.T) {
	r := newPhoneRig(t)
	r.pair(t, r.code(t))
	before := r.s.B.Cfg.Get()
	res, body := r.do(t, "GET", "/api/config", "app-token", "")
	if res.StatusCode != 200 {
		t.Fatal(body)
	}
	var c map[string]any
	json.Unmarshal([]byte(body), &c)
	c["phones"], c["listen_phone"] = []any{}, "10.9.9.9"
	raw, _ := json.Marshal(c)
	if res, body := r.do(t, "PUT", "/api/config", "app-token", string(raw)); res.StatusCode != 200 {
		t.Fatal(body)
	}
	after := r.s.B.Cfg.Get()
	if len(after.Phones) != 1 || after.ListenPhone != before.ListenPhone {
		t.Errorf("phones %d, listen %q", len(after.Phones), after.ListenPhone)
	}
}

func TestPhoneCertificateChainsToItsOwnAuthority(t *testing.T) {
	r := newPhoneRig(t)
	pair, err := r.s.phoneCert("192.0.2.7")
	if err != nil {
		t.Fatal(err)
	}
	leaf, _ := x509.ParseCertificate(pair.Certificate[0])
	ca, _, err := loadOrMakeCA(r.s.phoneDir())
	if err != nil {
		t.Fatal(err)
	}
	pool := x509.NewCertPool()
	pool.AddCert(ca)
	if _, err := leaf.Verify(x509.VerifyOptions{Roots: pool, DNSName: "192.0.2.7"}); err != nil {
		t.Errorf("leaf does not verify: %v", err)
	}
	if life := leaf.NotAfter.Sub(leaf.NotBefore); life > 398*24*time.Hour {
		t.Errorf("leaf lasts %v; iOS refuses more than 398 days", life)
	}
	// The same address keeps the certificate; another gets a new one from
	// the same authority.
	again, _ := r.s.phoneCert("192.0.2.7")
	if string(again.Certificate[0]) != string(pair.Certificate[0]) {
		t.Error("the certificate was made again for the same address")
	}
	moved, _ := r.s.phoneCert("192.0.2.8")
	other, _ := x509.ParseCertificate(moved.Certificate[0])
	if !other.IPAddresses[0].Equal(net.ParseIP("192.0.2.8")) || other.CheckSignatureFrom(ca) != nil {
		t.Errorf("moved certificate: %v", other.IPAddresses)
	}
	// The profile carries the authority's certificate and never a key.
	res, body := r.onPhone(t, "GET", "/cosmos.mobileconfig", "", "")
	if res.StatusCode != 200 || res.Header.Get("Content-Type") != "application/x-apple-aspen-config" {
		t.Fatalf("profile: %d %q", res.StatusCode, res.Header.Get("Content-Type"))
	}
	if !strings.Contains(body, base64.StdEncoding.EncodeToString(ca.Raw)) || strings.Contains(body, "PRIVATE") {
		t.Error("the profile does not hold just the authority's certificate")
	}
}

func TestPhoneListenerSpeaksHTTPS(t *testing.T) {
	addrs := localAddresses()
	if len(addrs) == 0 {
		t.Skip("this computer has no non-loopback IPv4 address")
	}
	r := newPhoneRig(t)
	r.s.phoneOn, r.s.phoneAt = "", ""
	defer r.s.StopPhoneListener()
	c := r.s.B.Cfg.Get()
	// The Thunderbolt Bridge comes first but may have nothing plugged in.
	ip := addrs[0].IP
	for _, a := range addrs {
		if !a.Thunderbolt {
			ip = a.IP
			break
		}
	}
	c.ListenPhone = ip + ":0"
	r.s.B.Cfg.Set(c)
	r.s.ApplyPhoneListener()
	r.s.phoneMu.Lock()
	at, errText := r.s.phoneAt, r.s.phoneErr
	r.s.phoneMu.Unlock()
	if at == "" || errText != "" {
		t.Fatalf("listener at %q, error %q", at, errText)
	}
	ca, _, _ := loadOrMakeCA(r.s.phoneDir())
	pool := x509.NewCertPool()
	pool.AddCert(ca)
	trusting := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool}}}
	res, err := trusting.Get("https://" + at + "/")
	if err != nil {
		t.Fatalf("a phone that trusts the profile: %v", err)
	}
	res.Body.Close()
	if res.StatusCode != 200 || res.TLS == nil {
		t.Errorf("status %d", res.StatusCode)
	}
	// Without the profile, the certificate is refused.
	plain := &http.Client{Timeout: 5 * time.Second}
	if _, err := plain.Get("https://" + at + "/"); err == nil {
		t.Error("a phone without the profile trusted the certificate")
	}
	// Plain HTTP is not answered as HTTP.
	if res, err := plain.Get("http://" + at + "/"); err == nil && res.StatusCode == 200 {
		t.Error("the listener answered plain HTTP")
	}
	c.ListenPhone = ""
	r.s.B.Cfg.Set(c)
	r.s.ApplyPhoneListener()
	if r.s.phoneAt != "" {
		t.Error("the listener was not stopped")
	}
}

// ---------- notifications ----------

// fakeApple stands in for Apple's push service and keeps what it was sent.
type fakeApple struct {
	*httptest.Server
	mu     sync.Mutex
	got    []*http.Request
	bodies [][]byte
	status int
}

func newFakeApple(t *testing.T) *fakeApple {
	t.Helper()
	a := &fakeApple{status: 201}
	a.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		raw, _ := io.ReadAll(req.Body)
		a.mu.Lock()
		a.got = append(a.got, req)
		a.bodies = append(a.bodies, raw)
		status := a.status
		a.mu.Unlock()
		w.WriteHeader(status)
	}))
	t.Cleanup(a.Close)
	oldOrigin, oldDelay := pushTestOrigin, pushDelay
	pushTestOrigin, pushDelay = a.URL, 30*time.Millisecond
	t.Cleanup(func() { pushTestOrigin, pushDelay = oldOrigin, oldDelay })
	return a
}

func (a *fakeApple) count() int {
	a.mu.Lock()
	defer a.mu.Unlock()
	return len(a.got)
}

// subscribed pairs a phone and subscribes it to the fake Apple.
func (r *phoneRig) subscribed(t *testing.T, a *fakeApple) string {
	t.Helper()
	_, key := r.pair(t, r.code(t))
	if res, body := r.onPhone(t, "PUT", "/api/push", key, `{"endpoint":"`+a.URL+`/push/abc","keys":{"p256dh":"x","auth":"y"}}`); res.StatusCode != 200 {
		t.Fatalf("subscribe: %d %s", res.StatusCode, body)
	}
	return key
}

func herMessage(r *phoneRig, kind, text string) {
	meta := json.RawMessage(`{}`)
	if kind == "initiative" {
		meta = json.RawMessage(`{"intention_id":7,"kind":"found"}`)
	}
	r.s.B.Bus.Publish("message", store.Event{ID: 42, Kind: kind, Actor: "Clarke Two", Text: text, Meta: meta, SessionID: 9})
}

func waitFor(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for i := 0; i < 200; i++ {
		if ok() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

func TestPushSubscribingNeedsTheKeyAndApple(t *testing.T) {
	r := newPhoneRig(t)
	a := newFakeApple(t)
	for _, method := range []string{"GET", "PUT", "DELETE"} {
		if res, _ := r.onPhone(t, method, "/api/push", "", `{"endpoint":"`+a.URL+`/x"}`); res.StatusCode != 401 {
			t.Errorf("%s without a key: %d, want 401", method, res.StatusCode)
		}
	}
	key := r.subscribed(t, a)
	res, body := r.onPhone(t, "GET", "/api/push", key, "")
	var info struct {
		Key string
		On  bool
	}
	json.Unmarshal([]byte(body), &info)
	if pub, _ := base64.RawURLEncoding.DecodeString(info.Key); res.StatusCode != 200 || !info.On || len(pub) != 65 {
		t.Errorf("push info: %d %s", res.StatusCode, body)
	}
	if p := r.s.B.Cfg.Get().Phones[0].Push; p == nil || p.Endpoint != a.URL+"/push/abc" {
		t.Errorf("stored %+v", p)
	}
	// Anywhere but Apple is refused.
	for _, ep := range []string{"https://evil.example.com/push", "http://web.push.apple.com/x", "https://web.push.apple.com.evil.com/x", "https://web.push.apple.com:8443/x", "https://u@web.push.apple.com/x"} {
		if res, _ := r.onPhone(t, "PUT", "/api/push", key, `{"endpoint":"`+ep+`"}`); res.StatusCode != 400 {
			t.Errorf("%s: %d, want 400", ep, res.StatusCode)
		}
	}
	if !pushEndpointOK("https://web.push.apple.com/QGx") {
		t.Error("Apple's own endpoint was refused")
	}
	if res, _ := r.onPhone(t, "DELETE", "/api/push", key, ""); res.StatusCode != 200 || r.s.B.Cfg.Get().Phones[0].Push != nil {
		t.Errorf("unsubscribe: %d", res.StatusCode)
	}
	// The key is made once and kept.
	k1, _ := r.s.vapidKey()
	r.s.push.key = nil
	k2, _ := r.s.vapidKey()
	if !k1.Equal(k2) {
		t.Error("the VAPID key was made again")
	}
}

func TestPushReachOutSendsOneEmptySignedPush(t *testing.T) {
	r := newPhoneRig(t)
	a := newFakeApple(t)
	key := r.subscribed(t, a)
	// Several close together make one push.
	herMessage(r, "initiative", "I found something about tides.\nMore below.")
	herMessage(r, "initiative", "Also, the moon is involved — it pulls the sea toward itself, which is the whole story really, and I spent the afternoon reading about how the shape of the coast changes the timing of it all.\nSecond line.")
	r.s.B.Bus.Publish("message", store.Event{Kind: "user_msg", Text: "his own"})
	waitFor(t, "a push", func() bool { return a.count() == 1 })
	time.Sleep(100 * time.Millisecond)
	if a.count() != 1 {
		t.Fatalf("%d pushes, want 1", a.count())
	}
	a.mu.Lock()
	req, body := a.got[0], a.bodies[0]
	a.mu.Unlock()
	if len(body) != 0 || req.Method != "POST" || req.URL.Path != "/push/abc" {
		t.Errorf("push: %s %s with %d bytes", req.Method, req.URL.Path, len(body))
	}
	if req.Header.Get("Urgency") != "high" || req.Header.Get("TTL") == "" {
		t.Errorf("headers %v", req.Header)
	}
	// The VAPID header: a JWT for Apple's origin, signed by the key the
	// phone subscribed with.
	auth := req.Header.Get("Authorization")
	t1, k1, ok := strings.Cut(strings.TrimPrefix(auth, "vapid t="), ", k=")
	if !ok || !strings.HasPrefix(auth, "vapid t=") {
		t.Fatalf("authorization %q", auth)
	}
	_, info := r.onPhone(t, "GET", "/api/push", key, "")
	if !strings.Contains(info, `"key":"`+k1+`"`) {
		t.Errorf("k=%s is not the key the phone was given: %s", k1, info)
	}
	pubRaw, _ := base64.RawURLEncoding.DecodeString(k1)
	pub, err := ecdh.P256().NewPublicKey(pubRaw)
	if err != nil {
		t.Fatal(err)
	}
	der, _ := x509.MarshalPKIXPublicKey(pub)
	anyPub, _ := x509.ParsePKIXPublicKey(der)
	ecPub := anyPub.(*ecdsa.PublicKey)
	parts := strings.Split(t1, ".")
	if len(parts) != 3 {
		t.Fatalf("jwt %q", t1)
	}
	sig, _ := base64.RawURLEncoding.DecodeString(parts[2])
	sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if len(sig) != 64 || !ecdsa.Verify(ecPub, sum[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])) {
		t.Error("the JWT's signature does not verify")
	}
	head, _ := base64.RawURLEncoding.DecodeString(parts[0])
	rawClaims, _ := base64.RawURLEncoding.DecodeString(parts[1])
	var claims struct {
		Aud string
		Exp int64
		Sub string
	}
	json.Unmarshal(rawClaims, &claims)
	if !strings.Contains(string(head), `"ES256"`) || claims.Aud != a.URL || !strings.HasPrefix(claims.Sub, "mailto:") ||
		claims.Exp <= time.Now().Unix() || claims.Exp > time.Now().Add(12*time.Hour).Unix() {
		t.Errorf("jwt head %s claims %s", head, rawClaims)
	}
	// The preview comes from the Mac once, the newest message's first line.
	if res, _ := r.onPhone(t, "GET", "/api/notice", "", ""); res.StatusCode != 401 {
		t.Errorf("notice without a key: %d", res.StatusCode)
	}
	res, got := r.onPhone(t, "GET", "/api/notice", key, "")
	var n struct {
		SessionID int64 `json:"session_id"`
		Title     string
		Body      string
	}
	json.Unmarshal([]byte(got), &n)
	if res.StatusCode != 200 || n.SessionID != 9 || n.Title != "Clarke Two" || !strings.HasPrefix(n.Body, "Also, the moon") ||
		strings.Contains(n.Body, "Second") || utf8.RuneCountInString(n.Body) > noticeMaxRunes || !strings.HasSuffix(n.Body, "…") {
		t.Errorf("notice: %d %s", res.StatusCode, got)
	}
	if res, _ := r.onPhone(t, "GET", "/api/notice", key, ""); res.StatusCode != 204 {
		t.Errorf("notice again: %d, want 204", res.StatusCode)
	}
}

func TestPushReplyOnlyWhenTheAppIsClosed(t *testing.T) {
	r := newPhoneRig(t)
	a := newFakeApple(t)
	key := r.subscribed(t, a)
	// With the app's stream open, a reply is not pushed.
	req, _ := http.NewRequest("GET", r.phone.URL+"/api/events?key="+key, nil)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	id := r.s.B.Cfg.Get().Phones[0].ID
	waitFor(t, "the stream", func() bool { return r.s.phoneLooking(id) })
	herMessage(r, "nova_msg", "Here you go.")
	time.Sleep(150 * time.Millisecond)
	if a.count() != 0 {
		t.Errorf("%d pushes while the app was open", a.count())
	}
	if res, _ := r.onPhone(t, "GET", "/api/notice", key, ""); res.StatusCode != 204 {
		t.Errorf("notice: %d, want 204", res.StatusCode)
	}
	res.Body.Close()
	// Just after it closes, still nothing; a while later, the reply goes.
	waitFor(t, "the stream to close", func() bool {
		r.s.push.mu.Lock()
		defer r.s.push.mu.Unlock()
		return r.s.push.streams[id] == 0
	})
	herMessage(r, "nova_msg", "Still there?")
	time.Sleep(100 * time.Millisecond)
	if a.count() != 0 {
		t.Errorf("pushed %d right after the app closed", a.count())
	}
	r.s.push.mu.Lock()
	r.s.push.closed[id] = time.Now().Add(-time.Minute)
	r.s.push.mu.Unlock()
	herMessage(r, "nova_msg", "Still there?")
	waitFor(t, "a push", func() bool { return a.count() == 1 })
}

func TestPushGoneRemovesTheSubscription(t *testing.T) {
	r := newPhoneRig(t)
	a := newFakeApple(t)
	a.status = 410
	r.subscribed(t, a)
	herMessage(r, "initiative", "Good morning.")
	waitFor(t, "the subscription to go", func() bool { return r.s.B.Cfg.Get().Phones[0].Push == nil })
}

func TestForgettingAPhoneDropsItsPush(t *testing.T) {
	r := newPhoneRig(t)
	a := newFakeApple(t)
	r.subscribed(t, a)
	id := r.s.B.Cfg.Get().Phones[0].ID
	res, body := r.do(t, "GET", "/api/phone", "app-token", "")
	if !strings.Contains(body, `"notify":true`) {
		t.Errorf("phone view: %d %s", res.StatusCode, body)
	}
	if res, body := r.do(t, "DELETE", "/api/phone/"+id, "app-token", ""); res.StatusCode != 200 {
		t.Fatalf("forget: %d %s", res.StatusCode, body)
	}
	herMessage(r, "initiative", "Good morning.")
	time.Sleep(150 * time.Millisecond)
	if a.count() != 0 || len(r.s.B.Cfg.Get().Phones) != 0 {
		t.Errorf("%d pushes to a forgotten phone", a.count())
	}
}

func TestPushServiceWorkerIsServed(t *testing.T) {
	r := newPhoneRig(t)
	res, body := r.onPhone(t, "GET", "/sw.js", "", "")
	if ct := res.Header.Get("Content-Type"); res.StatusCode != 200 || !strings.Contains(ct, "javascript") || !strings.Contains(body, "showNotification") {
		t.Errorf("sw.js: %d %q", res.StatusCode, ct)
	}
}
