package brain

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRealPDF(t *testing.T) {
	file := os.Getenv("COSMOS_REAL_PDF")
	if file == "" {
		t.Skip()
	}
	book, err := openPDF(context.Background(), filepath.Join(t.TempDir(), "tools"), file, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("%q by %q, %d chapters", book.Title, book.Author, len(book.Chapters))
	words := 0
	for _, c := range book.Chapters {
		words += len(strings.Fields(c.Text))
		t.Logf("  %s (%d words)", c.Title, len(strings.Fields(c.Text)))
	}
	t.Logf("%d words, %d figures marked", words, len(pictureMarkRe.FindAllString(strings.Join(func() []string {
		s := []string{}
		for _, c := range book.Chapters {
			s = append(s, c.Text)
		}
		return s
	}(), " "), -1)))
	c := book.Chapters[min(2, len(book.Chapters)-1)].Text
	t.Logf("sample:\n%s", c[:min(1500, len(c))])
}
