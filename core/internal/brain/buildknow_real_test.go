package brain

import (
	"os"
	"testing"

	"cosmos/core/internal/config"
	"cosmos/core/internal/llm"
	"cosmos/core/internal/store"
)

func TestRealBuildKnowledge(t *testing.T) {
	db := os.Getenv("COSMOS_REAL_DB")
	if db == "" {
		t.Skip()
	}
	s, err := store.Open(db)
	if err != nil {
		t.Fatal(err)
	}
	r := newRig(t)
	r.b.S = s
	c := r.b.Cfg.Get()
	c.Embed = config.Endpoint{BaseURL: "http://127.0.0.1:8083/v1", Model: "embed"}
	r.b.Cfg.Set(c)
	r.b.E = llm.NewHTTP(r.b.Cfg)
	t.Log(r.b.buildKnowledge(os.Getenv("COSMOS_BRIEF")))
}
