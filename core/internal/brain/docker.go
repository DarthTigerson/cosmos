package brain

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"runtime"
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
