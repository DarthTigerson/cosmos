package brain

import (
	"context"
	"testing"
)

func TestOpenThreeWorkshop(t *testing.T) {
	u := newFakeUniverse()
	p := practiceRunner{b: &Brain{Univ: u}, name: "test"}
	// Reopening the lesson must replace the chunked library exactly.
	for range 2 {
		res := p.openThreeWorkshop(context.Background())
		if res.lost || res.text == "" {
			t.Fatal(res)
		}
		files, err := threeWorkshop.ReadDir("threeworkshop")
		if err != nil {
			t.Fatal(err)
		}
		for _, file := range files {
			name := file.Name()
			want, err := threeWorkshop.ReadFile("threeworkshop/" + name)
			got := u.files["workshop-three/"+name]
			if err != nil || len(got) == 0 || got != string(want) {
				t.Fatalf("incomplete workshop file %s: %v", name, err)
			}
		}
	}
}
