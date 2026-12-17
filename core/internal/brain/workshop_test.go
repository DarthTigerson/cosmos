package brain

import "testing"

func TestAModelIsMadeAtThePrinterAndShownInTheWorkshop(t *testing.T) {
	r := newRig(t)
	r.b.build.mu.Lock()
	r.b.build.loaded = true
	r.b.build.builds = []Build{
		{ID: 1, Status: "done", Models: []int64{11}, Pictures: []int64{10, 11}},
		{ID: 2, Status: "running", Pictures: []int64{20}},
	}
	r.b.build.active = 2
	r.b.build.mu.Unlock()

	// A build with no model yet is made at the computer; the workshop
	// still shows the last model she made.
	v := r.b.HerRoom()
	if v.Clarke.At != "computer" {
		t.Fatalf("at %s", v.Clarke.At)
	}
	if v.Workshop == nil || v.Workshop.Model != 11 || v.Workshop.Active {
		t.Fatalf("workshop: %+v", v.Workshop)
	}

	// Once it has a model she works at the printer, and it is shown there.
	r.b.build.mu.Lock()
	r.b.build.builds[1].Models = []int64{21}
	r.b.build.builds[1].Pictures = []int64{20, 21}
	r.b.build.mu.Unlock()
	v = r.b.HerRoom()
	if v.Clarke.At != "printer" || v.Clarke.Room != "workshop" || !v.Clarke.Building {
		t.Fatalf("at %s in %s", v.Clarke.At, v.Clarke.Room)
	}
	if v.Workshop == nil || v.Workshop.Model != 21 || !v.Workshop.Active || len(v.Workshop.Pictures) != 2 {
		t.Fatalf("workshop: %+v", v.Workshop)
	}
}
