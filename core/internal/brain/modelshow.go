package brain

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/draw"
	"image/jpeg"
	"io"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"cosmos/core/internal/store"
)

// Showing a model: the core reads it out of her universe, draws it from
// outside (renderModel) and keeps the drawing as a picture, with the model
// beside it so the chat can open it in 3D. She sees the drawing too, so she
// says only what is in it.

// modelFileMax is the biggest model file read out of a universe.
const modelFileMax = 4 << 20

const (
	modelShotW = 960
	modelShotH = 720
)

// isModelFile says whether a file might be a model by its name.
func isModelFile(name string) bool {
	switch strings.ToLower(path.Ext(name)) {
	case ".obj", ".stl":
		return true
	case ".json":
		base := strings.ToLower(path.Base(name))
		return base != "package.json" && base != "package-lock.json" && base != "tsconfig.json" && !strings.Contains(name, "node_modules/")
	}
	return false
}

// loadModel reads a model file out of a universe.
func (b *Brain) loadModel(ctx context.Context, universe, file string) (*Model3D, error) {
	file = strings.TrimPrefix(strings.TrimPrefix(file, "/workspace/"), "./")
	if file == "" || strings.Contains(file, "..") {
		return nil, errors.New("give the file's path in the workspace")
	}
	if !isModelFile(file) {
		return nil, fmt.Errorf("%s is not a model file: only shapes JSON, OBJ and STL can be drawn", file)
	}
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	res, err := b.Univ.Exec(ctx, universe, "wc -c < "+shellQuote(file))
	if err != nil {
		return nil, err
	}
	size, perr := strconv.Atoi(strings.TrimSpace(res.Output))
	if res.Code != 0 || perr != nil {
		return nil, fmt.Errorf("there is no file %s", file)
	}
	if size > modelFileMax {
		return nil, fmt.Errorf("%s is %d KB, more than the %d KB that can be drawn", file, size>>10, modelFileMax>>10)
	}
	var data []byte
	if size > universeReadMax || strings.EqualFold(path.Ext(file), ".stl") {
		// Too big for one read, or binary, which a text read would spoil.
		if data, err = b.readInPieces(ctx, universe, file); err != nil {
			return nil, err
		}
	} else {
		text, err := b.Univ.ReadFile(ctx, universe, file)
		if err != nil {
			return nil, err
		}
		data = []byte(text)
	}
	if len(data) < size {
		return nil, fmt.Errorf("%s could not be read whole", file)
	}
	more := func(name string) string {
		text, err := b.Univ.ReadFile(ctx, universe, path.Join(path.Dir(file), name))
		if err != nil {
			return ""
		}
		return text
	}
	return readModel(file, data, more)
}

const (
	// universeReadMax is the most one read of a universe file gives back.
	universeReadMax = 32 << 10
	// universePiece is how much base64 one exec brings back, well under
	// the 16 KB of output it keeps.
	universePiece = 12000
)

// readInPieces reads a file out of a universe whole, however big or
// binary: zipped and in base64, a piece an exec.
func (b *Brain) readInPieces(ctx context.Context, universe, file string) ([]byte, error) {
	unread := fmt.Errorf("%s could not be read whole", file)
	res, err := b.Univ.Exec(ctx, universe, `t=$(mktemp /tmp/model.XXXXXX) && gzip -c -- `+shellQuote(file)+` | base64 | tr -d '\n' > "$t" && echo "$t" && wc -c < "$t"`)
	if err != nil {
		return nil, err
	}
	head := strings.Fields(res.Output)
	if res.Code != 0 || len(head) != 2 || !strings.HasPrefix(head[0], "/tmp/") {
		return nil, unread
	}
	tmp := head[0]
	defer b.Univ.Exec(context.WithoutCancel(ctx), universe, "rm -f "+shellQuote(tmp))
	n, err := strconv.Atoi(head[1])
	if err != nil || n > modelFileMax*2 {
		return nil, unread
	}
	var sb strings.Builder
	for sb.Len() < n {
		res, err := b.Univ.Exec(ctx, universe, fmt.Sprintf("tail -c +%d %s | head -c %d", sb.Len()+1, shellQuote(tmp), universePiece))
		if err != nil {
			return nil, err
		}
		piece := strings.TrimSpace(res.Output)
		if res.Code != 0 || piece == "" {
			return nil, unread
		}
		sb.WriteString(piece)
	}
	zipped, err := base64.StdEncoding.DecodeString(sb.String())
	if err != nil {
		return nil, unread
	}
	zr, err := gzip.NewReader(bytes.NewReader(zipped))
	if err != nil {
		return nil, unread
	}
	data, err := io.ReadAll(io.LimitReader(zr, modelFileMax+1))
	if err != nil {
		return nil, unread
	}
	return data, nil
}

// builtModels are the model files of a build worth showing: the ones she
// looked at with view_model, the last looked at first, and only those, so
// a test or a scrap is not shown as what she made. When she looked at
// none, every model file.
func builtModels(files []string, steps []store.PracticeStep) []string {
	have := map[string]bool{}
	for _, f := range files {
		have[f] = true
	}
	seen := map[string]bool{}
	out := []string{}
	for i := len(steps) - 1; i >= 0; i-- {
		s := steps[i]
		if s.Tool != "view_model" || strings.HasPrefix(s.Result, "error: ") {
			continue
		}
		var a struct {
			Path string `json:"path"`
		}
		json.Unmarshal(s.Args, &a)
		f := strings.TrimPrefix(strings.TrimPrefix(a.Path, "/workspace/"), "./")
		if have[f] && !seen[f] {
			seen[f] = true
			out = append(out, f)
		}
	}
	if len(out) > 0 {
		return out
	}
	for _, f := range files {
		if isModelFile(f) {
			out = append(out, f)
		}
	}
	return out
}

// keepModel draws a model and keeps the drawing as a picture, and the
// model beside it under the picture's id.
func (b *Brain) keepModel(m *Model3D, view string) (int64, []byte, error) {
	v, ok := modelViews[view]
	if !ok {
		v = modelViews["three_quarter"]
	}
	shot, err := renderModel(m, modelShotW, modelShotH, v)
	if err != nil {
		return 0, nil, err
	}
	img, err := b.keepPicture("model", shot, b.Now())
	if err != nil {
		return 0, nil, err
	}
	if err := b.keepModelFor(img.ID, m); err != nil {
		return 0, nil, err
	}
	return img.ID, shot, nil
}

func (b *Brain) modelPath(imageID int64) string {
	dir := filepath.Join(b.SightDir, "models")
	os.MkdirAll(dir, 0o700)
	return filepath.Join(dir, strconv.FormatInt(imageID, 10)+".json")
}

// ModelOf is the model a picture shows, as JSON for the viewer.
func (b *Brain) ModelOf(imageID int64) ([]byte, bool) {
	if b.SightDir == "" {
		return nil, false
	}
	data, err := os.ReadFile(filepath.Join(b.SightDir, "models", strconv.FormatInt(imageID, 10)+".json"))
	return data, err == nil
}

// findModels draws the models among a build's files, at most n, and
// gives the ids of their pictures.
func (b *Brain) findModels(ctx context.Context, universe string, files []string, n int) (ids []int64, shots [][]byte, names []string) {
	for _, f := range files {
		if len(ids) >= n {
			break
		}
		if !isModelFile(f) {
			continue
		}
		m, err := b.loadModel(ctx, universe, f)
		if err != nil {
			continue // a JSON file that is not a model, most often
		}
		id, shot, err := b.keepModel(m, "three_quarter")
		if err != nil {
			b.Log.Printf("model: drawing %s: %v", f, err)
			continue
		}
		ids, shots, names = append(ids, id), append(shots, shot), append(names, f)
	}
	return ids, shots, names
}

// showModels is the workshop.show tool: the models in her newest build,
// drawn and sent under her reply.
func (b *Brain) showModels(ctx context.Context, buildID int64) (any, error) {
	x, ok := b.buildToShow(buildID)
	if !ok {
		return nil, errors.New("you have no finished build to show")
	}
	if b.Univ == nil || x.Universe == "" {
		return nil, errors.New("that build's universe has been put away, so its files are gone")
	}
	ids, shots, names := b.findModels(ctx, x.Universe, builtModels(x.Files, x.Steps), sendsAtMost)
	if len(ids) == 0 {
		return map[string]any{"shown": []string{}, "note": "Nothing in your newest build is a 3D model (shapes JSON, OBJ or STL), so there is nothing to draw. Say so plainly."}, nil
	}
	for i, id := range ids {
		b.sendModel(id, shots[i])
	}
	return map[string]any{
		"shown": names,
		"note":  "A picture of each model, drawn from outside your universe, goes under your reply; you can see them now, so say only what is in them. " + "He can click a picture to turn the model round in 3D.",
	}, nil
}

// viewModel is the build's view_model action: she looks at a model she is
// making, drawn from outside.
func (b *Brain) viewModel(ctx context.Context, universe, file, view string) (text string, shot []byte, m *Model3D) {
	m, err := b.loadModel(ctx, universe, file)
	if err != nil {
		return "error: " + err.Error(), nil, nil
	}
	v, ok := modelViews[view]
	if !ok {
		view, v = "three_quarter", modelViews["three_quarter"]
	}
	shot, err = renderModel(m, modelShotW, modelShotH, v)
	if err != nil {
		return "error: " + err.Error(), nil, nil
	}
	return fmt.Sprintf("Drew %s (%d parts, %d triangles) from the %s view.", file, len(m.Parts), m.triangles(), strings.ReplaceAll(view, "_", "-")), shot, m
}

// keepModelFor keeps a model beside a picture already kept of it.
func (b *Brain) keepModelFor(imageID int64, m *Model3D) error {
	data, err := json.Marshal(m)
	if err != nil {
		return err
	}
	return os.WriteFile(b.modelPath(imageID), data, 0o600)
}

// Her desk monitor turns a model round: frames drawn all the way round,
// in one picture, a grid read left to right, top to bottom.
const (
	spinFrames = 36
	spinCols   = 6
	spinW      = 480
	spinH      = 360
)

// Turntable is the picture of a model's turn, drawn once and kept.
func (b *Brain) Turntable(imageID int64) ([]byte, error) {
	raw, ok := b.ModelOf(imageID)
	if !ok {
		return nil, errors.New("that picture has no model")
	}
	kept := strings.TrimSuffix(b.modelPath(imageID), ".json") + "-turntable.jpg"
	if data, err := os.ReadFile(kept); err == nil {
		return data, nil
	}
	var m Model3D
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, err
	}
	rows := (spinFrames + spinCols - 1) / spinCols
	grid := image.NewRGBA(image.Rect(0, 0, spinCols*spinW, rows*spinH))
	for i := 0; i < spinFrames; i++ {
		shot, err := renderModel(&m, spinW, spinH, modelView{yaw: float64(i) * 360 / spinFrames, pitch: 15})
		if err != nil {
			return nil, err
		}
		frame, err := jpeg.Decode(bytes.NewReader(shot))
		if err != nil {
			return nil, err
		}
		at := image.Pt(i%spinCols*spinW, i/spinCols*spinH)
		draw.Draw(grid, frame.Bounds().Add(at), frame, image.Point{}, draw.Src)
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, grid, &jpeg.Options{Quality: 85}); err != nil {
		return nil, err
	}
	os.WriteFile(kept, buf.Bytes(), 0o600)
	return buf.Bytes(), nil
}
