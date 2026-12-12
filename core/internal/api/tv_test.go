package api

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"cosmos/core/internal/brain"
	"cosmos/core/internal/config"
	"cosmos/core/internal/llm"
	"cosmos/core/internal/store"
)

const movieID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1"

func fakeJellyfin(t *testing.T, ranges *[]string) *httptest.Server {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /Users/AuthenticateByName", func(w http.ResponseWriter, r *http.Request) {
		var in struct{ Username, Pw string }
		json.NewDecoder(r.Body).Decode(&in)
		if in.Pw != "pw" {
			http.Error(w, "no", 401)
			return
		}
		io.WriteString(w, `{"AccessToken":"jf-secret","User":{"Id":"u1","Name":"thomas"}}`)
	})
	mux.HandleFunc("GET /Users/u1/Items", func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"Items":[{"Id":"`+movieID+`","Name":"Blade Runner","Type":"Movie","ProductionYear":1982,"RunTimeTicks":71400000000,"ImageTags":{"Primary":"x"}}]}`)
	})
	mux.HandleFunc("GET /Users/u1/Items/{id}", func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"Id":"`+movieID+`","Name":"Blade Runner","Type":"Movie","ProductionYear":1982,"RunTimeTicks":71400000000,"MediaSources":[{"Container":"mp4","MediaStreams":[{"Type":"Video","Codec":"h264"},{"Type":"Audio","Codec":"aac"}]}]}`)
	})
	mux.HandleFunc("GET /Videos/{id}/stream", func(w http.ResponseWriter, r *http.Request) {
		*ranges = append(*ranges, r.Header.Get("Range"))
		w.Header().Set("Content-Range", "bytes 2-5/100")
		w.WriteHeader(206)
		io.WriteString(w, "cdef")
	})
	mux.HandleFunc("GET /Items/{id}/Images/Primary", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/jpeg")
		io.WriteString(w, "jpeg")
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv
}

func TestTVRoutes(t *testing.T) {
	st, err := store.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	cfg, _ := config.Load("")
	srv := &Server{B: brain.New(st, &llm.Fake{}, cfg), Token: "app-token"}
	h := srv.Handler()
	var ranges []string
	jf := fakeJellyfin(t, &ranges)

	call := func(method, path, body string, withAuth bool) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if withAuth {
			req.Header.Set("Authorization", "Bearer app-token")
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		return w
	}

	if w := call("GET", "/api/tv/stream/"+movieID, "", false); w.Code != 401 {
		t.Fatalf("the stream needs the app's token: %d", w.Code)
	}
	if w := call("GET", "/api/tv/stream/"+movieID+"?token=app-token", "", false); w.Code != 502 || !strings.Contains(w.Body.String(), "not connected") {
		t.Fatalf("not connected: %d %s", w.Code, w.Body)
	}
	if w := call("POST", "/api/tv/play", `{"item_id":"`+movieID+`"}`, true); w.Code != 400 {
		t.Fatalf("play before connecting: %d", w.Code)
	}
	if w := call("POST", "/api/jellyfin/connect", `{"url":"`+jf.URL+`","user":"thomas","password":"bad"}`, true); w.Code != 400 {
		t.Fatalf("bad password: %d", w.Code)
	}
	w := call("POST", "/api/jellyfin/connect", `{"url":"`+jf.URL+`","user":"thomas","password":"pw"}`, true)
	if w.Code != 200 || strings.Contains(w.Body.String(), "jf-secret") || !strings.Contains(w.Body.String(), `"connected":true`) {
		t.Fatalf("connect: %d %s", w.Code, w.Body)
	}
	for _, p := range []string{"/api/jellyfin", "/api/config"} {
		if b := call("GET", p, "", true).Body.String(); strings.Contains(b, "jf-secret") {
			t.Fatalf("%s leaks the token: %s", p, b)
		}
	}
	// Saving the whole settings cannot bring the login back or wipe it.
	call("PUT", "/api/config", `{"user_name":"T","companion_name":"C","planning":"auto","jellyfin":{"token":"evil","url":"http://x"}}`, true)
	if got := srv.B.Cfg.Get().Jellyfin; got.Token != "jf-secret" {
		t.Fatalf("config put changed the login: %+v", got)
	}
	if w := call("PUT", "/api/jellyfin", `{"play_on_her_own":true,"sound":false}`, true); !strings.Contains(w.Body.String(), `"play_on_her_own":true`) || !strings.Contains(w.Body.String(), `"sound":false`) {
		t.Fatalf("put: %s", w.Body)
	}
	if w := call("GET", "/api/jellyfin/search?q=blade", "", true); !strings.Contains(w.Body.String(), "Blade Runner") || !strings.Contains(w.Body.String(), "/api/jellyfin/image/"+movieID) {
		t.Fatalf("search: %s", w.Body)
	}
	if w := call("GET", "/api/jellyfin/image/"+movieID, "", true); w.Code != 200 || w.Body.String() != "jpeg" {
		t.Fatalf("image: %d %s", w.Code, w.Body)
	}
	if w := call("POST", "/api/tv/play", `{"item_id":"`+movieID+`"}`, true); w.Code != 200 || !strings.Contains(w.Body.String(), `"by":"thomas"`) {
		t.Fatalf("play: %d %s", w.Code, w.Body)
	}
	if w := call("GET", "/api/tv", "", true); !strings.Contains(w.Body.String(), `"playing":true`) || !strings.Contains(w.Body.String(), "Blade Runner") {
		t.Fatalf("tv: %s", w.Body)
	}
	req := httptest.NewRequest("GET", "/api/tv/stream/"+movieID+"?token=app-token", nil)
	req.Header.Set("Range", "bytes=2-5")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != 206 || rec.Body.String() != "cdef" || rec.Header().Get("Content-Range") != "bytes 2-5/100" || len(ranges) != 1 || ranges[0] != "bytes=2-5" {
		t.Fatalf("stream: %d %q %v %v", rec.Code, rec.Body, rec.Header(), ranges)
	}
	if w := call("POST", "/api/tv/ended", `{"item_id":"`+movieID+`"}`, true); !strings.Contains(w.Body.String(), `"playing":false`) {
		t.Fatalf("ended: %s", w.Body)
	}
	call("POST", "/api/tv/play", `{"item_id":"`+movieID+`"}`, true)
	if w := call("POST", "/api/tv/stop", "", true); !strings.Contains(w.Body.String(), `"playing":false`) {
		t.Fatalf("stop: %s", w.Body)
	}
	if w := call("POST", "/api/jellyfin/disconnect", "", true); !strings.Contains(w.Body.String(), `"connected":false`) {
		t.Fatalf("disconnect: %s", w.Body)
	}
}
