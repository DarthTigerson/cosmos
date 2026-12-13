package voice

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/color"
	"image/jpeg"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func picture(t *testing.T, shade uint8) []byte {
	t.Helper()
	img := image.NewGray(image.Rect(0, 0, 64, 48))
	for i := range img.Pix {
		img.Pix[i] = shade
	}
	img.SetGray(10, 10, color.Gray{Y: 255 - shade})
	var b bytes.Buffer
	if err := jpeg.Encode(&b, img, nil); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func TestEyesDescribeAPicture(t *testing.T) {
	var asked map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/health" {
			w.Write([]byte(`{"status":"ok"}`))
			return
		}
		json.NewDecoder(r.Body).Decode(&asked)
		w.Write([]byte(`{"choices":[{"message":{"content":"In this frame, a girl with orange hair cries by a grave. She is alone."}}]}`))
	}))
	defer srv.Close()
	e := &Eyes{Endpoint: srv.URL}
	line, err := e.Describe(context.Background(), picture(t, 40), "What happens?")
	if err != nil {
		t.Fatal(err)
	}
	if line != "A girl with orange hair cries by a grave." {
		t.Errorf("line = %q", line)
	}
	raw, _ := json.Marshal(asked)
	if !strings.Contains(string(raw), "data:image/jpeg;base64,") || !strings.Contains(string(raw), "What happens?") {
		t.Errorf("the picture or the question was not sent: %.200s", raw)
	}
}

func TestGlanceTellsAChange(t *testing.T) {
	a, ok := GlanceAt(picture(t, 40))
	if !ok {
		t.Fatal("could not glance")
	}
	b, _ := GlanceAt(picture(t, 42))
	c, _ := GlanceAt(picture(t, 200))
	if d := a.Differs(b); d > 0.03 {
		t.Errorf("nearly the same picture differs by %.3f", d)
	}
	if d := a.Differs(c); d < 0.3 {
		t.Errorf("a new picture differs by only %.3f", d)
	}
	if _, ok := GlanceAt([]byte("not a picture")); ok {
		t.Error("glanced at nothing")
	}
}

// With COSMOS_EYES_FRAME set to a picture, the real model looks at it.
func TestEyesRealFrame(t *testing.T) {
	path := os.Getenv("COSMOS_EYES_FRAME")
	if path == "" {
		t.Skip("set COSMOS_EYES_FRAME to try the real vision model")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	e := &Eyes{}
	defer e.Stop()
	line, err := e.Describe(context.Background(), raw, "Describe what happens in this frame of a TV show in one short sentence of at most 20 words.")
	if err != nil {
		t.Fatal(err)
	}
	t.Log(line)
}
