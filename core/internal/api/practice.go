package api

import (
	"encoding/json"
	"net/http"
	"strconv"

	"cosmos/core/internal/brain"
	"cosmos/core/internal/store"
)

// practice is what the Practice screen starts from: where she may
// practise, whether a run can start (and if not, why), the run going now
// with its latest steps, the past runs, and how well she knows what the
// user will think.
func (s *Server) practice(w http.ResponseWriter, r *http.Request) {
	cfg := s.B.Cfg.Get()
	runs := s.B.PracticeRows(100)
	type activeView struct {
		store.PracticeRun
		// How many steps each phase has taken, and the most it may take.
		InvestigateSteps int `json:"investigate_steps"`
		ImplementSteps   int `json:"implement_steps"`
		InvestigateLimit int `json:"investigate_limit"`
		ImplementLimit   int `json:"implement_limit"`
		Decisions        int `json:"decisions"`
	}
	view := struct {
		Repos       []string                  `json:"repos"`
		Server      string                    `json:"server"`
		Blocked     string                    `json:"blocked"` // why a run cannot start now; empty when it can
		Active      *activeView               `json:"active"`
		Runs        []brain.PracticeRunRow    `json:"runs"`
		Calibration brain.PracticeCalibration `json:"calibration"`
	}{Repos: cfg.PracticeRepos, Server: cfg.PracticeServer, Blocked: s.B.PracticeBlocked(), Runs: runs, Calibration: s.B.PracticeCalibration()}
	if view.Repos == nil {
		view.Repos = []string{}
	}
	if id := s.B.PracticeActive(); id != 0 {
		if run, ok := s.B.S.GetPracticeRun(id); ok {
			av := activeView{InvestigateLimit: cfg.PracticeInvestigateSteps, ImplementLimit: cfg.PracticeImplementSteps}
			for _, st := range run.Steps {
				switch st.Phase {
				case "investigate":
					av.InvestigateSteps++
				case "implement":
					av.ImplementSteps++
				}
			}
			ds, _ := s.B.S.PracticeDecisions(id)
			av.Decisions = len(ds)
			// Only the latest steps, and none of the bulky parts.
			if n := len(run.Steps); n > 10 {
				run.Steps = run.Steps[n-10:]
			}
			run.Diff, run.RealDiff, run.Replay = "", "", nil
			av.PracticeRun = run
			view.Active = &av
		}
	}
	writeJSON(w, 200, view)
}

func (s *Server) practiceCommits(w http.ResponseWriter, r *http.Request) {
	commits, err := s.B.PracticeCommits(r.Context(), r.URL.Query().Get("repo"))
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	writeJSON(w, 200, commits)
}

func (s *Server) startPractice(w http.ResponseWriter, r *http.Request) {
	var in brain.PracticeRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&in); err != nil {
		fail(w, 400, "unreadable: "+err.Error())
		return
	}
	run, err := s.B.PracticeStart(r.Context(), in)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	writeJSON(w, 200, run)
}

func (s *Server) cancelPractice(w http.ResponseWriter, r *http.Request) {
	if err := s.B.PracticeCancel(); err != nil {
		fail(w, 400, err.Error())
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func (s *Server) practiceRun(w http.ResponseWriter, r *http.Request) {
	id, _ := pathID(r)
	detail, err := s.B.PracticeRun(id)
	if err != nil {
		fail(w, 404, err.Error())
		return
	}
	writeJSON(w, 200, detail)
}

func (s *Server) reviewPractice(w http.ResponseWriter, r *http.Request) {
	id, _ := pathID(r)
	var in brain.PracticeReview
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&in); err != nil {
		fail(w, 400, "unreadable: "+err.Error())
		return
	}
	detail, err := s.B.ReviewPractice(id, in)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	writeJSON(w, 200, detail)
}

func (s *Server) practiceLessons(w http.ResponseWriter, r *http.Request) {
	lessons, err := s.B.PracticeLessonRows(r.URL.Query().Get("retired") == "1")
	if err != nil {
		fail(w, 500, err.Error())
		return
	}
	writeJSON(w, 200, lessons)
}

func (s *Server) retirePracticeLesson(w http.ResponseWriter, r *http.Request) {
	id, _ := strconv.ParseInt(r.PathValue("id"), 10, 64)
	var in struct {
		Retired bool `json:"retired"`
	}
	in.Retired = true
	json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&in)
	if err := s.B.RetirePracticeLesson(id, in.Retired); err != nil {
		fail(w, 404, err.Error())
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// practicePicture serves one screenshot kept with a run.
func (s *Server) practicePicture(w http.ResponseWriter, r *http.Request) {
	id, _ := pathID(r)
	path := s.B.PracticePicture(id, r.PathValue("name"))
	if path == "" {
		fail(w, 404, "no such picture")
		return
	}
	w.Header().Set("Cache-Control", "private, max-age=86400")
	http.ServeFile(w, r, path)
}
