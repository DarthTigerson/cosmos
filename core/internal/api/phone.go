package api

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io/fs"
	"math/big"
	"mime"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"cosmos/core/internal/config"
)

// The phone: a small web app the user adds to an iPhone's Home Screen, to
// talk with her when away from the desk. It has its own listener, over
// HTTPS with a certificate this computer makes (the phone trusts it by a
// profile it installs once), and only the chat's routes. Each paired
// phone has its own key; the app's token does not work there.

const (
	phoneDefaultPort = "7719"
	// A pairing code lasts this long, and this many wrong tries throw it
	// away.
	pairCodeLife  = 10 * time.Minute
	pairMaxMisses = 5
	// Leaf certificates last 397 days (iOS refuses longer), and are made
	// again when a month is left.
	phoneLeafLife  = 397 * 24 * time.Hour
	phoneLeafRenew = 30 * 24 * time.Hour
)

//go:embed phone
var phoneFiles embed.FS

func init() {
	// Safari reads the app's manifest only with its own type.
	mime.AddExtensionType(".webmanifest", "application/manifest+json")
}

// ---------- the listener ----------

// ApplyPhoneListener makes the phone's listener match the setting: started,
// moved, or stopped.
func (s *Server) ApplyPhoneListener() {
	want, err := listenAddress(s.B.Cfg.Get().ListenPhone, phoneDefaultPort)
	s.phoneMu.Lock()
	defer s.phoneMu.Unlock()
	s.phoneErr = ""
	if err != nil {
		want, s.phoneErr = "", err.Error()
	}
	if want == s.phoneOn {
		return
	}
	s.stopPhoneLocked()
	if want == "" {
		return
	}
	host, _, _ := net.SplitHostPort(want)
	cert, err := s.phoneCert(host)
	if err != nil {
		s.phoneErr = "could not make the phone's certificate: " + err.Error()
		return
	}
	ln, err := net.Listen("tcp", want)
	if err != nil {
		s.phoneErr = "could not listen there: " + err.Error()
		return
	}
	srv := &http.Server{
		Handler:           s.phoneHandler(),
		TLSConfig:         &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12},
		ReadHeaderTimeout: 10 * time.Second,
	}
	s.phone, s.phoneOn, s.phoneAt = srv, want, ln.Addr().String()
	go srv.ServeTLS(ln, "", "")
}

// StopPhoneListener closes the phone's listener when the core stops.
func (s *Server) StopPhoneListener() {
	s.phoneMu.Lock()
	defer s.phoneMu.Unlock()
	s.stopPhoneLocked()
}

func (s *Server) stopPhoneLocked() {
	if s.phone != nil {
		s.phone.Close()
		s.phone, s.phoneOn, s.phoneAt = nil, "", ""
	}
}

// phoneHandler serves the phone's app and the chat's routes, nothing else.
func (s *Server) phoneHandler() http.Handler {
	mux := http.NewServeMux()
	app, _ := fs.Sub(phoneFiles, "phone")
	mux.Handle("GET /", http.FileServerFS(app))
	mux.HandleFunc("GET /cosmos.mobileconfig", s.phoneProfile)
	mux.HandleFunc("POST /pair", s.pairPhone)
	mux.HandleFunc("GET /api/today", s.phoneAuth(s.today))
	mux.HandleFunc("GET /api/state", s.phoneAuth(s.state))
	mux.HandleFunc("POST /api/message", s.phoneAuth(s.message))
	mux.HandleFunc("GET /api/events", s.phoneAuth(s.phoneEvents))
	mux.HandleFunc("GET /api/sessions", s.phoneAuth(s.sessions))
	mux.HandleFunc("POST /api/sessions", s.phoneAuth(s.newSession))
	mux.HandleFunc("GET /api/sessions/{id}", s.phoneAuth(s.session))
	mux.HandleFunc("POST /api/sessions/{id}/open", s.phoneAuth(s.openSession))
	mux.HandleFunc("GET /api/images/{id}", s.phoneAuth(s.image))
	mux.HandleFunc("GET /api/images/{id}/model", s.phoneAuth(s.imageModel))
	mux.HandleFunc("GET /api/now", s.phoneAuth(s.herNow))
	mux.HandleFunc("GET /api/push", s.phoneAuth(s.pushInfo))
	mux.HandleFunc("PUT /api/push", s.phoneAuth(s.putPush))
	mux.HandleFunc("DELETE /api/push", s.phoneAuth(s.deletePush))
	mux.HandleFunc("GET /api/notice", s.phoneAuth(s.notice))
	mux.HandleFunc("GET /api/call", s.phoneAuth(s.phoneCall))
	mux.HandleFunc("GET /api/her.vrm", s.phoneAuth(s.herModel))
	mux.HandleFunc("GET /api/values", s.phoneAuth(s.values))
	// What the desk app shows that is worth having in a pocket too: her
	// mind's day, her memories, the calendar, the lists, her home (the TV,
	// her wardrobe). Settings, models and builds stay on the Mac.
	mux.HandleFunc("GET /api/mind", s.phoneAuth(s.mind))
	mux.HandleFunc("GET /api/memories", s.phoneAuth(s.memories))
	mux.HandleFunc("GET /api/calendar", s.phoneAuth(s.calendar))
	mux.HandleFunc("GET /api/lists", s.phoneAuth(s.lists))
	mux.HandleFunc("POST /api/lists", s.phoneAuth(s.addToList))
	mux.HandleFunc("PUT /api/lists/items/{id}", s.phoneAuth(s.tickListItem))
	mux.HandleFunc("DELETE /api/lists/items/{id}", s.phoneAuth(s.deleteListItem))
	mux.HandleFunc("GET /api/room", s.phoneAuth(func(w http.ResponseWriter, r *http.Request) { writeJSON(w, 200, s.B.HerRoom()) }))
	mux.HandleFunc("GET /api/tv", s.phoneAuth(s.tvNow))
	mux.HandleFunc("POST /api/tv/stop", s.phoneAuth(s.tvStop))
	mux.HandleFunc("POST /api/wardrobe/wear", s.phoneAuth(s.wardrobeWear))
	// What she asks of them: her proposals from the night, and "who is
	// this?" about someone the camera saw. Changing or forgetting people
	// stays on the Mac.
	mux.HandleFunc("GET /api/sleep", s.phoneAuth(s.sleepView))
	mux.HandleFunc("POST /api/proposals/{id}", s.phoneAuth(s.decide))
	mux.HandleFunc("GET /api/people", s.phoneAuth(s.people))
	mux.HandleFunc("GET /api/people/{id}", s.phoneAuth(s.person))
	mux.HandleFunc("GET /api/people/{id}/faces", s.phoneAuth(s.personFaces))
	mux.HandleFunc("GET /api/faces/unknown", s.phoneAuth(s.unknownFaces))
	mux.HandleFunc("GET /api/faces/{id}", s.phoneAuth(s.getFace))
	mux.HandleFunc("POST /api/faces/groups/{id}", s.phoneAuth(s.answerFaces))
	mux.HandleFunc("POST /api/faces/maybe/{id}", s.phoneAuth(s.answerMaybe))
	// Her pastimes from a distance: putting something on her TV, her
	// voice, and her books and podcasts to see and to ask her to read or
	// listen to. Adding books or feeds and connecting Jellyfin stay on the
	// Mac.
	mux.HandleFunc("GET /api/jellyfin/search", s.phoneAuth(s.jellyfinSearch))
	mux.HandleFunc("GET /api/jellyfin/image/{itemId}", s.phoneAuth(s.jellyfinImage))
	mux.HandleFunc("POST /api/tv/play", s.phoneAuth(s.tvPlay))
	mux.HandleFunc("GET /api/voices", s.phoneAuth(s.voices))
	mux.HandleFunc("PUT /api/voices", s.phoneAuth(s.setVoice))
	mux.HandleFunc("GET /api/books", s.phoneAuth(s.books))
	mux.HandleFunc("GET /api/books/{id}/cover", s.phoneAuth(s.bookCover))
	mux.HandleFunc("POST /api/books/{id}/read", s.phoneAuth(s.readBook))
	mux.HandleFunc("GET /api/podcasts", s.phoneAuth(s.podcasts))
	mux.HandleFunc("GET /api/podcasts/feeds/{id}/art", s.phoneAuth(s.feedArt))
	mux.HandleFunc("GET /api/podcasts/feeds/{id}/episodes", s.phoneAuth(s.feedEpisodes))
	mux.HandleFunc("POST /api/podcasts/episodes/{id}/listen", s.phoneAuth(s.listenToEpisode))
	// Her talks with Claude, read-only, open and closed alike; Claude's own
	// conversation id stays on the Mac.
	mux.HandleFunc("GET /api/claude", s.phoneAuth(func(w http.ResponseWriter, r *http.Request) {
		talks := s.B.ClaudeTalks()
		for i := range talks {
			talks[i].Conversation = ""
		}
		writeJSON(w, 200, map[string]any{"available": s.B.Claude != nil, "talks": talks})
	}))
	s.watchForPushes()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		// A call's socket is named by its own scheme (older Safari does not
		// count wss: as 'self'), and her model's pictures are read from
		// blob: addresses.
		ws := "ws://" + r.Host
		if r.TLS != nil {
			ws = "wss://" + r.Host
		}
		h.Set("Content-Security-Policy", "default-src 'self'; img-src 'self' blob: data:; connect-src 'self' blob: "+ws+"; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		if strings.HasPrefix(r.URL.Path, "/api/") || r.URL.Path == "/pair" {
			h.Set("Cache-Control", "no-store")
		} else if strings.HasPrefix(r.URL.Path, "/vendor/") {
			// The libraries carry their version in their name.
			h.Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			h.Set("Cache-Control", "no-cache")
		}
		mux.ServeHTTP(w, r)
	})
}

// herNow says in a few words what she is doing in her room, for the
// phone's card about her; the rest of the room stays on the desk.
func (s *Server) herNow(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, map[string]string{"doing": s.B.HerRoom().Clarke.Doing})
}

// phoneAuth lets through a request carrying a paired phone's key, as a
// bearer token or, for the event stream and pictures, in the address.
func (s *Server) phoneAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		got, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if got == "" {
			got = r.URL.Query().Get("key")
		}
		phone, ok := s.phoneByKey(got)
		if !ok {
			fail(w, http.StatusUnauthorized, "this phone is not paired")
			return
		}
		s.phoneSeen(phone.ID)
		next(w, r.WithContext(context.WithValue(r.Context(), phoneCtxKey{}, phone)))
	}
}

func hashPhoneKey(key string) string {
	sum := sha256.Sum256([]byte(key))
	return hex.EncodeToString(sum[:])
}

func (s *Server) phoneByKey(key string) (config.Phone, bool) {
	if key == "" {
		return config.Phone{}, false
	}
	want := []byte(hashPhoneKey(key))
	for _, p := range s.B.Cfg.Get().Phones {
		if subtle.ConstantTimeCompare(want, []byte(p.KeyHash)) == 1 {
			return p, true
		}
	}
	return config.Phone{}, false
}

// phoneSeen notes when a phone was last used, at most once a minute.
func (s *Server) phoneSeen(id string) {
	now := time.Now()
	s.phoneMu.Lock()
	if s.phoneLast == nil {
		s.phoneLast = map[string]time.Time{}
	}
	if now.Sub(s.phoneLast[id]) < time.Minute {
		s.phoneMu.Unlock()
		return
	}
	s.phoneLast[id] = now
	s.phoneMu.Unlock()
	s.B.S.Set("phone_seen_"+id, now.UTC().Format(time.RFC3339))
}

// ---------- pairing ----------

// Codes leave out letters and digits that are easy to misread (0 O 1 I L).
const pairAlphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"

func newPairCode() string {
	raw := make([]byte, 8)
	rand.Read(raw)
	var sb strings.Builder
	for i, b := range raw {
		if i == 4 {
			sb.WriteByte('-')
		}
		sb.WriteByte(pairAlphabet[int(b)%len(pairAlphabet)])
	}
	return sb.String()
}

func cleanPairCode(code string) string {
	return strings.ToUpper(strings.NewReplacer("-", "", " ", "").Replace(strings.TrimSpace(code)))
}

// pairPhone trades a pairing code for the phone's own key. A code works
// once; a new one replaces the last.
func (s *Server) pairPhone(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Code string `json:"code"`
		Name string `json:"name"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<12)).Decode(&in) != nil {
		fail(w, 400, "send {\"code\": \"...\"}")
		return
	}
	s.phoneMu.Lock()
	code, until := s.pairCode, s.pairUntil
	match := code != "" && time.Now().Before(until) &&
		subtle.ConstantTimeCompare([]byte(cleanPairCode(in.Code)), []byte(cleanPairCode(code))) == 1
	if !match {
		s.pairMisses++
		if s.pairMisses >= pairMaxMisses {
			s.pairCode, s.pairMisses = "", 0
		}
		s.phoneMu.Unlock()
		fail(w, http.StatusForbidden, "that code is wrong or has run out; ask the Mac for a new one")
		return
	}
	s.pairCode, s.pairMisses = "", 0
	s.phoneMu.Unlock()

	raw := make([]byte, 32)
	rand.Read(raw)
	key := "phone-" + hex.EncodeToString(raw)
	id := make([]byte, 6)
	rand.Read(id)
	name := strings.TrimSpace(in.Name)
	if name == "" || len(name) > 60 {
		name = "Phone"
	}
	phone := config.Phone{ID: hex.EncodeToString(id), Name: name, KeyHash: hashPhoneKey(key), AddedAt: time.Now().UTC()}
	cfg := s.B.Cfg.Get()
	cfg.Phones = append(cfg.Phones, phone)
	if err := s.B.Cfg.Set(cfg); err != nil {
		fail(w, 500, err.Error())
		return
	}
	s.B.Bus.Publish("phones", nil)
	writeJSON(w, 200, map[string]string{"key": key, "id": phone.ID})
}

// ---------- the Mac's side ----------

type phoneView struct {
	Listen    string         `json:"listen"`
	Listening string         `json:"listening"`
	Error     string         `json:"error"`
	URL       string         `json:"url"`
	Profile   string         `json:"profile"`
	Addresses []localAddress `json:"addresses"`
	Phones    []phoneEntry   `json:"phones"`
}

type phoneEntry struct {
	ID       string    `json:"id"`
	Name     string    `json:"name"`
	AddedAt  time.Time `json:"added_at"`
	LastSeen string    `json:"last_seen"`
	Notify   bool      `json:"notify"`
}

func (s *Server) phoneInfo(w http.ResponseWriter, r *http.Request) {
	cfg := s.B.Cfg.Get()
	s.phoneMu.Lock()
	v := phoneView{Listen: cfg.ListenPhone, Listening: s.phoneAt, Error: s.phoneErr, Addresses: localAddresses(), Phones: []phoneEntry{}}
	s.phoneMu.Unlock()
	if v.Listening != "" {
		v.URL = "https://" + v.Listening + "/"
		v.Profile = filepath.Join(s.phoneDir(), "Cosmos.mobileconfig")
	}
	for _, p := range cfg.Phones {
		v.Phones = append(v.Phones, phoneEntry{ID: p.ID, Name: p.Name, AddedAt: p.AddedAt, LastSeen: s.B.S.Get("phone_seen_" + p.ID), Notify: p.Push != nil})
	}
	writeJSON(w, 200, v)
}

func (s *Server) putPhone(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Listen *string `json:"listen"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<12)).Decode(&in); err != nil {
		fail(w, 400, "unreadable: "+err.Error())
		return
	}
	if in.Listen != nil {
		if _, err := listenAddress(*in.Listen, phoneDefaultPort); err != nil {
			fail(w, 400, err.Error())
			return
		}
		cfg := s.B.Cfg.Get()
		cfg.ListenPhone = strings.TrimSpace(*in.Listen)
		if err := s.B.Cfg.Set(cfg); err != nil {
			fail(w, 500, err.Error())
			return
		}
	}
	s.ApplyPhoneListener()
	s.phoneInfo(w, r)
}

// newPhoneCode makes the one-time code a phone pairs with.
func (s *Server) newPhoneCode(w http.ResponseWriter, r *http.Request) {
	s.phoneMu.Lock()
	at := s.phoneAt
	if at == "" {
		s.phoneMu.Unlock()
		fail(w, 409, "the phone's listener is off; choose an address for it first")
		return
	}
	s.pairCode, s.pairUntil, s.pairMisses = newPairCode(), time.Now().Add(pairCodeLife), 0
	code, until := s.pairCode, s.pairUntil
	s.phoneMu.Unlock()
	writeJSON(w, 200, map[string]any{"code": code, "expires_at": until.UTC(), "url": "https://" + at + "/"})
}

// forgetPhone takes a phone's key back. The listener starts again, so a
// stream it still had open is cut too.
func (s *Server) forgetPhone(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	cfg := s.B.Cfg.Get()
	kept := []config.Phone{}
	for _, p := range cfg.Phones {
		if p.ID != id {
			kept = append(kept, p)
		}
	}
	if len(kept) == len(cfg.Phones) {
		fail(w, 404, "no such phone")
		return
	}
	cfg.Phones = kept
	if err := s.B.Cfg.Set(cfg); err != nil {
		fail(w, 500, err.Error())
		return
	}
	s.StopPhoneListener()
	s.ApplyPhoneListener()
	s.B.Bus.Publish("phones", nil)
	s.phoneInfo(w, r)
}

// revealPhoneProfile shows the profile in Finder, to AirDrop it to the
// phone. Only that one file, made by the core, is ever shown.
func (s *Server) revealPhoneProfile(w http.ResponseWriter, r *http.Request) {
	path := filepath.Join(s.phoneDir(), "Cosmos.mobileconfig")
	if _, err := os.Stat(path); err != nil {
		fail(w, 404, "there is no profile yet; turn the phone on first")
		return
	}
	if err := exec.Command("open", "-R", path).Run(); err != nil {
		fail(w, 500, "could not show it in Finder: "+err.Error())
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// ---------- the certificate ----------

func (s *Server) phoneDir() string { return filepath.Join(s.DataDir, "phone") }

// phoneCert gives the listener a certificate for ip, signed by this
// computer's own authority, making either when missing, the leaf also
// when it is for another address or near its end.
func (s *Server) phoneCert(ip string) (tls.Certificate, error) {
	dir := s.phoneDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return tls.Certificate{}, err
	}
	ca, caKey, err := loadOrMakeCA(dir)
	if err != nil {
		return tls.Certificate{}, err
	}
	if err := os.WriteFile(filepath.Join(dir, "Cosmos.mobileconfig"), caProfile(ca.Raw), 0o600); err != nil {
		return tls.Certificate{}, err
	}
	certPath, keyPath := filepath.Join(dir, "cert.pem"), filepath.Join(dir, "key.pem")
	if pair, err := tls.LoadX509KeyPair(certPath, keyPath); err == nil {
		leaf, err := x509.ParseCertificate(pair.Certificate[0])
		if err == nil && leaf.CheckSignatureFrom(ca) == nil && len(leaf.IPAddresses) == 1 &&
			leaf.IPAddresses[0].Equal(net.ParseIP(ip)) && time.Until(leaf.NotAfter) > phoneLeafRenew {
			return pair, nil
		}
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return tls.Certificate{}, err
	}
	now := time.Now()
	tmpl := &x509.Certificate{
		SerialNumber: serial(),
		Subject:      pkix.Name{CommonName: ip},
		NotBefore:    now.Add(-time.Hour),
		NotAfter:     now.Add(phoneLeafLife),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		IPAddresses:  []net.IP{net.ParseIP(ip)},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, ca, &key.PublicKey, caKey)
	if err != nil {
		return tls.Certificate{}, err
	}
	if err := writePEM(certPath, "CERTIFICATE", der); err != nil {
		return tls.Certificate{}, err
	}
	keyDER, _ := x509.MarshalECPrivateKey(key)
	if err := writePEM(keyPath, "EC PRIVATE KEY", keyDER); err != nil {
		return tls.Certificate{}, err
	}
	return tls.LoadX509KeyPair(certPath, keyPath)
}

func loadOrMakeCA(dir string) (*x509.Certificate, *ecdsa.PrivateKey, error) {
	certPath, keyPath := filepath.Join(dir, "ca.pem"), filepath.Join(dir, "ca-key.pem")
	if pair, err := tls.LoadX509KeyPair(certPath, keyPath); err == nil {
		ca, err := x509.ParseCertificate(pair.Certificate[0])
		if key, ok := pair.PrivateKey.(*ecdsa.PrivateKey); err == nil && ok && ca.IsCA {
			return ca, key, nil
		}
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, nil, err
	}
	host, _ := os.Hostname()
	now := time.Now()
	tmpl := &x509.Certificate{
		SerialNumber:          serial(),
		Subject:               pkix.Name{CommonName: "Cosmos on " + strings.TrimSuffix(host, ".local"), Organization: []string{"Cosmos"}},
		NotBefore:             now.Add(-time.Hour),
		NotAfter:              now.AddDate(10, 0, 0),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
		BasicConstraintsValid: true,
		IsCA:                  true,
		MaxPathLenZero:        true,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		return nil, nil, err
	}
	if err := writePEM(certPath, "CERTIFICATE", der); err != nil {
		return nil, nil, err
	}
	keyDER, _ := x509.MarshalECPrivateKey(key)
	if err := writePEM(keyPath, "EC PRIVATE KEY", keyDER); err != nil {
		return nil, nil, err
	}
	ca, err := x509.ParseCertificate(der)
	return ca, key, err
}

func serial() *big.Int {
	n, _ := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 127))
	return n
}

func writePEM(path, kind string, der []byte) error {
	return os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: kind, Bytes: der}), 0o600)
}

// caProfile is the profile an iPhone installs to trust this computer's
// authority: the certificate only, never its key.
func caProfile(caDER []byte) []byte {
	sum := sha256.Sum256(caDER)
	uuid := func(salt byte) string {
		h := sha256.Sum256(append([]byte{salt}, sum[:]...))
		return fmt.Sprintf("%X-%X-%X-%X-%X", h[0:4], h[4:6], h[6:8], h[8:10], h[10:16])
	}
	var b bytes.Buffer
	fmt.Fprintf(&b, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>PayloadContent</key>
	<array>
		<dict>
			<key>PayloadCertificateFileName</key>
			<string>cosmos-ca.cer</string>
			<key>PayloadContent</key>
			<data>%s</data>
			<key>PayloadDisplayName</key>
			<string>Cosmos certificate authority</string>
			<key>PayloadIdentifier</key>
			<string>local.cosmos.phone.ca</string>
			<key>PayloadType</key>
			<string>com.apple.security.root</string>
			<key>PayloadUUID</key>
			<string>%s</string>
			<key>PayloadVersion</key>
			<integer>1</integer>
		</dict>
	</array>
	<key>PayloadDescription</key>
	<string>Lets this phone trust the Cosmos app on your Mac, so it can talk to Clarke over HTTPS.</string>
	<key>PayloadDisplayName</key>
	<string>Cosmos</string>
	<key>PayloadIdentifier</key>
	<string>local.cosmos.phone</string>
	<key>PayloadType</key>
	<string>Configuration</string>
	<key>PayloadUUID</key>
	<string>%s</string>
	<key>PayloadVersion</key>
	<integer>1</integer>
</dict>
</plist>
`, base64.StdEncoding.EncodeToString(caDER), uuid(1), uuid(2))
	return b.Bytes()
}

// phoneProfile hands out the profile, so the phone can fetch it from
// Safari. It holds only the public certificate.
func (s *Server) phoneProfile(w http.ResponseWriter, r *http.Request) {
	raw, err := os.ReadFile(filepath.Join(s.phoneDir(), "Cosmos.mobileconfig"))
	if err != nil {
		fail(w, 404, "no profile yet")
		return
	}
	w.Header().Set("Content-Type", "application/x-apple-aspen-config")
	w.Header().Set("Content-Disposition", `attachment; filename="Cosmos.mobileconfig"`)
	w.Write(raw)
}

// listenAddress turns a listen setting into an address to listen on, or
// says why it cannot be one: it must be an address of this computer, not
// the loopback one (already served) and not "everywhere".
func listenAddress(setting, defaultPort string) (string, error) {
	setting = strings.TrimSpace(setting)
	if setting == "" {
		return "", nil
	}
	host, port, err := net.SplitHostPort(setting)
	if err != nil {
		host, port = setting, defaultPort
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
