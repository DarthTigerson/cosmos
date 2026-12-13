package brain

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"
)

// A PDF is read with the Mac's own PDFKit, through a small helper built
// from pdftext.swift the first time a PDF is added. Everything stays on
// this computer. A PDF has pages, not chapters: its bookmarks name the
// chapters when it has them, and "Chapter" lines at the top of pages do
// when it has not; otherwise it is read in sections of a few pages.

//go:embed pdftext.swift
var pdftextSource []byte

var pdftextBuild sync.Mutex

// isPDF says whether a file starts as a PDF does.
func isPDF(head []byte) bool { return len(head) >= 5 && string(head[:5]) == "%PDF-" }

// pdfTool is the helper, built once into dir and kept under a name of its
// source, so a changed source is built again.
func pdfTool(ctx context.Context, dir string) (string, error) {
	sum := sha256.Sum256(pdftextSource)
	tool := filepath.Join(dir, "pdftext-"+hex.EncodeToString(sum[:6]))
	pdftextBuild.Lock()
	defer pdftextBuild.Unlock()
	if _, err := os.Stat(tool); err == nil {
		return tool, nil
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	src := tool + ".swift"
	if err := os.WriteFile(src, pdftextSource, 0o600); err != nil {
		return "", err
	}
	defer os.Remove(src)
	ctx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()
	if out, err := exec.CommandContext(ctx, "swiftc", "-O", "-o", tool, src).CombinedOutput(); err != nil {
		return "", fmt.Errorf("PDFs cannot be read on this Mac: the PDF reader did not build (%v: %s)", err, strings.TrimSpace(string(out)))
	}
	return tool, nil
}

type pdfMark struct {
	Title string `json:"title"`
	Page  int    `json:"page"`
	Level int    `json:"level"`
}

type pdfText struct {
	Title    string    `json:"title"`
	Author   string    `json:"author"`
	Subjects []string  `json:"subjects"`
	Locked   bool      `json:"locked"`
	Pages    []string  `json:"pages"`
	Outline  []pdfMark `json:"outline"`
	Cover    string    `json:"cover"`
	Pictured []int     `json:"pictured"`
}

// openPDF reads a book that is a PDF, in the same shape as an EPUB. The
// pages with figures on them are drawn into pictureDir, when given.
func openPDF(ctx context.Context, toolDir, file, pictureDir string) (epubBook, error) {
	tool, err := pdfTool(ctx, toolDir)
	if err != nil {
		return epubBook{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	args := []string{file}
	if pictureDir != "" {
		args = append(args, pictureDir)
	}
	raw, err := exec.CommandContext(ctx, tool, args...).Output()
	if err != nil {
		return epubBook{}, errors.New("this PDF could not be opened")
	}
	var p pdfText
	if err := json.Unmarshal(raw, &p); err != nil {
		return epubBook{}, errors.New("this PDF could not be read")
	}
	return pdfBook(p)
}

// pdfBook turns what the helper read into a book.
func pdfBook(p pdfText) (epubBook, error) {
	if p.Locked {
		return epubBook{}, errors.New("this PDF is locked with a password, so she cannot read it")
	}
	pages := cleanPages(p.Pages)
	words := 0
	for _, pg := range pages {
		words += len(strings.Fields(pg))
	}
	if words < 20*max(1, len(pages)) && words < 2000 {
		return epubBook{}, errors.New("this PDF has no text in it, only pictures of its pages, so she cannot read it")
	}
	book := epubBook{Title: oneLine(p.Title), Author: oneLine(p.Author), Subjects: p.Subjects}
	if p.Cover != "" {
		if data, err := base64.StdEncoding.DecodeString(p.Cover); err == nil {
			book.Cover, book.CoverType = data, "image/jpeg"
		}
	}
	if !goodPDFTitle(book.Title) {
		book.Title = ""
		for _, l := range strings.Split(firstText(pages), "\n") {
			if l = oneLine(l); len([]rune(l)) >= 3 && len([]rune(l)) <= 80 {
				book.Title = l
				break
			}
		}
	}

	// A page's figure is read where the page is.
	for _, n := range p.Pictured {
		if n >= 1 && n <= len(pages) {
			pages[n-1] = strings.TrimSpace(pages[n-1] + "\n" + pictureMark(fmt.Sprintf("page-%d.jpg", n)))
		}
	}
	chapters := pdfChapters(pages, p.Outline)
	return finishBook(book, chapters)
}

func firstText(pages []string) string {
	for _, p := range pages {
		if strings.TrimSpace(p) != "" {
			return p
		}
	}
	return ""
}

// A PDF's own title is often the name of the file it was made from.
func goodPDFTitle(t string) bool {
	l := strings.ToLower(t)
	if len([]rune(t)) < 2 || strings.HasPrefix(l, "microsoft word") || strings.HasPrefix(l, "untitled") {
		return false
	}
	for _, ext := range []string{".doc", ".docx", ".pdf", ".tex", ".dvi", ".indd", ".qxd", ".rtf", ".odt", ".pages"} {
		if strings.HasSuffix(l, ext) {
			return false
		}
	}
	return true
}

var (
	pageNumberLine = regexp.MustCompile(`^(?i)(page\s+)?([0-9]{1,4}|[ivxlcdm]{1,7})(\s+(of|/)\s+[0-9]{1,4})?$`)
	chapterLine    = regexp.MustCompile(`^(?i)(chapter|part|book)\s+([0-9]+|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b`)
	digits         = regexp.MustCompile(`[0-9]+`)
)

// cleanPages takes the page numbers and running headers and footers off
// each page and joins its lines back into paragraphs, a paragraph a line.
func cleanPages(raw []string) []string {
	lines := make([][]string, len(raw))
	for i, p := range raw {
		for _, l := range strings.Split(strings.ReplaceAll(p, "\r", "\n"), "\n") {
			lines[i] = append(lines[i], strings.TrimSpace(l))
		}
	}
	// A running header or footer is a line at the top or bottom of many
	// pages, page numbers aside.
	edge := func(ls []string) []int {
		top, bottom := []int{}, []int{}
		for i, l := range ls {
			if l != "" && len(top) < 2 {
				top = append(top, i)
			}
		}
		for i := len(ls) - 1; i >= 0 && len(bottom) < 2; i-- {
			if ls[i] != "" && (len(top) < 2 || i > top[1]) {
				bottom = append(bottom, i)
			}
		}
		return append(top, bottom...)
	}
	key := func(l string) string { return strings.ToLower(digits.ReplaceAllString(oneLine(l), "#")) }
	count := map[string]int{}
	for _, ls := range lines {
		once := map[string]bool{}
		for _, i := range edge(ls) {
			once[key(ls[i])] = true
		}
		for k := range once {
			count[k]++
		}
	}
	running := func(l string) bool {
		return len(raw) >= 6 && count[key(l)]*5 >= len(raw) && len([]rune(l)) <= 90 && !chapterLine.MatchString(l)
	}

	out := make([]string, len(raw))
	for i, ls := range lines {
		drop := map[int]bool{}
		for _, j := range edge(ls) {
			drop[j] = running(ls[j])
		}
		kept := []string{}
		for j, l := range ls {
			if pageNumberLine.MatchString(l) || drop[j] {
				continue
			}
			kept = append(kept, l)
		}
		out[i] = paragraphs(kept)
	}
	return out
}

// paragraphs joins a page's lines, which a PDF breaks wherever the line
// ran out of room, into paragraphs: a paragraph ends at a blank line, or
// at a sentence's end on a line clearly shorter than the rest, or at a
// line much shorter than the rest.
func paragraphs(ls []string) string {
	longest := 0
	for _, l := range ls {
		longest = max(longest, len([]rune(l)))
	}
	var sb strings.Builder
	cur := ""
	flush := func() {
		if cur = strings.TrimSpace(cur); cur != "" {
			sb.WriteString(cur + "\n")
		}
		cur = ""
	}
	for _, l := range ls {
		if l == "" {
			flush()
			continue
		}
		switch {
		case cur == "":
			cur = l
		case strings.HasSuffix(cur, "-") && startsLower(l):
			cur = strings.TrimSuffix(cur, "-") + l
		default:
			cur += " " + l
		}
		// A short line ends its paragraph, or is a heading of its own.
		if n := len([]rune(l)); n*2 < longest || endsSentence(l) && n*10 < longest*8 {
			flush()
		}
	}
	flush()
	return strings.TrimSpace(sb.String())
}

func startsLower(s string) bool {
	for _, r := range s {
		return unicode.IsLower(r)
	}
	return false
}

func endsSentence(s string) bool {
	s = strings.TrimRight(s, `"'”’)]`)
	return strings.HasSuffix(s, ".") || strings.HasSuffix(s, "!") || strings.HasSuffix(s, "?") || strings.HasSuffix(s, ":")
}

// pdfChapters cuts the pages into chapters: by the bookmarks at the
// level with enough of them, else by pages that open with a "Chapter"
// line, else into sections of about pdfSectionWords.
func pdfChapters(pages []string, outline []pdfMark) []epubChapter {
	type start struct {
		page  int
		title string
	}
	starts := []start{}
	for level := 1; level <= 3 && len(starts) < 3; level++ {
		starts = starts[:0]
		seen := map[int]bool{}
		for _, m := range outline {
			if m.Level == level && m.Page >= 0 && m.Page < len(pages) && !seen[m.Page] {
				seen[m.Page] = true
				starts = append(starts, start{m.Page, oneLine(m.Title)})
			}
		}
	}
	if len(starts) < 3 {
		starts = starts[:0]
		for i, p := range pages {
			lead := leadLines(p)
			if len(lead) > 0 && chapterLine.MatchString(lead[0]) {
				title := lead[0]
				if len(lead) > 1 && !chapterLine.MatchString(lead[1]) && len([]rune(lead[1])) <= 60 {
					title += ": " + lead[1]
				}
				starts = append(starts, start{i, title})
			}
		}
	}
	if len(starts) >= 3 {
		sort.SliceStable(starts, func(i, j int) bool { return starts[i].page < starts[j].page })
		chapters := []epubChapter{}
		if starts[0].page > 0 {
			chapters = append(chapters, epubChapter{Text: joinPages(pages[:starts[0].page])})
		}
		for i, s := range starts {
			end := len(pages)
			if i+1 < len(starts) {
				end = starts[i+1].page
			}
			chapters = append(chapters, epubChapter{Title: s.title, Text: joinPages(pages[s.page:end])})
		}
		return chapters
	}

	chapters := []epubChapter{}
	from, words := 0, 0
	for i, p := range pages {
		words += len(strings.Fields(p))
		if words >= pdfSectionWords || i == len(pages)-1 {
			title := fmt.Sprintf("Pages %d–%d", from+1, i+1)
			if from == i {
				title = fmt.Sprintf("Page %d", i+1)
			}
			chapters = append(chapters, epubChapter{Title: title, Text: joinPages(pages[from : i+1])})
			from, words = i+1, 0
		}
	}
	return chapters
}

const pdfSectionWords = 4000

// joinPages puts pages together; a paragraph cut by a page turn is one
// paragraph again.
func joinPages(pages []string) string {
	out := ""
	for _, p := range pages {
		if p == "" {
			continue
		}
		switch {
		case out == "":
			out = p
		case !endsSentence(out) && startsLower(p):
			if strings.HasSuffix(out, "-") {
				out = strings.TrimSuffix(out, "-") + p
			} else {
				out += " " + p
			}
		default:
			out += "\n" + p
		}
	}
	return out
}
