// Shapes of the core's JSON. They mirror the Go structs in core/internal.

export interface Mood {
  warmth: number
  energy: number
  confidence: number
  feeling: string
  // When the feeling came, RFC 3339.
  feeling_at?: string
  // How much she has had of what she is doing, 0 to 1; at 0.8 she stops and
  // chooses what to do next. With what it is, since when and why.
  restless?: number
  restless_label?: string
  restless_what?: string
  restless_since?: string
  restless_why?: string
}

export interface State {
  name: string
  user: string
  state: 'awake' | 'asleep'
  awake_since: string
  mood: Mood
  feeling: string
  pending_proposals: number
  practice_waiting: number
}

export interface EventMeta {
  run_id?: number
  verified?: boolean
  kind?: string
  reason?: string
  emotion?: string
  intensity?: number
  touches?: string
  about?: string
  // A picture that goes with it, and what answering it settles.
  image_id?: number
  // Pictures the user sent with a message, or she sent with hers, and
  // where each of hers is from (a site, or "your memory").
  image_ids?: number[]
  // Which of those are screenshots of a 3D model that can be opened.
  image_models?: number[]
  image_from?: string[]
  subject?: string
  // A call from the phone: voice or video, and how long it lasted.
  call?: 'voice' | 'video'
  seconds?: number
  // A line of a talk with Claude: which talk, and whose line it is. On her
  // note about a talk: the talk and the session that holds it.
  claude_talk?: number
  who?: 'claude' | 'her'
  open_session?: number
}

// One sighting of a face; person_id -1 is the user.
export interface Face {
  id: number
  at: string
  image_id: number
  person_id: number
  group_id: number
  score: number
  status: 'confirmed' | 'known' | 'maybe' | 'unknown'
  seconds: number
}

// Someone seen but not known yet: every sighting and the best picture.
export interface UnknownGroup {
  id: number
  faces: Face[]
  cover: number
  seen: number
  seconds: number
  last: string
}

// Which of her senses are set up.
export interface Senses {
  faces: boolean
  voices: boolean
  missing: string[]
  knows_you: boolean
  knows_her: boolean
  unknown: number
}

export interface StreamEvent {
  id: number
  at: string
  kind: 'user_msg' | 'nova_msg' | 'initiative' | 'appraisal' | 'journal' | 'sleep' | 'system' | 'tool' | 'mistake' | 'call' | 'claude_talk'
  actor: string
  text: string
  importance: number
  meta?: EventMeta
  session_id?: number
}

export interface Session {
  id: number
  started_at: string
  ended_at: string
  title: string
  summary: string
  slept_at: string
  started_by: 'user' | 'nova' | 'claude'
  messages: number
}

export interface SessionsView {
  current: number
  open: Session[]
}

export interface SessionDetail {
  session: Session
  messages: StreamEvent[]
}

export interface KeptSession extends Session {
  remembered: Memory[]
  mistakes: string[]
}

export interface Step {
  name: string
  tier: 'main' | 'worker' | 'tool' | 'code' | 'voice'
  ok: boolean
  ms: number
  note?: string
}

export interface Run {
  id: number
  at: string
  intent: string
  mode: string
  steps: Step[]
  rewrites: number
  verified: boolean
  ms: number
  request: string
}

export interface Intention {
  id: number
  kind: string
  text: string
  reason: string
  trigger_at: string
  expires_at: string
  status: 'open' | 'sent' | 'done' | 'expired'
}

export interface Today {
  state: State
  messages: StreamEvent[]
  intentions: Intention[]
  last_run?: Run
  session?: Session
  earlier?: Session[]
}

export interface Value {
  id: number
  text: string
  origin: 'seed' | 'hers'
}

export interface Mind {
  state: State
  stream: StreamEvent[]
  values: Value[]
  pending_proposals: number
  learned: Memory[]
  intentions: Intention[]
}

export interface Memory {
  id: number
  kind: 'fact' | 'reflection'
  category: string
  content: string
  importance: number
  created_at: string
  last_used_at: string
  archived: boolean
  source: string
  history?: Past[]
}

// One wording a memory used to have, and when she learned it.
export interface Past {
  content: string
  since: string
}

export interface Voice {
  persona: string
  examples: string
  default_persona: string
  default_examples: string
}

export interface Proposal {
  id: number
  kind: 'value' | 'writing' | 'planning' | 'bug'
  target: string
  before: string
  after: string
  reason: string
  status: 'pending' | 'approved' | 'declined'
  decided_at: string
}

export interface Tidy {
  id: number
  at: string
  summary: string
  undone: boolean
}

export interface SleepView {
  state: State
  last_sleep_at?: string
  journal?: string
  reflections: Memory[]
  tidied: Tidy[]
  pending: Proposal[]
  decided: Proposal[]
  sessions: KeptSession[]
  nights: string[]
  viewing?: string
  questions: { id: number; text: string; reason: string; status: string }[]
}

export interface Person {
  id: number
  name: string
  aliases: string[]
  relationship: string
  closeness: number
  notes: string
  last_mentioned: string
  // Fields the user set by hand: "name", "relationship", "aliases", "closeness".
  locked: string[]
  // For someone she cannot place yet: the last thing you said about them.
  heard?: string
}

export interface Connection {
  id: number
  name: string
  relationship: string
  shared: number
}

export interface PersonDetail {
  person: Person
  memories: Memory[]
  moments: StreamEvent[]
  mentions: number
  weeks: number[]
  connections: Connection[]
  user: string
  companion: string
  faces: Face[]
  voice: boolean
}

export interface Feed {
  id: number
  url: string
  title: string
  description: string
  has_art: boolean
  added_at: string
  checked_at: string
  error: string
}

export interface Episode {
  id: number
  feed_id: number
  title: string
  published_at: string
  duration_sec: number
  status: 'waiting' | 'queued' | 'downloading' | 'transcribing' | 'reading' | 'thinking' | 'done' | 'failed'
  stage_note: string
  error: string
  summary: string
  takeaways: string[]
  thoughts: string[]
  share: string
  notes: { at: string; text: string }[]
  has_transcript: boolean
  started_at: string
  finished_at: string
}

export interface PodcastsView {
  enabled: boolean
  missing: string
  feeds: Feed[]
  current: Episode | null
  queued: Episode[]
  done: Episode[]
  failed: Episode[]
  listened: Record<string, number>
  // Episodes of each show she has not taken on, by show id.
  unheard: Record<string, number>
}

export type BookChapter = { n: number; title: string; words: number; parts: number; notes: string[]; digest: string; learned: string[] }

export type Book = {
  id: number
  title: string
  author: string
  kind: 'fiction' | 'nonfiction'
  has_cover: boolean
  added_at: string
  started_at: string
  finished_at: string
  status: 'waiting' | 'queued' | 'opening' | 'reading' | 'digesting' | 'thinking' | 'done' | 'failed'
  // "chapter 4 of 7 · part 51 of 116" while reading, "chapter 3 of 7" while digesting.
  stage_note: string
  error: string
  words: number
  parts: number
  // Parts read so far.
  part: number
  summary: string
  thoughts: string[]
  share: string
  chapters: BookChapter[]
  // Read, or being read, during her sleep.
  asleep: boolean
}

export type BooksView = {
  enabled: boolean
  // There is a current book but she is waiting because you are talking.
  paused: boolean
  books: Book[]
  current: Book | null
  queued: Book[]
  done: Book[]
  failed: Book[]
}

export interface ListItem {
  id: number
  list: string
  text: string
  done: boolean
  created_at: string
  done_at: string
}

export interface CalendarItem {
  id: number
  kind: 'event' | 'reminder'
  title: string
  at: string
  duration_min: number
  location: string
  repeat: '' | 'daily' | 'weekly' | 'monthly' | 'yearly'
}

export interface Launch {
  binary: string
  model_path: string
  mmproj?: string
  context_size: number
  gpu_layers: number
}

export interface Endpoint {
  base_url: string
  model: string
  api_key?: string
  launch?: Launch | null
}

export interface Config {
  user_name: string
  companion_name: string
  platform_name: string
  hear_model: string
  hear_language: string
  name_sounds_like: string[] | null
  listen_window: number
  hear_pause: number
  room_minutes: number
  remember_faces: boolean
  answer_others: boolean
  unknown_face_days: number
  face_sure: number
  face_maybe: number
  voice_sure: number
  location: string
  main: Endpoint
  worker: Endpoint
  sleeper: Endpoint
  embed: Endpoint
  planning: 'auto' | 'once' | 'steps'
  verify_with_model: boolean
  verify_claims: boolean
  quiet_from: number
  quiet_to: number
  initiative_budget: number
  cooldown_minutes: number
  brief_hour: number
  sleep_hour: number
  weather_watch: boolean
  web_search: boolean
  podcasts: boolean
  practice_repos: string[]
  practice_server: string
  practice_investigate_steps: number
  practice_implement_steps: number
  practice_check_seconds: number
}

export type TierName = 'main' | 'worker' | 'sleeper' | 'embed'

export interface TierView {
  tier: TierName
  endpoint: Endpoint
  shared_with?: string
  status: { state: 'running' | 'starting' | 'stopped' | 'resting' | 'failed' | 'external'; error?: string; log?: string }
}

export interface ModelFile {
  name: string
  path: string
  size: number
}

export interface ModelsView {
  tiers: TierView[]
  binary: string
  files: ModelFile[]
  folders: string[]
}

// One talk between her and Claude about something she built (GET /api/claude
// and the 'claude' signal). waiting says whose line is next.
export interface ClaudeTalk {
  id: number
  build_id: number
  session_id: number
  title: string
  status: 'talking' | 'done' | 'failed'
  waiting: '' | 'claude' | 'her'
  shared: string[]
  lines: { who: 'claude' | 'her'; text: string; at: string }[]
  error?: string
  started_at: string
  ended_at: string
}

export interface Signal {
  kind: 'step' | 'message' | 'mood' | 'state' | 'proposals' | 'sleep' | 'sessions' | 'lists' | 'podcasts' | 'books' | 'practice' | 'writing' | 'room' | 'room_look' | 'page_shot' | 'tv' | 'build' | 'memories' | 'people' | 'interrupted' | 'phones' | 'search' | 'browse' | 'phone_call' | 'claude' | 'screensaver'
  data: unknown
}

export interface StepSignal {
  name: string
  tier: Step['tier']
  state: 'running' | 'done'
  ok?: boolean
  ms?: number
}

// A web search as it happens (the "search" signal): the query while it runs,
// then what came back.
export interface SearchSignal {
  query: string
  state: 'running' | 'done'
  ok?: boolean
  results?: { title: string; site: string; url: string; snippet: string }[]
}

// The Mac itself, read by the Electron shell (electron/system.cjs).
export interface MemoryUsage {
  usedBytes: number
  totalBytes: number
  swapUsedBytes: number
  compressedBytes: number
  pressure: 'normal' | 'warn' | 'critical'
}

export interface MemoryBreakdown {
  appBytes: number
  coreBytes: number
  models: { port: number; bytes: number }[]
}

export interface BatteryStatus {
  percent: number
  charging: boolean
  pluggedIn: boolean
  minutesLeft: number | null
}

// ---------- Practice ----------

export type Grade = 'right' | 'wrong' | 'partly'
export type PracticePhase = 'setup' | 'investigate' | 'plan' | 'implement' | 'check' | 'review' | 'done'
export type RunStatus = 'running' | 'done' | 'failed' | 'cancelled'

export interface PracticeStep {
  phase: 'investigate' | 'implement'
  n: number
  thought: string
  tool: string
  args?: unknown
  result: string
  exit?: number
  images?: string[]
  decision: number // which plan decision a write or screenshot served; -1 for none
  at: string
}

export interface PracticeReplay {
  her_files: string[]
  real_files: string[]
  both: string[]
  precision: number
  recall: number
}

export interface PracticeRun {
  id: number
  source: 'task' | 'replay'
  repo: string
  base_commit: string
  real_commit: string
  task: string
  status: RunStatus
  phase: PracticePhase
  error: string
  findings: string
  summary: string
  drift: { decision: number; what: string; why: string }[]
  silent_drift: string[]
  diff: string
  diffstat: string
  real_diff: string
  replay: PracticeReplay | null
  steps: PracticeStep[]
  step_count: number
  weakest_part: string
  predicted_overall: Grade | ''
  user_overall: Grade | ''
  user_note: string
  created_at: string
  finished_at: string
  reviewed_at: string
}

export interface PracticeRunRow extends PracticeRun {
  decisions: number
  checks_run: number
  checks_passed: number
  right: number
  partly: number
  wrong: number
}

export interface PracticeActive extends PracticeRun {
  investigate_steps: number
  implement_steps: number
  investigate_limit: number
  implement_limit: number
  decisions: number
}

export interface Agreement {
  n: number
  hits: number
  rate: number
}

export interface PracticeCalibration {
  reviewed: number
  prediction: Agreement
  prediction_last20: Agreement
  prediction_earlier: Agreement
  grade: Agreement
  grade_last20: Agreement
  overall: Agreement
  user_right_last20: Agreement
  trend: Agreement[]
  by_kind: ({ kind: 'tests' | 'review' | 'screenshot' } & Agreement)[]
  checks: Agreement
  runs: { total: number; reviewed: number; waiting: number }
}

export interface PracticeView {
  repos: string[]
  server: string
  blocked: string // why a run cannot start now; empty when it can
  active: PracticeActive | null
  runs: PracticeRunRow[]
  calibration: PracticeCalibration
}

export interface PracticeCommit {
  hash: string
  short: string
  subject: string
  date: string
  files: number
  lines: number
}

export interface PracticeDecision {
  run_id: number
  index: number
  decision: string
  why: string
  alternatives: string[]
  check: string
  check_status: '' | 'pass' | 'fail' | 'timeout' | 'review'
  check_exit: number
  check_output: string
  her_grade: Grade | ''
  her_reason: string
  her_predicted: Grade | ''
  user_grade: Grade | ''
  user_comment: string
  reviewed_at: string
}

export interface PracticeLesson {
  id: number
  run_id: number
  decision: number
  repo: string
  text: string
  source: 'user' | 'check'
  created_at: string
  used_count: number
  retired: boolean
  run_task?: string
}

export interface PracticeDetail {
  run: PracticeRun
  decisions: PracticeDecision[]
  lessons: PracticeLesson[]
}

export interface PracticeReviewBody {
  decisions: { index: number; grade: Grade | ''; comment: string }[]
  overall: Grade | ''
  note: string
}

// ---------- Connect ----------

export interface ConnectView {
  key: string
  model: string
  local_endpoint: string
  addresses: { name: string; ip: string; thunderbolt: boolean }[]
  listen: string
  listening: string
  listen_error: string
  default_port: string
  lessons: boolean
  last_used: string
  universe: { name: string; url: string; has_token: boolean; connected: boolean; error: string; tools: number }
}

// The phone: its listener, and the phones paired with it.
export interface PhoneView {
  listen: string
  listening: string
  error: string
  url: string
  profile: string
  addresses: { name: string; ip: string; thunderbolt: boolean }[]
  phones: { id: string; name: string; added_at: string; last_seen: string; notify: boolean }[]
}

export interface PhoneCode {
  code: string
  expires_at: string
  url: string
}

export interface UniverseTest {
  ok: boolean
  error: string
  tools: number
  missing: string[]
}

// ---------- Room ----------

export interface RoomObject {
  id: string
  name: string
  ability: string
  status: string
  // Where it stands, empty for what is fixed in a wall (window, door).
  place: string
  movable: boolean
  // How heavy it is, and how she moves it: in her arms, lifted, or dragged.
  kg?: number
  grip?: Grip
}

export type Grip = 'carry' | 'lift' | 'drag'

export type RoomActivity = 'asleep' | 'reading' | 'talking' | 'idle' | 'resting' | 'watching' | 'building' | 'chair'

export interface ShelfBook {
  id: number
  title: string
  author: string
  // 'done' is read; anything else is not read yet.
  status: string
  has_cover: boolean
  part: number
  parts: number
  reading: boolean
  // She took it from her shelf to her desk (room.book).
  on_desk?: boolean
}

// What is playing on her TV (from her Jellyfin library).
export interface TVNow {
  item_id: string
  title: string
  year?: number
  // "Show S2E3" for an episode.
  series?: string
  kind: string
  started_at: string
  duration_sec: number
  // Who put it on: Thomas picked it for her, or she chose it.
  by: 'thomas' | 'clarke'
  sound: boolean
  // The file plays as it is (seeking is instant), else it is transcoded.
  direct: boolean
}

// GET /api/tv and the 'tv' signal.
export interface TVView {
  playing: boolean
  now: TVNow | null
  sound: boolean
}

// GET /api/jellyfin; the sign-in key is never sent.
export interface JellyfinView {
  url: string
  user: string
  connected: boolean
  play_on_her_own: boolean
  sound: boolean
}

export interface TvItem {
  id: string
  title: string
  year?: number
  series?: string
  kind: string
  runtime_min?: number
  // A path of the core's API, to fetch with assetUrl; missing without one.
  poster?: string
}

// When the sun rises and sets, as local hours (7.5 is half past seven).
export interface Sun {
  rise: number
  set: number
}

// A thing she made in her workshop and put in her home (core items.go). The
// model's triangles come from /api/images/{model}/model.
export interface HomeItem {
  model: number
  name: string
  file: string
  room: string
  // A surface (a mug spot: desk, nightstand, windowsill, bookshelf, tv, radio)
  // when surface is true, else a place on the room's floor.
  spot: string
  surface: boolean
  // Hung on a wall spot of the room (house.ts walls) rather than standing.
  wall?: boolean
  // Width, height, depth in metres.
  size_m: [number, number, number]
  // Turns the model's own units into metres.
  scale: number
  kg: number
  grip: string
  at: string
}

// The 3D model she made, as the core keeps it (the model viewer reads the same).
export interface Model3D {
  name: string
  file?: string
  up: 'y' | 'z'
  parts: { name?: string; color: string; roughness?: number; metalness?: number; positions: number[]; indices: number[] }[]
}

// The call she is on, when there is one: with video her phone's camera is
// drawn from the room and sent to the phone.
export interface CallState {
  video: boolean
  camera: 'selfie' | 'world'
  at?: string
  since: string
}

export interface RoomView {
  // looking: the object she has turned to look at, or empty.
  // activity: what she is up to, which drives how she moves about the room.
  clarke: {
    at: string; doing: string; looking: string; activity?: RoomActivity; building?: boolean; room?: string
    // What her phone is doing in her hand: typing a reply away from her desk,
    // on a call, or '' when it is put away. typing: she types a reply (at her
    // keyboard or on the phone).
    phone?: 'typing' | 'call' | ''
    typing?: boolean
    // What her body and face just did from an action she wrote.
    gesture?: { move?: string; face?: string; at: string }
    // In the mind chair: the step she thinks of, and a thing she just reached
    // for by thought (a pulse of light goes to it).
    chair?: { thought?: string; reach?: string; reach_at?: string }
  }
  // What she wears, from her wardrobe: file is the model the app loads.
  outfit?: { id: string; name: string; file: string }
  // Every outfit she has, for the wardrobe card.
  wardrobe?: { id: string; name: string; words: string }[]
  // All her books in arrival order; the one she is reading is not on the shelf.
  shelf?: ShelfBook[]
  // What her window shows; missing when she has not looked outside lately.
  outside?: {
    sky: 'clear' | 'cloudy' | 'overcast' | 'fog' | 'drizzle' | 'rain' | 'snow' | 'storm'
    code: number
    temp_c: number
    wind_kph: number
    rain_mm: number
    at: string
    hour: number
    // From the live weather at home: gusts, where the wind blows from in
    // degrees, cloud cover in percent and how far one can see in metres.
    gust_kph?: number
    wind_deg?: number
    cloud_pct?: number
    vis_m?: number
  }
  // When the sun rises and sets where the user lives today, as local hours;
  // missing until she has looked at the weather at home once.
  sun?: Sun
  objects: RoomObject[]
  // What plays on her TV; missing when nothing does.
  tv?: TVNow
  // Her mug: on a surface (desk, nightstand, windowsill, bookshelf, tv,
  // radio) or 'hand', and when she last made a coffee in it.
  mug?: { spot: string; filled_at?: string }
  // Who is writing in her talk with Claude ('claude', 'her'), '' when none:
  // the light on her desk glows while Claude writes.
  claude?: '' | 'claude' | 'her'
  // The things she made and put in her home.
  items?: HomeItem[]
  // The workshop: the 3D model in the printer's light (the picture id it is
  // kept under) and the newest pictures of it, oldest first; active while she
  // makes it. Missing when no build has made a model.
  workshop?: { build: number; model: number; pictures: number[]; active: boolean }
  call?: CallState
}
