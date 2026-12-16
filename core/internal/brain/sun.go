package brain

import (
	"encoding/json"
	"math"
	"time"
)

// The sun in her world rises and sets when it does where the user lives:
// worked out from where home is (kept the first time she looks at the
// weather there) and the date, so it follows the seasons.

const homeCoordsKey = "home_coords"

type coords struct {
	Lat float64 `json:"lat"`
	Lon float64 `json:"lon"`
}

// Sun is when the sun rises and sets today, as local hours (7.5 is half
// past seven).
type Sun struct {
	Rise float64 `json:"rise"`
	Set  float64 `json:"set"`
}

func (b *Brain) homeCoords() (coords, bool) {
	var c coords
	if json.Unmarshal([]byte(b.S.Get(homeCoordsKey)), &c) != nil || (c.Lat == 0 && c.Lon == 0) {
		return coords{}, false
	}
	return c, true
}

// sunToday is when the sun rises and sets at home on now's day; false when
// where home is is not known yet.
func (b *Brain) sunToday(now time.Time) (Sun, bool) {
	c, ok := b.homeCoords()
	if !ok {
		return Sun{}, false
	}
	return sunTimes(c.Lat, c.Lon, now), true
}

// sunTimes uses NOAA's sunrise equations. Where the sun does not rise or
// set that day it gives a whole day or a whole night.
func sunTimes(lat, lon float64, now time.Time) Sun {
	rad := math.Pi / 180
	g := 2 * math.Pi / 365 * float64(now.YearDay()-1)
	eq := 229.18 * (0.000075 + 0.001868*math.Cos(g) - 0.032077*math.Sin(g) - 0.014615*math.Cos(2*g) - 0.040849*math.Sin(2*g))
	decl := 0.006918 - 0.399912*math.Cos(g) + 0.070257*math.Sin(g) - 0.006758*math.Cos(2*g) + 0.000907*math.Sin(2*g) - 0.002697*math.Cos(3*g) + 0.00148*math.Sin(3*g)
	x := math.Cos(90.833*rad)/(math.Cos(lat*rad)*math.Cos(decl)) - math.Tan(lat*rad)*math.Tan(decl)
	_, off := now.Zone()
	noon := (720-4*lon-eq)/60 + float64(off)/3600
	switch {
	case x >= 1: // polar night
		return Sun{Rise: noon, Set: noon}
	case x <= -1: // midnight sun
		return Sun{Rise: noon - 12, Set: noon + 12}
	}
	ha := math.Acos(x) / rad
	return Sun{Rise: noon - 4*ha/60, Set: noon + 4*ha/60}
}
