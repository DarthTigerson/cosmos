package brain

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"

	"cosmos/core/internal/config"
)

// A book's figures are kept beside it in pictures/, and marked in its text
// where they stand. When she reads a part with figures in it, she is shown
// them with the words, so a diagram is read as well as what is said of it.

const (
	// Pictures smaller than this are ornaments, bullets and icons.
	bookPictureMinSide = 100
	bookPicturesAtMost = 600
	// More pictures than this in one part are not all looked at.
	bookPicturesPerPart = 3
)

var pictureMarkRe = regexp.MustCompile(`\[\[picture:([A-Za-z0-9._-]+)\]\]`)

func pictureMark(name string) string { return "[[picture:" + name + "]]" }

// keepPicture takes a figure of an EPUB, by its file in the zip, and
// gives its mark, or "" for an image too small, of a kind a model cannot
// look at, or the cover again.
func (book *epubBook) keepPicture(files epubFiles, name string) string {
	ext := strings.ToLower(path.Ext(name))
	if ext != ".jpg" && ext != ".jpeg" && ext != ".png" && ext != ".gif" {
		return ""
	}
	data, err := files.read(name)
	if err != nil || bytes.Equal(data, book.Cover) {
		return ""
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width < bookPictureMinSide || cfg.Height < bookPictureMinSide {
		return ""
	}
	if book.Pictures == nil {
		book.Pictures = map[string][]byte{}
	}
	for kept, have := range book.Pictures {
		if bytes.Equal(have, data) {
			return pictureMark(kept)
		}
	}
	if len(book.Pictures) >= bookPicturesAtMost {
		return ""
	}
	kept := fmt.Sprintf("figure-%d%s", len(book.Pictures)+1, ext)
	book.Pictures[kept] = data
	return pictureMark(kept)
}

// partPictures takes the marks out of a part of a book and gives the
// figures in it as data: URIs, at most bookPicturesPerPart. Where a mark
// was, the text says a figure is there.
func partPictures(dir, chunk string) (string, []string) {
	images := []string{}
	n := 0
	text := pictureMarkRe.ReplaceAllStringFunc(chunk, func(m string) string {
		name := pictureMarkRe.FindStringSubmatch(m)[1]
		if len(images) >= bookPicturesPerPart {
			return ""
		}
		data, err := os.ReadFile(filepath.Join(dir, "pictures", name))
		if err != nil {
			return ""
		}
		mime := "image/jpeg"
		switch strings.ToLower(path.Ext(name)) {
		case ".png":
			mime = "image/png"
		case ".gif":
			mime = "image/gif"
		}
		images = append(images, "data:"+mime+";base64,"+base64.StdEncoding.EncodeToString(data))
		n++
		return fmt.Sprintf("(picture %d)", n)
	})
	return text, images
}

// tierSees says whether a tier's model can look at pictures: it is started
// with a vision projector, or it is the main model and that one can.
func tierSees(cfg config.Config, tier string) bool {
	e := cfg.Tier(tier)
	if e.Launch != nil && e.Launch.MMProj != "" {
		return true
	}
	return e.BaseURL == cfg.Main.BaseURL && e.Model == cfg.Main.Model && cfg.Sees()
}
