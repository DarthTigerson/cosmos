package brain

import (
	"context"
	"strings"
	"testing"
)

func TestSheCanCheckWhatSheReallyCanDo(t *testing.T) {
	r := newRig(t)
	out, err := r.b.runTool(context.Background(), StepCall{Tool: "self.abilities"})
	if err != nil {
		t.Fatal(err)
	}
	m := out.(map[string]any)
	can := m["can"].(map[string][]string)
	if len(can["your workshop"]) == 0 || !strings.HasPrefix(can["your workshop"][0], "workshop.") {
		t.Fatalf("workshop: %v", can["your workshop"])
	}
	if _, ok := can["other"]; ok {
		t.Fatalf("a tool with no area: %v", can["other"])
	}
	if len(m["cannot_yet"].([]string)) == 0 {
		t.Fatal("nothing she cannot do yet")
	}
}
