package voice

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

// With COSMOS_SENSES_DIR set to her voice folder (the one with .venv),
// the real tagger names the sound of a dog.
func TestSoundsRealDog(t *testing.T) {
	dir := os.Getenv("COSMOS_SENSES_DIR")
	if dir == "" {
		t.Skip("set COSMOS_SENSES_DIR to try the real sound tagger")
	}
	s := DefaultSenses(dir)
	s.FaceModel, s.VoiceModel = "", ""
	if !s.CanHearSounds() {
		t.Skip("no sound tagger in ~/models/sounds")
	}
	defer s.Stop()
	wav, err := os.ReadFile(filepath.Join(s.SoundModel, "test_wavs", "12.wav"))
	if err != nil {
		t.Fatal(err)
	}
	got, err := s.Sounds(context.Background(), wav)
	if err != nil {
		t.Fatal(err)
	}
	t.Log(got)
	found := false
	for _, g := range got {
		found = found || g.Name == "Dog"
	}
	if !found {
		t.Errorf("no dog in %v", got)
	}
}
