package brain

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync/atomic"
	"time"
)

// The weather on her island is the weather where the user lives, as it is
// now: the core looks every skyEvery, whether or not she does, and her
// home and her room note both follow it. Her own log of readings (what is
// normal) is still kept only when she looks.

const (
	skyKey   = "home_sky"
	skyEvery = 15 * time.Minute
	// skyStale is how old the live weather may be before the island falls
	// back on her last reading.
	skyStale = 90 * time.Minute
)

// HomeSky is the weather at home just now.
type HomeSky struct {
	Place    string    `json:"place"`
	Code     int       `json:"code"`
	TempC    float64   `json:"temp_c"`
	WindKph  float64   `json:"wind_kph"`
	GustKph  float64   `json:"gust_kph"`
	WindDeg  float64   `json:"wind_deg"`
	RainMm   float64   `json:"rain_mm"`
	CloudPct float64   `json:"cloud_pct"`
	VisM     float64   `json:"vis_m"`
	At       time.Time `json:"at"`
}

var skyBusy atomic.Bool

func (b *Brain) homeSky() (HomeSky, bool) {
	var s HomeSky
	if json.Unmarshal([]byte(b.S.Get(skyKey)), &s) != nil || s.At.IsZero() {
		return HomeSky{}, false
	}
	return s, true
}

// skyTick fetches the weather at home when the last look is old.
func (b *Brain) skyTick(ctx context.Context) {
	place := strings.TrimSpace(b.Cfg.Get().Location)
	if b.Weather == nil || place == "" {
		return
	}
	if s, ok := b.homeSky(); ok && b.Now().Sub(s.At) < skyEvery {
		return
	}
	if !skyBusy.CompareAndSwap(false, true) {
		return
	}
	defer skyBusy.Store(false)
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	w, err := b.Weather.Fetch(ctx, place)
	if err != nil {
		b.Log.Printf("sky: %v", err)
		return
	}
	b.keepHomeSky(w)
}

func (b *Brain) keepHomeSky(w Weather) {
	s := HomeSky{Place: w.Place, Code: w.Code, TempC: w.TempC, WindKph: w.WindKph, GustKph: w.GustKph, WindDeg: w.WindDeg,
		RainMm: w.RainMm, CloudPct: w.CloudPct, VisM: w.VisM, At: b.Now()}
	raw, _ := json.Marshal(s)
	b.S.Set(skyKey, string(raw))
	if w.Lat != 0 || w.Lon != 0 {
		raw, _ := json.Marshal(coords{Lat: w.Lat, Lon: w.Lon})
		b.S.Set(homeCoordsKey, string(raw))
	}
	b.Bus.Publish("room", nil)
}

// skyNote is the weather on her island, for her room note.
func (b *Brain) skyNote(now time.Time) string {
	s, ok := b.homeSky()
	if !ok || now.Sub(s.At) > skyStale {
		return ""
	}
	out := fmt.Sprintf("The weather on your island is the weather in %s right now: %s, %.0f°, %.0f%% cloud, wind %.0f km/h from the %s", s.Place, describeCode(s.Code), s.TempC, s.CloudPct, s.WindKph, compass(s.WindDeg))
	if s.GustKph > s.WindKph+10 {
		out += fmt.Sprintf(", gusting %.0f", s.GustKph)
	}
	if s.RainMm > 0 {
		out += fmt.Sprintf(", %.1f mm of rain this hour", s.RainMm)
	}
	if sun, ok := b.sunToday(now); ok {
		out += fmt.Sprintf(". The sun rises at %s and sets at %s today", hourWords(sun.Rise), hourWords(sun.Set))
	}
	return out + "."
}

func hourWords(h float64) string {
	m := int(h*60+0.5) % (24 * 60)
	if m < 0 {
		m += 24 * 60
	}
	return fmt.Sprintf("%02d:%02d", m/60, m%60)
}
