package api

import (
	"encoding/json"
	"io"
	"log"
	"net/http"
	"strconv"
	"strings"
)

// Her TV and the Jellyfin library behind it. The app holds only this
// core's token: the video and the posters are fetched here and passed on.

func (s *Server) jellyfin(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, s.B.JellyfinView())
}

func (s *Server) jellyfinConnect(w http.ResponseWriter, r *http.Request) {
	var in struct {
		URL      string `json:"url"`
		User     string `json:"user"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&in); err != nil {
		fail(w, 400, "unreadable request")
		return
	}
	v, err := s.B.JellyfinConnect(r.Context(), in.URL, in.User, in.Password)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	writeJSON(w, 200, v)
}

func (s *Server) jellyfinDisconnect(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, s.B.JellyfinDisconnect())
}

func (s *Server) putJellyfin(w http.ResponseWriter, r *http.Request) {
	var in struct {
		PlayOnHerOwn *bool `json:"play_on_her_own"`
		Sound        *bool `json:"sound"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&in); err != nil {
		fail(w, 400, "unreadable request")
		return
	}
	v, err := s.B.JellyfinSet(in.PlayOnHerOwn, in.Sound)
	if err != nil {
		fail(w, 500, err.Error())
		return
	}
	writeJSON(w, 200, v)
}

func (s *Server) jellyfinSearch(w http.ResponseWriter, r *http.Request) {
	items, err := s.B.TVSearch(r.Context(), r.URL.Query().Get("q"))
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"items": items})
}

func (s *Server) tvNow(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, s.B.TVView())
}

func (s *Server) tvPlay(w http.ResponseWriter, r *http.Request) {
	var in struct {
		ItemID string `json:"item_id"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&in); err != nil || strings.TrimSpace(in.ItemID) == "" {
		fail(w, 400, "an item_id is needed")
		return
	}
	if _, err := s.B.TVPlay(r.Context(), strings.TrimSpace(in.ItemID), "thomas"); err != nil {
		fail(w, 400, err.Error())
		return
	}
	writeJSON(w, 200, s.B.TVView())
}

func (s *Server) tvStop(w http.ResponseWriter, r *http.Request) {
	s.B.TVStop()
	writeJSON(w, 200, s.B.TVView())
}

// tvEnded is the app saying the video reached its end.
func (s *Server) tvEnded(w http.ResponseWriter, r *http.Request) {
	var in struct {
		ItemID string `json:"item_id"`
	}
	json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&in)
	s.B.TVEnded(in.ItemID)
	writeJSON(w, 200, s.B.TVView())
}

// tvPosition is the app saying where the video on her TV is, so she
// takes it in up to there and no further.
func (s *Server) tvPosition(w http.ResponseWriter, r *http.Request) {
	var in struct {
		ItemID string  `json:"item_id"`
		At     float64 `json:"at"`
	}
	json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&in)
	s.B.TVPosition(in.ItemID, in.At)
	w.WriteHeader(http.StatusNoContent)
}

// pass copies what the player needs from the server's answer.
func pass(w http.ResponseWriter, res *http.Response, keep ...string) {
	for _, k := range keep {
		if v := res.Header.Get(k); v != "" {
			w.Header().Set(k, v)
		}
	}
	w.WriteHeader(res.StatusCode)
}

func (s *Server) tvStream(w http.ResponseWriter, r *http.Request) {
	start, _ := strconv.ParseFloat(r.URL.Query().Get("start"), 64)
	if start < 0 || start != start || start > 1e6 {
		start = 0
	}
	if s.B.ServeTranscode(w, r, r.PathValue("itemId"), start) {
		return
	}
	res, err := s.B.JellyfinStream(r.Context(), r.PathValue("itemId"), r.Header, start)
	if err != nil {
		log.Printf("tv: the stream of %s failed: %v", r.PathValue("itemId"), err)
		fail(w, 502, err.Error())
		return
	}
	defer res.Body.Close()
	pass(w, res, "Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Last-Modified", "ETag")
	if r.Method != http.MethodHead {
		io.Copy(w, res.Body)
	}
}

func (s *Server) jellyfinImage(w http.ResponseWriter, r *http.Request) {
	res, err := s.B.JellyfinImage(r.Context(), r.PathValue("itemId"))
	if err != nil {
		fail(w, 502, err.Error())
		return
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		fail(w, 404, "no picture")
		return
	}
	w.Header().Set("Cache-Control", "private, max-age=86400")
	pass(w, res, "Content-Type", "Content-Length")
	io.Copy(w, res.Body)
}

// wardrobeWear is Thomas picking an outfit for her on the wardrobe card: she
// walks to her wardrobe and changes into it.
func (s *Server) wardrobeWear(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Outfit string `json:"outfit"`
	}
	json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&in)
	if err := s.B.Wear(in.Outfit); err != nil {
		writeJSON(w, 400, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, 200, s.B.HerRoom())
}
