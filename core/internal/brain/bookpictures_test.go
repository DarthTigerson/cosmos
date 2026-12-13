package brain

import (
	"bytes"
	"context"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"cosmos/core/internal/llm"
	"cosmos/core/internal/store"
)

func testPNG(w, h int) string {
	var buf bytes.Buffer
	png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, w, h)))
	return buf.String()
}

func TestSheSeesTheFiguresInABook(t *testing.T) {
	r, _ := bookRig(t)
	c := r.b.Cfg.Get()
	c.MainSees = true
	r.b.Cfg.Set(c)
	var seen []llm.Request
	notes := r.fake.Handlers["book-notes"]
	r.fake.Handlers["book-notes"] = func(q llm.Request) (string, error) {
		seen = append(seen, q)
		return notes(q)
	}
	long := strings.Repeat("A stock changes only through its flows, so stocks act as buffers. ", 220)
	data := testEPUB(t, map[string]string{
		"OEBPS/text/ch 1.xhtml": `<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>The Basics</h1><p>A bathtub is the simplest stock.</p><img src="../images/tub.png"/><img src="../images/dot.png"/><p>` + long + `</p></body></html>`,
		"OEBPS/images/tub.png":  testPNG(240, 160),
		"OEBPS/images/dot.png":  testPNG(12, 12),
	})
	book, err := r.b.AddBook(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	kept, _ := filepath.Glob(filepath.Join(book.Dir, "pictures", "*"))
	if len(kept) != 1 || filepath.Base(kept[0]) != "figure-1.png" {
		t.Fatalf("only the figure should be kept, not the dot: %v", kept)
	}
	text, _ := os.ReadFile(chapterFile(book, 1))
	if !strings.Contains(string(text), pictureMark("figure-1.png")) {
		t.Fatalf("the figure is not marked where it stands:\n%.300s", text)
	}

	r.b.QueueBook(book.ID, true)
	r.b.bookTick(context.Background())
	r.b.Wait()
	if len(seen) == 0 {
		t.Fatal("nothing was read")
	}
	first := seen[0]
	last := first.Messages[len(first.Messages)-1]
	if len(last.Images) != 1 || !strings.HasPrefix(last.Images[0], "data:image/png;base64,") {
		t.Fatalf("the figure should go with the part: %d images", len(last.Images))
	}
	if !strings.Contains(last.Content, "simplest stock. (picture 1)") || strings.Contains(last.Content, "[[picture") {
		t.Fatalf("the mark should read as a picture in the text:\n%.200s", last.Content)
	}
	if !strings.Contains(first.System, "figures") {
		t.Fatalf("she should be told to look at the figures:\n%s", first.System)
	}
	for _, q := range seen[1:] {
		if m := q.Messages[len(q.Messages)-1]; len(m.Images) != 0 {
			t.Fatal("a part without figures should go without pictures")
		}
	}
}

func TestOnlyAModelThatSeesIsShownFigures(t *testing.T) {
	r := newRig(t)
	c := r.b.Cfg.Get()
	if tierSees(c, "worker") {
		t.Fatal("a model without a projector cannot see")
	}
	c.MainSees = true
	if !tierSees(c, "worker") || !tierSees(c, "main") {
		t.Fatal("the worker falls back to the main model, which sees")
	}
	c.Sleeper.BaseURL, c.Sleeper.Model = "http://127.0.0.1:8082/v1", "sleeper"
	if tierSees(c, "sleeper") {
		t.Fatal("a night model of its own without a projector cannot see")
	}
}

func TestAsleepWithoutSightTheFiguresAreLeftOut(t *testing.T) {
	r, _ := bookRig(t)
	c := r.b.Cfg.Get()
	c.MainSees = true
	c.Sleeper.BaseURL, c.Sleeper.Model = "http://127.0.0.1:8082/v1", "sleeper"
	r.b.Cfg.Set(c)
	var got llm.Request
	r.fake.Handlers["book-notes"] = func(q llm.Request) (string, error) {
		got = q
		return `{"notes":["A bathtub is a stock."]}`, nil
	}
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, "pictures"), 0o700)
	os.WriteFile(filepath.Join(dir, "pictures", "figure-1.png"), []byte(testPNG(200, 200)), 0o600)
	book := store.Book{Title: "T", Dir: dir}
	chunk := "A bathtub. " + pictureMark("figure-1.png") + " More."
	if _, err := r.b.readBookPart(context.Background(), r.b.Cfg.Get(), book, store.BookChapter{N: 1, Title: "One", Parts: 1}, chunk, 1, "sleeper"); err != nil {
		t.Fatal(err)
	}
	m := got.Messages[len(got.Messages)-1]
	if got.Tier != "sleeper" || len(m.Images) != 0 || m.Content != "A bathtub. More." {
		t.Fatalf("asleep, the main model is not loaded: tier %s, %d images, %q", got.Tier, len(m.Images), m.Content)
	}
}
