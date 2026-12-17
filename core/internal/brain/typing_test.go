package brain

import (
	"context"
	"testing"
	"time"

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

func TestTalkingKeepsHerWhereSheWent(t *testing.T) {
	r := newRig(t)
	r.b.setRoomChoice(herAtKey, "printer", time.Minute)
	r.now = r.now.Add(50 * time.Second)
	r.b.startTyping()
	defer r.b.stopTyping()
	r.now = r.now.Add(5 * time.Minute)
	v := r.b.HerRoom()
	if v.Clarke.At != "printer" || v.Clarke.Phone != "typing" {
		t.Fatalf("at %s, phone %q: she should answer from the printer on her phone", v.Clarke.At, v.Clarke.Phone)
	}
}
