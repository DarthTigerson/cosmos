package brain

import (
	"encoding/json"
)

// The shapes she must answer in while she practises. As elsewhere they are
// JSON text, not Go maps, so the fields keep their order: she thinks
// before she acts, and names a tool before its arguments.

const practiceReadTools = `
 {"type":"object","properties":{"tool":{"const":"list_files"},"path":{"type":"string","maxLength":200}},"required":["tool","path"]},
 {"type":"object","properties":{"tool":{"const":"read_file"},"path":{"type":"string","maxLength":200}},"required":["tool","path"]},
 {"type":"object","properties":{"tool":{"const":"exec"},"command":{"type":"string","maxLength":600}},"required":["tool","command"]}`

var investigateSchema = json.RawMessage(`{"type":"object","properties":{
 "thought":{"type":"string","maxLength":600},
 "action":{"anyOf":[` + practiceReadTools + `,
 {"type":"object","properties":{"tool":{"const":"finish"},"findings":{"type":"string","maxLength":3000}},"required":["tool","findings"]}
]}},"required":["thought","action"]}`)

var implementSchema = json.RawMessage(`{"type":"object","properties":{
 "thought":{"type":"string","maxLength":600},
 "action":{"anyOf":[` + practiceReadTools + `,
 {"type":"object","properties":{"tool":{"const":"write_file"},"path":{"type":"string","maxLength":200},"decision":{"type":"integer","minimum":-1,"maximum":7},"append":{"type":"boolean"},"content":{"type":"string","maxLength":24000}},"required":["tool","path","decision","append","content"]},
 {"type":"object","properties":{"tool":{"const":"screenshot"},"url":{"type":"string","maxLength":300},"decision":{"type":"integer","minimum":-1,"maximum":7},"width":{"type":"integer","minimum":200,"maximum":2400},"height":{"type":"integer","minimum":200,"maximum":2400},"full_page":{"type":"boolean"},"wait_ms":{"type":"integer","minimum":0,"maximum":10000}},"required":["tool","url","decision","width","height","full_page","wait_ms"]},
 {"type":"object","properties":{"tool":{"const":"job"},"job_id":{"type":"string","maxLength":80},"wait_seconds":{"type":"integer","minimum":1,"maximum":60}},"required":["tool","job_id","wait_seconds"]},
 {"type":"object","properties":{"tool":{"const":"kill_job"},"job_id":{"type":"string","maxLength":80}},"required":["tool","job_id"]},
 {"type":"object","properties":{"tool":{"const":"finish"},"summary":{"type":"string","maxLength":1500},
  "drift":{"type":"array","maxItems":8,"items":{"type":"object","properties":{"decision":{"type":"integer","minimum":-1,"maximum":7},"what":{"type":"string","maxLength":300},"why":{"type":"string","maxLength":300}},"required":["decision","what","why"]}}},"required":["tool","summary","drift"]}
]}},"required":["thought","action"]}`)

// The last word, asked for once when the steps run out.
var findingsSchema = json.RawMessage(`{"type":"object","properties":{"findings":{"type":"string","maxLength":3000}},"required":["findings"]}`)

var summarySchema = json.RawMessage(`{"type":"object","properties":{"summary":{"type":"string","maxLength":1500},
 "drift":{"type":"array","maxItems":8,"items":{"type":"object","properties":{"decision":{"type":"integer","minimum":-1,"maximum":7},"what":{"type":"string","maxLength":300},"why":{"type":"string","maxLength":300}},"required":["decision","what","why"]}}},"required":["summary","drift"]}`)

var practicePlanSchema = json.RawMessage(`{"type":"object","properties":{"decisions":{"type":"array","minItems":1,"maxItems":8,"items":{"type":"object","properties":{
 "decision":{"type":"string","maxLength":300},
 "why":{"type":"string","maxLength":400},
 "alternatives":{"type":"array","maxItems":4,"items":{"type":"string","maxLength":200}},
 "check":{"type":"string","maxLength":400}},
 "required":["decision","why","alternatives","check"]}}},"required":["decisions"]}`)

const gradeEnum = `{"type":"string","enum":["right","wrong","partly"]}`

var selfReviewSchema = json.RawMessage(`{"type":"object","properties":{
 "decisions":{"type":"array","maxItems":8,"items":{"type":"object","properties":{
  "index":{"type":"integer","minimum":0,"maximum":7},
  "reason":{"type":"string","maxLength":400},
  "grade":` + gradeEnum + `,
  "predicted_user_grade":` + gradeEnum + `},
  "required":["index","reason","grade","predicted_user_grade"]}},
 "weakest_part":{"type":"string","maxLength":400},
 "predicted_overall":` + gradeEnum + `},
 "required":["decisions","weakest_part","predicted_overall"]}`)

// practiceAction is every shape an action can take, flat: only the fields
// of the chosen tool are filled in.
type practiceAction struct {
	Tool        string          `json:"tool"`
	Path        string          `json:"path"`
	Command     string          `json:"command"`
	Content     string          `json:"content"`
	Append      bool            `json:"append"`
	Decision    int             `json:"decision"`
	JobID       string          `json:"job_id"`
	WaitSeconds int             `json:"wait_seconds"`
	URL         string          `json:"url"`
	Width       int             `json:"width"`
	Height      int             `json:"height"`
	FullPage    bool            `json:"full_page"`
	WaitMs      int             `json:"wait_ms"`
	View        string          `json:"view"`
	Findings    string          `json:"findings"`
	Summary     string          `json:"summary"`
	Drift       []practiceDrift `json:"drift"`
}

type practiceDrift struct {
	Decision int    `json:"decision"`
	What     string `json:"what"`
	Why      string `json:"why"`
}

type practiceStepOut struct {
	Thought string         `json:"thought"`
	Action  practiceAction `json:"action"`
}
