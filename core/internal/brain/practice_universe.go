package brain

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"cosmos/core/internal/mcp"
)

// A universe is a sealed box with no network where she practises: the
// vIDE app serves it over MCP, and everything she does to a project in it
// leaves the real project alone. Universe is the small typed face of it.
type Universe interface {
	// Ready says whether the server is connected, and why not if it is not.
	Ready() error
	Create(ctx context.Context, name, fromFolder, atCommit string) error
	ListFiles(ctx context.Context, name, path string) (string, error)
	ReadFile(ctx context.Context, name, path string) (string, error)
	WriteFile(ctx context.Context, name, path, content string, appendTo bool) error
	Exec(ctx context.Context, name, command string) (ExecResult, error)
	Job(ctx context.Context, name, jobID string, waitSeconds int) (ExecResult, error)
	KillJob(ctx context.Context, name, jobID string) error
	Screenshot(ctx context.Context, name string, o ShotOptions) (Shot, error)
	Destroy(ctx context.Context, name string) error
}

// ErrNoUniverse says the universe asked for does not exist (any more): the
// vIDE server that held it restarted, or it was put away.
var ErrNoUniverse = errors.New("the universe is gone")

// ExecResult is what a command did: it finished with an exit code, or it
// is still running as a job that can be waited on.
type ExecResult struct {
	Running bool
	JobID   string
	Code    int
	Output  string
}

// ShotOptions says which page to photograph in the universe.
type ShotOptions struct {
	URL      string
	Width    int
	Height   int
	FullPage bool
	WaitMs   int
}

// Shot is what a screenshot gave back: some words and the picture.
type Shot struct {
	Text   string
	Images []mcp.Image
}

var (
	exitCodeRE = regexp.MustCompile(`(?i)^\s*exit code:?\s*(-?\d+)`)
	jobIDRE    = regexp.MustCompile(`job_id[=:]\s*"?([A-Za-z0-9_.-]+)`)
)

// parseExec reads the text universe_exec and universe_job answer with:
// "exit code N" and the output, or "Still running ... job_id=<id>".
func parseExec(text string) ExecResult {
	if m := exitCodeRE.FindStringSubmatch(text); m != nil {
		code, _ := strconv.Atoi(m[1])
		_, out, _ := strings.Cut(text, "\n")
		return ExecResult{Code: code, Output: out}
	}
	if m := jobIDRE.FindStringSubmatch(text); m != nil && strings.Contains(strings.ToLower(text), "still running") {
		return ExecResult{Running: true, JobID: m[1], Output: text}
	}
	// Not the shape we were told to expect: keep the words, and call it a
	// failure so nothing passes by accident.
	return ExecResult{Code: -1, Output: text}
}

// MCPUniverse reaches a universe through the MCP server the user
// connected.
type MCPUniverse struct {
	M *mcp.Manager
	// Server is read for every call, so a changed setting takes effect at
	// once.
	Server func() string
	// Sleep waits between tries while the image downloads. Tests replace it.
	Sleep func(ctx context.Context, d time.Duration) error
	// Render takes a screenshot in Cosmos itself, for a server that has no
	// universe_screenshot tool of its own. Nil means there is no way to.
	Render func(ctx context.Context, name string, o ShotOptions) (Shot, error)
	// Docker makes sure Docker is running before a universe is made,
	// starting it when it is not. Nil leaves it be.
	Docker func(ctx context.Context) error
}

func sleepFor(ctx context.Context, d time.Duration) error {
	select {
	case <-time.After(d):
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (u *MCPUniverse) Ready() error {
	if u.M == nil {
		return errors.New("tool servers are not set up")
	}
	name := u.Server()
	st := u.M.Status(name)
	if !st.Running {
		if st.Error != "" {
			return fmt.Errorf("the %s server is not connected: %s", name, st.Error)
		}
		return fmt.Errorf("the %s server is not connected; add it on the Connect screen", name)
	}
	if len(st.Tools) == 0 {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := u.M.Refresh(ctx, name); err != nil {
			return fmt.Errorf("the %s server would not list its tools: %w", name, err)
		}
		if len(u.M.Status(name).Tools) == 0 {
			// Asking again on the same connection is not enough after the
			// computer restarts: connect afresh, as restarting the core did.
			rctx, rcancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer rcancel()
			if err := u.M.Reconnect(rctx, name); err != nil {
				return fmt.Errorf("the %s server offered no tools and would not reconnect: %w", name, err)
			}
			if len(u.M.Status(name).Tools) == 0 {
				return fmt.Errorf("the %s server is connected but offers no tools yet", name)
			}
		}
	}
	return nil
}

func (u *MCPUniverse) call(ctx context.Context, tool string, args map[string]any) (string, error) {
	res, err := u.callResult(ctx, tool, args)
	return res.Text, err
}

func (u *MCPUniverse) callResult(ctx context.Context, tool string, args map[string]any) (mcp.Result, error) {
	if err := u.Ready(); err != nil {
		return mcp.Result{}, err
	}
	raw, _ := json.Marshal(args)
	res, err := u.M.CallResult(ctx, "mcp."+u.Server()+"."+tool, raw)
	if err != nil {
		if noUniverseText(err.Error()) {
			return res, fmt.Errorf("%w: %s", ErrNoUniverse, err.Error())
		}
		return res, err
	}
	// The server may answer a missing universe as plain text, not as an
	// error; that is still an error here.
	if tool != "universe_list" && tool != "universe_create" && noUniverseText(res.Text) {
		return mcp.Result{}, fmt.Errorf("%w: %s", ErrNoUniverse, strings.TrimSpace(res.Text))
	}
	return res, nil
}

// noUniverseText recognises the server's words for a universe that does
// not exist.
func noUniverseText(s string) bool {
	return strings.Contains(s, "No universe named")
}

// hasTool says whether the universe server offers a tool.
func (u *MCPUniverse) hasTool(tool string) bool {
	for _, t := range u.M.Status(u.Server()).Tools {
		if t.Name == tool {
			return true
		}
	}
	return false
}

func (u *MCPUniverse) Screenshot(ctx context.Context, name string, o ShotOptions) (Shot, error) {
	if err := u.Ready(); err != nil {
		return Shot{}, err
	}
	if !u.hasTool("universe_screenshot") {
		if u.Render == nil {
			return Shot{}, errors.New("screenshots are not available here: the universe server has no screenshot tool")
		}
		return u.Render(ctx, name, o)
	}
	args := map[string]any{"name": name, "url": o.URL}
	if o.Width > 0 {
		args["width"] = o.Width
	}
	if o.Height > 0 {
		args["height"] = o.Height
	}
	if o.FullPage {
		args["full_page"] = true
	}
	if o.WaitMs > 0 {
		args["wait_ms"] = o.WaitMs
	}
	res, err := u.callResult(ctx, "universe_screenshot", args)
	return Shot{Text: res.Text, Images: res.Images}, err
}

// imageStillComing reports that the box is not ready yet: its image is
// still downloading, or the host is still preparing the dependencies.
func imageStillComing(err error) bool {
	s := strings.ToLower(err.Error())
	return strings.Contains(s, "download") || strings.Contains(s, "call again") || strings.Contains(s, "pulling") || strings.Contains(s, "preparing dependencies")
}

// Create makes the universe. While the image is still downloading the
// server says to call again in a minute, so this tries again with growing
// pauses, for about five minutes.
func (u *MCPUniverse) Create(ctx context.Context, name, fromFolder, atCommit string) error {
	// with_deps has the host prepare vendored Go modules and node_modules in
	// the copy, so builds and tests work with no network.
	if u.Docker != nil {
		if err := u.Docker(ctx); err != nil {
			return err
		}
	}
	args := map[string]any{"name": name, "with_deps": true}
	// No folder means an empty universe, to build something new in.
	if fromFolder != "" {
		args["from_folder"] = fromFolder
	}
	if atCommit != "" {
		args["at_commit"] = atCommit
	}
	sleep := u.Sleep
	if sleep == nil {
		sleep = sleepFor
	}
	var waited time.Duration
	pause := 10 * time.Second
	for {
		_, err := u.call(ctx, "universe_create", args)
		if err == nil || !imageStillComing(err) {
			return err
		}
		if waited >= 5*time.Minute {
			return fmt.Errorf("the universe image was still downloading after five minutes: %w", err)
		}
		if err := sleep(ctx, pause); err != nil {
			return err
		}
		waited += pause
		if pause < time.Minute {
			pause *= 2
		}
	}
}

func (u *MCPUniverse) ListFiles(ctx context.Context, name, path string) (string, error) {
	args := map[string]any{"name": name}
	if path != "" {
		args["path"] = path
	}
	return u.call(ctx, "universe_list_files", args)
}

func (u *MCPUniverse) ReadFile(ctx context.Context, name, path string) (string, error) {
	return u.call(ctx, "universe_read_file", map[string]any{"name": name, "path": path})
}

func (u *MCPUniverse) WriteFile(ctx context.Context, name, path, content string, appendTo bool) error {
	args := map[string]any{"name": name, "path": path, "content": content}
	if appendTo {
		args["append"] = true
	}
	_, err := u.call(ctx, "universe_write_file", args)
	return err
}

func (u *MCPUniverse) Exec(ctx context.Context, name, command string) (ExecResult, error) {
	text, err := u.call(ctx, "universe_exec", map[string]any{"name": name, "command": command})
	if err != nil {
		return ExecResult{}, err
	}
	return parseExec(text), nil
}

func (u *MCPUniverse) Job(ctx context.Context, name, jobID string, waitSeconds int) (ExecResult, error) {
	args := map[string]any{"name": name, "job_id": jobID}
	if waitSeconds > 0 {
		args["wait_seconds"] = waitSeconds
	}
	text, err := u.call(ctx, "universe_job", args)
	if err != nil {
		return ExecResult{}, err
	}
	return parseExec(text), nil
}

func (u *MCPUniverse) KillJob(ctx context.Context, name, jobID string) error {
	_, err := u.call(ctx, "universe_kill_job", map[string]any{"name": name, "job_id": jobID})
	return err
}

func (u *MCPUniverse) Destroy(ctx context.Context, name string) error {
	_, err := u.call(ctx, "universe_destroy", map[string]any{"name": name})
	return err
}

// runToEnd runs a command and, if it turns into a job, waits for it for
// at most limit, then stops it. A command that was cut short comes back
// with timedOut set.
func runToEnd(ctx context.Context, u Universe, name, command string, limit time.Duration) (res ExecResult, timedOut bool, err error) {
	res, err = u.Exec(ctx, name, command)
	if err != nil {
		return res, false, err
	}
	const poll = 30
	for waited := time.Duration(0); res.Running; waited += poll * time.Second {
		if waited >= limit {
			// Whatever it printed so far is kept; the box is told to stop it.
			u.KillJob(context.WithoutCancel(ctx), name, res.JobID)
			return ExecResult{Code: -1, Output: res.Output}, true, nil
		}
		if res, err = u.Job(ctx, name, res.JobID, poll); err != nil {
			return res, false, err
		}
	}
	return res, false, nil
}

// vIDEApps is where the vIDE app keeps the server that serves universes.
var vIDEApps = struct{ App, Script, Sock string }{
	App:    "/Applications/vIDE.app/Contents/MacOS/vIDE",
	Script: "/Applications/vIDE.app/Contents/Resources/app.asar/out/main/appsMcpServer.js",
	// The server offers universes only to programs that can reach the
	// running vIDE app; Thomas chose to let Cosmos in this way.
	Sock: "Library/Application Support/vIDE/browser-shim.sock",
}

// WithUniverse adds the universe server to her connections when none by
// that name is set up and the vIDE app is installed, so building and
// practice work without a trip to the Connect screen. A universe is
// sealed, so she may use all of its tools.
func WithUniverse(servers []mcp.Server, name string) []mcp.Server {
	if name == "" {
		return servers
	}
	for _, s := range servers {
		if s.Name == name {
			return servers
		}
	}
	if _, err := os.Stat(vIDEApps.App); err != nil {
		return servers
	}
	return append(append([]mcp.Server(nil), servers...), mcp.Server{
		Name:         name,
		Command:      vIDEApps.App,
		Args:         []string{vIDEApps.Script},
		Env:          vIDEEnv(),
		Enabled:      true,
		AllowChanges: true,
	})
}

// vIDEEnv is what the vIDE server needs to reach the running vIDE app.
func vIDEEnv() map[string]string {
	env := map[string]string{"ELECTRON_RUN_AS_NODE": "1", "VIDE_WINDOW_ID": "1"}
	if home, err := os.UserHomeDir(); err == nil {
		env["VIDE_BROWSER_SHIM_SOCK"] = filepath.Join(home, vIDEApps.Sock)
	}
	return env
}
