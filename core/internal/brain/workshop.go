package brain

// Her workshop shows what she makes: the 3D model of a build turns in the
// hologram printer's light, and its newest pictures are on the wall of
// views. A build that is code (a page, a game, a tool) she makes at her
// computer; once a build has a model, she makes it at the printer.

// WorkshopView is what the workshop shows, for the app.
type WorkshopView struct {
	Build int64 `json:"build"`
	// Model is the picture id the model is kept under: the app loads its
	// triangles from /api/images/{id}/model.
	Model int64 `json:"model"`
	// Pictures are the build's newest pictures, up to five, oldest first.
	Pictures []int64 `json:"pictures"`
	Active   bool    `json:"active"`
}

// buildingModel says whether the build going now has made a model yet.
func (b *Brain) buildingModel() bool {
	x, ok := b.BuildByID(b.BuildActive())
	return ok && len(x.Models) > 0
}

// workshopView is the build going now when it has a model, else the
// newest build that made one; nil when none has.
func (b *Brain) workshopView() *WorkshopView {
	active := b.BuildActive()
	for _, x := range b.Builds() { // newest first
		if len(x.Models) == 0 {
			continue
		}
		pics := x.Pictures
		if len(pics) > 5 {
			pics = pics[len(pics)-5:]
		}
		return &WorkshopView{Build: x.ID, Model: x.Models[len(x.Models)-1], Pictures: append([]int64(nil), pics...), Active: x.ID == active}
	}
	return nil
}
