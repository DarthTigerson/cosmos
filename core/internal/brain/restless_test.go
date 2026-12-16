package brain

import (
	"context"
	"strings"
	"testing"
	"time"

	"cosmos/core/internal/llm"
	"cosmos/core/internal/store"
)

// tickFor runs her restlessness on, a tick every 30 seconds, for d.
func (r *rig) tickFor(d time.Duration) {
	for end := r.now.Add(d); r.now.Before(end); r.now = r.now.Add(30 * time.Second) {
		r.b.restlessTick(context.Background(), r.now)
		// The rig's clock is not safe to move while she is choosing.
		for i := 0; i < 300 && restlessBusy.Load(); i++ {
			time.Sleep(time.Millisecond)
		}
	}
}

func waitRestless(t *testing.T) {
	t.Helper()
	for i := 0; i < 300 && restlessBusy.Load(); i++ {
		time.Sleep(10 * time.Millisecond)
	}
}

func TestStandingAboutMakesHerRestlessAndSheChoosesWhatToDo(t *testing.T) {
	r := newRig(t)
	asked := ""
	r.fake.Handlers["restless"] = func(req llm.Request) (string, error) {
		asked = req.Messages[0].Content
		return `{"thought":"I want some air.","choice":"go","place":"sea"}`, nil
	}
	r.tickFor(10 * time.Minute)
	if m := r.b.Mood(); m.Restless < 0.2 || m.Restless >= restlessWander || asked != "" {
		t.Fatalf("after ten minutes at her desk restless = %.2f, asked = %v", m.Restless, asked != "")
	}
	// Standing about, she chooses where to go herself once restless: the
	// app no longer walks her about.
	r.tickFor(5 * time.Minute)
	waitRestless(t)
	if asked == "" || !strings.Contains(asked, "What do you want to do now?") {
		t.Fatalf("she was never asked: %q", asked)
	}
	if got := r.b.roomChoice(herAtKey); got != "sea" {
		t.Fatalf("she chose the sea but is at %q", got)
	}
	evs, _ := r.b.S.RecentEvents(3, "system")
	if len(evs) == 0 || !strings.Contains(evs[0].Text, "went to the") || !strings.Contains(evs[0].Text, "I want some air.") {
		t.Fatalf("events = %+v", evs)
	}
	// By the sea she is somewhere new, and the desk rests.
	r.tickFor(5 * time.Minute)
	if rs := r.b.restless(); rs.Doing != "restful" || rs.Level() > 0.3 || rs.Tired["idle"] >= restlessDecide {
		t.Fatalf("restless = %+v", rs)
	}
}

func TestBoredomCanMakeHerWriteForHelp(t *testing.T) {
	r := newRig(t)
	r.fake.Handlers["restless"] = func(llm.Request) (string, error) {
		return `{"thought":"I am stuck.","choice":"message","message":"Could you help me with the physics in my game?"}`, nil
	}
	r.tickFor(15 * time.Minute)
	waitRestless(t)
	open, _ := r.b.S.Intentions("open")
	if len(open) != 1 || open[0].Kind != "restless" || !strings.Contains(open[0].Text, "physics") {
		t.Fatalf("intentions = %+v", open)
	}
}

func TestTalkingWithTheUserIsNeverTiringAndSleepRestsAll(t *testing.T) {
	r := newRig(t)
	r.b.S.SetJSON(restlessKey, Restless{Tired: map[string]float64{"watching": 0.7, "idle": 0.4}, Doing: "idle", At: r.now})
	r.b.S.Set("state", "asleep")
	r.tickFor(time.Minute)
	if rs := r.b.restless(); len(rs.Tired) != 0 {
		t.Fatalf("asleep, tired = %+v", rs.Tired)
	}
}

func TestAStuckBuildTiresHerFasterThanOneGoingWell(t *testing.T) {
	bad, good := 1, 0
	stuck := buildBadShare(stepsWithExits(bad, bad, bad, bad, good), 6)
	fine := buildBadShare(stepsWithExits(good, good, good, bad), 6)
	if stuck < 0.6 || fine > 0.3 {
		t.Fatalf("stuck %.2f, fine %.2f", stuck, fine)
	}
}

func stepsWithExits(codes ...int) []store.PracticeStep {
	var out []store.PracticeStep
	for _, c := range codes {
		c := c
		out = append(out, store.PracticeStep{Tool: "exec", Exit: &c})
	}
	return out
}

func TestSheKnowsWhetherDockerIsRunningNow(t *testing.T) {
	r := newRig(t)
	DockerCheck = func(context.Context) bool { return false }
	r.b.dockerTick(context.Background())
	if n := r.b.dockerNote(r.now); !strings.Contains(n, "is not running") {
		t.Fatalf("note = %q", n)
	}
	DockerCheck = func(context.Context) bool { return true }
	r.now = r.now.Add(3 * time.Minute)
	r.b.dockerTick(context.Background())
	if n := r.b.roomNote(); !strings.Contains(n, "Docker, which your universes run in, is running") {
		t.Fatalf("room note has no Docker line:\n%s", n)
	}
}

func TestWhenRestlessSheCanArrangeHerHomeAndMakeAPlanToLearn(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	if _, err := r.b.doRestlessChoice(ctx, restlessOut{Choice: "learn", Query: "how lighthouses work", Thought: "the sea at night"}, Restless{}); err != nil {
		t.Fatal(err)
	}
	var list []toLearn
	r.b.S.GetJSON(learnKey, &list)
	if len(list) == 0 || list[0].Topic != "how lighthouses work" {
		t.Fatalf("learn list: %+v", list)
	}
	if _, err := r.b.doRestlessChoice(ctx, restlessOut{Choice: "arrange", Place: "radio", Query: "back-left"}, Restless{}); err != nil {
		t.Fatal(err)
	}
	if r.b.layout()["radio"] != "back-left" {
		t.Fatalf("radio at %s", r.b.layout()["radio"])
	}
}
