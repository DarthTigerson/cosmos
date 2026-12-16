package brain

import (
	"context"
	"testing"

	"cosmos/core/internal/llm"
)

func TestShePutsHerMugDownToTypeAReply(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	r.b.makeCoffee()
	// She is by her bed, away from her desk.
	r.b.setRoomChoice(herAtKey, "bed", 0)
	var during RoomView
	r.fake.Handlers["writer"] = func(llm.Request) (string, error) {
		during = r.b.HerRoom()
		return "Sounds good.", nil
	}
	if _, err := r.b.HandleMessage(ctx, "hey, how are you?"); err != nil {
		t.Fatal(err)
	}
	if during.Clarke.Phone != "typing" || !during.Clarke.Typing {
		t.Fatalf("not typing on her phone: %+v", during.Clarke)
	}
	if during.Mug.Spot != "nightstand" {
		t.Fatalf("mug: %s", during.Mug.Spot)
	}
	if v := r.b.HerRoom(); v.Clarke.Phone != "" || v.Clarke.Typing {
		t.Fatalf("still typing after: %+v", v.Clarke)
	}
}
