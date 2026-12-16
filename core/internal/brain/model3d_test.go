package brain

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image/jpeg"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"cosmos/core/internal/llm"
	"cosmos/core/internal/store"
)

func TestHerShapesModelIsDrawnFromOutside(t *testing.T) {
	data, err := os.ReadFile("testdata/imac.json")
	if err != nil {
		t.Fatal(err)
	}
	m, err := readModel("imac.json", data, nil)
	if err != nil {
		t.Fatal(err)
	}
	if m.Name != "Yellow iMac 24-inch" || len(m.Parts) != 11 || m.Up != "z" {
		t.Fatalf("read as %q, %d parts, up %s", m.Name, len(m.Parts), m.Up)
	}
	if m.Parts[2].Color != "#ffd11a" {
		t.Errorf("the body is %s, not yellow", m.Parts[2].Color)
	}
	for view := range modelViews {
		shot, err := renderModel(m, 480, 360, modelViews[view])
		if err != nil {
			t.Fatal(err)
		}
		img, err := jpeg.Decode(bytes.NewReader(shot))
		if err != nil {
			t.Fatal(err)
		}
		yellow := 0
		for y := 0; y < 360; y += 4 {
			for x := 0; x < 480; x += 4 {
				r, g, b, _ := img.At(x, y).RGBA()
				if r>>8 > 180 && g>>8 > 130 && b>>8 < 90 {
					yellow++
				}
			}
		}
		// From the front the screen hides most of the yellow; there is
		// still the chin and the rim.
		if yellow < 100 {
			t.Errorf("the %s view shows only %d yellow samples", view, yellow)
		}
		if dir := os.Getenv("COSMOS_MODEL_SHOTS"); dir != "" {
			os.WriteFile(dir+"/"+view+".jpg", shot, 0o644)
		}
	}
}

func TestOBJAndSTLAreRead(t *testing.T) {
	obj := "mtllib box.mtl\no cube\nusemtl red\nv 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3 4\n"
	m, err := readModel("box.obj", []byte(obj), func(name string) string {
		if name != "box.mtl" {
			t.Errorf("asked for %s", name)
		}
		return "newmtl red\nKd 1 0 0\n"
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(m.Parts) != 1 || m.Parts[0].Color != "#ff0000" || len(m.Parts[0].Indices) != 6 || m.Up != "y" {
		t.Fatalf("obj read as %+v", m.Parts)
	}
	stl := "solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid t\n"
	m, err = readModel("tri.stl", []byte(stl), nil)
	if err != nil || len(m.Parts[0].Indices) != 3 {
		t.Fatalf("stl read as %+v, %v", m, err)
	}
	if _, err := readModel("package.json", []byte(`{"name":"x","version":"1"}`), nil); err == nil {
		t.Error("a JSON file with no parts was taken for a model")
	}
}

func TestShowSendsTheModelUnderHerReply(t *testing.T) {
	r := newBuildRig(t, nil)
	data, _ := os.ReadFile("testdata/imac.json")
	r.u.files["imac.json"] = string(data)
	r.u.Run = func(cmd string) ExecResult {
		if strings.HasPrefix(cmd, "wc -c") {
			return ExecResult{Output: "  1500\n"}
		}
		return ExecResult{Output: "ok"}
	}
	r.b.build.builds = []Build{{ID: 1, Status: "done", Universe: "build-1", Files: []string{"imac.json", "render.py", "package.json"}}}
	r.b.build.loaded = true
	out, err := r.b.showModels(context.Background(), 0)
	if err != nil {
		t.Fatal(err)
	}
	if shown := out.(map[string]any)["shown"].([]string); len(shown) != 1 || shown[0] != "imac.json" {
		t.Fatalf("shown %v", shown)
	}
	models := r.b.sentModels()
	ids, seen, _ := r.b.takeSent()
	if len(ids) != 1 || len(models) != 1 || models[0] != ids[0] || len(seen) != 1 {
		t.Fatalf("sent %v, models %v", ids, models)
	}
	raw, ok := r.b.ModelOf(ids[0])
	if !ok {
		t.Fatal("the model was not kept beside its picture")
	}
	var m Model3D
	if json.Unmarshal(raw, &m) != nil || len(m.Parts) != 11 {
		t.Fatalf("the kept model has %d parts", len(m.Parts))
	}
}

func TestTheBuildAndClaudeGetHisReferencePicture(t *testing.T) {
	r := newBuildRig(t, nil)
	ref, err := r.b.keepPicture("pasted", []byte("reference-bytes"), r.b.Now())
	if err != nil {
		t.Fatal(err)
	}
	meta, _ := json.Marshal(map[string]any{"image_ids": []int64{ref.ID}})
	r.b.S.AddEvent(store.Event{At: r.b.Now(), Kind: "user_msg", Actor: "Thomas", Text: "make an iMac like this", Meta: meta})
	var mu sync.Mutex
	var seen [][]string
	script := []string{
		`{"thought":"write it","action":{"tool":"write_file","path":"imac.json","append":false,"content":"{}"}}`,
		`{"thought":"done","action":{"tool":"finish","summary":"An iMac."}}`,
	}
	r.fake.Handlers["build"] = func(q llm.Request) (string, error) {
		mu.Lock()
		defer mu.Unlock()
		seen = append(seen, q.Messages[0].Images)
		if !strings.Contains(q.Messages[0].Content, "reference picture") {
			t.Error("she is not told about the reference picture")
		}
		return script[len(seen)-1], nil
	}
	if _, err := r.b.startBuilding(context.Background(), "a yellow iMac", 0); err != nil {
		t.Fatal(err)
	}
	r.wait(t)
	if len(seen) != 2 || len(seen[0]) != 1 || !strings.HasPrefix(seen[0][0], "data:image/jpeg;base64,") || len(seen[1]) != 0 {
		t.Fatalf("pictures with each step: %d %v", len(seen), seen)
	}
	x := r.b.Builds()[0]
	if len(x.Refs) != 1 || x.Refs[0] != ref.ID {
		t.Fatalf("refs = %v", x.Refs)
	}

	// Claude gets the reference and the model drawn from every side.
	data, _ := os.ReadFile("testdata/imac.json")
	r.u.files["imac.json"] = string(data)
	r.u.Run = func(cmd string) ExecResult {
		if strings.HasPrefix(cmd, "wc -c") {
			return ExecResult{Output: "1500"}
		}
		return ExecResult{Output: "ok"}
	}
	x.Files = []string{"imac.json"}
	shared := strings.Join(r.b.shareBuild(context.Background(), t.TempDir(), x), " ")
	for _, want := range []string{"references/reference-1.jpg", "screenshots/imac-front.jpg", "screenshots/imac-side.jpg", "screenshots/imac-back.jpg", "files/imac.json"} {
		if !strings.Contains(shared, want) {
			t.Errorf("%s was not shared: %s", want, shared)
		}
	}
}

func TestTheModelTurnsRoundOnHerMonitor(t *testing.T) {
	r := newBuildRig(t, nil)
	data, _ := os.ReadFile("testdata/imac.json")
	m, _ := readModel("imac.json", data, nil)
	id, _, err := r.b.keepModel(m, "")
	if err != nil {
		t.Fatal(err)
	}
	strip, err := r.b.Turntable(id)
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(strip))
	if err != nil || cfg.Width != spinCols*spinW || cfg.Height != spinFrames/spinCols*spinH {
		t.Fatalf("turntable is %dx%d (%v)", cfg.Width, cfg.Height, err)
	}
	if again, _ := r.b.Turntable(id); !bytes.Equal(again, strip) {
		t.Error("the turntable was drawn again instead of kept")
	}
	if dir := os.Getenv("COSMOS_MODEL_SHOTS"); dir != "" {
		os.WriteFile(dir+"/turntable.jpg", strip, 0o644)
	}
}

func TestABigModelIsReadWholeInPieces(t *testing.T) {
	r := newBuildRig(t, nil)
	dir := t.TempDir()
	var sb strings.Builder
	sb.WriteString("o mouse\n")
	for i := 0; i < 3000; i++ {
		fmt.Fprintf(&sb, "v %d.%04d %d.5 0.%d\n", i%7, i, i%11, i%9)
	}
	for i := 1; i+2 <= 3000; i += 3 {
		fmt.Fprintf(&sb, "f %d %d %d\n", i, i+1, i+2)
	}
	obj := sb.String()
	if len(obj) <= universeReadMax {
		t.Fatalf("the model is only %d bytes", len(obj))
	}
	os.WriteFile(filepath.Join(dir, "mouse.obj"), []byte(obj), 0o600)
	// The universe's own shell, here.
	r.u.Run = func(cmd string) ExecResult {
		out, err := exec.Command("sh", "-c", "cd "+dir+" && "+cmd).Output()
		if err != nil {
			return ExecResult{Code: 1}
		}
		if len(out) > 16<<10 {
			t.Errorf("one exec brought back %d bytes, more than it keeps", len(out))
		}
		return ExecResult{Output: string(out)}
	}
	// A read gives back only the first 32 KB, as the universe's does.
	r.u.files["mouse.obj"] = obj[:universeReadMax]
	m, err := r.b.loadModel(context.Background(), "build-1", "mouse.obj")
	if err != nil {
		t.Fatal(err)
	}
	if n := m.triangles(); n != 1000 {
		t.Fatalf("%d triangles read, not 1000", n)
	}
}

func TestOnlyTheModelSheWorkedOnIsShown(t *testing.T) {
	step := func(path, result string) store.PracticeStep {
		args, _ := json.Marshal(map[string]string{"path": path})
		return store.PracticeStep{Tool: "view_model", Args: args, Result: result}
	}
	files := []string{"generate_mouse.py", "mouse.obj", "mouse.shapes.json", "plan.md", "test.obj"}
	steps := []store.PracticeStep{
		step("mouse.obj", "error: mouse.obj could not be read whole"),
		{Tool: "exec", Result: "view_model: not found"},
		step("/workspace/mouse.shapes.json", "Drew mouse.shapes.json"),
	}
	if got := builtModels(files, steps); len(got) != 1 || got[0] != "mouse.shapes.json" {
		t.Fatalf("shown %v", got)
	}
	if got := builtModels(files, nil); len(got) != 3 {
		t.Fatalf("with no looks, every model file: %v", got)
	}
}
