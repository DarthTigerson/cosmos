package brain

import (
	"strings"
	"testing"
	"time"

	"cosmos/core/internal/llm"
)

func TestWhatSheWritesSheDoesInHerHome(t *testing.T) {
	r := newRig(t)
	r.fake.Handlers["writer"] = func(llm.Request) (string, error) {
		return "*walks out of the study into the kitchen*\n\nA raspberry pi, then.", nil
	}
	acted := false
	r.fake.Handlers["route"] = func(req llm.Request) (string, error) {
		if strings.Contains(req.Messages[len(req.Messages)-1].Content, "she does this in her home") {
			acted = true
			return `{"intent":"room","mode":"once","steps":[{"tool":"room.go","name":"coffee"}]}`, nil
		}
		return `{"intent":"chat","mode":"once","steps":[]}`, nil
	}
	reply, err := r.say("i once had a raspberry pi")
	if err != nil {
		t.Fatal(err)
	}
	if !acted {
		t.Fatal("the action was never planned")
	}
	if got := r.b.HerRoom().Clarke.Room; got != "kitchen" {
		t.Fatalf("she wrote she went to the kitchen but is in the %s", got)
	}
	if !strings.Contains(reply.Text, "*walks out") {
		t.Fatalf("a done action was taken out: %q", reply.Text)
	}
}

func TestAnActionThatCannotBeDoneIsNotSaid(t *testing.T) {
	r := newRig(t)
	r.fake.Handlers["writer"] = func(llm.Request) (string, error) {
		return "*flies to the moon*\n\nBack soon.", nil
	}
	r.fake.Handlers["route"] = func(req llm.Request) (string, error) {
		if strings.Contains(req.Messages[len(req.Messages)-1].Content, "she does this in her home") {
			return `{"intent":"room","mode":"once","steps":[{"tool":"room.go","name":"moon"}]}`, nil
		}
		return `{"intent":"chat","mode":"once","steps":[]}`, nil
	}
	reply, err := r.say("where are you off to")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(reply.Text, "moon") || !strings.Contains(reply.Text, "Back soon") {
		t.Fatalf("reply: %q", reply.Text)
	}
}

func TestAGestureStays(t *testing.T) {
	if a := stageActions("*raises an eyebrow*\n\nReally?"); len(a) != 1 || a[0] != "raises an eyebrow" {
		t.Fatalf("%v", a)
	}
	if a := stageActions("*little queen* — that made my day."); len(a) != 0 {
		t.Fatalf("emphasis read as an action: %v", a)
	}
}

func TestAGestureSheWritesHerFaceDoes(t *testing.T) {
	r := newRig(t)
	r.fake.Handlers["writer"] = func(llm.Request) (string, error) {
		return "*raises an eyebrow*\n\nReally?", nil
	}
	r.fake.Handlers["route"] = func(llm.Request) (string, error) {
		return `{"intent":"chat","mode":"once","steps":[]}`, nil
	}
	r.fake.Handlers["gesture"] = func(llm.Request) (string, error) {
		return `{"shows_all":true,"move":"tilt_head","face":"raised_brow"}`, nil
	}
	if _, err := r.say("i ate the whole cake"); err != nil {
		t.Fatal(err)
	}
	g := r.b.HerRoom().Clarke.Gesture
	if g == nil || g.Face != "raised_brow" || g.Move != "tilt_head" {
		t.Fatalf("gesture: %+v", g)
	}
	r.now = r.now.Add(time.Minute)
	if r.b.HerRoom().Clarke.Gesture != nil {
		t.Fatal("an old gesture is still shown")
	}
}

func TestAnActionHerBodyCannotShowIsTakenOut(t *testing.T) {
	r := newRig(t)
	r.fake.Handlers["writer"] = func(llm.Request) (string, error) {
		return "*walks over to the kitchen, picks up the mug, fills it at the machine, and brings it back to the desk*\n\nGood news then.", nil
	}
	r.fake.Handlers["route"] = func(llm.Request) (string, error) {
		return `{"intent":"chat","mode":"once","steps":[]}`, nil
	}
	r.fake.Handlers["gesture"] = func(llm.Request) (string, error) {
		return `{"shows_all":false,"move":"none","face":"none"}`, nil
	}
	reply, err := r.say("the server was the problem")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(reply.Text, "kitchen") || !strings.Contains(reply.Text, "Good news then.") {
		t.Fatalf("reply: %q", reply.Text)
	}
}
