package brain

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"cosmos/core/internal/config"
)

// Her TV plays from the user's own Jellyfin server. The core logs in once
// with the user's password (never kept), holds the access token in her
// settings, and does all the talking to the server itself: the app only
// ever sees this core's /api/tv routes, so it never holds the token.

const errNoJellyfin = "Jellyfin is not connected: connect it in Settings → Her TV"

// TVNow is what is playing on her TV.
type TVNow struct {
	ItemID      string    `json:"item_id"`
	Title       string    `json:"title"`
	Year        int       `json:"year,omitempty"`
	Series      string    `json:"series,omitempty"` // "Show S2E3" for an episode
	Kind        string    `json:"kind"`
	StartedAt   time.Time `json:"started_at"`
	DurationSec int       `json:"duration_sec"`
	// By is who put it on: "clarke" (she chose, or was asked to) or
	// "thomas" (he picked it for her). The names are the roles, not the
	// configured names.
	By string `json:"by"`
	// Sound is whether the app plays its sound; it follows the setting.
	Sound bool `json:"sound"`
	// Direct is whether the file plays as it is, so the player seeks in it
	// itself; else a seek asks for the transcode again from that point.
	Direct bool `json:"direct"`
}

// TVItem is one match in the library.
type TVItem struct {
	ID         string `json:"id"`
	Title      string `json:"title"`
	Year       int    `json:"year,omitempty"`
	Series     string `json:"series,omitempty"`
	Kind       string `json:"kind"`
	RuntimeMin int    `json:"runtime_min,omitempty"`
	Poster     string `json:"poster,omitempty"` // a path of this core's API
}

type tvState struct {
	mu     sync.Mutex
	now    *TVNow
	direct map[string]bool
	// transcode is the server's own transcoding address per item, so every
	// request the player makes joins one transcode instead of starting more.
	transcode map[string]string
	// encoding is the play session of the transcode last asked for, ended
	// on the server when another starts or the TV stops so two never run.
	encoding string
	auto     atomic.Bool
	// tape keeps the transcode playing for the player (tvtape.go).
	tape   *tvTape
	taping sync.Mutex
}

type jfItem struct {
	ID                string            `json:"Id"`
	Name              string            `json:"Name"`
	Type              string            `json:"Type"`
	SeriesName        string            `json:"SeriesName"`
	ProductionYear    int               `json:"ProductionYear"`
	ParentIndexNumber int               `json:"ParentIndexNumber"`
	IndexNumber       int               `json:"IndexNumber"`
	RunTimeTicks      int64             `json:"RunTimeTicks"`
	ImageTags         map[string]string `json:"ImageTags"`
	MediaSources      []struct {
		ID           string `json:"Id"`
		Container    string `json:"Container"`
		MediaStreams []struct {
			Index                int    `json:"Index"`
			Type                 string `json:"Type"`
			Codec                string `json:"Codec"`
			Language             string `json:"Language"`
			DisplayTitle         string `json:"DisplayTitle"`
			IsTextSubtitleStream bool   `json:"IsTextSubtitleStream"`
		} `json:"MediaStreams"`
	} `json:"MediaSources"`
}

var jfID = regexp.MustCompile(`^[0-9a-fA-F-]{8,40}$`)

func (it jfItem) view() TVItem {
	v := TVItem{ID: it.ID, Title: it.Name, Year: it.ProductionYear, Kind: it.Type, RuntimeMin: int(it.RunTimeTicks / 600000000)}
	v.Series = it.series()
	if it.ImageTags["Primary"] != "" {
		v.Poster = "/api/jellyfin/image/" + it.ID
	}
	return v
}

func (it jfItem) series() string {
	if it.SeriesName == "" {
		return ""
	}
	s := it.SeriesName
	if it.ParentIndexNumber > 0 && it.IndexNumber > 0 {
		s += fmt.Sprintf(" S%dE%d", it.ParentIndexNumber, it.IndexNumber)
	}
	return s
}

// browserPlayable says whether the file can go to a <video> as it is: an
// mp4 or webm container with codecs Chromium plays. Anything else is
// transcoded by the server to h264/aac.
func (it jfItem) browserPlayable() bool {
	if len(it.MediaSources) == 0 {
		return false
	}
	src := it.MediaSources[0]
	okContainer := false
	for _, c := range strings.Split(strings.ToLower(src.Container), ",") {
		switch strings.TrimSpace(c) {
		case "mp4", "m4v", "mov", "webm":
			okContainer = true
		}
	}
	if !okContainer {
		return false
	}
	video, audio := false, false
	for _, st := range src.MediaStreams {
		codec := strings.ToLower(st.Codec)
		switch st.Type {
		case "Video":
			video = codec == "h264" || codec == "vp8" || codec == "vp9" || codec == "av1"
		case "Audio":
			// The first audio track is the one that plays.
			if !audio {
				audio = codec == "aac" || codec == "mp3" || codec == "opus" || codec == "vorbis"
				if !audio {
					return false
				}
			}
		}
	}
	return video
}

// ---- the connection ----

func (b *Brain) jfClient() *http.Client {
	if b.JellyfinHTTP != nil {
		return b.JellyfinHTTP
	}
	return &http.Client{Timeout: 20 * time.Second}
}

func (b *Brain) jfDeviceID() string {
	id := b.S.Get("jellyfin_device")
	if id == "" {
		raw := make([]byte, 8)
		rand.Read(raw)
		id = hex.EncodeToString(raw)
		b.S.Set("jellyfin_device", id)
	}
	return "cosmos-" + id
}

func (b *Brain) jfAuthHeader(token string) string {
	h := fmt.Sprintf(`MediaBrowser Client="Cosmos", Device="Cosmos", DeviceId="%s", Version="1"`, b.jfDeviceID())
	if token != "" {
		h += fmt.Sprintf(`, Token="%s"`, token)
	}
	return h
}

// jfDeviceHeader on a request names a device of Cosmos's own to make it as
// (it is not sent).
const jfDeviceHeader = "X-Cosmos-Device"

func jfConnected(j config.Jellyfin) bool { return j.URL != "" && j.Token != "" && j.UserID != "" }

// JellyfinView is the connection as the Settings panel shows it. The
// token is never in it.
func (b *Brain) JellyfinView() map[string]any {
	j := b.Cfg.Get().Jellyfin
	return map[string]any{"url": j.URL, "user": j.User, "connected": jfConnected(j), "play_on_her_own": j.PlayOnHerOwn, "sound": j.Sound}
}

func cleanJellyfinURL(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", errors.New("the server address is needed, for example http://192.168.1.20:8096")
	}
	if !strings.Contains(raw, "://") {
		raw = "http://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", errors.New("that is not a server address, for example http://192.168.1.20:8096")
	}
	u.RawQuery, u.Fragment, u.User = "", "", nil
	return strings.TrimRight(u.String(), "/"), nil
}

// JellyfinConnect logs in with the user's password and keeps the token.
// The password goes to their server and nowhere else, and is not stored
// or logged.
func (b *Brain) JellyfinConnect(ctx context.Context, server, user, password string) (map[string]any, error) {
	base, err := cleanJellyfinURL(server)
	if err != nil {
		return nil, err
	}
	user = strings.TrimSpace(user)
	if user == "" {
		return nil, errors.New("the Jellyfin username is needed")
	}
	body, _ := json.Marshal(map[string]string{"Username": user, "Pw": password})
	req, err := http.NewRequestWithContext(ctx, "POST", base+"/Users/AuthenticateByName", bytes.NewReader(body))
	if err != nil {
		return nil, errors.New("that is not a server address")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", b.jfAuthHeader(""))
	res, err := b.jfClient().Do(req)
	if err != nil {
		return nil, fmt.Errorf("could not reach Jellyfin at %s", base)
	}
	defer res.Body.Close()
	switch {
	case res.StatusCode == 401 || res.StatusCode == 403 || res.StatusCode == 400:
		return nil, errors.New("Jellyfin said the username or password is wrong. Check them and connect again.")
	case res.StatusCode != 200:
		return nil, fmt.Errorf("Jellyfin answered with an error (%d)", res.StatusCode)
	}
	var out struct {
		AccessToken string `json:"AccessToken"`
		User        struct {
			ID   string `json:"Id"`
			Name string `json:"Name"`
		} `json:"User"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&out); err != nil || out.AccessToken == "" || out.User.ID == "" {
		return nil, errors.New("that does not look like a Jellyfin server")
	}
	c := b.Cfg.Get()
	c.Jellyfin.URL, c.Jellyfin.User, c.Jellyfin.UserID, c.Jellyfin.Token = base, out.User.Name, out.User.ID, out.AccessToken
	if c.Jellyfin.User == "" {
		c.Jellyfin.User = user
	}
	if err := b.Cfg.Set(c); err != nil {
		return nil, err
	}
	return b.JellyfinView(), nil
}

// JellyfinDisconnect forgets the login and stops whatever is playing.
func (b *Brain) JellyfinDisconnect() map[string]any {
	c := b.Cfg.Get()
	c.Jellyfin.URL, c.Jellyfin.User, c.Jellyfin.UserID, c.Jellyfin.Token = "", "", "", ""
	b.Cfg.Set(c)
	b.TVStop()
	return b.JellyfinView()
}

// JellyfinSet changes the two choices; nil leaves one as it is.
func (b *Brain) JellyfinSet(playOnHerOwn, sound *bool) (map[string]any, error) {
	c := b.Cfg.Get()
	if playOnHerOwn != nil {
		c.Jellyfin.PlayOnHerOwn = *playOnHerOwn
	}
	if sound != nil {
		c.Jellyfin.Sound = *sound
	}
	if err := b.Cfg.Set(c); err != nil {
		return nil, err
	}
	b.Bus.Publish("tv", b.TVView())
	return b.JellyfinView(), nil
}

// jfOpen sends one authenticated request to the server. The caller closes
// the body.
func (b *Brain) jfOpen(ctx context.Context, client *http.Client, path string, q url.Values, header http.Header) (*http.Response, error) {
	return b.jfDo(ctx, client, "GET", path, q, header, nil)
}

func (b *Brain) jfDo(ctx context.Context, client *http.Client, method, path string, q url.Values, header http.Header, body []byte) (*http.Response, error) {
	j := b.Cfg.Get().Jellyfin
	if !jfConnected(j) {
		return nil, errors.New(errNoJellyfin)
	}
	u := j.URL + path
	if len(q) > 0 {
		u += "?" + q.Encode()
	}
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, u, rd)
	if err != nil {
		return nil, err
	}
	for k, v := range header {
		req.Header[k] = v
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	auth := b.jfAuthHeader(j.Token)
	// Her senses read the file as a device of their own: to Jellyfin, a
	// second stream from the player's device can end the player's own.
	if dev := req.Header.Get(jfDeviceHeader); dev != "" {
		req.Header.Del(jfDeviceHeader)
		auth = strings.Replace(auth, `DeviceId="`+b.jfDeviceID()+`"`, `DeviceId="`+b.jfDeviceID()+"-"+dev+`"`, 1)
		auth = strings.Replace(auth, `Device="Cosmos"`, `Device="Cosmos `+dev+`"`, 1)
	}
	req.Header.Set("Authorization", auth)
	res, err := client.Do(req)
	if err != nil {
		return nil, errors.New("could not reach the Jellyfin server")
	}
	if res.StatusCode == 401 {
		res.Body.Close()
		return nil, errors.New("Jellyfin no longer accepts the login: connect it again in Settings → Her TV")
	}
	return res, nil
}

func (b *Brain) jfJSON(ctx context.Context, path string, q url.Values, out any) error {
	res, err := b.jfOpen(ctx, b.jfClient(), path, q, nil)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return fmt.Errorf("Jellyfin answered with an error (%d)", res.StatusCode)
	}
	return json.NewDecoder(io.LimitReader(res.Body, 8<<20)).Decode(out)
}

// ---- the library ----

const jfTypes = "Movie,Series,Episode,Video,MusicVideo"

func (b *Brain) jfSearch(ctx context.Context, query string, limit int, random bool) ([]jfItem, error) {
	j := b.Cfg.Get().Jellyfin
	if !jfConnected(j) {
		return nil, errors.New(errNoJellyfin)
	}
	q := url.Values{}
	q.Set("IncludeItemTypes", jfTypes)
	q.Set("Recursive", "true")
	q.Set("Limit", fmt.Sprint(limit))
	q.Set("Fields", "ProductionYear,RunTimeTicks,ImageTags")
	if random {
		q.Set("SortBy", "Random")
	} else {
		q.Set("searchTerm", strings.TrimSpace(query))
	}
	var out struct {
		Items []jfItem `json:"Items"`
	}
	if err := b.jfJSON(ctx, "/Users/"+url.PathEscape(j.UserID)+"/Items", q, &out); err != nil {
		return nil, err
	}
	if len(out.Items) == 0 {
		if why := b.jfWhyEmpty(ctx, j.UserID, j.User); why != "" {
			return nil, errors.New(why)
		}
	}
	return out.Items, nil
}

// jfWhyEmpty says why nothing was found when the user can see no videos at
// all, which is a setting in Jellyfin, not a search that missed; "" when the
// library has videos and the search simply matched none.
func (b *Brain) jfWhyEmpty(ctx context.Context, userID, user string) string {
	var n struct {
		MovieCount, SeriesCount, EpisodeCount, MusicVideoCount, BoxSetCount int
	}
	q := url.Values{"userId": {userID}}
	if err := b.jfJSON(ctx, "/Items/Counts", q, &n); err != nil {
		return ""
	}
	if n.MovieCount+n.SeriesCount+n.EpisodeCount+n.MusicVideoCount > 0 {
		return ""
	}
	return fmt.Sprintf("the Jellyfin user %q can see no films or shows: in Jellyfin, open Dashboard → Users → %s → Access and turn on its libraries", user, user)
}

// TVSearch lists what in the library matches, for the picker.
func (b *Brain) TVSearch(ctx context.Context, query string) ([]TVItem, error) {
	if strings.TrimSpace(query) == "" {
		return []TVItem{}, nil
	}
	items, err := b.jfSearch(ctx, query, 24, false)
	if err != nil {
		return nil, err
	}
	out := []TVItem{}
	for _, it := range items {
		out = append(out, it.view())
	}
	return out, nil
}

func (b *Brain) jfItem(ctx context.Context, id string) (jfItem, error) {
	var it jfItem
	j := b.Cfg.Get().Jellyfin
	if !jfID.MatchString(id) {
		return it, errors.New("that is not a Jellyfin item")
	}
	q := url.Values{"Fields": {"MediaSources,ProductionYear,RunTimeTicks,ImageTags"}}
	err := b.jfJSON(ctx, "/Users/"+url.PathEscape(j.UserID)+"/Items/"+id, q, &it)
	return it, err
}

// jfEpisodeOf is the episode of a show to play: the next one up for the
// user, or else the show's first.
func (b *Brain) jfEpisodeOf(ctx context.Context, seriesID string) (jfItem, error) {
	j := b.Cfg.Get().Jellyfin
	var out struct {
		Items []jfItem `json:"Items"`
	}
	q := url.Values{"userId": {j.UserID}, "seriesId": {seriesID}, "Limit": {"1"}}
	if err := b.jfJSON(ctx, "/Shows/NextUp", q, &out); err != nil || len(out.Items) == 0 {
		q = url.Values{"userId": {j.UserID}, "Limit": {"1"}}
		if err := b.jfJSON(ctx, "/Shows/"+url.PathEscape(seriesID)+"/Episodes", q, &out); err != nil {
			return jfItem{}, err
		}
	}
	if len(out.Items) == 0 {
		return jfItem{}, errors.New("that show has no episodes to play")
	}
	return b.jfItem(ctx, out.Items[0].ID)
}

// vagueAsk is "put something on": no title to look for.
func vagueAsk(query string) bool {
	vague := map[string]bool{"something": true, "anything": true, "whatever": true, "a": true, "an": true, "movie": true, "film": true,
		"show": true, "episode": true, "video": true, "put": true, "on": true, "tv": true, "the": true, "play": true, "watch": true, "some": true, "random": true}
	for _, t := range tokens(query) {
		if !vague[t] {
			return false
		}
	}
	return true
}

// bestMatch prefers a title that is exactly what was asked for.
func bestMatch(items []jfItem, query string) jfItem {
	want := norm(query)
	for _, it := range items {
		if norm(it.Name) == want || (it.SeriesName != "" && norm(it.series()) == want) {
			return it
		}
	}
	return items[0]
}

// TVFind lists matches without playing anything.
func (b *Brain) TVFind(ctx context.Context, query string) (map[string]any, error) {
	if !jfConnected(b.Cfg.Get().Jellyfin) {
		return nil, errors.New(errNoJellyfin)
	}
	if vagueAsk(query) {
		items, err := b.jfSearch(ctx, "", 5, true)
		if err != nil {
			return nil, err
		}
		list := []TVItem{}
		for _, it := range items {
			list = append(list, it.view())
		}
		return map[string]any{"some_of_his_library": list}, nil
	}
	list, err := b.TVSearch(ctx, query)
	if err != nil {
		return nil, err
	}
	if len(list) == 0 {
		return map[string]any{"searched_for": query, "matches": []TVItem{}, "note": "Nothing in " + b.Cfg.Get().UserName + "'s library matches that."}, nil
	}
	return map[string]any{"searched_for": query, "matches": list}, nil
}

// TVPlayQuery finds something in the library and puts it on.
func (b *Brain) TVPlayQuery(ctx context.Context, query, by string) (map[string]any, error) {
	if !jfConnected(b.Cfg.Get().Jellyfin) {
		return nil, errors.New(errNoJellyfin)
	}
	var pick jfItem
	if vagueAsk(query) {
		items, err := b.jfSearch(ctx, "", 1, true)
		if err != nil {
			return nil, err
		}
		if len(items) == 0 {
			return nil, errors.New("the library has nothing to play")
		}
		pick = items[0]
	} else {
		items, err := b.jfSearch(ctx, query, 10, false)
		if err != nil {
			return nil, err
		}
		if len(items) == 0 {
			return nil, fmt.Errorf("nothing in %s's library matches %q", b.Cfg.Get().UserName, strings.TrimSpace(query))
		}
		pick = bestMatch(items, query)
	}
	now, err := b.TVPlay(ctx, pick.ID, by)
	if err != nil {
		return nil, err
	}
	return tvFact(now), nil
}

func tvFact(n TVNow) map[string]any {
	out := map[string]any{"playing": n.Title, "kind": n.Kind, "on": "her TV", "started_by": n.By}
	if n.Year > 0 {
		out["year"] = n.Year
	}
	if n.Series != "" {
		out["series"] = n.Series
	}
	if n.DurationSec > 0 {
		out["runtime_min"] = n.DurationSec / 60
	}
	return out
}

// ---- what is playing ----

// TVPlay puts an item on her TV. by is "clarke" or "thomas".
func (b *Brain) TVPlay(ctx context.Context, itemID, by string) (TVNow, error) {
	if !jfConnected(b.Cfg.Get().Jellyfin) {
		return TVNow{}, errors.New(errNoJellyfin)
	}
	it, err := b.jfItem(ctx, itemID)
	if err != nil {
		return TVNow{}, err
	}
	if it.Type == "Series" {
		// A show plays from the episode that is next, or else its first.
		if it, err = b.jfEpisodeOf(ctx, it.ID); err != nil {
			return TVNow{}, err
		}
	}
	if by != "thomas" {
		by = "clarke"
	}
	// What played before is kept, if she took in enough of it.
	b.stopWatchingFor(b.currentTV())
	b.dropTape()
	n := TVNow{ItemID: it.ID, Title: it.Name, Year: it.ProductionYear, Series: it.series(), Kind: it.Type,
		StartedAt: b.Now(), DurationSec: int(it.RunTimeTicks / 10000000), By: by, Direct: it.browserPlayable()}
	b.tv.mu.Lock()
	if b.tv.direct == nil {
		b.tv.direct = map[string]bool{}
	}
	b.tv.direct[it.ID] = it.browserPlayable()
	delete(b.tv.transcode, it.ID) // a new play is a new transcode session
	b.tv.now = &n
	b.tv.mu.Unlock()
	b.startWatching(n)
	b.Bus.Publish("tv", b.TVView())
	b.Bus.Publish("room", nil)
	n.Sound = b.Cfg.Get().Jellyfin.Sound
	return n, nil
}

// currentTV is what plays now, or nil. What the app never reported
// finished does not play for ever.
func (b *Brain) currentTV() *TVNow {
	b.tv.mu.Lock()
	defer b.tv.mu.Unlock()
	n := b.tv.now
	if n == nil {
		return nil
	}
	limit := 4 * time.Hour
	if n.DurationSec > 0 {
		limit = time.Duration(n.DurationSec)*time.Second + 10*time.Minute
	}
	if b.Now().Sub(n.StartedAt) > limit {
		b.tv.now = nil
		return nil
	}
	c := *n
	c.Sound = b.Cfg.Get().Jellyfin.Sound
	return &c
}

// TVView is what GET /api/tv and the "tv" signal carry.
func (b *Brain) TVView() map[string]any {
	n := b.currentTV()
	return map[string]any{"playing": n != nil, "now": n, "sound": b.Cfg.Get().Jellyfin.Sound}
}

// TVStop takes whatever is playing off her TV. It reports what was on.
func (b *Brain) TVStop() *TVNow {
	n := b.currentTV()
	b.tv.mu.Lock()
	b.tv.now = nil
	old := b.tv.encoding
	b.tv.encoding = ""
	b.tv.mu.Unlock()
	b.dropTape()
	if old != "" {
		go b.jfEndEncoding(old)
	}
	b.stopWatchingFor(n)
	if n != nil {
		b.Bus.Publish("tv", b.TVView())
		b.Bus.Publish("room", nil)
	}
	return n
}

// TVEnded is the app saying the video reached its end. An end reported
// for something that is no longer the one playing is ignored.
func (b *Brain) TVEnded(itemID string) {
	n := b.currentTV()
	if n == nil || (itemID != "" && n.ItemID != itemID) {
		return
	}
	b.TVStop()
}

// JellyfinStream opens the video for the player: the file as it is when a
// browser plays it, else the server's own transcode to h264/aac in an mp4,
// which a <video> plays without extra libraries. Range requests go
// through to a file so it can be seeked; a transcode is made as it plays
// and is read from the start, or from start seconds in when he seeks.
func (b *Brain) JellyfinStream(ctx context.Context, itemID string, header http.Header, start float64) (*http.Response, error) {
	if !jfID.MatchString(itemID) {
		return nil, errors.New("that is not a Jellyfin item")
	}
	b.tv.mu.Lock()
	direct, known := b.tv.direct[itemID]
	b.tv.mu.Unlock()
	if !known {
		it, err := b.jfItem(ctx, itemID)
		if err != nil {
			return nil, err
		}
		direct = it.browserPlayable()
	}
	if !direct {
		return b.jfTranscode(ctx, itemID, start)
	}
	q := url.Values{"MediaSourceId": {itemID}, "DeviceId": {b.jfDeviceID()}, "static": {"true"}}
	h := http.Header{}
	for _, k := range []string{"Range", "If-Range", "If-None-Match", "If-Modified-Since"} {
		if v := header.Get(k); v != "" {
			h.Set(k, v)
		}
	}
	// No overall timeout: a film streams for hours.
	return b.jfOpen(ctx, &http.Client{}, "/Videos/"+itemID+"/stream", q, h)
}

// jfProfile tells the server what the player in the app plays: Chromium's
// own formats as they are, anything else transcoded to an mp4 sent as it
// is made.
var jfProfile = map[string]any{
	"MaxStreamingBitrate": 8000000,
	"DirectPlayProfiles": []map[string]any{
		{"Type": "Video", "Container": "mp4,m4v,mov,webm", "VideoCodec": "h264,vp8,vp9,av1", "AudioCodec": "aac,mp3,opus,vorbis"},
	},
	"TranscodingProfiles": []map[string]any{
		{"Type": "Video", "Container": "mp4", "Protocol": "http", "Context": "Streaming", "VideoCodec": "h264", "AudioCodec": "aac", "MaxAudioChannels": "2"},
	},
	"SubtitleProfiles": []map[string]any{{"Format": "vtt", "Method": "External"}},
}

// jfTranscodeURL asks the server how this item should play and keeps its
// answer: the address of its transcode, which carries the play session the
// server needs to run one.
func (b *Brain) jfTranscodeURL(ctx context.Context, itemID string) (string, error) {
	b.tv.mu.Lock()
	u, ok := b.tv.transcode[itemID]
	b.tv.mu.Unlock()
	if ok {
		return u, nil
	}
	body, _ := json.Marshal(map[string]any{
		"UserId": b.Cfg.Get().Jellyfin.UserID, "DeviceProfile": jfProfile, "MaxStreamingBitrate": 8000000,
		"EnableDirectPlay": false, "EnableDirectStream": false, "EnableTranscoding": true,
		"AllowVideoStreamCopy": true, "AllowAudioStreamCopy": true, "AutoOpenLiveStream": true,
	})
	res, err := b.jfDo(ctx, b.jfClient(), "POST", "/Items/"+itemID+"/PlaybackInfo", url.Values{"UserId": {b.Cfg.Get().Jellyfin.UserID}}, nil, body)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return "", fmt.Errorf("Jellyfin would not say how to play it (%d)", res.StatusCode)
	}
	var info struct {
		ErrorCode    string `json:"ErrorCode"`
		MediaSources []struct {
			TranscodingURL string `json:"TranscodingUrl"`
		} `json:"MediaSources"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&info); err != nil {
		return "", errors.New("Jellyfin's answer on how to play it made no sense")
	}
	if info.ErrorCode == "NotAllowed" {
		return "", fmt.Errorf("the Jellyfin user %q may not play this: in Jellyfin, open Dashboard → Users → %s and allow video playback that needs transcoding", b.Cfg.Get().Jellyfin.User, b.Cfg.Get().Jellyfin.User)
	}
	if info.ErrorCode != "" {
		return "", fmt.Errorf("Jellyfin cannot play it (%s)", info.ErrorCode)
	}
	if len(info.MediaSources) == 0 || info.MediaSources[0].TranscodingURL == "" {
		return "", errors.New("Jellyfin offered no way to play it in the app")
	}
	pu, err := url.Parse(info.MediaSources[0].TranscodingURL)
	if err != nil || pu.IsAbs() || !strings.HasPrefix(pu.Path, "/") {
		return "", errors.New("Jellyfin offered no way to play it in the app")
	}
	// The key goes in the header, never in an address that could be logged.
	q := pu.Query()
	q.Del("ApiKey")
	q.Del("api_key")
	pu.RawQuery = q.Encode()
	u = pu.String()
	b.tv.mu.Lock()
	if b.tv.transcode == nil {
		b.tv.transcode = map[string]string{}
	}
	b.tv.transcode[itemID] = u
	b.tv.mu.Unlock()
	return u, nil
}

func (b *Brain) jfTranscode(ctx context.Context, itemID string, start float64) (*http.Response, error) {
	u, err := b.jfTranscodeURL(ctx, itemID)
	if err != nil {
		return nil, err
	}
	pu, _ := url.Parse(u)
	q := pu.Query()
	if start > 0 {
		// A seek is a session of its own: under the play's session the server
		// hands back the transcode it is already making, from the beginning.
		ticks := int64(start * 10000000)
		q.Set("StartTimeTicks", fmt.Sprint(ticks))
		q.Set("PlaySessionId", fmt.Sprintf("%s-%d", q.Get("PlaySessionId"), ticks))
	}
	b.tv.mu.Lock()
	old := b.tv.encoding
	b.tv.encoding = q.Get("PlaySessionId")
	b.tv.mu.Unlock()
	if old != "" && old != b.tv.encoding {
		b.jfEndEncoding(old)
	}
	res, err := b.jfOpen(ctx, &http.Client{}, pu.Path, q, nil)
	if err != nil {
		return nil, err
	}
	if res.StatusCode >= 400 {
		res.Body.Close()
		// A session the server has dropped is asked for again next time.
		b.tv.mu.Lock()
		delete(b.tv.transcode, itemID)
		b.tv.mu.Unlock()
		return nil, fmt.Errorf("Jellyfin could not transcode it (%d)", res.StatusCode)
	}
	return res, nil
}

// jfEndEncoding asks the server to stop a transcode nobody reads any more,
// so a seek does not wait behind it. Failing is harmless: the server ends
// it on its own a little later.
func (b *Brain) jfEndEncoding(session string) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	q := url.Values{"DeviceId": {b.jfDeviceID()}, "PlaySessionId": {session}}
	if res, err := b.jfDo(ctx, b.jfClient(), "DELETE", "/Videos/ActiveEncodings", q, nil, nil); err == nil {
		res.Body.Close()
	}
}

// JellyfinImage opens an item's poster.
func (b *Brain) JellyfinImage(ctx context.Context, itemID string) (*http.Response, error) {
	if !jfID.MatchString(itemID) {
		return nil, errors.New("that is not a Jellyfin item")
	}
	return b.jfOpen(ctx, b.jfClient(), "/Items/"+itemID+"/Images/Primary", url.Values{"maxHeight": {"450"}, "quality": {"80"}}, nil)
}

// ---- her own choice ----

// tvOwnChoice lets her put something on by herself, when Thomas turned
// that on, she is awake and idle, and he has been quiet for 20 minutes.
// It is tried every ten minutes at most, and then only on a quarter of
// the tries, so it stays an occasional thing.
func (b *Brain) tvOwnChoice(cfg config.Config, now time.Time) {
	if !cfg.Jellyfin.PlayOnHerOwn || !jfConnected(cfg.Jellyfin) || inQuietHours(cfg, now) {
		return
	}
	if b.S.Get("state") == "asleep" || b.turnedIn() || b.roomChoice(restingKey) != "" || b.BuildActive() != 0 || b.currentTV() != nil {
		return
	}
	if last, _ := b.S.RecentEvents(1, "user_msg"); len(last) > 0 && now.Sub(last[0].At) < 20*time.Minute {
		return
	}
	if at, err := time.Parse(time.RFC3339, b.S.Get("tv_last_try")); err == nil && now.Sub(at) < 10*time.Minute {
		return
	}
	b.S.Set("tv_last_try", now.Format(time.RFC3339))
	if b.pick(100) >= 25 || !b.tv.auto.CompareAndSwap(false, true) {
		return
	}
	go func() {
		defer b.tv.auto.Store(false)
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if _, err := b.TVPlayQuery(ctx, "", "clarke"); err != nil {
			b.Log.Printf("tv: %v", err)
		}
	}()
}
