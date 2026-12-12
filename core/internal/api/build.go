package api

import (
	"net/http"
)

// builds is what the chat and the workshop show: why a build cannot start
// now (or empty), the one going, and the past ones, newest first.
func (s *Server) builds(w http.ResponseWriter, r *http.Request) {
	list := s.B.Builds()
	writeJSON(w, 200, map[string]any{"blocked": s.B.BuildBlocked(), "active": s.B.BuildActive(), "builds": list})
}

func (s *Server) buildRun(w http.ResponseWriter, r *http.Request) {
	id, _ := pathID(r)
	x, ok := s.B.BuildByID(id)
	if !ok {
		fail(w, 404, "no such build")
		return
	}
	writeJSON(w, 200, x)
}

func (s *Server) cancelBuild(w http.ResponseWriter, r *http.Request) {
	if err := s.B.BuildCancel(); err != nil {
		fail(w, 400, err.Error())
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}
