package brain

import (
	"regexp"
	"strings"
)

// Doing what she writes. A reply may open with what she does, as a line in
// asterisks: "*carries the mug out of the study, into the kitchen*". In
// her home that is only true when her tools do it, so the line is planned
// as room steps and done. A gesture with nothing to do in the house
// ("*raises an eyebrow*") stays as it is. An action that cannot be done is
// taken out of the reply, so she never says she did what did not happen.

var actionLine = regexp.MustCompile(`^\*[^*\n]{3,200}\*$`)

// stageActions are the paragraphs of a reply that are only an action in
// asterisks.
func stageActions(draft string) []string {
	var out []string
	for _, para := range strings.Split(draft, "\n") {
		p := strings.TrimSpace(para)
		if actionLine.MatchString(p) {
			out = append(out, strings.Trim(p, "*"))
		}
	}
	return out
}

// withoutAction is the reply with an action paragraph taken out.
func withoutAction(draft, action string) string {
	var keep []string
	for _, para := range strings.Split(draft, "\n") {
		if strings.TrimSpace(para) == "*"+action+"*" && strings.TrimSpace(strings.Replace(draft, para, "", 1)) != "" {
			continue
		}
		keep = append(keep, para)
	}
	return strings.TrimSpace(strings.Join(keep, "\n"))
}

// actTools are the tools that do something in her home.
func actTool(tool string) bool {
	for _, p := range []string{"room.", "wardrobe.", "tv.play", "tv.stop"} {
		if strings.HasPrefix(tool, p) {
			return true
		}
	}
	return false
}
