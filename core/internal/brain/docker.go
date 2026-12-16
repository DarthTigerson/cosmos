package brain

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"sync/atomic"
	"time"
)

// Her universes run in Docker. When Docker is not running she starts it
// herself before she makes one, and waits for it to come up.

// dockerPaths are where the docker command may be; PATH is tried first.
var dockerPaths = []string{"/usr/local/bin/docker", "/opt/homebrew/bin/docker", "/Applications/Docker.app/Contents/Resources/bin/docker"}

func dockerCmd() string {
	if p, err := exec.LookPath("docker"); err == nil {
		return p
	}
	for _, p := range dockerPaths {
		if _, err := os.Stat(p); err == nil {
			return p
		}
	}
	return ""
}

func dockerAnswers(ctx context.Context, bin string) bool {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	return exec.CommandContext(ctx, bin, "info", "--format", "{{.ServerVersion}}").Run() == nil
}

// StartDocker makes sure Docker is running, starting Docker Desktop and
// waiting up to three minutes for it when it is not.
func StartDocker(ctx context.Context) error {
	bin := dockerCmd()
	if bin == "" {
		return errors.New("Docker is not installed on this computer")
	}
	if dockerAnswers(ctx, bin) {
		return nil
	}
	if runtime.GOOS != "darwin" {
		return errors.New("Docker is not running, and I can only start it myself on a Mac")
	}
	if err := exec.CommandContext(ctx, "open", "-g", "-a", "Docker").Run(); err != nil {
		return errors.New("Docker is not running and would not start: " + err.Error())
	}
	for end := time.Now().Add(3 * time.Minute); time.Now().Before(end); {
		if err := sleepFor(ctx, 3*time.Second); err != nil {
			return err
		}
		if dockerAnswers(ctx, bin) {
			return nil
		}
	}
	return errors.New("I started Docker, but it was not ready after three minutes")
}

// She knows whether Docker is running from a check the core makes now and
// then, not from what went wrong last time.

const dockerKey = "docker_state"

type dockerState struct {
	Up bool      `json:"up"`
	At time.Time `json:"at"`
}

var dockerBusy atomic.Bool

// DockerCheck says whether Docker answers; tests replace it.
var DockerCheck = func(ctx context.Context) bool {
	bin := dockerCmd()
	return bin != "" && dockerAnswers(ctx, bin)
}

// dockerTick checks Docker every couple of minutes.
func (b *Brain) dockerTick(ctx context.Context) {
	var st dockerState
	b.S.GetJSON(dockerKey, &st)
	if b.Now().Sub(st.At) < 2*time.Minute || !dockerBusy.CompareAndSwap(false, true) {
		return
	}
	defer dockerBusy.Store(false)
	b.S.SetJSON(dockerKey, dockerState{Up: DockerCheck(ctx), At: b.Now()})
}

// dockerNote is what she knows of Docker, for her room note.
func (b *Brain) dockerNote(now time.Time) string {
	var st dockerState
	if !b.S.GetJSON(dockerKey, &st) || now.Sub(st.At) > 15*time.Minute {
		return ""
	}
	if st.Up {
		return fmt.Sprintf("\nDocker, which your universes run in, is running (checked at %s). Any Docker trouble earlier is over.", st.At.Format("15:04"))
	}
	return fmt.Sprintf("\nDocker, which your universes run in, is not running (checked at %s). You start it yourself when you next build; you need not ask.", st.At.Format("15:04"))
}
