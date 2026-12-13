package brain

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"math"
	"path"
	"strconv"
	"strings"
)

// A 3D model she made in her workshop, as triangles. Her universe has no
// screen, so she cannot look at a model herself: the core reads it out of
// the universe, draws it here with a small software renderer (no GPU, no
// network), and keeps the drawing as a picture; the app shows the same
// triangles in a viewer he can turn round. Three kinds of file are read:
// her shapes JSON (parts made of boxes, rounded boxes, cylinders, cones
// and spheres), OBJ (with its MTL colours) and STL.

// Model3D is a model as triangles, the way the app's viewer takes it.
type Model3D struct {
	Name string `json:"name"`
	File string `json:"file"`
	// Up is the axis that points up in the file: "y" or "z".
	Up    string      `json:"up"`
	Parts []ModelPart `json:"parts"`
}

// ModelPart is one coloured piece of a model.
type ModelPart struct {
	Name      string    `json:"name"`
	Color     string    `json:"color"`
	Roughness *float64  `json:"roughness,omitempty"`
	Metalness *float64  `json:"metalness,omitempty"`
	Positions []float32 `json:"positions"`
	Indices   []uint32  `json:"indices"`
}

// modelMaxTriangles keeps a model small enough to draw and send.
const modelMaxTriangles = 400_000

func (m *Model3D) triangles() int {
	n := 0
	for _, p := range m.Parts {
		n += len(p.Indices) / 3
	}
	return n
}

func (m *Model3D) check() error {
	if len(m.Parts) == 0 || m.triangles() == 0 {
		return errors.New("it has no shapes in it")
	}
	if m.triangles() > modelMaxTriangles {
		return fmt.Errorf("it has %d triangles, more than the %d that can be drawn", m.triangles(), modelMaxTriangles)
	}
	return nil
}

// ---------- building meshes ----------

type vec3 [3]float64

func (a vec3) add(b vec3) vec3    { return vec3{a[0] + b[0], a[1] + b[1], a[2] + b[2]} }
func (a vec3) sub(b vec3) vec3    { return vec3{a[0] - b[0], a[1] - b[1], a[2] - b[2]} }
func (a vec3) mul(s float64) vec3 { return vec3{a[0] * s, a[1] * s, a[2] * s} }
func (a vec3) dot(b vec3) float64 { return a[0]*b[0] + a[1]*b[1] + a[2]*b[2] }
func (a vec3) length() float64    { return math.Sqrt(a.dot(a)) }
func (a vec3) cross(b vec3) vec3 {
	return vec3{a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0]}
}
func (a vec3) unit() vec3 {
	if l := a.length(); l > 0 {
		return a.mul(1 / l)
	}
	return a
}

type meshBuf struct {
	pos []vec3
	idx []uint32
}

func (m *meshBuf) vertex(p vec3) uint32 {
	m.pos = append(m.pos, p)
	return uint32(len(m.pos) - 1)
}

func (m *meshBuf) tri(a, b, c uint32) { m.idx = append(m.idx, a, b, c) }

// quad adds a, b, c, d going round counter-clockwise as seen from outside.
func (m *meshBuf) quad(a, b, c, d uint32) { m.tri(a, b, c); m.tri(a, c, d) }

// roundedBoxSteps are the cuts across a box's side, closer together
// where the edge curves.
func roundedBoxSteps(h, r float64) []float64 {
	if r <= 0 {
		return []float64{-h, h}
	}
	const k = 4
	var s []float64
	for i := 0; i <= k; i++ {
		s = append(s, -h+r*float64(i)/k)
	}
	start := 0
	if h-r <= 1e-9 {
		start = 1 // the two curves meet: no flat part between them
	}
	for i := start; i <= k; i++ {
		s = append(s, h-r+r*float64(i)/k)
	}
	return s
}

// roundedBox is a box of the given full size, centred on the origin, its
// edges rounded by r (0: sharp).
func roundedBox(size vec3, r float64) *meshBuf {
	h := size.mul(0.5)
	r = math.Max(0, math.Min(r, math.Min(h[0], math.Min(h[1], h[2]))))
	m := &meshBuf{}
	steps := [3][]float64{roundedBoxSteps(h[0], r), roundedBoxSteps(h[1], r), roundedBoxSteps(h[2], r)}
	for a := 0; a < 3; a++ {
		u, v := (a+1)%3, (a+2)%3
		for _, s := range []float64{-1, 1} {
			su, sv := steps[u], steps[v]
			grid := make([][]uint32, len(su))
			for i, x := range su {
				grid[i] = make([]uint32, len(sv))
				for j, y := range sv {
					var p vec3
					p[a], p[u], p[v] = s*h[a], x, y
					if r > 0 {
						var in vec3
						for c := 0; c < 3; c++ {
							in[c] = math.Max(-(h[c] - r), math.Min(h[c]-r, p[c]))
						}
						if d := p.sub(in); d.length() > 0 {
							p = in.add(d.unit().mul(r))
						}
					}
					grid[i][j] = m.vertex(p)
				}
			}
			for i := 0; i+1 < len(su); i++ {
				for j := 0; j+1 < len(sv); j++ {
					q := [4]uint32{grid[i][j], grid[i+1][j], grid[i+1][j+1], grid[i][j+1]}
					if s > 0 {
						m.quad(q[0], q[1], q[2], q[3])
					} else {
						m.quad(q[0], q[3], q[2], q[1])
					}
				}
			}
		}
	}
	return m
}

// cylinder stands along z, centred on the origin; top is the top radius
// as a share of the bottom one (0: a cone).
func cylinder(size vec3, top float64) *meshBuf {
	const n = 32
	m := &meshBuf{}
	rx, ry, hz := size[0]/2, size[1]/2, size[2]/2
	var bot, up []uint32
	for i := 0; i < n; i++ {
		t := 2 * math.Pi * float64(i) / n
		c, s := math.Cos(t), math.Sin(t)
		bot = append(bot, m.vertex(vec3{rx * c, ry * s, -hz}))
		up = append(up, m.vertex(vec3{rx * c * top, ry * s * top, hz}))
	}
	cb, ct := m.vertex(vec3{0, 0, -hz}), m.vertex(vec3{0, 0, hz})
	for i := 0; i < n; i++ {
		j := (i + 1) % n
		m.quad(bot[i], bot[j], up[j], up[i])
		m.tri(cb, bot[j], bot[i])
		m.tri(ct, up[i], up[j])
	}
	return m
}

// ellipsoid fills the given full size, centred on the origin.
func ellipsoid(size vec3) *meshBuf {
	const lat, lon = 16, 32
	m := &meshBuf{}
	rows := make([][]uint32, lat+1)
	for i := 0; i <= lat; i++ {
		phi := math.Pi * float64(i) / lat // from the top down
		for j := 0; j < lon; j++ {
			t := 2 * math.Pi * float64(j) / lon
			rows[i] = append(rows[i], m.vertex(vec3{
				size[0] / 2 * math.Sin(phi) * math.Cos(t),
				size[1] / 2 * math.Sin(phi) * math.Sin(t),
				size[2] / 2 * math.Cos(phi),
			}))
		}
	}
	for i := 0; i < lat; i++ {
		for j := 0; j < lon; j++ {
			k := (j + 1) % lon
			m.quad(rows[i][j], rows[i+1][j], rows[i+1][k], rows[i][k])
		}
	}
	return m
}

// placed turns and moves a mesh: rotation is in degrees about x, then y,
// then z (as three.js's "XYZ" order applies them).
func (m *meshBuf) placed(rot, at vec3) {
	rx, ry, rz := rot[0]*math.Pi/180, rot[1]*math.Pi/180, rot[2]*math.Pi/180
	for i, p := range m.pos {
		// Rx·Ry·Rz·p: z first, then y, then x.
		p = vec3{p[0]*math.Cos(rz) - p[1]*math.Sin(rz), p[0]*math.Sin(rz) + p[1]*math.Cos(rz), p[2]}
		p = vec3{p[0]*math.Cos(ry) + p[2]*math.Sin(ry), p[1], -p[0]*math.Sin(ry) + p[2]*math.Cos(ry)}
		p = vec3{p[0], p[1]*math.Cos(rx) - p[2]*math.Sin(rx), p[1]*math.Sin(rx) + p[2]*math.Cos(rx)}
		m.pos[i] = p.add(at)
	}
}

func (m *meshBuf) part(name, col string, rough, metal *float64) ModelPart {
	p := ModelPart{Name: name, Color: col, Roughness: rough, Metalness: metal, Indices: m.idx}
	p.Positions = make([]float32, 0, len(m.pos)*3)
	for _, v := range m.pos {
		p.Positions = append(p.Positions, float32(v[0]), float32(v[1]), float32(v[2]))
	}
	return p
}

// ---------- her shapes JSON ----------

type shapePart struct {
	Name      string          `json:"name"`
	Shape     string          `json:"shape"`
	Size      []float64       `json:"size"`
	Radius    *float64        `json:"radius"`
	Height    *float64        `json:"height"`
	Position  []float64       `json:"position"`
	Rotation  []float64       `json:"rotation"`
	Color     json.RawMessage `json:"color"`
	Roughness *float64        `json:"roughness"`
	Metalness *float64        `json:"metalness"`
}

func three(v []float64, or vec3) vec3 {
	for i := 0; i < len(v) && i < 3; i++ {
		or[i] = v[i]
	}
	return or
}

// colorHex reads a colour as [r,g,b] (0–1 or 0–255) or "#rrggbb".
func colorHex(raw json.RawMessage) string {
	var arr []float64
	if json.Unmarshal(raw, &arr) == nil && len(arr) >= 3 {
		scale := 255.0
		if arr[0] > 1 || arr[1] > 1 || arr[2] > 1 {
			scale = 1
		}
		c := func(x float64) int { return int(math.Round(math.Max(0, math.Min(255, x*scale)))) }
		return fmt.Sprintf("#%02x%02x%02x", c(arr[0]), c(arr[1]), c(arr[2]))
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		s = strings.TrimSpace(s)
		if len(s) == 4 && s[0] == '#' {
			s = "#" + string([]byte{s[1], s[1], s[2], s[2], s[3], s[3]})
		}
		if len(s) == 7 && s[0] == '#' {
			if _, err := strconv.ParseUint(s[1:], 16, 32); err == nil {
				return strings.ToLower(s)
			}
		}
	}
	return "#cccccc"
}

// parseShapes reads her shapes JSON: {"name", "up"?, "parts": [...]}.
// Sizes are full sizes along x, y, z; z is up unless "up" says "y".
func parseShapes(data []byte) (*Model3D, error) {
	var f struct {
		Name   string      `json:"name"`
		Up     string      `json:"up"`
		Parts  []shapePart `json:"parts"`
		Shapes []shapePart `json:"shapes"`
	}
	if err := json.Unmarshal(data, &f); err != nil {
		return nil, fmt.Errorf("it is not readable JSON: %w", err)
	}
	parts := append(f.Parts, f.Shapes...)
	m := &Model3D{Name: f.Name, Up: "z"}
	if strings.EqualFold(f.Up, "y") {
		m.Up = "y"
	}
	for i, p := range parts {
		shape := strings.ToLower(strings.NewReplacer("_", "", "-", "", " ", "").Replace(p.Shape))
		if shape == "" {
			continue
		}
		size := three(p.Size, vec3{1, 1, 1})
		if len(p.Size) == 0 && p.Radius != nil {
			size = vec3{*p.Radius * 2, *p.Radius * 2, *p.Radius * 2}
		}
		var mesh *meshBuf
		switch shape {
		case "box", "cube", "cuboid", "plane":
			mesh = roundedBox(size, 0)
		case "roundedbox", "roundbox", "roundedcube":
			r := 0.0
			if p.Radius != nil {
				r = *p.Radius
			}
			mesh = roundedBox(size, r)
		case "cylinder", "cone", "disc", "disk":
			if len(p.Size) < 3 && p.Radius != nil {
				size[0], size[1] = *p.Radius*2, *p.Radius*2
			}
			if p.Height != nil {
				size[2] = *p.Height
			}
			top := 1.0
			if shape == "cone" {
				top = 0
			}
			mesh = cylinder(size, top)
		case "sphere", "ellipsoid", "ball":
			mesh = ellipsoid(size)
		default:
			// A shape not known here is drawn as its box, so it is not lost.
			mesh = roundedBox(size, 0)
		}
		mesh.placed(three(p.Rotation, vec3{}), three(p.Position, vec3{}))
		name := p.Name
		if name == "" {
			name = fmt.Sprintf("part %d", i+1)
		}
		m.Parts = append(m.Parts, mesh.part(name, colorHex(p.Color), p.Roughness, p.Metalness))
	}
	if len(m.Parts) == 0 {
		return nil, errors.New("it has no parts with a shape")
	}
	return m, nil
}

// ---------- OBJ ----------

// parseOBJ reads an OBJ file; mtl reads a material library it names, by
// its name ("" when it cannot be had).
func parseOBJ(data string, mtl func(name string) string) (*Model3D, error) {
	var verts []vec3
	colors := map[string]string{}
	type key struct{ obj, mat string }
	parts := map[key]*meshBuf{}
	remap := map[key]map[int]uint32{}
	var order []key
	cur := key{}
	sc := bufio.NewScanner(strings.NewReader(data))
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) == 0 {
			continue
		}
		switch f[0] {
		case "v":
			if len(f) < 4 {
				continue
			}
			var v vec3
			for i := 0; i < 3; i++ {
				v[i], _ = strconv.ParseFloat(f[i+1], 64)
			}
			verts = append(verts, v)
		case "o", "g":
			if len(f) > 1 {
				cur.obj = strings.Join(f[1:], " ")
			}
		case "usemtl":
			if len(f) > 1 {
				cur.mat = f[1]
			}
		case "mtllib":
			if mtl != nil && len(f) > 1 {
				for k, v := range parseMTL(mtl(strings.Join(f[1:], " "))) {
					colors[k] = v
				}
			}
		case "f":
			var ids []int
			for _, s := range f[1:] {
				n, err := strconv.Atoi(strings.SplitN(s, "/", 2)[0])
				if err != nil {
					continue
				}
				if n < 0 {
					n = len(verts) + n
				} else {
					n--
				}
				if n < 0 || n >= len(verts) {
					return nil, fmt.Errorf("a face names vertex %s, which is not there", s)
				}
				ids = append(ids, n)
			}
			if len(ids) < 3 {
				continue
			}
			mb, ok := parts[cur]
			if !ok {
				mb = &meshBuf{}
				parts[cur], remap[cur] = mb, map[int]uint32{}
				order = append(order, cur)
			}
			at := func(n int) uint32 {
				if i, ok := remap[cur][n]; ok {
					return i
				}
				i := mb.vertex(verts[n])
				remap[cur][n] = i
				return i
			}
			for i := 1; i+1 < len(ids); i++ {
				mb.tri(at(ids[0]), at(ids[i]), at(ids[i+1]))
			}
		}
	}
	m := &Model3D{Up: "y"}
	for i, k := range order {
		name := strings.TrimSpace(strings.Join([]string{k.obj, k.mat}, " "))
		if k.obj != "" {
			name = k.obj
		}
		if name == "" {
			name = fmt.Sprintf("part %d", i+1)
		}
		col, ok := colors[k.mat]
		if !ok {
			col = "#cccccc"
		}
		m.Parts = append(m.Parts, parts[k].part(name, col, nil, nil))
	}
	if len(m.Parts) == 0 {
		return nil, errors.New("it has no faces")
	}
	return m, nil
}

// parseMTL gives each material's diffuse colour.
func parseMTL(data string) map[string]string {
	out := map[string]string{}
	name := ""
	for _, line := range strings.Split(data, "\n") {
		f := strings.Fields(line)
		if len(f) == 0 {
			continue
		}
		switch f[0] {
		case "newmtl":
			if len(f) > 1 {
				name = f[1]
			}
		case "Kd":
			if len(f) >= 4 && name != "" {
				var v [3]float64
				for i := 0; i < 3; i++ {
					v[i], _ = strconv.ParseFloat(f[i+1], 64)
				}
				raw, _ := json.Marshal(v[:])
				out[name] = colorHex(raw)
			}
		}
	}
	return out
}

// ---------- STL ----------

// parseSTL reads a text or binary STL file.
func parseSTL(data []byte, name string) (*Model3D, error) {
	mb := &meshBuf{}
	text := bytes.HasPrefix(bytes.TrimSpace(data), []byte("solid")) && bytes.Contains(data, []byte("facet"))
	if text {
		var tri []vec3
		for _, line := range strings.Split(string(data), "\n") {
			f := strings.Fields(line)
			if len(f) == 4 && f[0] == "vertex" {
				var v vec3
				for i := 0; i < 3; i++ {
					v[i], _ = strconv.ParseFloat(f[i+1], 64)
				}
				tri = append(tri, v)
				if len(tri) == 3 {
					mb.tri(mb.vertex(tri[0]), mb.vertex(tri[1]), mb.vertex(tri[2]))
					tri = tri[:0]
				}
			}
		}
	} else {
		if len(data) < 84 {
			return nil, errors.New("it is too short to be an STL file")
		}
		n := int(binary.LittleEndian.Uint32(data[80:84]))
		if n > modelMaxTriangles || len(data) < 84+n*50 {
			return nil, errors.New("it is not a whole STL file")
		}
		for i := 0; i < n; i++ {
			at := 84 + i*50 + 12
			var ids [3]uint32
			for k := 0; k < 3; k++ {
				var v vec3
				for c := 0; c < 3; c++ {
					v[c] = float64(math.Float32frombits(binary.LittleEndian.Uint32(data[at+k*12+c*4:])))
				}
				ids[k] = mb.vertex(v)
			}
			mb.tri(ids[0], ids[1], ids[2])
		}
	}
	if len(mb.idx) == 0 {
		return nil, errors.New("it has no triangles")
	}
	return &Model3D{Up: "z", Parts: []ModelPart{mb.part(name, "#c9ccd4", nil, nil)}}, nil
}

// readModel reads a model file by its name; more reads files it names
// beside it (an OBJ's material library).
func readModel(file string, data []byte, more func(name string) string) (*Model3D, error) {
	base := path.Base(file)
	var m *Model3D
	var err error
	switch strings.ToLower(path.Ext(file)) {
	case ".json":
		m, err = parseShapes(data)
	case ".obj":
		m, err = parseOBJ(string(data), more)
	case ".stl":
		m, err = parseSTL(data, strings.TrimSuffix(base, path.Ext(base)))
	default:
		return nil, errors.New("only shapes JSON, OBJ and STL files can be drawn")
	}
	if err != nil {
		return nil, err
	}
	m.File = file
	if m.Name == "" {
		m.Name = strings.TrimSuffix(base, path.Ext(base))
	}
	return m, m.check()
}

// ---------- drawing ----------

// modelView is where the camera stands: turned round the model by yaw and
// raised by pitch, both in degrees, from straight in front.
type modelView struct{ yaw, pitch float64 }

var modelViews = map[string]modelView{
	"three_quarter": {35, 18},
	"front":         {0, 0},
	"side":          {90, 0},
	"back":          {180, 0},
	"top":           {0, 89.5},
}

func hexRGB(s string) vec3 {
	v, err := strconv.ParseUint(strings.TrimPrefix(s, "#"), 16, 32)
	if err != nil {
		return vec3{0.8, 0.8, 0.8}
	}
	return vec3{float64(v>>16&255) / 255, float64(v>>8&255) / 255, float64(v&255) / 255}
}

// renderModel draws the model as a JPEG of w×h, lit from above left of
// the camera, on the chat's dark background.
func renderModel(m *Model3D, w, h int, view modelView) ([]byte, error) {
	if err := m.check(); err != nil {
		return nil, err
	}
	const ss = 2 // drawn twice as big, then shrunk, for smooth edges
	W, H := w*ss, h*ss
	// Into a y-up world, the front facing +z.
	world := func(x, y, z float32) vec3 {
		if m.Up == "z" {
			return vec3{float64(x), float64(z), -float64(y)}
		}
		return vec3{float64(x), float64(y), float64(z)}
	}
	lo, hi := vec3{math.Inf(1), math.Inf(1), math.Inf(1)}, vec3{math.Inf(-1), math.Inf(-1), math.Inf(-1)}
	for _, p := range m.Parts {
		for i := 0; i+2 < len(p.Positions); i += 3 {
			v := world(p.Positions[i], p.Positions[i+1], p.Positions[i+2])
			for c := 0; c < 3; c++ {
				lo[c], hi[c] = math.Min(lo[c], v[c]), math.Max(hi[c], v[c])
			}
		}
	}
	center := lo.add(hi).mul(0.5)
	radius := hi.sub(lo).length() / 2
	if radius == 0 || math.IsNaN(radius) || math.IsInf(radius, 0) {
		return nil, errors.New("it has no size")
	}
	fov := 30 * math.Pi / 180
	dist := radius / math.Sin(fov/2) * 1.05
	yaw, pitch := view.yaw*math.Pi/180, view.pitch*math.Pi/180
	eye := center.add(vec3{math.Sin(yaw) * math.Cos(pitch), math.Sin(pitch), math.Cos(yaw) * math.Cos(pitch)}.mul(dist))
	fwd := center.sub(eye).unit()
	right := fwd.cross(vec3{0, 1, 0}).unit()
	up := right.cross(fwd)
	focal := float64(H) / 2 / math.Tan(fov/2)
	key := fwd.mul(-0.55).add(up.mul(0.65)).add(right.mul(-0.5)).unit()
	fill := fwd.mul(-0.7).add(right.mul(0.7)).unit()

	img := image.NewRGBA(image.Rect(0, 0, W, H))
	top, bottom := hexRGB("#2a3350"), hexRGB("#0e1220")
	for y := 0; y < H; y++ {
		for x := 0; x < W; x++ {
			dx, dy := float64(x)/float64(W)-0.5, (float64(y)/float64(H)-0.42)*float64(H)/float64(W)
			t := math.Min(1, math.Sqrt(dx*dx+dy*dy)/0.6)
			c := top.mul(1 - t).add(bottom.mul(t))
			img.SetRGBA(x, y, color.RGBA{uint8(c[0] * 255), uint8(c[1] * 255), uint8(c[2] * 255), 255})
		}
	}
	depth := make([]float64, W*H) // 1/z of what is drawn; 0 is nothing
	type sv struct{ x, y, iz float64 }
	for _, p := range m.Parts {
		base := hexRGB(p.Color)
		rough, metal := 0.5, 0.0
		if p.Roughness != nil {
			rough = *p.Roughness
		}
		if p.Metalness != nil {
			metal = *p.Metalness
		}
		vert := func(i uint32) vec3 {
			return world(p.Positions[i*3], p.Positions[i*3+1], p.Positions[i*3+2])
		}
		for t := 0; t+2 < len(p.Indices); t += 3 {
			if int(p.Indices[t+2])*3+2 >= len(p.Positions) || int(p.Indices[t])*3+2 >= len(p.Positions) || int(p.Indices[t+1])*3+2 >= len(p.Positions) {
				continue
			}
			a, b, c := vert(p.Indices[t]), vert(p.Indices[t+1]), vert(p.Indices[t+2])
			n := b.sub(a).cross(c.sub(a)).unit()
			if n.length() == 0 {
				continue
			}
			mid := a.add(b).add(c).mul(1.0 / 3)
			if n.dot(eye.sub(mid)) < 0 {
				n = n.mul(-1) // both sides are lit, as seen
			}
			diff := math.Max(0, n.dot(key))
			half := key.sub(fwd).unit()
			spec := math.Pow(math.Max(0, n.dot(half)), 8+40*(1-rough)) * (0.08 + 0.5*metal) * (1 - 0.7*rough)
			light := 0.28 + 0.62*diff + 0.18*math.Max(0, n.dot(fill)) + 0.08*(n[1]*0.5+0.5)
			col := base.mul(light).add(vec3{spec, spec, spec})
			rgba := color.RGBA{
				uint8(math.Min(255, col[0]*255)), uint8(math.Min(255, col[1]*255)), uint8(math.Min(255, col[2]*255)), 255,
			}
			var s [3]sv
			behind := false
			for k, v := range [3]vec3{a, b, c} {
				d := v.sub(eye)
				z := d.dot(fwd)
				if z <= dist*0.01 {
					behind = true
					break
				}
				s[k] = sv{float64(W)/2 + d.dot(right)/z*focal, float64(H)/2 - d.dot(up)/z*focal, 1 / z}
			}
			if behind {
				continue
			}
			area := (s[1].x-s[0].x)*(s[2].y-s[0].y) - (s[2].x-s[0].x)*(s[1].y-s[0].y)
			if area == 0 {
				continue
			}
			x0 := int(math.Max(0, math.Floor(math.Min(s[0].x, math.Min(s[1].x, s[2].x)))))
			x1 := int(math.Min(float64(W-1), math.Ceil(math.Max(s[0].x, math.Max(s[1].x, s[2].x)))))
			y0 := int(math.Max(0, math.Floor(math.Min(s[0].y, math.Min(s[1].y, s[2].y)))))
			y1 := int(math.Min(float64(H-1), math.Ceil(math.Max(s[0].y, math.Max(s[1].y, s[2].y)))))
			for y := y0; y <= y1; y++ {
				py := float64(y) + 0.5
				for x := x0; x <= x1; x++ {
					px := float64(x) + 0.5
					w0 := ((s[1].x-px)*(s[2].y-py) - (s[2].x-px)*(s[1].y-py)) / area
					w1 := ((s[2].x-px)*(s[0].y-py) - (s[0].x-px)*(s[2].y-py)) / area
					w2 := 1 - w0 - w1
					if w0 < 0 || w1 < 0 || w2 < 0 {
						continue
					}
					iz := w0*s[0].iz + w1*s[1].iz + w2*s[2].iz
					if iz <= depth[y*W+x] {
						continue
					}
					depth[y*W+x] = iz
					img.SetRGBA(x, y, rgba)
				}
			}
		}
	}
	// Shrink to the size asked for, averaging each ss×ss block.
	out := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			var r, g, b int
			for j := 0; j < ss; j++ {
				for i := 0; i < ss; i++ {
					c := img.RGBAAt(x*ss+i, y*ss+j)
					r, g, b = r+int(c.R), g+int(c.G), b+int(c.B)
				}
			}
			out.SetRGBA(x, y, color.RGBA{uint8(r / (ss * ss)), uint8(g / (ss * ss)), uint8(b / (ss * ss)), 255})
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, out, &jpeg.Options{Quality: 90}); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
