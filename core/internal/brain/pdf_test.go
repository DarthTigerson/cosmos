package brain

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// testPDF writes a small PDF by hand: a page per entry in pages, each
// line a line of text, with a running header and a page number, and a
// bookmark for each named chapter.
func testPDF(title string, pages [][]string, marks map[int]string) []byte {
	var objs []string
	add := func(s string) int { objs = append(objs, s); return len(objs) }
	add("") // 1: catalog, filled in last
	add("") // 2: pages
	font := add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
	kids := []string{}
	pageObj := []int{}
	for i, lines := range pages {
		var sb strings.Builder
		sb.WriteString("BT /F1 10 Tf 72 760 Td (A Running Header) Tj ET\n")
		for j, l := range lines {
			if l == "FIGURE" {
				// A drawing: a few filled boxes.
				for k := 0; k < 8; k++ {
					fmt.Fprintf(&sb, "%d 300 20 %d re f\n", 100+k*30, 20+k*10)
				}
				continue
			}
			fmt.Fprintf(&sb, "BT /F1 11 Tf 72 %d Td (%s) Tj ET\n", 720-j*14, l)
		}
		fmt.Fprintf(&sb, "BT /F1 10 Tf 300 40 Td (%d) Tj ET\n", i+1)
		content := add(fmt.Sprintf("<< /Length %d >>\nstream\n%s\nendstream", sb.Len(), sb.String()))
		p := add(fmt.Sprintf("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 %d 0 R >> >> /Contents %d 0 R >>", font, content))
		kids = append(kids, fmt.Sprintf("%d 0 R", p))
		pageObj = append(pageObj, p)
	}
	objs[1] = fmt.Sprintf("<< /Type /Pages /Kids [%s] /Count %d >>", strings.Join(kids, " "), len(pages))
	outline := ""
	if len(marks) > 0 {
		root := add("")
		ids := []int{}
		for i := range pages {
			if name, ok := marks[i]; ok {
				ids = append(ids, add(fmt.Sprintf("<< /Title (%s) /Parent %d 0 R /Dest [%d 0 R /Fit] PREV NEXT >>", name, root, pageObj[i])))
			}
		}
		for k, id := range ids {
			s := objs[id-1]
			prev, next := "", ""
			if k > 0 {
				prev = fmt.Sprintf("/Prev %d 0 R", ids[k-1])
			}
			if k+1 < len(ids) {
				next = fmt.Sprintf("/Next %d 0 R", ids[k+1])
			}
			objs[id-1] = strings.Replace(strings.Replace(s, "PREV", prev, 1), "NEXT", next, 1)
		}
		objs[root-1] = fmt.Sprintf("<< /Type /Outlines /First %d 0 R /Last %d 0 R /Count %d >>", ids[0], ids[len(ids)-1], len(ids))
		outline = fmt.Sprintf(" /Outlines %d 0 R", root)
	}
	objs[0] = "<< /Type /Catalog /Pages 2 0 R" + outline + " >>"
	info := add(fmt.Sprintf("<< /Title (%s) /Author (Ada Example) >>", title))

	var out bytes.Buffer
	out.WriteString("%PDF-1.4\n")
	offsets := []int{}
	for i, o := range objs {
		offsets = append(offsets, out.Len())
		fmt.Fprintf(&out, "%d 0 obj\n%s\nendobj\n", i+1, o)
	}
	xref := out.Len()
	fmt.Fprintf(&out, "xref\n0 %d\n0000000000 65535 f \n", len(objs)+1)
	for _, off := range offsets {
		fmt.Fprintf(&out, "%010d 00000 n \n", off)
	}
	fmt.Fprintf(&out, "trailer\n<< /Size %d /Root 1 0 R /Info %d 0 R >>\nstartxref\n%d\n%%%%EOF\n", len(objs)+1, info, xref)
	return out.Bytes()
}

func prose(n int, word string) []string {
	lines := []string{}
	for i := 0; i < n; i++ {
		lines = append(lines, fmt.Sprintf("The %s went along road %d and then it turned to look back again", word, i))
	}
	return lines
}

func TestAPDFIsCutIntoChaptersByItsPages(t *testing.T) {
	// No bookmarks: pages opening with "Chapter" start chapters.
	raw := []string{}
	for i := 0; i < 8; i++ {
		page := "A Running Header\n"
		if i%2 == 0 {
			page += fmt.Sprintf("Chapter %d\nThe Road\n", i/2+1)
		}
		page += "She walked to " + string(rune('k'+i)) + " a long way down the hill and the wind be-\ncame cold and she went on walking down the hill.\nShort line.\n\n" + strings.Repeat("More words to read here and there, then more words\n", 8) + fmt.Sprint(i+1)
		raw = append(raw, page)
	}
	book, err := pdfBook(pdfText{Title: "Microsoft Word - draft.docx", Pages: raw})
	if err != nil {
		t.Fatal(err)
	}
	if len(book.Chapters) != 4 || book.Chapters[0].Title != "Chapter 1: The Road" {
		t.Fatalf("chapters: %d, first %q", len(book.Chapters), book.Chapters[0].Title)
	}
	text := book.Chapters[0].Text
	if strings.Contains(text, "Running Header") || strings.Contains(text, "\n1\n") {
		t.Fatalf("header or page number left in:\n%s", text)
	}
	if !strings.Contains(text, "the wind became cold and") {
		t.Fatalf("lines not joined back:\n%s", text)
	}
	if book.Title != "Chapter 1" {
		t.Fatalf("a file name as title should give way to the first line: %q", book.Title)
	}

	if _, err := pdfBook(pdfText{Pages: []string{"", "", "1"}}); err == nil || !strings.Contains(err.Error(), "pictures") {
		t.Fatalf("a scanned PDF: %v", err)
	}
	if _, err := pdfBook(pdfText{Locked: true}); err == nil || !strings.Contains(err.Error(), "password") {
		t.Fatalf("a locked PDF: %v", err)
	}
}

func TestAPDFGoesOnHerShelf(t *testing.T) {
	if _, err := exec.LookPath("swiftc"); err != nil {
		t.Skip("no swiftc")
	}
	pages := [][]string{prose(3, "title")}
	marks := map[int]string{}
	for c := 1; c <= 3; c++ {
		marks[len(pages)] = fmt.Sprintf("Chapter %d", c)
		pages = append(pages, prose(30, fmt.Sprintf("fox%d", c)), prose(30, "dog"))
	}
	pages[4] = append(prose(20, "cat"), "FIGURE")
	data := testPDF("How Shapes Are Made", pages, marks)
	if os.Getenv("COSMOS_PDF_OUT") != "" {
		os.WriteFile(os.Getenv("COSMOS_PDF_OUT"), data, 0o644)
	}
	file := filepath.Join(t.TempDir(), "book.pdf")
	os.WriteFile(file, data, 0o600)
	book, err := openPDF(context.Background(), filepath.Join(t.TempDir(), "tools"), file, "")
	if err != nil {
		t.Fatal(err)
	}
	if book.Title != "How Shapes Are Made" || book.Author != "Ada Example" {
		t.Fatalf("title %q author %q", book.Title, book.Author)
	}
	if len(book.Chapters) != 3 || book.Chapters[1].Title != "Chapter 2" || !strings.Contains(book.Chapters[1].Text, "fox2") || strings.Contains(book.Chapters[1].Text, "fox3") {
		t.Fatalf("chapters: %+v", book.Chapters)
	}
	if len(book.Cover) == 0 {
		t.Fatal("no cover drawn")
	}
	if strings.Contains(book.Chapters[1].Text, "[[picture") {
		t.Fatal("without a folder for them, no figures are drawn")
	}

	r, _ := bookRig(t)
	added, err := r.b.AddBook(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	if added.Title != "How Shapes Are Made" || len(added.Chapters) != 3 || added.CoverPath == "" {
		t.Fatalf("on the shelf: %+v", added)
	}
	if _, err := os.Stat(filepath.Join(added.Dir, "book.pdf")); err != nil {
		t.Fatal(err)
	}
	drawn, _ := filepath.Glob(filepath.Join(added.Dir, "pictures", "*"))
	if len(drawn) != 1 || filepath.Base(drawn[0]) != "page-5.jpg" {
		t.Fatalf("only the page with the drawing should be drawn: %v", drawn)
	}
	text, _ := os.ReadFile(chapterFile(added, 2))
	if !strings.Contains(string(text), pictureMark("page-5.jpg")) {
		t.Fatalf("the figure is not marked in chapter 2:\n%.300s", text)
	}
}
