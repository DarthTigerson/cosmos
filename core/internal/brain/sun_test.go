package brain

import (
	"math"
	"testing"
	"time"
)

func TestSunRisesAndSetsWhenItDoesThere(t *testing.T) {
	london, _ := time.LoadLocation("Europe/London")
	near := func(got, want float64) bool { return math.Abs(got-want) < 0.1 }
	// 16 December: about 08:03 and 15:53.
	s := sunTimes(51.5074, -0.1278, time.Date(2026, 12, 16, 12, 0, 0, 0, london))
	if !near(s.Rise, 8.05) || !near(s.Set, 15.88) {
		t.Fatalf("London in December = %+v", s)
	}
	// 21 June, in summer time: about 04:43 and 21:21.
	s = sunTimes(51.5074, -0.1278, time.Date(2026, 6, 21, 12, 0, 0, 0, london))
	if !near(s.Rise, 4.72) || !near(s.Set, 21.36) {
		t.Fatalf("London in June = %+v", s)
	}
	// Far north in winter the sun does not rise.
	if s := sunTimes(78, 15, time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)); s.Rise != s.Set {
		t.Fatalf("Svalbard in December = %+v", s)
	}
}
