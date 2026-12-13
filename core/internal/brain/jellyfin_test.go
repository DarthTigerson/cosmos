package brain

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"cosmos/core/internal/store"
)

// fakeJellyfin is a small Jellyfin: one user, three titles.
type fakeJellyfin struct {
	srv       *httptest.Server
	lastRange string
	lastPath  string
	lastQuery string
	gotToken  string
	lastAuth  string
	infos     int
	// film, when set, is what a transcode sends: slowly, always from its
	// beginning whatever range is asked (as the real server does).
	film       []byte
	transcodes atomic.Int32
	// empty: the user sees no library at all.
	empty bool
}

const (
	jfMovie   = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1"
	jfEpisode = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa2"
	jfMkv     = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa3"
	jfShow    = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa4"
)

func newFakeJellyfin(t *testing.T) *fakeJellyfin {
	f := &fakeJellyfin{}
	items := map[string]string{
		jfMovie:   `{"Id":"` + jfMovie + `","Name":"Blade Runner","Type":"Movie","ProductionYear":1982,"RunTimeTicks":71400000000,"ImageTags":{"Primary":"x"},"MediaSources":[{"Container":"mov,mp4,m4a","MediaStreams":[{"Type":"Video","Codec":"h264"},{"Type":"Audio","Codec":"aac"}]}]}`,
		jfEpisode: `{"Id":"` + jfEpisode + `","Name":"Pilot","Type":"Episode","SeriesName":"Severance","ParentIndexNumber":1,"IndexNumber":1,"ProductionYear":2022,"RunTimeTicks":18000000000,"MediaSources":[{"Id":"ms2","Container":"matroska,webm","MediaStreams":[{"Type":"Video","Codec":"hevc"},{"Index":2,"Type":"Subtitle","Codec":"ass","Language":"eng","DisplayTitle":"English - Signs","IsTextSubtitleStream":true},{"Index":3,"Type":"Subtitle","Codec":"subrip","Language":"eng","DisplayTitle":"English - SUBRIP","IsTextSubtitleStream":true}]}]}`,
		jfShow:    `{"Id":"` + jfShow + `","Name":"Severance","Type":"Series","ProductionYear":2022}`,
		jfMkv:     `{"Id":"` + jfMkv + `","Name":"Dune","Type":"Movie","ProductionYear":2021,"RunTimeTicks":90000000000,"MediaSources":[{"Container":"matroska,webm","MediaStreams":[{"Type":"Video","Codec":"hevc"},{"Type":"Audio","Codec":"eac3"}]}]}`,
	}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /Users/AuthenticateByName", func(w http.ResponseWriter, r *http.Request) {
		if a := r.Header.Get("Authorization"); !strings.HasPrefix(a, `MediaBrowser Client="Cosmos", Device="Cosmos", DeviceId="cosmos-`) {
			http.Error(w, "bad header "+a, 400)
			return
		}
		var in struct{ Username, Pw string }
		json.NewDecoder(r.Body).Decode(&in)
		if in.Username != "thomas" || in.Pw != "hunter2" {
			http.Error(w, "no", 401)
			return
		}
		io.WriteString(w, `{"AccessToken":"tok-123","User":{"Id":"u1","Name":"thomas"}}`)
	})
	authed := func(h http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if !strings.Contains(r.Header.Get("Authorization"), `Token="tok-123"`) {
				http.Error(w, "no", 401)
				return
			}
			f.gotToken = "tok-123"
			h(w, r)
		}
	}
	mux.HandleFunc("GET /Users/u1/Items", authed(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if !strings.Contains(q.Get("IncludeItemTypes"), "Episode") || q.Get("Recursive") != "true" {
			http.Error(w, "bad query", 400)
			return
		}
		var out []string
		if f.empty {
			io.WriteString(w, `{"Items":[]}`)
			return
		}
		term := strings.ToLower(q.Get("searchTerm"))
		if q.Get("SortBy") == "Random" {
			out = append(out, items[jfEpisode])
		} else {
			for _, id := range []string{jfMovie, jfEpisode, jfMkv} {
				if strings.Contains(strings.ToLower(items[id]), `"name":"`+term) || (term != "" && strings.Contains(strings.ToLower(items[id]), term)) {
					out = append(out, items[id])
				}
			}
		}
		fmt.Fprintf(w, `{"Items":[%s]}`, strings.Join(out, ","))
	}))
	mux.HandleFunc("GET /Users/u1/Items/{id}", authed(func(w http.ResponseWriter, r *http.Request) {
		if it, ok := items[r.PathValue("id")]; ok {
			io.WriteString(w, it)
			return
		}
		http.NotFound(w, r)
	}))
	mux.HandleFunc("GET /Videos/{id}/{rest}", authed(func(w http.ResponseWriter, r *http.Request) {
		f.lastRange, f.lastPath, f.lastQuery, f.lastAuth = r.Header.Get("Range"), r.URL.Path, r.URL.RawQuery, r.Header.Get("Authorization")
		if f.film != nil && r.PathValue("rest") == "stream.mp4" {
			f.transcodes.Add(1)
			w.Header().Set("Content-Type", "video/mp4")
			for i := 0; i < len(f.film); i += 1000 {
				w.Write(f.film[i:min(i+1000, len(f.film))])
				w.(http.Flusher).Flush()
				time.Sleep(time.Millisecond)
			}
			return
		}
		if f.lastRange != "" {
			w.Header().Set("Content-Range", "bytes 0-3/100")
			w.Header().Set("Accept-Ranges", "bytes")
			w.Header().Set("Content-Type", "video/mp4")
			w.WriteHeader(206)
			io.WriteString(w, "abcd")
			return
		}
		w.Header().Set("Content-Type", "video/mp4")
		io.WriteString(w, "whole")
	}))
	mux.HandleFunc("GET /Videos/{id}/{ms}/Subtitles/{idx}/0/Stream.srt", authed(func(w http.ResponseWriter, r *http.Request) {
		f.lastPath, f.lastAuth = r.URL.Path, r.Header.Get("Authorization")
		io.WriteString(w, "1\r\n00:00:05,200 --> 00:00:07,000\r\n<i>Who are you?</i>\r\n\r\n2\r\n00:01:40,000 --> 00:01:42,000\r\n{\\an8}It was me\\Nall along.\r\n\r\n3\r\n00:01:42,000 --> 00:01:43,000\r\n[door slams]\r\n")
	}))
	mux.HandleFunc("POST /Items/{id}/PlaybackInfo", authed(func(w http.ResponseWriter, r *http.Request) {
		f.infos++
		var in struct{ DeviceProfile map[string]any }
		json.NewDecoder(r.Body).Decode(&in)
		if in.DeviceProfile == nil {
			http.Error(w, "no profile", 400)
			return
		}
		fmt.Fprintf(w, `{"PlaySessionId":"ps1","MediaSources":[{"TranscodingUrl":"/Videos/%s/stream.mp4?VideoCodec=h264&AudioCodec=aac&PlaySessionId=ps1&ApiKey=jf-key"}]}`, r.PathValue("id"))
	}))
	mux.HandleFunc("GET /Items/Counts", authed(func(w http.ResponseWriter, r *http.Request) {
		if f.empty {
			io.WriteString(w, `{"MovieCount":0,"SeriesCount":0,"EpisodeCount":0}`)
			return
		}
		io.WriteString(w, `{"MovieCount":2,"SeriesCount":1,"EpisodeCount":1}`)
	}))
	mux.HandleFunc("GET /Shows/NextUp", authed(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("seriesId") != jfShow {
			io.WriteString(w, `{"Items":[]}`)
			return
		}
		fmt.Fprintf(w, `{"Items":[%s]}`, items[jfEpisode])
	}))
	mux.HandleFunc("GET /Items/{id}/Images/Primary", authed(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/jpeg")
		io.WriteString(w, "jpeg")
	}))
	f.srv = httptest.NewServer(mux)
	t.Cleanup(f.srv.Close)
	return f
}

func (r *rig) connectJellyfin(t *testing.T, f *fakeJellyfin) {
	t.Helper()
	if _, err := r.b.JellyfinConnect(context.Background(), f.srv.URL+"/", "thomas", "hunter2"); err != nil {
		t.Fatal(err)
	}
}

func TestJellyfinLoginKeepsTokenButNeverThePassword(t *testing.T) {
	r := newRig(t)
	f := newFakeJellyfin(t)
	if _, err := r.b.JellyfinConnect(context.Background(), f.srv.URL, "thomas", "nope-pw"); err == nil || strings.Contains(err.Error(), "nope-pw") {
		t.Fatalf("a bad password should be refused plainly, got %v", err)
	}
	if r.b.JellyfinView()["connected"] != false {
		t.Fatal("a refused login must not connect")
	}
	view, err := r.b.JellyfinConnect(context.Background(), f.srv.URL+"/", "thomas", "hunter2")
	if err != nil {
		t.Fatal(err)
	}
	if view["connected"] != true || view["user"] != "thomas" || view["url"] != f.srv.URL {
		t.Fatalf("view: %v", view)
	}
	raw, _ := json.Marshal(view)
	if strings.Contains(string(raw), "tok-123") || strings.Contains(string(raw), "hunter2") {
		t.Fatalf("the view leaks a secret: %s", raw)
	}
	cfg := r.b.Cfg.Get()
	if cfg.Jellyfin.Token != "tok-123" || cfg.Jellyfin.UserID != "u1" {
		t.Fatalf("token and user id are kept: %+v", cfg.Jellyfin)
	}
	saved, _ := json.Marshal(cfg)
	if strings.Contains(string(saved), "hunter2") {
		t.Fatal("the password was stored")
	}
	if v := r.b.JellyfinDisconnect(); v["connected"] != false || r.b.Cfg.Get().Jellyfin.Token != "" {
		t.Fatal("disconnect forgets the login")
	}
}

func TestTVToolsRefuseWhenNotConnected(t *testing.T) {
	r := newRig(t)
	for _, tool := range []string{"tv.play", "tv.find", "tv.stop"} {
		_, err := r.b.runTool(context.Background(), StepCall{Tool: tool, Query: "x"})
		if err == nil || !strings.Contains(err.Error(), "Settings → Her TV") {
			t.Errorf("%s: %v", tool, err)
		}
	}
}

func TestTVPlayFindStopAndHerRoom(t *testing.T) {
	r := newRig(t)
	f := newFakeJellyfin(t)
	r.connectJellyfin(t, f)
	ctx := context.Background()
	sig, unsub := r.b.Bus.Subscribe()
	defer unsub()

	found, err := r.b.runTool(ctx, StepCall{Tool: "tv.find", Query: "blade"})
	if err != nil || r.b.currentTV() != nil || !strings.Contains(fmt.Sprint(found), "Blade Runner") {
		t.Fatalf("find lists without playing: %v %v", found, err)
	}
	res, err := r.b.runTool(ctx, StepCall{Tool: "tv.play", Query: "Blade Runner"})
	if err != nil {
		t.Fatal(err)
	}
	if m := res.(map[string]any); m["playing"] != "Blade Runner" || m["started_by"] != "clarke" {
		t.Fatalf("%v", m)
	}
	tv := r.b.currentTV()
	if tv == nil || tv.ItemID != jfMovie || tv.DurationSec != 7140 || tv.Year != 1982 {
		t.Fatalf("state: %+v", tv)
	}
	sawTV := false
	for len(sig) > 0 {
		if s := <-sig; s.Kind == "tv" {
			sawTV = true
		}
	}
	if !sawTV {
		t.Error("playing is published as a tv signal")
	}
	v := r.b.HerRoom()
	if v.TV == nil || v.Clarke.Activity != "watching" || (v.Clarke.At != "bed" && v.Clarke.At != "tv") {
		t.Fatalf("she watches: %+v", v.Clarke)
	}
	if note := r.b.roomNote(); !strings.Contains(note, "You put Blade Runner (1982) on your TV") {
		t.Errorf("note: %s", note)
	}
	// The app reports the end of some other item: ignored. Then of this.
	r.b.TVEnded(jfMkv)
	if r.b.currentTV() == nil {
		t.Fatal("another item's end must not stop this one")
	}
	r.b.TVEnded(jfMovie)
	if r.b.currentTV() != nil || r.b.HerRoom().Clarke.Activity == "watching" {
		t.Fatal("the end puts the camera back")
	}
	// A vague ask picks at random, an episode names its show.
	res, err = r.b.runTool(ctx, StepCall{Tool: "tv.play", Query: "put something on"})
	if err != nil || r.b.currentTV().Series != "Severance S1E1" {
		t.Fatalf("%v %+v", err, r.b.currentTV())
	}
	if res, _ = r.b.runTool(ctx, StepCall{Tool: "tv.stop"}); res.(map[string]any)["stopped"] != "Pilot" || r.b.currentTV() != nil {
		t.Fatalf("stop: %v", res)
	}
	if _, err := r.b.runTool(ctx, StepCall{Tool: "tv.play", Query: "zzzz"}); err == nil {
		t.Fatal("nothing matches: say so")
	}
}

func TestThomasPuttingSomethingOnIsToldToHer(t *testing.T) {
	r := newRig(t)
	f := newFakeJellyfin(t)
	r.connectJellyfin(t, f)
	if _, err := r.b.TVPlay(context.Background(), jfMovie, "thomas"); err != nil {
		t.Fatal(err)
	}
	if note := r.b.roomNote(); !strings.Contains(note, "Thomas put Blade Runner (1982) on your TV for you") {
		t.Errorf("note: %s", note)
	}
	if r.b.currentTV().By != "thomas" {
		t.Fatal("by")
	}
	if _, err := r.b.TVPlay(context.Background(), "../etc", "thomas"); err == nil {
		t.Fatal("ids are checked")
	}
}

func TestPlayingEndsWhenItWasNeverReportedFinished(t *testing.T) {
	r := newRig(t)
	f := newFakeJellyfin(t)
	r.connectJellyfin(t, f)
	r.b.TVPlay(context.Background(), jfMovie, "clarke")
	r.now = r.now.Add(7140*time.Second + 11*time.Minute)
	if r.b.currentTV() != nil {
		t.Fatal("it should have run out")
	}
}

func TestStreamDirectOrTranscodedAndRangePassesThrough(t *testing.T) {
	r := newRig(t)
	f := newFakeJellyfin(t)
	r.connectJellyfin(t, f)
	h := http.Header{"Range": {"bytes=0-3"}}
	res, err := r.b.JellyfinStream(context.Background(), jfMovie, h, 0)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != 206 || string(body) != "abcd" || f.lastRange != "bytes=0-3" || f.lastPath != "/Videos/"+jfMovie+"/stream" || !strings.Contains(f.lastQuery, "static=true") {
		t.Fatalf("direct: %d %s %q %s %s", res.StatusCode, body, f.lastRange, f.lastPath, f.lastQuery)
	}
	res, err = r.b.JellyfinStream(context.Background(), jfMkv, http.Header{}, 0)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if f.lastPath != "/Videos/"+jfMkv+"/stream.mp4" || !strings.Contains(f.lastQuery, "PlaySessionId=ps1") || !strings.Contains(f.lastQuery, "VideoCodec=h264") || strings.Contains(f.lastQuery, "jf-key") || f.lastRange != "" {
		t.Fatalf("transcode: %s %s %q", f.lastPath, f.lastQuery, f.lastRange)
	}
	// The player's next request joins the same transcode.
	res, err = r.b.JellyfinStream(context.Background(), jfMkv, h, 0)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if f.infos != 1 || f.lastRange != "" {
		t.Fatalf("one session per play: %d asks, range %q", f.infos, f.lastRange)
	}
	// A seek asks for the same transcode from that point.
	res, err = r.b.JellyfinStream(context.Background(), jfMkv, h, 90.5)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if f.infos != 1 || !strings.Contains(f.lastQuery, "StartTimeTicks=905000000") || !strings.Contains(f.lastQuery, "PlaySessionId=ps1-905000000") {
		t.Fatalf("seek: %d asks, %s", f.infos, f.lastQuery)
	}
	if _, err := r.b.JellyfinStream(context.Background(), "x/../y", h, 0); err == nil {
		t.Fatal("ids are checked")
	}
}

func TestPlayOnHerOwnOnlyWhenAllowedAndQuiet(t *testing.T) {
	r := newRig(t)
	f := newFakeJellyfin(t)
	r.connectJellyfin(t, f)
	r.b.Rand = func(int) int { return 0 }
	r.now = time.Date(2026, 11, 20, 15, 0, 0, 0, time.Local)
	try := func() bool {
		r.b.S.Set("tv_last_try", "")
		r.b.tvOwnChoice(r.b.Cfg.Get(), r.now)
		for i := 0; i < 100 && r.b.tv.auto.Load(); i++ {
			time.Sleep(10 * time.Millisecond)
		}
		time.Sleep(50 * time.Millisecond)
		return r.b.currentTV() != nil
	}
	if try() {
		t.Fatal("off by default: only when asked")
	}
	c := r.b.Cfg.Get()
	c.Jellyfin.PlayOnHerOwn = true
	r.b.Cfg.Set(c)
	r.b.S.AddEvent(store.Event{At: r.now.Add(-5 * time.Minute), Kind: "user_msg", Text: "hi"})
	if try() {
		t.Fatal("not while he has just talked to her")
	}
	r.now = r.now.Add(25 * time.Minute)
	if !try() {
		t.Fatal("awake, idle and he is quiet: she may")
	}
	if r.b.currentTV().By != "clarke" {
		t.Fatal("by")
	}
}

func TestAnEmptyLibrarySaysWhy(t *testing.T) {
	r := newRig(t)
	f := newFakeJellyfin(t)
	r.connectJellyfin(t, f)
	if items, err := r.b.TVSearch(context.Background(), "nothing like it"); err != nil || len(items) != 0 {
		t.Fatalf("a search that misses is not an error: %v %v", items, err)
	}
	f.empty = true
	_, err := r.b.TVSearch(context.Background(), "blade")
	if err == nil || !strings.Contains(err.Error(), "can see no films or shows") || !strings.Contains(err.Error(), "Access") {
		t.Fatalf("err = %v", err)
	}
}

func TestAShowPlaysItsNextEpisode(t *testing.T) {
	r := newRig(t)
	f := newFakeJellyfin(t)
	r.connectJellyfin(t, f)
	n, err := r.b.TVPlay(context.Background(), jfShow, "thomas")
	if err != nil {
		t.Fatal(err)
	}
	if n.ItemID != jfEpisode || n.Series != "Severance S1E1" {
		t.Fatalf("now = %+v", n)
	}
}
