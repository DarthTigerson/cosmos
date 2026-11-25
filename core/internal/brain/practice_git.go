package brain

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

// What she practises on is the user's real projects, read here with the
// computer's own git. Nothing is ever written to them.

// Commit is one past commit she could replay.
type Commit struct {
	Hash    string    `json:"hash"`
	Short   string    `json:"short"`
	Subject string    `json:"subject"`
	Date    time.Time `json:"date"`
	Files   int       `json:"files"`
	Lines   int       `json:"lines"` // added plus removed
}

const (
	replayWindow   = 50 // how many recent commits are offered
	surpriseFiles  = 8
	surpriseLines  = 400
	gitOutputLimit = 4 << 20
)

func gitIn(ctx context.Context, repo string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", append([]string{"-C", repo}, args...)...)
	out, err := cmd.Output()
	if err != nil {
		msg := err.Error()
		var ee *exec.ExitError
		if errors.As(err, &ee) && len(ee.Stderr) > 0 {
			msg = strings.TrimSpace(string(ee.Stderr))
		}
		return "", fmt.Errorf("git %s: %s", args[0], msg)
	}
	if len(out) > gitOutputLimit {
		out = out[:gitOutputLimit]
	}
	return string(out), nil
}

// repoHead is the full hash of the commit the repo is on.
func repoHead(ctx context.Context, repo string) (string, error) {
	out, err := gitIn(ctx, repo, "rev-parse", "--verify", "HEAD^{commit}")
	return strings.TrimSpace(out), err
}

// recentCommits lists the last commits that are not merges and have a
// parent to start from, newest first.
func recentCommits(ctx context.Context, repo string) ([]Commit, error) {
	out, err := gitIn(ctx, repo, "log", "--no-merges", "-n", strconv.Itoa(replayWindow), "--format=%x1e%H%x1f%P%x1f%aI%x1f%s", "--numstat")
	if err != nil {
		return nil, err
	}
	commits := []Commit{}
	for _, block := range strings.Split(out, "\x1e") {
		head, stats, _ := strings.Cut(block, "\n")
		f := strings.Split(head, "\x1f")
		if len(f) < 4 || strings.TrimSpace(f[1]) == "" {
			continue // the first commit has nothing before it to start from
		}
		c := Commit{Hash: f[0], Subject: f[3]}
		c.Short = c.Hash[:min(8, len(c.Hash))]
		c.Date, _ = time.Parse(time.RFC3339, f[2])
		for _, line := range strings.Split(stats, "\n") {
			cols := strings.Split(line, "\t")
			if len(cols) < 3 {
				continue
			}
			c.Files++
			add, _ := strconv.Atoi(cols[0]) // "-" for a binary file counts as nothing
			del, _ := strconv.Atoi(cols[1])
			c.Lines += add + del
		}
		commits = append(commits, c)
	}
	return commits, nil
}

// smallEnough picks the commits a "surprise me" may choose from.
func smallEnough(commits []Commit) []Commit {
	out := []Commit{}
	for _, c := range commits {
		if c.Files > 0 && c.Files <= surpriseFiles && c.Lines <= surpriseLines {
			out = append(out, c)
		}
	}
	return out
}

// commitTask is what a replay is asked to do: the commit's own message.
func commitTask(ctx context.Context, repo, hash string) (string, error) {
	out, err := gitIn(ctx, repo, "log", "-1", "--format=%B", hash)
	return strings.TrimSpace(out), err
}

// commitParent is the commit a replay starts from.
func commitParent(ctx context.Context, repo, hash string) (string, error) {
	out, err := gitIn(ctx, repo, "rev-parse", "--verify", hash+"^1^{commit}")
	return strings.TrimSpace(out), err
}

// commitDiff is what the commit really changed, for grading only.
func commitDiff(ctx context.Context, repo, hash string) (diff string, files []string, err error) {
	diff, err = gitIn(ctx, repo, "show", "--format=", "--no-color", hash)
	if err != nil {
		return "", nil, err
	}
	names, err := gitIn(ctx, repo, "show", "--format=", "--name-only", hash)
	if err != nil {
		return "", nil, err
	}
	return diff, nonEmptyLines(names), nil
}

func nonEmptyLines(s string) []string {
	out := []string{}
	for _, l := range strings.Split(s, "\n") {
		if l = strings.TrimSpace(l); l != "" {
			out = append(out, l)
		}
	}
	return out
}

// allowedRepo reports whether a path is one of the projects the user
// allowed her to practise on, and returns it cleaned.
func allowedRepo(repos []string, path string) (string, bool) {
	path = filepath.Clean(strings.TrimSpace(path))
	for _, r := range repos {
		if filepath.Clean(r) == path {
			return path, true
		}
	}
	return path, false
}

// overlap compares the files she changed with the files the real commit
// changed.
func overlap(her, real []string) (both []string, precision, recall float64) {
	inReal := map[string]bool{}
	for _, f := range real {
		inReal[f] = true
	}
	seen := map[string]bool{}
	both = []string{}
	for _, f := range her {
		if inReal[f] && !seen[f] {
			both = append(both, f)
		}
		seen[f] = true
	}
	sort.Strings(both)
	if len(seen) > 0 {
		precision = float64(len(both)) / float64(len(seen))
	}
	if len(inReal) > 0 {
		recall = float64(len(both)) / float64(len(inReal))
	}
	return both, precision, recall
}
