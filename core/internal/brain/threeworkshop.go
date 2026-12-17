package brain

import (
	"context"
	"embed"
	"strings"
)

// The library and OBJ exporter come from the app's pinned Three.js r169 release.
//
//go:embed threeworkshop/*
var threeWorkshop embed.FS

func (p *practiceRunner) openThreeWorkshop(ctx context.Context) outcome {
	files := []string{"three.mjs", "LICENSE-three.txt", "OBJExporter.mjs", "snapshot.mjs", "example.mjs", "example.html", "lesson.md"}
	for _, name := range files {
		data, err := threeWorkshop.ReadFile("threeworkshop/" + name)
		if err != nil {
			return outcome{text: "error: " + err.Error()}
		}
		result := p.act(ctx, practiceAction{Tool: "write_file", Path: "workshop-three/" + name, Content: string(data)})
		if result.lost || !strings.HasPrefix(result.text, "wrote ") {
			return result
		}
	}
	return outcome{text: "Offline Three.js is ready. Read workshop-three/lesson.md and workshop-three/example.mjs, then use the technique for the requested object. Write your own files outside workshop-three/."}
}
