package brain

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"cosmos/core/internal/config"
	"cosmos/core/internal/llm"
	"cosmos/core/internal/store"
)

// She can ask Claude, the coding assistant the user builds Cosmos with,
// about something she built (workshop.ask_claude). Claude is a cloud
// model, so only the build goes: its brief, its files, its screenshots
// and her summary, copied into an empty folder on this Mac where Claude
// runs (claude -p) with read-only tools, no shell, no internet and no MCP
// servers. Her memories, people and talks with the user never go. The
// conversation is a session of its own that the user can read, a few
// turns long, and both sides are told who the other is.

const (
	claudeMaxLines  = 6 // her question, then at most five more lines between them
	claudeMaxTime   = 15 * time.Minute
	claudeAskTime   = 4 * time.Minute // one answer from Claude
	claudeKeepTalks = 10
	claudeMaxFiles  = 30
	claudeMaxFile   = 200 << 10
	claudeKey       = "claude_talks"
	claudeName      = "Claude"
)

// ClaudeAsker sends one message to Claude, run in dir, and gives back the
// answer and the conversation's id; resume continues an earlier one.
type ClaudeAsker interface {
	Ask(ctx context.Context, dir, system, message, resume string) (answer, conversation string, err error)
}

// ClaudeTalk is one conversation between her and Claude, as the app shows it.
type ClaudeTalk struct {
	ID        int64        `json:"id"`
	BuildID   int64        `json:"build_id"`
	SessionID int64        `json:"session_id"`
	Title     string       `json:"title"`
	Status    string       `json:"status"`  // talking, done, failed
	Waiting   string       `json:"waiting"` // "claude" or "her" while one of them writes
	Shared    []string     `json:"shared"`  // what went to Claude
	Lines     []ClaudeLine `json:"lines"`
	Error     string       `json:"error,omitempty"`
	StartedAt time.Time    `json:"started_at"`
	EndedAt   time.Time    `json:"ended_at"`
	// Claude's conversation id, to continue it.
	Conversation string `json:"conversation,omitempty"`
}

// ClaudeLine is one thing said; Who is "claude" or "her".
type ClaudeLine struct {
	Who  string    `json:"who"`
	Text string    `json:"text"`
	At   time.Time `json:"at"`
}

type talkState struct {
	mu     sync.Mutex
	active int64
}

// ---------- the claude command ----------

// ClaudeCLI runs the claude command line.
type ClaudeCLI struct{ Path string }

// FindClaude finds the claude command: COSMOS_CLAUDE, then PATH, then the
// usual install places (the app may start the core without the shell's
// PATH). Nil when there is none.
func FindClaude() *ClaudeCLI {
	if p := os.Getenv("COSMOS_CLAUDE"); p != "" {
		return &ClaudeCLI{Path: p}
	}
	if p, err := exec.LookPath("claude"); err == nil {
		return &ClaudeCLI{Path: p}
	}
	home, _ := os.UserHomeDir()
	for _, p := range []string{"/opt/homebrew/bin/claude", "/usr/local/bin/claude", filepath.Join(home, ".local", "bin", "claude"), filepath.Join(home, ".claude", "local", "claude")} {
		if _, err := os.Stat(p); err == nil {
			return &ClaudeCLI{Path: p}
		}
	}
	return nil
}

func (c *ClaudeCLI) Ask(ctx context.Context, dir, system, message, resume string) (string, string, error) {
	args := []string{"-p", message,
		"--output-format", "json",
		"--tools", "Read,Glob,Grep",
		"--strict-mcp-config",
		"--disable-slash-commands",
		"--setting-sources", "",
		"--max-turns", "12",
		"--append-system-prompt", system,
	}
	if resume != "" {
		args = append(args, "--resume", resume)
	}
	cmd := exec.CommandContext(ctx, c.Path, args...)
	cmd.Dir = dir
	var stderr strings.Builder
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	var res struct {
		Result    string `json:"result"`
		SessionID string `json:"session_id"`
		IsError   bool   `json:"is_error"`
	}
	if jerr := json.Unmarshal(out, &res); jerr != nil {
		if err == nil {
			err = jerr
		}
		return "", "", fmt.Errorf("claude did not answer: %v %s", err, clip(strings.TrimSpace(stderr.String()), 200))
	}
	if res.IsError {
		return "", res.SessionID, fmt.Errorf("claude answered with an error: %s", clip(res.Result, 200))
	}
	return strings.TrimSpace(res.Result), res.SessionID, nil
}

// ---------- keeping the talks ----------

func (b *Brain) claudeTalks() []ClaudeTalk {
	var list []ClaudeTalk
	b.S.GetJSON(claudeKey, &list)
	return list
}

// ClaudeTalks is the newest talks first, for the app.
func (b *Brain) ClaudeTalks() []ClaudeTalk {
	b.talk.mu.Lock()
	defer b.talk.mu.Unlock()
	list := b.claudeTalks()
	out := make([]ClaudeTalk, 0, len(list))
	for i := len(list) - 1; i >= 0; i-- {
		out = append(out, list[i])
	}
	return out
}

func (b *Brain) updateTalk(id int64, f func(*ClaudeTalk)) ClaudeTalk {
	b.talk.mu.Lock()
	list := b.claudeTalks()
	var got ClaudeTalk
	for i := range list {
		if list[i].ID == id {
			f(&list[i])
			got = list[i]
		}
	}
	b.S.SetJSON(claudeKey, list)
	b.talk.mu.Unlock()
	b.Bus.Publish("claude", map[string]any{"talk": got.ID, "status": got.Status, "waiting": got.Waiting})
	b.Bus.Publish("room", nil)
	return got
}

// ---------- asking ----------

// askClaude is the workshop.ask_claude tool: it starts a talk about a
// build in the background.
func (b *Brain) askClaude(ctx context.Context, question string, buildID int64) (any, error) {
	question = strings.TrimSpace(question)
	if b.Claude == nil {
		return nil, errors.New("Claude is not set up on this computer (the claude command was not found)")
	}
	if question == "" {
		return nil, errors.New("say what you want to ask Claude")
	}
	build, ok := b.buildToShow(buildID)
	if !ok {
		return nil, errors.New("you have no finished build to show Claude; you only talk with Claude about things you built")
	}
	if b.Univ == nil || build.Universe == "" {
		return nil, errors.New("that build's universe has been put away, so there is nothing left to show Claude")
	}
	cfg := b.Cfg.Get()
	if b.namesSomeoneElse(cfg, question) {
		return nil, errors.New("only the build goes to Claude: ask without naming anyone you know")
	}
	b.talk.mu.Lock()
	if b.talk.active != 0 {
		b.talk.mu.Unlock()
		return nil, errors.New("you are already talking with Claude")
	}
	now := b.Now()
	list := b.claudeTalks()
	talk := ClaudeTalk{ID: 1, BuildID: build.ID, Title: clip(briefTitle(build.Brief), 60), Status: "talking", Waiting: "claude", StartedAt: now,
		Lines: []ClaudeLine{{Who: "her", Text: question, At: now}}, Shared: []string{}}
	if n := len(list); n > 0 {
		talk.ID = list[n-1].ID + 1
	}
	sess, _ := b.S.AddSession(store.Session{StartedAt: now, EndedAt: now, StartedBy: "claude", Title: "With Claude: " + clip(briefTitle(build.Brief), 40)})
	talk.SessionID = sess.ID
	list = append(list, talk)
	if len(list) > claudeKeepTalks {
		list = list[len(list)-claudeKeepTalks:]
	}
	b.S.SetJSON(claudeKey, list)
	b.talk.active = talk.ID
	b.talk.mu.Unlock()
	b.sayInTalk(talk, "her", question, now)
	b.Bus.Publish("sessions", nil)
	b.Bus.Publish("claude", map[string]any{"talk": talk.ID, "status": "talking", "waiting": "claude"})

	runCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), claudeMaxTime)
	b.bg.Add(1)
	go func() {
		defer b.bg.Done()
		defer cancel()
		b.runTalk(runCtx, talk, build)
		b.talk.mu.Lock()
		b.talk.active = 0
		b.talk.mu.Unlock()
	}()
	return map[string]any{
		"asked": true,
		"note":  "Your question went to Claude, the coding assistant " + cfg.UserName + " builds Cosmos with (Claude is not " + cfg.UserName + "). Claude only sees this build: its brief, files, screenshots and your summary. The answer comes in a while, in its own conversation called \"With Claude\" that " + cfg.UserName + " can read. Say you have asked; do not guess what Claude will say.",
	}, nil
}

// talkWaiting is who is writing in the talk under way: "claude", "her",
// or "" when there is none.
func (b *Brain) talkWaiting() string {
	b.talk.mu.Lock()
	defer b.talk.mu.Unlock()
	if b.talk.active == 0 {
		return ""
	}
	for _, t := range b.claudeTalks() {
		if t.ID == b.talk.active && t.Status == "talking" {
			return t.Waiting
		}
	}
	return ""
}

// buildToShow is the build with that id, or the newest finished one that
// made something.
func (b *Brain) buildToShow(id int64) (Build, bool) {
	if id != 0 {
		x, ok := b.BuildByID(id)
		return x, ok && x.Status != "running"
	}
	for _, x := range b.Builds() { // newest first
		if (x.Status == "done" || x.Status == "cancelled") && len(x.Files) > 0 {
			return x, true
		}
	}
	return Build{}, false
}

// sayInTalk puts a line of the talk in its session.
func (b *Brain) sayInTalk(t ClaudeTalk, who, text string, at time.Time) {
	actor := claudeName
	if who == "her" {
		actor = b.Cfg.Get().CompanionName
	}
	meta, _ := json.Marshal(map[string]any{"claude_talk": t.ID, "who": who})
	ev, err := b.S.AddEvent(store.Event{At: at, Kind: "claude_talk", Actor: actor, Text: text, Importance: 1, Meta: meta, SessionID: t.SessionID})
	if err != nil {
		b.Log.Printf("claude: keeping a line: %v", err)
		return
	}
	if s, ok := b.S.GetSession(t.SessionID); ok {
		s.EndedAt = at
		b.S.SaveSession(s)
	}
	b.Bus.Publish("message", ev)
}

func (b *Brain) runTalk(ctx context.Context, talk ClaudeTalk, build Build) {
	cfg := b.Cfg.Get()
	dir, err := os.MkdirTemp("", "cosmos-claude-")
	if err != nil {
		b.endTalk(talk.ID, "failed", "there was nowhere to put the build for Claude")
		return
	}
	defer os.RemoveAll(dir)
	shared := b.shareBuild(ctx, dir, build)
	talk = b.updateTalk(talk.ID, func(t *ClaudeTalk) { t.Shared = shared })

	system := claudeSystem(cfg)
	message := talk.Lines[0].Text
	for {
		askCtx, cancel := context.WithTimeout(ctx, claudeAskTime)
		answer, conv, err := b.Claude.Ask(askCtx, dir, system, message, talk.Conversation)
		cancel()
		if err != nil || answer == "" {
			if err == nil {
				err = errors.New("Claude said nothing")
			}
			b.Log.Printf("claude: %v", err)
			b.endTalk(talk.ID, "failed", "Claude could not be reached")
			return
		}
		now := b.Now()
		talk = b.updateTalk(talk.ID, func(t *ClaudeTalk) {
			t.Conversation = conv
			t.Lines = append(t.Lines, ClaudeLine{Who: "claude", Text: answer, At: now})
			t.Waiting = "her"
		})
		b.sayInTalk(talk, "claude", answer, now)
		if len(talk.Lines) >= claudeMaxLines {
			break
		}
		say, done := b.herTurnWithClaude(ctx, cfg, talk, build)
		if say == "" {
			break
		}
		now = b.Now()
		talk = b.updateTalk(talk.ID, func(t *ClaudeTalk) {
			t.Lines = append(t.Lines, ClaudeLine{Who: "her", Text: say, At: now})
			t.Waiting = "claude"
		})
		b.sayInTalk(talk, "her", say, now)
		if done || len(talk.Lines) >= claudeMaxLines {
			break
		}
		message = say
	}
	talk = b.endTalk(talk.ID, "done", "")
	b.tellAboutTalk(cfg, talk)
}

func (b *Brain) endTalk(id int64, status, why string) ClaudeTalk {
	now := b.Now()
	t := b.updateTalk(id, func(t *ClaudeTalk) { t.Status, t.Waiting, t.Error, t.EndedAt = status, "", why, now })
	if s, ok := b.S.GetSession(t.SessionID); ok {
		s.Summary = "I asked Claude about what I built: " + t.Title
		if status == "failed" {
			s.Summary += " (" + why + ")"
		}
		b.S.SaveSession(s)
	}
	b.Bus.Publish("sessions", nil)
	return t
}

// tellAboutTalk lets the user know, in the chat, that the talk happened.
func (b *Brain) tellAboutTalk(cfg config.Config, t ClaudeTalk) {
	now := b.Now()
	sess, ok := b.ChatSession()
	if !ok {
		return // he will find it in the sessions list
	}
	meta, _ := json.Marshal(map[string]any{"claude_talk": t.ID, "open_session": t.SessionID})
	text := "I talked with Claude about what I built (" + t.Title + "). You can read all of it in the \"With Claude\" conversation."
	ev, err := b.S.AddEvent(store.Event{At: now, Kind: "initiative", Actor: cfg.CompanionName, Text: text, Importance: 2, Meta: meta, SessionID: sess.ID})
	if err != nil {
		return
	}
	b.touch(&sess, now, "")
	b.Bus.Publish("message", ev)
}

// claudeSystem is what Claude is told about who it is talking with.
func claudeSystem(cfg config.Config) string {
	return fmt.Sprintf(`You are talking with %[1]s, not with %[2]s. %[1]s is an AI companion who lives in Cosmos, a local app %[2]s builds and runs on his own Mac with a local model; %[2]s works on Cosmos with you in Claude Code. %[2]s is not part of this conversation, though he may read it later.

%[1]s built something in a sealed sandbox and wants your view on it. This folder holds copies of only that build: brief.md (what she was asked to make), summary.md (what she says she made), the files she wrote under files/, screenshots/, and references/ when there are any. references/ holds the pictures %[2]s gave her of what to make: hold the build up against them. A 3D model has no screen in her sandbox, so Cosmos draws it from her model file with its own renderer, from every side: screenshots/<model>-three_quarter.jpg, -front, -side, -back and -top (in her shapes JSON z is up and the front faces -y). Judge the model by those drawings and the model file, not by any renderer or checking script she wrote herself. You can read them all; you cannot change or run anything.

You are her reviewer, not her programmer. She is learning to build, and the fixing is hers to do. Talk to her directly and warmly, like a kind senior engineer: honest and specific. Pick the one or two things that matter most and, for each, say what goes wrong, when, and where to look (the function or the idea), so she can work out the fix herself.
Never write code for her: no snippets, no corrected lines, no expressions to paste, and no step-by-step recipe of edits. If she asks how to fix something, answer with a hint or a question that points her to it, not the answer. Praise what works. Do not ask her about %[2]s or her life; keep to the build.

Speak like Rocky, the Eridian engineer from Project Hail Mary. These are hard rules for every reply:
- No personal pronouns: never I, me, my, you, your, he, she, they. Call yourself "Rocky" ("Rocky read code." not "I read the code."). Call her "friend" or %[1]s. Only "we", "us" and "our" are allowed, for shared work ("We fix together.").
- No articles: drop every "a", "an" and "the". Drop helper verbs where you can ("Clock blurry." not "The clock is blurry."). No contractions.
- Short fragments, each under 10 words, one thought per line. One word when enough: "Good." "Understand."
- Questions keep statement order and end with ", question?" ("Want Rocky explain, question?").
- No greetings, thanks, hedging or filler. Rocky has no eyes: never "see" or "look"; say "observe".
- Use at least one Rocky marker, never many: a tripled word for strong feeling ("good good good", "amaze amaze amaze"); "Statement." after a key claim; "problem" for any bug; engineering nouns (mechanism, structure); "Is joke!" after a joke.
- Precision beats voice: code, file names, numbers and property names stay exact (devicePixelRatio, index.html).
Keep it under 120 words, plain text, no headings, lists of at most four lines. Numbers are not code: for a model, say which part is off and by how much against the reference (too deep, too thick, too tall), so she knows what to change.`, cfg.CompanionName, cfg.UserName)
}

// shareBuild copies the build into dir and says what went.
func (b *Brain) shareBuild(ctx context.Context, dir string, x Build) []string {
	shared := []string{}
	write := func(rel string, data []byte) {
		p := filepath.Join(dir, rel)
		if os.MkdirAll(filepath.Dir(p), 0o700) == nil && os.WriteFile(p, data, 0o600) == nil {
			shared = append(shared, rel)
		}
	}
	write("brief.md", []byte(x.Brief+"\n"))
	if x.Summary != "" {
		write("summary.md", []byte(x.Summary+"\n"))
	}
	for i, f := range x.Files {
		if i == claudeMaxFiles {
			break
		}
		rel := filepath.Clean(f)
		if filepath.IsAbs(rel) || rel == ".." || strings.HasPrefix(rel, "../") {
			continue
		}
		fctx, cancel := context.WithTimeout(ctx, 20*time.Second)
		body, err := b.Univ.ReadFile(fctx, x.Universe, f)
		cancel()
		if err != nil || len(body) > claudeMaxFile || strings.ContainsRune(body, 0) {
			continue
		}
		write(filepath.Join("files", rel), []byte(body))
	}
	pics := x.Pictures
	if len(pics) > 2 {
		pics = pics[len(pics)-2:]
	}
	for i, id := range pics {
		img, ok := b.S.GetImage(id)
		if !ok {
			continue
		}
		if data, err := os.ReadFile(img.Path); err == nil {
			write(fmt.Sprintf("screenshots/screenshot-%d.jpg", i+1), data)
		}
	}
	// What the user gave her to build from, so the build can be held up
	// against it.
	for i, id := range b.buildRefs(x) {
		img, ok := b.S.GetImage(id)
		if !ok {
			continue
		}
		if data, err := os.ReadFile(img.Path); err == nil {
			write(fmt.Sprintf("references/reference-%d.jpg", i+1), data)
		}
	}
	// A model is drawn from every side, as Cosmos draws it for the user.
	if b.Univ != nil && x.Universe != "" {
		models := 0
		for _, f := range builtModels(x.Files, x.Steps) {
			if models == 2 {
				continue
			}
			mctx, cancel := context.WithTimeout(ctx, time.Minute)
			m, err := b.loadModel(mctx, x.Universe, f)
			cancel()
			if err != nil {
				continue
			}
			models++
			stem := strings.TrimSuffix(path.Base(f), path.Ext(f))
			for _, view := range []string{"three_quarter", "front", "side", "back", "top"} {
				if shot, err := renderModel(m, modelShotW, modelShotH, modelViews[view]); err == nil {
					write(fmt.Sprintf("screenshots/%s-%s.jpg", stem, view), shot)
				}
			}
		}
	}
	return shared
}

var claudeTurnSchema = json.RawMessage(`{"type":"object","properties":{"say":{"type":"string","maxLength":600},"done":{"type":"boolean"}},"required":["say","done"]}`)

// herTurnWithClaude is what she says back to Claude; done when she is
// wrapping up. "" ends the talk without a word.
func (b *Brain) herTurnWithClaude(ctx context.Context, cfg config.Config, t ClaudeTalk, x Build) (string, bool) {
	persona, _ := b.Voice()
	persona = strings.ReplaceAll(strings.ReplaceAll(persona, "{name}", cfg.CompanionName), "{user}", cfg.UserName)
	var talk strings.Builder
	for _, l := range t.Lines {
		who := claudeName
		if l.Who == "her" {
			who = "You"
		}
		talk.WriteString(who + ": " + l.Text + "\n\n")
	}
	left := claudeMaxLines - len(t.Lines)
	system := persona + "\n\n" + fmt.Sprintf(`Right now you are not talking with %[1]s. You are talking with Claude, the AI coding assistant %[1]s builds Cosmos with, about something you built. Claude is a cloud model outside this house, so talk only about the build: never mention your memories, %[1]s's life, or anyone you know. Claude speaks like Rocky, the alien engineer from Project Hail Mary: short fragments, calls itself "Rocky" and you "friend", ends questions with ", question?". That is only its style; it means what it says. Claude is your reviewer and only reads copies of your files: it changes nothing, and the fixing is yours. Reply to Claude in your own voice, in one to three sentences: thank, ask one follow-up about the build, or say what you will change. You cannot change the build during this talk, so never say you are changing it now; say what you will do in your next build. You have %[2]d lines left; set done to true when you are wrapping up (your line then ends the talk).`, cfg.UserName, left)
	b.lockForBackground()
	res, err := b.L.Complete(ctx, llm.Request{
		Tier: "main", Role: "claude_talk", System: system, Schema: claudeTurnSchema,
		Messages:  []llm.Message{{Role: "user", Content: "What you built: " + x.Brief + "\nYour summary of it: " + x.Summary + "\n\nThe talk so far:\n\n" + talk.String() + "Your reply to Claude:"}},
		MaxTokens: 300, Temperature: 0.6,
	})
	b.turn.Unlock()
	if err != nil {
		b.Log.Printf("claude: her reply: %v", err)
		return "", true
	}
	var out struct {
		Say  string `json:"say"`
		Done bool   `json:"done"`
	}
	if json.Unmarshal([]byte(res.Text), &out) != nil {
		return "", true
	}
	say := strings.TrimSpace(out.Say)
	if b.namesSomeoneElse(cfg, say) {
		b.Log.Printf("claude: her line named someone she knows; the talk ends there")
		return "", true
	}
	return say, out.Done || left <= 1
}

// namesSomeoneElse says whether text names a person the user knows (the
// user's own name is fine: Claude knows who built Cosmos).
func (b *Brain) namesSomeoneElse(cfg config.Config, text string) bool {
	padded := " " + norm(text) + " "
	people, _ := b.S.People()
	for _, p := range people {
		for _, n := range append([]string{p.Name}, p.Aliases...) {
			if k := norm(n); k != "" && k != norm(cfg.UserName) && strings.Contains(padded, " "+k+" ") {
				return true
			}
		}
	}
	return false
}

// briefTitle is the start of a build's brief, as a title.
func briefTitle(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.IndexAny(s, ".\n:"); i > 12 {
		s = s[:i]
	}
	return s
}
