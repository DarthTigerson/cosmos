package brain

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestScreensaverComesFromHerNewestBuild(t *testing.T) {
	r := newBuildRig(t, happyScript)
	if _, err := r.b.startBuilding(context.Background(), "a clock", 0); err != nil {
		t.Fatal(err)
	}
	r.wait(t)
	r.b.ScreensaverPath = filepath.Join(t.TempDir(), "room", "screensaver.html")

	// The build's page draws no canvas: it cannot be a screensaver.
	if _, err := r.b.useAsScreensaver(context.Background(), 0); err == nil || !strings.Contains(err.Error(), "canvas") {
		t.Fatalf("err = %v", err)
	}
	if _, _, ok := r.b.Screensaver(); ok {
		t.Fatal("a screensaver was kept anyway")
	}

	page := `<canvas id="c"></canvas><script>/* her clock */</script>`
	r.u.files["index.html"] = page
	if _, err := r.b.useAsScreensaver(context.Background(), 0); err != nil {
		t.Fatal(err)
	}
	got, _, ok := r.b.Screensaver()
	if !ok || string(got) != page {
		t.Fatalf("screensaver = %q (%v)", got, ok)
	}
	if raw, _ := os.ReadFile(r.b.ScreensaverPath); string(raw) != page {
		t.Error("the page was not kept in her data folder")
	}
	if v := r.b.HerRoom(); v.Screensaver == nil {
		t.Error("the room does not know about it")
	}
	if !strings.Contains(r.b.roomNote(), "your own screensaver") {
		t.Error("her room note does not tell her")
	}
}
