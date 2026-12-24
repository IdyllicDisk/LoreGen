import { TERRAIN_FILL, landPatches } from "./landmass.js"
import type { LandPatch } from "./landmass.js"
import { placeAll, polygonMask } from "./placement.js"
import type { Mask, Rect, Request } from "./placement.js"
import { splitPlaces } from "./places.js"
import { MODE_TIPS, NATION_TIPS, ORDER_TIPS, REGION_TIPS, TABLE_COLUMNS, boatHover, markHover, orderTipKey, regionHover } from "./tips.js"
import type { MarkKind, Tip } from "./tips.js"

// Browser client. Self-contained on purpose: it shares no imports with the server, so it compiles on its own.

interface RegionPublic {
  id: number
  name: string
  x: number
  y: number
  terrain: string
  ownerId: string | null
  ownerName: string | null
  color: string | null
  neighbors: number[]
  marks: { village: boolean; castle: boolean; farmhouse: boolean; fortified: boolean }
  /** World map only. */
  code?: string
  short?: string
  sea?: number[]
  /** Set when the owner is a vassal: the victor its regions are striped with. */
  overlord?: { id: string; name: string; color: string }
}
interface BoatPublic {
  id: number
  name: string
  regionId: number
  ownerId: string
  ownerName: string
  color: string
}
interface BoatSheet {
  id: number
  name: string
  regionId: number
  regionName: string
  workers: number
  soldiers: number
  farmers: number
  fishing: number
  food: number
  timber: number
  ore: number
  stone: number
  training: number
  health: number
  morale: number
  order: string | null
  busy: boolean
  assembling: boolean
  ownerName: string
  hero: boolean
  heroAbilities?: AbilityView[]
  unrest: "riot" | "bandits" | null
}
interface MapView {
  kind: "random" | "world"
  wrapWidth?: number
  regions: RegionPublic[]
  nations: { id: string; name: string; color: string; isBot: boolean }[]
  boats: BoatPublic[]
}
interface StatusView {
  nationId: string
  name: string
  color: string
  wealth: number
  economy: { tax: number; income: number; tribute: number; upkeep: number; moraleLoss: number }
  skill: number
  maxActions: number
  slotsUsed: number
  regions: number
  population: number
  orders: { id: string; text: string; resolvesAtTick: number; cancelAtTick: number | null; cancellable: boolean }[]
  /** Commands that are no longer in progress, the most recent first. */
  history: { id: string; text: string; startedTick: number; endedTick: number; outcome: "finished" | "cancelled" | "interrupted" }[]
  alliances: { name: string; endsTick: number }[]
  wars: { name: string; declaredByUs: boolean; sinceTick: number }[]
  allianceRequests: AllianceRequestView[]
  proposals: { toName: string; expiresTick: number; kind: "alliance" | "peace" | "surrender" }[]
  overlord: string | null
  vassals: string[]
  revolt: { declared: number; needed: number } | null
  rebels: string[]
  /** Null once the hero is lost. */
  hero: HeroView | null
}
interface HeroView {
  power: number
  regionId: number
  regionName: string
  order: string | null
  boat: string | null
  abilities: AbilityView[]
  offers: { nationId: string; nationName: string; options: AbilityView[]; picks: number }[]
}
interface AbilityView {
  id: string
  name: string
  text: string
}
interface AllianceRequestView {
  id: string
  fromName: string
  fromRegions: number
  fromWealth: number
  expiresTick: number
  kind: "alliance" | "peace" | "surrender"
  lengthTicks: number
}
interface RegionSheet {
  id: number
  name: string
  terrain: string
  owner: string
  farmabilityPct: number
  temperature: number
  condition: string
  food: number
  timber: number
  ore: number
  stone: number
  workers: number
  soldiers: number
  farmers: number
  harvestFood: number
  harvestEvery: number
  harvestIn: number
  training: number
  health: number
  morale: number
  defense: number
  popMax: number
  /** The name of the nation whose hero stands here, or null. */
  hero: string | null
  /** The abilities of another nation's hero here, when yours has Military intelligence and is near enough. */
  heroAbilities?: AbilityView[]
  heroDefense?: number
  onJobs: number
  aboard: number
  quelling: number
  population: number
}
interface InfoReport {
  tick: number
  status: StatusView
  ownRegions: RegionSheet[]
  vassalRegions: RegionSheet[]
  borderRegions: RegionSheet[]
  conflicts: { kind: string; regionId: number; regionName: string; intensity: number; boatId?: number }[]
  ownBoats: BoatSheet[]
  borderBoats: BoatSheet[]
}
interface LogEntry {
  id: number
  tick: number
  audience: string
  text: string
  narration?: string
}
interface GameModeView {
  id: string
  label: string
  tickSeconds: number
  /** The pace lengthens as nations gain skill. */
  escalates?: boolean
}
interface FlowView {
  phase: "lobby" | "playing"
  /** In the lobby: "map" while visitors vote on the map (no nations yet), then "speed" while nations vote on speed. */
  stage: "map" | "speed"
  /** When the current vote closes. Null until its clock starts. */
  lobbyEndsAt: number | null
  /** How long each lobby vote lasts, in seconds. */
  voteSeconds: number
  /** Whether anyone has pressed Start. Until then the lobby has nothing to vote on. */
  started: boolean
  /** The map this world is on, and the map vote. */
  map: "random" | "world"
  maps: { id: string; label: string }[]
  mapVotes: Record<string, number>
  myMapVote: string | null
  /** When a finished game gives way to a new lobby. */
  rematchAt: number | null
  mode: string | null
  modes: GameModeView[]
  votes: Record<string, number>
  myVote: string | null
}
interface StateMsg {
  type: "state"
  tick: number
  tickMs: number
  serverTime: number
  /** Null while the game is not ticking: in the lobby, or once it is over. */
  nextTickAt: number | null
  flow: FlowView
  homelandsTotal: number
  homelandsOpen: number
  map: MapView
  info: InfoReport | null
  log: LogEntry[]
  ending: { tick: number; reason: "last-standing" | "all-allied"; won: boolean } | null
  /** Banned players. Sent only when the server has admin tools. */
  bans?: { id: string; name: string }[]
}
interface ChatMsg {
  id: number
  at: number
  scope: "global" | "private"
  fromId: string
  fromName: string
  toId?: string
  toName?: string
  text: string
}
interface ClickGroup {
  nation: string | null
  entries: { at: number; admin?: boolean; what: string }[]
}
type ServerMsg =
  | StateMsg
  | { type: "chat-history"; messages: ChatMsg[] }
  | { type: "chat"; message: ChatMsg }
  | { type: "chat-error"; message: string }
  | { type: "config"; inviteRequired: boolean; adminEnabled?: boolean }
  | { type: "admin"; ok: boolean; message: string }
  | { type: "admin-auth"; status: "accepted" | "rejected" | "already"; message: string }
  | { type: "click-log"; groups: ClickGroup[] }
  | { type: "reset" }
  | { type: "removed"; banned: boolean }
  | { type: "hello"; loggedIn: boolean; nationId: string | null }
  | { type: "claimed"; token: string; nationId: string }
  | { type: "result"; ok: boolean; message: string }
  | { type: "error"; message: string }

const SVG_NS = "http://www.w3.org/2000/svg"
const NODE_W = 104
const NODE_H = 60
/** Sprite sizes on the map, in map units. */
const SPRITE = { village: { w: 120, h: 27 }, farmhouse: { w: 68, h: 37 }, castle: { w: 48, h: 57 }, boat: { w: 37, h: 45 } }
/** Gap between a region's coloured box and the black border of a fortified region. */
const FORT_GAP = 5
const MAP_PAD = 100
const TOKEN_KEY = "loregen.token"
const VOTER_KEY = "loregen.voter"
const CHAT_READ_KEY = "loregen.chatRead"
const CHAT_CLIENT_KEPT = 600
// Command list for the Commands panel, grouped into sub-menus.
const HELP: { title: string; lines: string[] }[] = [
  {
    title: "Military",
    lines: [
      "attack <region> [from <region>] with <n> soldiers",
      "attack <region> [from <region>] with hero",
      "attack <region> [from <region>] with <n> soldiers and hero",
      "quell <n> soldiers at <region>",
      "quell boat <n> with <n> soldiers",
      "enlist <n> workers at <region>",
      "train <region> with <n> ore and <n> workers",
      "bolster <region> with <n> stone and <n> workers",
      "declare war on <nation>",
      "declare peace with <nation>",
      "declare alliance with <nation> for <n> ticks",
      "declare surrender to <nation>",
    ],
  },
  {
    title: "Production",
    lines: [
      "develop <farm|timber|ore|stone> at <region> with <n> workers",
      "settle <n> workers at <region>",
      "mine <timber|ore|stone> at <region> with <n> workers",
      "expand <region> with <n> timber and <n> workers",
      "trade <n> wealth for <workers|food|timber|ore|stone> [at <region>]",
      "fish boat <n> with <n> workers",
    ],
  },
  {
    title: "Logistics",
    lines: [
      "move <n> <workers|soldiers|food|timber|ore|stone> from <region> to <region>",
      "move hero [from <region>] to <region>",
      "move <n> soldiers and hero [from <region>] to <region>",
      "assemble boat at <coast region> with <n> workers, <n> soldiers, <n> farmers, <n> food, <n> timber, <n> ore, <n> stone, hero",
      "sail boat <n> to <region>",
      "land boat <n>",
    ],
  },
]

function $<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id)
  if (!el) throw new Error(`Missing element #${id}`)
  return el as T
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value)
  node.append(...kids)
  return node
}

function s<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, ...kids: (Node | string)[]): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag)
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value))
  node.append(...kids)
  return node
}

/**
 * What a region is filled with: its owner's colour, or, when the owner is a vassal, that colour with diagonal stripes in the
 * victor's colour. The stripe pattern is added to `defs` once for each pair of colours.
 */
function regionFill(defs: SVGElement, region: RegionPublic, fallback: string): string {
  const base = region.color ?? fallback
  const lord = region.overlord
  if (!lord || !region.color) return base
  const id = `stripes-${base.replace(/[^0-9a-z]/gi, "")}-${lord.color.replace(/[^0-9a-z]/gi, "")}`
  if (!defs.querySelector(`#${id}`)) {
    defs.append(
      s(
        "pattern",
        { id, width: 16, height: 16, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" },
        s("rect", { width: 16, height: 16, fill: base }),
        s("rect", { width: 7, height: 16, fill: lord.color }),
      ),
    )
  }
  return `url(#${id})`
}

/** Attributes that give an element hover text. The text itself is looked up when the pointer arrives (see the tooltip section). */
function tipAttrs(kind: "order" | "region-var" | "nation" | "region" | "mode" | "boat" | "mark" | "cancel" | "ability", key: string | number): Record<string, string> {
  return { "data-tip-kind": kind, "data-tip-key": String(key) }
}

function loadToken(): string | undefined {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? undefined
  } catch {
    return undefined
  }
}
/** This browser's own random id, kept for good, so its map vote is counted once however many tabs it opens. */
function voterId(): string {
  try {
    const kept = localStorage.getItem(VOTER_KEY)
    if (kept && /^[0-9a-f]{32}$/.test(kept)) return kept
  } catch {
    // Storage may be off: then the id lasts for this page only.
  }
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  const made = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")
  try {
    localStorage.setItem(VOTER_KEY, made)
  } catch {
    // As above.
  }
  return made
}
const VOTER = voterId()

function saveToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token)
    else localStorage.removeItem(TOKEN_KEY)
  } catch {
    // Storage can be unavailable (private mode). The player simply will not stay signed in.
  }
}

function loadChatRead(): Record<string, number> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(CHAT_READ_KEY) ?? "{}")
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
    return Object.fromEntries(Object.entries(parsed).filter(([, value]) => typeof value === "number" && Number.isFinite(value)))
  } catch {
    return {}
  }
}
function saveChatRead(): void {
  try {
    localStorage.setItem(CHAT_READ_KEY, JSON.stringify(chatRead))
  } catch {
    // Without storage, earlier messages simply show as new after a reload.
  }
}

// ---- state ----------------------------------------------------------------
let socket: WebSocket | null = null
let retryMs = 1000
let state: StateMsg | null = null
let inviteRequired = false
let selectedId: number | null = null
let selectedBoatId: number | null = null
/** Before founding a nation: the region picked as homeland (the first unclaimed region clicked). */
let homelandId: number | null = null
let clockOffset = 0
let zoom: "fit" | number = "fit"
let view = { x: 0, y: 0, w: 800, h: 540 }
/** Which kind of map was drawn last, so a change of map (after the lobby's map vote) starts the view afresh. */
let drawnKind: "random" | "world" | null = null
let centred = false
let chatMessages: ChatMsg[] = []
let chatTab: "global" | "private" = "global"
/** What the Chronicle card shows: the world's events, or the player's own finished commands. */
let chronicleTab: "events" | "past" = "events"
let chatPartner: string | null = null
/** Highest message id the player has seen in each conversation ("global" or the other nation's id). */
let chatRead: Record<string, number> = loadChatRead()
let chatDrawn = ""
let chatPartnersDrawn = ""
let chatLastAttempt = ""
/** True between sending a vote and hearing the answer, so the answer is shown on the lobby card. */
let awaitingVote = false

const els = {
  conn: $("conn"),
  clock: $("clock"),
  map: document.getElementById("map") as unknown as SVGSVGElement,
  mapScroll: $("map-scroll"),
  zoomIn: $("zoom-in"),
  zoomOut: $("zoom-out"),
  zoomFit: $("zoom-fit"),
  zoomHome: $("zoom-home"),
  selected: $("selected"),
  claim: $("claim"),
  claimNote: $("claim-note"),
  claimForm: $<HTMLFormElement>("claim-form"),
  claimChoice: $("claim-choice"),
  claimSubmit: $<HTMLButtonElement>("claim-submit"),
  claimName: $<HTMLInputElement>("claim-name"),
  claimInvite: $<HTMLInputElement>("claim-invite"),
  inviteLabel: $("invite-label"),
  claimMsg: $("claim-msg"),
  game: $("game"),
  nationName: $("nation-name"),
  status: $("status"),
  wealth: $("wealth"),
  taxForm: $<HTMLFormElement>("tax-form"),
  tax: $<HTMLInputElement>("tax"),
  taxNote: $("tax-note"),
  cmdForm: $<HTMLFormElement>("cmd-form"),
  cmd: $<HTMLInputElement>("cmd"),
  cmdMsg: $("cmd-msg"),
  help: $("help"),
  own: $("own"),
  vassal: $("vassal"),
  vassalTitle: $("vassal-title"),
  border: $("border"),
  log: $("log"),
  lobby: $("lobby"),
  lobbyTitle: $("lobby-title"),
  lobbyNote: $("lobby-note"),
  lobbyModes: $("lobby-modes"),
  lobbyTimer: $("lobby-timer"),
  lobbyClear: $<HTMLButtonElement>("lobby-clear"),
  lobbyStart: $<HTMLButtonElement>("lobby-start"),
  lobbyMsg: $("lobby-msg"),
  ending: $("ending"),
  endingTitle: $("ending-title"),
  endingText: $("ending-text"),
  endingNext: $("ending-next"),
  requests: $("requests"),
  requestList: $("request-list"),
  offers: $("offers"),
  offerList: $("offer-list"),
  admin: $("admin"),
  adminToggle: $("admin-toggle"),
  adminForm: $<HTMLFormElement>("admin-form"),
  adminKey: $<HTMLInputElement>("admin-key"),
  adminSubmit: $<HTMLButtonElement>("admin-submit"),
  adminSkip: $<HTMLButtonElement>("admin-skip"),
  adminPlayers: $("admin-players"),
  adminNation: $<HTMLSelectElement>("admin-nation"),
  adminRemove: $<HTMLButtonElement>("admin-remove"),
  adminBan: $<HTMLButtonElement>("admin-ban"),
  adminBanNone: $("admin-ban-none"),
  adminBanList: $("admin-ban-list"),
  adminAuthMsg: $("admin-auth-msg"),
  adminSpeed: $<HTMLButtonElement>("admin-speed"),
  adminClicksShow: $<HTMLButtonElement>("admin-clicks-show"),
  adminClicksHide: $<HTMLButtonElement>("admin-clicks-hide"),
  adminClickLog: $("admin-click-log"),
  adminSeconds: $<HTMLInputElement>("admin-seconds"),
  adminMsg: $("admin-msg"),
  tabEvents: $<HTMLButtonElement>("tab-events"),
  tabPast: $<HTMLButtonElement>("tab-past"),
  tabGlobal: $<HTMLButtonElement>("tab-global"),
  tabPrivate: $<HTMLButtonElement>("tab-private"),
  badgeGlobal: $("badge-global"),
  badgePrivate: $("badge-private"),
  chatPartnerRow: $("chat-partner-row"),
  chatPartner: $<HTMLSelectElement>("chat-partner"),
  chatLog: $("chat-log"),
  chatForm: $<HTMLFormElement>("chat-form"),
  chatInput: $<HTMLInputElement>("chat-input"),
  chatMsg: $("chat-msg"),
}

function send(message: Record<string, unknown>): void {
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
}

function setConn(text: string, kind: "ok" | "bad" | "wait"): void {
  els.conn.textContent = text
  els.conn.className = `pill ${kind}`
}

function say(target: HTMLElement, message: string, ok: boolean): void {
  target.textContent = message
  target.className = `msg ${ok ? "ok" : "err"}`
}

// ---- connection -----------------------------------------------------------
function connect(): void {
  setConn("Connecting…", "wait")
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`)
  socket = ws
  ws.addEventListener("open", () => {
    retryMs = 1000
    setConn("Connected", "ok")
    send({ type: "hello", token: loadToken(), voter: VOTER })
    // A dropped connection ends the admin's session: sign in again without making them retype.
    if (adminPassword !== null) send({ type: "admin", action: "login", key: adminPassword })
  })
  ws.addEventListener("message", (event) => {
    let message: ServerMsg
    try {
      message = JSON.parse(String(event.data)) as ServerMsg
    } catch {
      return
    }
    handle(message)
  })
  ws.addEventListener("close", () => {
    adminSignedIn = false
    hideClickLog()
    setConn("Disconnected. Retrying…", "bad")
    window.setTimeout(connect, retryMs)
    retryMs = Math.min(retryMs * 2, 15000)
  })
  ws.addEventListener("error", () => ws.close())
}

function handle(message: ServerMsg): void {
  switch (message.type) {
    case "config":
      inviteRequired = message.inviteRequired
      els.inviteLabel.hidden = !inviteRequired
      els.adminToggle.hidden = !message.adminEnabled
      if (!message.adminEnabled) els.admin.hidden = true
      break
    case "admin-auth":
      adminSignedIn = message.status !== "rejected"
      if (message.status === "accepted") adminPassword = passwordTried ?? adminPassword
      if (message.status === "rejected") {
        adminPassword = null
        hideClickLog()
      }
      passwordTried = null
      els.adminKey.value = ""
      els.adminMsg.textContent = ""
      say(els.adminAuthMsg, message.message, adminSignedIn)
      break
    case "click-log":
      renderClickLog(message.groups)
      break
    case "admin":
      disarmAdmin()
      disarmRemove()
      say(els.adminMsg, message.message, message.ok)
      break
    case "reset":
      // The world was replaced: forget the old nation and anything chosen on the old map.
      saveToken(null)
      homelandId = null
      selectedId = null
      centred = false
      chatMessages = []
      chatRead = {}
      saveChatRead()
      chatPartner = null
      chatTab = "global"
      chatDrawn = ""
      chatPartnersDrawn = ""
      if (state) renderChat(state)
      break
    case "removed":
      // An admin took this browser's nation out of the game: sign out of it and let the player start again.
      saveToken(null)
      homelandId = null
      selectedId = null
      centred = false
      chatPartner = null
      chatTab = "global"
      say(els.claimMsg, message.banned ? "An admin banned you: your nation was removed, and you cannot found another." : "An admin removed your nation from the game.", false)
      break
    case "chat-history":
      chatMessages = message.messages.slice(-CHAT_CLIENT_KEPT)
      // What was said before this visit is not "new" in the global room; private messages left while away are.
      if (!("global" in chatRead)) chatRead.global = Math.max(0, ...chatMessages.filter((m) => m.scope === "global").map((m) => m.id))
      if (state) renderChat(state)
      break
    case "chat":
      if (!chatMessages.some((m) => m.id === message.message.id)) chatMessages = [...chatMessages, message.message].slice(-CHAT_CLIENT_KEPT)
      if (state) renderChat(state)
      break
    case "chat-error":
      say(els.chatMsg, message.message, false)
      if (!els.chatInput.value) els.chatInput.value = chatLastAttempt
      break
    case "hello":
      if (!message.loggedIn && loadToken()) saveToken(null)
      break
    case "claimed":
      saveToken(message.token)
      homelandId = null
      els.claimMsg.textContent = ""
      break
    case "result":
      if (awaitingVote) {
        awaitingVote = false
        say(els.lobbyMsg, message.message, message.ok)
        break
      }
      say(state?.info ? els.cmdMsg : els.claimMsg, message.message, message.ok)
      if (message.ok && state?.info) els.cmd.value = ""
      break
    case "error":
      say(state?.info ? els.cmdMsg : els.claimMsg, message.message, false)
      break
    case "state":
      state = message
      clockOffset = message.serverTime - Date.now()
      if (selectedId !== null && !message.map.regions.some((region) => region.id === selectedId)) selectedId = null
      if (selectedBoatId !== null && !message.map.boats.some((boat) => boat.id === selectedBoatId)) selectedBoatId = null
      if (homelandId !== null && !message.info) {
        const chosen = message.map.regions.find((region) => region.id === homelandId)
        if (!chosen || chosen.ownerId !== null) {
          homelandId = null
          say(els.claimMsg, `${chosen?.name ?? "That region"} was just claimed by ${chosen?.ownerName ?? "someone else"}. Pick another region.`, false)
        }
      }
      render()
      break
  }
}

// ---- rendering ------------------------------------------------------------
function render(): void {
  if (!state) return
  renderMap(state)
  renderSelected(state)
  renderLobby(state)
  renderAdminSkip(state)
  renderAdminPlayers(state)
  renderAdminBans(state)
  renderPanel(state)
  renderLog(state)
  renderChat(state)
  renderClock()
  refreshTip()
}

// ---- chat -----------------------------------------------------------------
function chatKey(message: ChatMsg, me: string | null): string | null {
  if (message.scope === "global") return "global"
  return message.fromId === me ? (message.toId ?? null) : message.fromId
}

function chatUnread(key: string, me: string | null): number {
  const seen = chatRead[key] ?? 0
  return chatMessages.filter((m) => chatKey(m, me) === key && m.fromId !== me && m.id > seen).length
}

function markChatRead(key: string, me: string | null): void {
  const newest = Math.max(0, ...chatMessages.filter((m) => chatKey(m, me) === key).map((m) => m.id))
  if (newest > (chatRead[key] ?? 0) || !(key in chatRead)) {
    chatRead[key] = newest
    saveChatRead()
  }
}

/** The person to show first: whoever wrote most recently and unread, else the latest conversation, else the first listed. */
function bestPartner(partners: { id: string }[], me: string | null): string | null {
  let best: { id: string; rank: number } | null = null
  for (const partner of partners) {
    const talk = chatMessages.filter((m) => chatKey(m, me) === partner.id)
    const last = talk.at(-1)?.id ?? 0
    const rank = chatUnread(partner.id, me) > 0 ? 1_000_000_000 + last : last
    if (!best || rank > best.rank) best = { id: partner.id, rank }
  }
  return best?.id ?? null
}

function renderChat(current: StateMsg): void {
  const me = current.info?.status.nationId ?? null
  const partners = current.map.nations.filter((nation) => !nation.isBot && nation.id !== me)
  if (!me) chatTab = "global"
  if (chatPartner && !partners.some((nation) => nation.id === chatPartner)) chatPartner = null
  if (!chatPartner) chatPartner = bestPartner(partners, me)

  const privateTab = chatTab === "private"
  const key = privateTab ? chatPartner : "global"
  if (key && !document.hidden) markChatRead(key, me)

  els.tabGlobal.setAttribute("aria-selected", String(!privateTab))
  els.tabPrivate.setAttribute("aria-selected", String(privateTab))
  els.tabPrivate.disabled = me === null
  const globalUnread = chatUnread("global", me)
  const privateUnread = partners.reduce((sum, nation) => sum + chatUnread(nation.id, me), 0)
  els.badgeGlobal.hidden = globalUnread === 0
  els.badgeGlobal.textContent = String(globalUnread)
  els.badgePrivate.hidden = privateUnread === 0
  els.badgePrivate.textContent = String(privateUnread)

  els.chatPartnerRow.hidden = !(privateTab && me)
  const options = partners.map((nation) => ({ id: nation.id, label: `${nation.name}${chatUnread(nation.id, me) ? ` (${chatUnread(nation.id, me)} new)` : ""}` }))
  const optionSig = options.map((option) => `${option.id}\u0000${option.label}`).join("\u0001")
  if (optionSig !== chatPartnersDrawn) {
    chatPartnersDrawn = optionSig
    els.chatPartner.replaceChildren(...options.map((option) => h("option", { value: option.id }, option.label)))
  }
  if (chatPartner) els.chatPartner.value = chatPartner

  const rows = key ? chatMessages.filter((m) => chatKey(m, me) === key) : []
  const sig = `${key ?? "-"}|${me ?? "-"}|${rows.length}|${rows.at(-1)?.id ?? 0}`
  if (sig !== chatDrawn) {
    const log = els.chatLog
    const stick = chatDrawn.split("|")[0] !== sig.split("|")[0] || log.scrollHeight - log.scrollTop - log.clientHeight < 24
    chatDrawn = sig
    const colours = new Map(current.map.nations.map((nation) => [nation.id, nation.color]))
    const items = rows.map((message) => {
      const who = h("span", { class: "who" }, message.fromName)
      const colour = colours.get(message.fromId)
      if (colour && message.fromId !== me) who.style.color = colour
      const time = new Date(message.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      return h("li", { class: message.fromId === me ? "mine" : "" }, h("span", { class: "when" }, time), " ", who, " ", message.text)
    })
    if (items.length === 0) {
      const hint = privateTab
        ? partners.length === 0
          ? "No other player has founded a nation yet."
          : "No messages with this player yet."
        : "No messages yet."
      items.push(h("li", { class: "empty" }, hint))
    }
    log.replaceChildren(...items)
    if (stick) log.scrollTop = log.scrollHeight
  }

  const canWrite = me !== null && (!privateTab || chatPartner !== null)
  els.chatForm.hidden = !canWrite
  const partnerName = partners.find((nation) => nation.id === chatPartner)?.name
  els.chatInput.placeholder = privateTab && partnerName ? `Message ${partnerName} privately` : "Message everyone"
  const joinNote = "Claim a nation to join the conversation."
  if (!me) {
    els.chatMsg.textContent = joinNote
    els.chatMsg.className = "msg"
  } else if (els.chatMsg.textContent === joinNote) {
    els.chatMsg.textContent = "" // the note was for spectators; this player has just founded a nation
  }
}

function scaleNow(): number {
  if (typeof zoom === "number") return zoom
  // The world map is wide: "fit" shrinks it to the window's width, further than a random map ever needs.
  return Math.min(1, Math.max(drawnKind === "world" ? 0.15 : 0.6, (els.mapScroll.clientWidth || 700) / view.w))
}

function sizeMap(): void {
  const scale = scaleNow()
  els.map.setAttribute("viewBox", `${view.x} ${view.y} ${view.w} ${view.h}`)
  els.map.setAttribute("width", String(Math.round(view.w * scale)))
  els.map.setAttribute("height", String(Math.round(view.h * scale)))
}

/** Changes zoom while keeping whatever is at the middle of the window in the middle. */
function setZoom(next: "fit" | number): void {
  stopGlide()
  const box = els.mapScroll
  const before = scaleNow()
  const centreX = (box.scrollLeft + box.clientWidth / 2) / before + view.x
  const centreY = (box.scrollTop + box.clientHeight / 2) / before + view.y
  zoom = typeof next === "number" ? Math.min(2.5, Math.max(drawnKind === "world" ? 0.15 : 0.3, next)) : next
  sizeMap()
  const after = scaleNow()
  box.scrollLeft = (centreX - view.x) * after - box.clientWidth / 2
  box.scrollTop = (centreY - view.y) * after - box.clientHeight / 2
}

function centreOn(region: { x: number; y: number }): void {
  stopGlide()
  lookAt(region)
}
function lookAt(point: { x: number; y: number }): void {
  const scale = scaleNow()
  els.mapScroll.scrollLeft = (point.x - view.x) * scale - els.mapScroll.clientWidth / 2
  els.mapScroll.scrollTop = (point.y - view.y) * scale - els.mapScroll.clientHeight / 2
}
/** The point of the map at the middle of the window. */
function lookingAt(): { x: number; y: number } {
  const box = els.mapScroll
  const scale = scaleNow()
  return { x: (box.scrollLeft + box.clientWidth / 2) / scale + view.x, y: (box.scrollTop + box.clientHeight / 2) / scale + view.y }
}

const GLIDE_MS = 700
let glideFrame = 0
function stopGlide(): void {
  cancelAnimationFrame(glideFrame)
  glideFrame = 0
}
/**
 * Moves the map smoothly until a region is as near the middle as the map's edges allow. When the whole map is already in
 * the window there is nowhere to move it, so it zooms in on the region instead. With `showMap`, the page also scrolls just
 * far enough to bring the map into sight, for links that sit below it.
 */
function glideTo(region: { x: number; y: number }, showMap = false): void {
  stopGlide()
  const box = els.mapScroll
  const startZoom = zoom
  const startScale = scaleNow()
  const start = { ...lookingAt(), page: window.scrollY }
  const roomToMove = box.scrollWidth > box.clientWidth + 1 || box.scrollHeight > box.clientHeight + 1

  // Jump to the end to learn exactly where that is, then go back: nothing is drawn in between.
  const endScale = roomToMove ? startScale : Math.min(2.5, Math.max(startScale * 1.6, 0.5))
  if (!roomToMove) zoom = endScale
  sizeMap()
  lookAt(region)
  const end = { ...lookingAt(), page: start.page }
  if (showMap) {
    const { top, bottom } = box.getBoundingClientRect()
    if (top < 0 || bottom - top > window.innerHeight) end.page = window.scrollY + top - 8
    else if (bottom > window.innerHeight) end.page = window.scrollY + bottom - window.innerHeight + 8
  }
  const movesPage = Math.abs(end.page - start.page) > 1
  const show = (share: number): void => {
    if (!roomToMove) {
      zoom = startScale * (endScale / startScale) ** share
      sizeMap()
    }
    lookAt({ x: start.x + (end.x - start.x) * share, y: start.y + (end.y - start.y) * share })
    if (movesPage) window.scrollTo({ top: start.page + (end.page - start.page) * share, behavior: "instant" })
  }
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return show(1)

  zoom = startZoom
  sizeMap()
  lookAt(start)
  let began: number | null = null
  const step = (time: number): void => {
    began ??= time
    const passed = Math.min(1, (time - began) / GLIDE_MS)
    // Eases in and out: slow at both ends, quickest in the middle.
    show(passed < 0.5 ? 4 * passed ** 3 : 1 - (2 - 2 * passed) ** 3 / 2)
    glideFrame = passed < 1 ? requestAnimationFrame(step) : 0
  }
  glideFrame = requestAnimationFrame(step)
}
// Anyone who takes hold of the map or scrolls the page takes over from a glide.
for (const kind of ["pointerdown", "wheel", "touchstart"]) window.addEventListener(kind, stopGlide, { capture: true, passive: true })

/** The land only changes when the map itself does, so it is worked out once and kept. */
let landKey = ""
let landCache: LandPatch[] = []
function landFor(regions: RegionPublic[]): LandPatch[] {
  const key = regions.map((region) => `${region.id},${region.x},${region.y},${region.neighbors.join(".")}`).join(";")
  if (key !== landKey) {
    landKey = key
    landCache = landPatches(regions)
  }
  return landCache
}

function pointsAttr(patch: LandPatch): string {
  return patch.points.map((p) => `${Math.round(p.x * 10) / 10},${Math.round(p.y * 10) / 10}`).join(" ")
}

// ---- the world map ---------------------------------------------------------------------------------------------------

/** Outlines of the world map's regions, fetched once from the server (they never change). */
interface WorldGeometry {
  width: number
  height: number
  view: { x: number; y: number; w: number; h: number }
  land: string
  regions: { id: number; code: string; path: string }[]
}
let worldGeometry: WorldGeometry | null = null
let worldGeometryAsked = false

function loadWorldGeometry(): void {
  if (worldGeometryAsked) return
  worldGeometryAsked = true
  fetch("/api/world-geometry")
    .then((response) => (response.ok ? (response.json() as Promise<WorldGeometry>) : Promise.reject(new Error(String(response.status)))))
    .then((geometry) => {
      worldGeometry = geometry
      render()
    })
    .catch(() => {
      // Try again on the next render: the map still works without outlines, as pins and routes.
      worldGeometryAsked = false
    })
}

/** World-map pictures are drawn at this share of their size on the random map, so crowded regions stay readable. */
const WORLD_SPRITE = 0.5
/** Boats on the world map are drawn at this share of their size on the random map. */
const WORLD_BOAT = 0.7
const PIN_R = 10

/**
 * The real-world map: each region's outline filled with its owner's colour (or its terrain while unclaimed), routes as thin
 * lines (land routes only, drawn off the edges where they cross the date line), and a small pin per region carrying
 * its name and the same pictures as the random map. Clicking an outline or a pin selects the region.
 */
function renderWorldMap(current: StateMsg): void {
  const regions = current.map.regions
  const byId = new Map(regions.map((region) => [region.id, region]))
  const mine = new Set(current.info?.ownRegions.map((region) => region.id) ?? [])
  loadWorldGeometry()
  const geometry = worldGeometry
  if (geometry) view = { ...geometry.view }
  else if (regions.length) {
    const xs = regions.map((region) => region.x)
    const ys = regions.map((region) => region.y)
    view = { x: Math.min(...xs) - MAP_PAD, y: Math.min(...ys) - MAP_PAD, w: Math.max(...xs) - Math.min(...xs) + 2 * MAP_PAD, h: Math.max(...ys) - Math.min(...ys) + 2 * MAP_PAD }
  }
  sizeMap()
  els.map.replaceChildren()
  const defs = s("defs")
  els.map.append(defs)
  const spots = layoutPictures(current, true)

  const choose = (region: RegionPublic): void => {
    selectedId = region.id
    selectedBoatId = null
    pickHomeland(current, region)
    render()
  }
  const clickable = (element: SVGElement, region: RegionPublic): void => {
    element.addEventListener("click", () => choose(region))
    element.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault()
        choose(region)
      }
    })
  }

  if (geometry) {
    els.map.append(s("path", { class: "wneutral", d: geometry.land, "fill-rule": "evenodd" }))
    const lands = s("g", { class: "wlands" })
    for (const outline of geometry.regions) {
      const region = byId.get(outline.id)
      if (!region) continue
      const classes = ["wland"]
      if (region.id === selectedId) classes.push("sel")
      if (mine.has(region.id)) classes.push("own")
      const fill = regionFill(defs, region, TERRAIN_FILL[region.terrain] ?? "#888888")
      const path = s("path", { class: classes.join(" "), d: outline.path, fill, "fill-rule": "evenodd", ...tipAttrs("region", region.id) })
      clickable(path, region)
      lands.append(path)
    }
    els.map.append(lands)
  }

  // Routes. A route longer than half the map's width runs the other way round, off one edge and in from the other.
  const wrap = current.map.wrapWidth ?? 0
  const routes = s("g", { class: "wlinks" })
  for (const region of regions) {
    for (const other of region.neighbors) {
      const to = byId.get(other)
      if (!to || other < region.id) continue
      const cls = "wlink"
      const dx = to.x - region.x
      if (wrap && Math.abs(dx) > wrap / 2) {
        const shift = dx > 0 ? -wrap : wrap
        routes.append(s("line", { class: cls, x1: region.x, y1: region.y, x2: to.x + shift, y2: to.y }))
        routes.append(s("line", { class: cls, x1: region.x - shift, y1: region.y, x2: to.x, y2: to.y }))
      } else {
        routes.append(s("line", { class: cls, x1: region.x, y1: region.y, x2: to.x, y2: to.y }))
      }
    }
  }
  els.map.append(routes)

  for (const region of regions) {
    const classes = ["region", "wpin"]
    if (mine.has(region.id)) classes.push("own")
    if (region.id === selectedId) classes.push("sel")
    if (region.id === homelandId) classes.push("home")
    const marks = region.marks
    const sprites = markSprites(region, spots)
    const ring = marks.fortified ? [s("circle", { class: "fortified", cx: region.x, cy: region.y, r: PIN_R + 4, fill: "none" })] : []
    const group = s(
      "g",
      { class: classes.join(" "), tabindex: 0, role: "button", "aria-label": `${region.name}, ${region.terrain}, ${region.ownerName ?? "unclaimed"}`, ...tipAttrs("region", region.id) },
      ...sprites,
      ...ring,
      s("circle", { cx: region.x, cy: region.y, r: PIN_R, fill: regionFill(defs, region, "#d9ceb2") }),
      s("text", { class: "wname", x: region.x, y: region.y + PIN_R + 15, "text-anchor": "middle" }, region.short ?? region.name),
      ...heroMark(current, region, region.x + PIN_R + 3, region.y - PIN_R - 3, 10),
    )
    clickable(group, region)
    els.map.append(group)
  }

  // Boats lie on the water just off their region's pin.
  for (const boat of current.map.boats) {
    const region = byId.get(boat.regionId)
    if (!region) continue
    const rect = spots.get(`boat:${boat.id}`)
    if (!rect) continue
    const w = SPRITE.boat.w * WORLD_BOAT
    const hgt = SPRITE.boat.h * WORLD_BOAT
    const x = (rect.x1 + rect.x2) / 2
    const y = rect.y1 + hgt / 2
    const group = s(
      "g",
      { class: boat.id === selectedBoatId ? "boat sel" : "boat", tabindex: 0, role: "button", "aria-label": `${boat.name}, ${boat.ownerName}, off ${region.name}`, ...tipAttrs("boat", boat.id) },
      s("ellipse", { class: "boat-halo", cx: x, cy: y + hgt / 2 - 3, rx: w / 2 + 4, ry: 6, fill: boat.color }),
      s("image", { class: "boat-sprite", href: "img/boat.png", x: x - w / 2, y: y - hgt / 2, width: w, height: hgt }),
      ...boatHeroMark(current, boat, x + w / 2, y - hgt / 2, 8),
    )
    const chooseBoat = (): void => {
      selectedBoatId = boat.id
      selectedId = boat.regionId
      render()
    }
    group.addEventListener("click", (event) => {
      event.stopPropagation()
      chooseBoat()
    })
    group.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault()
        chooseBoat()
      }
    })
    els.map.append(group)
  }

  const home = current.info?.ownRegions[0]
  els.zoomHome.hidden = !home
  if (!centred && geometry) {
    centred = true
    const target = home ? byId.get(home.id) : undefined
    centreOn(target ?? { x: view.x + view.w / 2, y: view.y + view.h / 2 })
  }
}

function renderMap(current: StateMsg): void {
  // When the map changes kind (the lobby's map vote), the view starts afresh.
  if (drawnKind !== current.map.kind) {
    // Region numbers mean other places on the new map, so nothing chosen on the old one carries over.
    if (drawnKind !== null) {
      selectedId = null
      selectedBoatId = null
      homelandId = null
    }
    drawnKind = current.map.kind
    centred = false
  }
  if (current.map.kind === "world") return renderWorldMap(current)
  const regions = current.map.regions
  const byId = new Map(regions.map((region) => [region.id, region]))
  const mine = new Set(current.info?.ownRegions.map((region) => region.id) ?? [])
  if (regions.length) {
    const minX = Math.min(...regions.map((region) => region.x)) - MAP_PAD
    const minY = Math.min(...regions.map((region) => region.y)) - MAP_PAD
    const maxX = Math.max(...regions.map((region) => region.x)) + MAP_PAD
    const maxY = Math.max(...regions.map((region) => region.y)) + MAP_PAD
    view = { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
  }
  sizeMap()
  els.map.replaceChildren()
  const defs = s("defs")
  els.map.append(defs)
  const spots = layoutPictures(current, false)

  // Land: every area closed in by paths, coloured by the terrain of the regions around it. Each piece's own stroke
  // is the same colour as its fill, which keeps hairline gaps from showing between neighbouring pieces.
  const patches = landFor(regions)
  const land = s("g", { class: "land" })
  for (const patch of patches) {
    const fill = TERRAIN_FILL[byId.get(patch.regionId)?.terrain ?? ""] ?? "#888888"
    land.append(s("polygon", { points: pointsAttr(patch), fill, stroke: fill, "stroke-width": 1, "stroke-linejoin": "round" }))
  }
  els.map.append(land)

  // Paths are drawn twice, a wide black line and a lighter one on top, so each has a black outline.
  const casing = s("g", { class: "paths-casing" })
  const paths = s("g", { class: "paths" })
  const seaLinks = s("g", { class: "sea-links" })
  for (const region of regions) {
    for (const other of region.neighbors) {
      const to = byId.get(other)
      if (!to || other < region.id) continue
      const line = { x1: region.x, y1: region.y, x2: to.x, y2: to.y }
      casing.append(s("line", { class: "edge-casing", ...line }))
      paths.append(s("line", { class: "edge", ...line }))
    }
    // A sea link is no path: a dashed line over the water, where boats (and only boats) cross.
    for (const other of region.sea ?? []) {
      const to = byId.get(other)
      if (!to || other < region.id || region.neighbors.includes(other)) continue
      seaLinks.append(s("line", { class: "edge-sea", x1: region.x, y1: region.y, x2: to.x, y2: to.y }))
    }
  }
  els.map.append(casing, paths, seaLinks)
  for (const region of regions) {
    const classes = ["region"]
    if (mine.has(region.id)) classes.push("own")
    if (region.id === selectedId) classes.push("sel")
    if (region.id === homelandId) classes.push("home")
    const claimed = region.color !== null
    const ink = claimed ? "#ffffff" : "#2b2418"
    const marks = region.marks
    const left = region.x - NODE_W / 2
    const right = region.x + NODE_W / 2
    const top = region.y - NODE_H / 2
    const bottom = region.y + NODE_H / 2
    // What the region has built stands on the land nearby, wherever the layout found room (see layoutPictures).
    const sprites = markSprites(region, spots)
    // A region with strong defences gets a black border just outside its coloured area.
    const ring: SVGElement[] = marks.fortified
      ? [s("rect", { class: "fortified", x: left - FORT_GAP, y: top - FORT_GAP, width: NODE_W + 2 * FORT_GAP, height: NODE_H + 2 * FORT_GAP, rx: 9 + FORT_GAP, fill: "none" })]
      : []
    const group = s(
      "g",
      { class: classes.join(" "), tabindex: 0, role: "button", "aria-label": `${region.name}, ${region.terrain}, ${region.ownerName ?? "unclaimed"}`, ...tipAttrs("region", region.id) },
      ...sprites,
      ...ring,
      s("rect", { x: region.x - NODE_W / 2, y: region.y - NODE_H / 2, width: NODE_W, height: NODE_H, rx: 9, fill: regionFill(defs, region, "#d9ceb2") }),
      s("text", { class: "rname", x: region.x, y: region.y - 8, "text-anchor": "middle", fill: ink }, region.name),
      s("text", { class: "rsub", x: region.x, y: region.y + 7, "text-anchor": "middle", fill: ink }, `${region.terrain} · #${region.id}`),
      s("text", { class: "rsub", x: region.x, y: region.y + 21, "text-anchor": "middle", fill: ink }, region.ownerName ?? "unclaimed"),
      ...heroMark(current, region, right - 4, top + 4, 15),
    )
    const choose = (): void => {
      selectedId = region.id
      selectedBoatId = null
      pickHomeland(current, region)
      render()
    }
    group.addEventListener("click", choose)
    group.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault()
        choose()
      }
    })
    els.map.append(group)
  }

  // Boats lie in the ocean beside the region they are off, drawn over the regions.
  for (const boat of current.map.boats) {
    const region = byId.get(boat.regionId)
    if (!region) continue
    const rect = spots.get(`boat:${boat.id}`)
    if (!rect) continue
    const cx = (rect.x1 + rect.x2) / 2
    const top = rect.y1
    const halo = s("ellipse", { class: "boat-halo", cx, cy: top + SPRITE.boat.h - 4, rx: SPRITE.boat.w / 2 + 6, ry: 8, fill: boat.color })
    const picture = s("image", { class: "boat-sprite", href: "img/boat.png", x: cx - SPRITE.boat.w / 2, y: top, width: SPRITE.boat.w, height: SPRITE.boat.h })
    const group = s(
      "g",
      {
        class: boat.id === selectedBoatId ? "boat sel" : "boat",
        tabindex: 0,
        role: "button",
        "aria-label": `${boat.name}, ${boat.ownerName}, off ${region.name}`,
        ...tipAttrs("boat", boat.id),
      },
      halo,
      picture,
      ...boatHeroMark(current, boat, cx + SPRITE.boat.w / 2, top + 4, 11),
    )
    const chooseBoat = (): void => {
      selectedBoatId = boat.id
      selectedId = boat.regionId
      render()
    }
    group.addEventListener("click", (event) => {
      event.stopPropagation()
      chooseBoat()
    })
    group.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault()
        chooseBoat()
      }
    })
    els.map.append(group)
  }

  // Start by showing the player's own land, or the middle of the map for spectators.
  const home = current.info?.ownRegions[0]
  els.zoomHome.hidden = !home
  if (!centred) {
    centred = true
    const target = home ? byId.get(home.id) : undefined
    centreOn(target ?? { x: view.x + view.w / 2, y: view.y + view.h / 2 })
  }
}

// ---- where the pictures go ---------------------------------------------------------------------------------------------
// Towns, castles and farmhouses stand on land, boats float on water, each close to its region, and none overlaps another
// picture or a region's box (see placement.ts). Spots are remembered while the map stays the same, so nothing shuffles
// when a region gains a castle; only the new picture finds room.

let spotSig = ""
let spotCache = new Map<string, { spec: string; rect: Rect }>()
let worldMaskCache: { geometry: WorldGeometry; mask: Mask } | null = null

/** The world map's land drawn once onto a hidden canvas, so any point can be asked whether it is land. */
function worldMask(geometry: WorldGeometry): Mask | null {
  if (worldMaskCache?.geometry === geometry) return worldMaskCache.mask
  const scale = 1
  const { x, y, w, h } = geometry.view
  const width = Math.ceil(w * scale)
  const height = Math.ceil(h * scale)
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext("2d", { willReadFrequently: true })
  if (!context) return null
  context.setTransform(scale, 0, 0, scale, -x * scale, -y * scale)
  // Land is the part that belongs to no region plus every region's own outline.
  // Each outline is also stroked as it is on the map, which closes the hairline seams between neighbouring regions.
  context.lineWidth = 1.2
  context.lineJoin = "round"
  const paint = (d: string): void => {
    const path = new Path2D(d)
    context.fill(path, "evenodd")
    context.stroke(path)
  }
  if (geometry.land) paint(geometry.land)
  for (const outline of geometry.regions) if (outline.path) paint(outline.path)
  const alpha = context.getImageData(0, 0, width, height).data
  const mask: Mask = {
    cover(px, py) {
      const ix = Math.floor((px - x) * scale)
      const iy = Math.floor((py - y) * scale)
      if (ix < 0 || iy < 0 || ix >= width || iy >= height) return 0
      return alpha[(iy * width + ix) * 4 + 3]! / 255
    },
  }
  worldMaskCache = { geometry, mask }
  return mask
}

/** The map area a region itself covers: its box and fortified ring, or on the world map its pin and name. */
function regionBody(region: RegionPublic, world: boolean): Rect {
  if (world) {
    const half = Math.max(PIN_R + FORT_GAP, ((region.short ?? region.name).length * 7.5) / 2)
    return { x1: region.x - half, y1: region.y - PIN_R - FORT_GAP, x2: region.x + half, y2: region.y + PIN_R + 20 }
  }
  return { x1: region.x - NODE_W / 2 - FORT_GAP, y1: region.y - NODE_H / 2 - FORT_GAP, x2: region.x + NODE_W / 2 + FORT_GAP, y2: region.y + NODE_H / 2 + FORT_GAP }
}

/** The direction from a region towards open water: away from the middle of its neighbours. */
function seaward(region: RegionPublic, byId: Map<number, RegionPublic>): number {
  const around = region.neighbors.map((id) => byId.get(id)).filter((item): item is RegionPublic => item !== undefined)
  if (around.length === 0) return Math.PI / 2
  const mx = around.reduce((sum, item) => sum + item.x, 0) / around.length
  const my = around.reduce((sum, item) => sum + item.y, 0) / around.length
  if (Math.hypot(region.x - mx, region.y - my) < 1e-6) return Math.PI / 2
  return Math.atan2(region.y - my, region.x - mx)
}

/** The rectangle of every picture on the map, by key ("village:3", "farmhouse:3", "castle:3", "boat:7"). */
function layoutPictures(current: StateMsg, world: boolean): Map<string, Rect> {
  const regions = current.map.regions
  const byId = new Map(regions.map((region) => [region.id, region]))
  const geometry = world ? worldGeometry : null
  const sig = `${current.map.kind}|${geometry ? "geo" : "nogeo"}|${regions.map((region) => `${region.id},${region.x},${region.y},${region.neighbors.join(".")}`).join(";")}`
  if (sig !== spotSig) {
    spotSig = sig
    spotCache = new Map()
  }
  const scale = world ? WORLD_SPRITE : 1
  const boatScale = world ? WORLD_BOAT : 1
  const requests: Request[] = []
  for (const kind of ["village", "farmhouse", "castle"] as const) {
    const angle = kind === "village" ? -Math.PI / 2 : kind === "farmhouse" ? Math.PI : 0
    for (const region of regions) {
      if (!region.marks[kind]) continue
      requests.push({ key: `${kind}:${region.id}`, ax: region.x, ay: region.y, w: SPRITE[kind].w * scale, h: SPRITE[kind].h * scale, water: false, angle })
    }
  }
  for (const boat of current.map.boats) {
    const region = byId.get(boat.regionId)
    if (!region) continue
    // The box holds the boat and the coloured halo under it.
    requests.push({
      key: `boat:${boat.id}`,
      ax: region.x,
      ay: region.y,
      w: SPRITE.boat.w * boatScale + (world ? 8 : 12),
      h: SPRITE.boat.h * boatScale + (world ? 3 : 4),
      water: true,
      angle: seaward(region, byId),
    })
  }
  const specOf = (request: Request): string => `${request.ax},${request.ay},${request.w},${request.h}`
  const kept = new Map<string, Rect>()
  for (const request of requests) {
    const old = spotCache.get(request.key)
    if (old && old.spec === specOf(request)) kept.set(request.key, old.rect)
  }
  let mask: Mask | null = null
  if (kept.size < requests.length) {
    mask = world ? (geometry ? worldMask(geometry) : null) : polygonMask(landFor(regions).map((patch) => patch.points))
  }
  const bounds: Rect = { x1: view.x, y1: view.y, x2: view.x + view.w, y2: view.y + view.h }
  const placed = placeAll(requests, mask, bounds, regions.map((region) => regionBody(region, world)), kept)
  const rects = placed.rects
  // A picture no spot could hold is still drawn, close to its region, rather than lost.
  for (const key of placed.unplaced) {
    const request = requests.find((item) => item.key === key)!
    const cx = request.ax + Math.cos(request.angle) * (request.w / 2 + 30)
    const cy = request.ay + Math.sin(request.angle) * (request.h / 2 + 30)
    rects.set(key, { x1: cx - request.w / 2, y1: cy - request.h / 2, x2: cx + request.w / 2, y2: cy + request.h / 2 })
  }
  spotCache = new Map(requests.map((request) => [request.key, { spec: specOf(request), rect: rects.get(request.key)! }]))
  return rects
}

/**
 * A star where a hero stands, in its nation's colour: your own, or one in a region you can see into. A hero away on an order
 * has no star.
 */
function heroMark(current: StateMsg, region: RegionPublic, cx: number, cy: number, r: number): SVGElement[] {
  const sheet = [...(current.info?.ownRegions ?? []), ...(current.info?.vassalRegions ?? []), ...(current.info?.borderRegions ?? [])].find((item) => item.id === region.id)
  if (!sheet?.hero) return []
  return [star(current.map.nations.find((nation) => nation.name === sheet.hero)?.color ?? "#888888", cx, cy, r)]
}

/** The star of a hero aboard a boat you can see into: your own, or one beside it. */
function boatHeroMark(current: StateMsg, boat: BoatPublic, cx: number, cy: number, r: number): SVGElement[] {
  const sheet = [...(current.info?.ownBoats ?? []), ...(current.info?.borderBoats ?? [])].find((item) => item.id === boat.id)
  return sheet?.hero ? [star(boat.color, cx, cy, r)] : []
}

function star(color: string, cx: number, cy: number, r: number): SVGElement {
  const points = Array.from({ length: 10 }, (_, i) => {
    const angle = -Math.PI / 2 + (i * Math.PI) / 5
    const reach = i % 2 === 0 ? r : r * 0.45
    return `${(cx + Math.cos(angle) * reach).toFixed(1)},${(cy + Math.sin(angle) * reach).toFixed(1)}`
  }).join(" ")
  return s("polygon", { class: "hero-mark", points, fill: color, ...tipAttrs("region-var", "hero") })
}

/** The town, castle and farmhouse pictures of a region, each with its own hover text. */
function markSprites(region: RegionPublic, spots: Map<string, Rect>): SVGElement[] {
  const out: SVGElement[] = []
  for (const kind of ["village", "farmhouse", "castle"] as const) {
    if (!region.marks[kind]) continue
    const rect = spots.get(`${kind}:${region.id}`)
    if (!rect) continue
    out.push(s("image", { class: `sprite ${kind}`, href: `img/${kind}.png`, x: rect.x1, y: rect.y1, width: rect.x2 - rect.x1, height: rect.y2 - rect.y1, ...tipAttrs("mark", `${kind}:${region.id}`) }))
  }
  return out
}
/** Before a nation is founded, the first unclaimed region the player clicks becomes their homeland. */
function pickHomeland(current: StateMsg, region: RegionPublic): void {
  if (current.info || current.homelandsOpen <= 0 || homelandId !== null) return
  if (current.flow.phase === "lobby" && current.flow.stage === "map") return
  if (region.ownerId !== null) {
    say(els.claimMsg, `${region.name} is held by ${region.ownerName ?? "another nation"}. Click an unclaimed region for your homeland.`, false)
    return
  }
  homelandId = region.id
  els.claimMsg.textContent = ""
}

/**
 * The card for a selected boat: what anyone can see, and for its owner what is aboard and the boat's orders. Below it
 * comes the card of the region the boat lies off, as if that region had been chosen, since the boat is there to see it.
 */
function renderSelectedBoat(current: StateMsg, boat: BoatPublic): void {
  appendBoatCard(current, boat)
  const region = current.map.regions.find((item) => item.id === boat.regionId)
  if (!region) return
  els.selected.append(h("div", { class: "selected-divider" }))
  appendRegionCard(current, region)
}

function appendBoatCard(current: StateMsg, boat: BoatPublic): void {
  const own = current.info?.ownBoats.find((item) => item.id === boat.id)
  const sheet = own ?? current.info?.borderBoats.find((item) => item.id === boat.id)
  const region = current.map.regions.find((item) => item.id === boat.regionId)
  const word = (key: string, label: string): HTMLElement => h("span", { class: "term", ...tipAttrs("region-var", key) }, label)
  els.selected.append(h("h2", { class: "tip-anchor", ...tipAttrs("region-var", "boat") }, boat.name))
  const facts: (Node | string)[][] = [
    ["Off ", region ? `${region.name} (region ${region.id})` : `region ${boat.regionId}`],
    [word("owner", "Owner"), `: ${boat.ownerName}`],
  ]
  if (sheet) {
    facts.push(
      [
        word("workers", "Workers"), ` ${sheet.workers}${sheet.fishing ? ` (+${sheet.fishing} fishing)` : ""}, `, word("soldiers", "soldiers"), ` ${sheet.soldiers}, `,
        word("farmers", "farmers"), ` ${sheet.farmers}`,
      ],
      ...(sheet.hero ? [[word("hero", "Hero"), own ? ": yours is aboard" : `: the hero of ${sheet.ownerName} is aboard`, ...knownAbilities(sheet.heroAbilities)]] : []),
      [word("training", "Training"), ` ${sheet.training}, `, word("health", "health"), ` ${sheet.health}, `, word("morale", "morale"), ` ${sheet.morale}`],
      [word("food", "Food"), ` ${sheet.food}, `, word("timber", "timber"), ` ${sheet.timber}, `, word("ore", "ore"), ` ${sheet.ore}, `, word("stone", "stone"), ` ${sheet.stone}`],
    )
    if (own) facts.push([own.assembling ? "Being assembled" : own.order ? `Busy: ${own.order}` : "Idle"])
    if (own?.unrest) facts.push([`Trouble aboard: ${own.unrest}`])
  } else {
    facts.push(["What is aboard shows only for your own boats and boats beside them."])
  }
  const line = h("p", { class: "facts" })
  facts.forEach((fact, index) => {
    if (index > 0) line.append(" · ")
    line.append(...fact)
  })
  els.selected.append(line)
  if (!own || current.flow.phase === "lobby") return
  const quick = (label: string, text: string): void => {
    const key = orderTipKey(text)
    const button = h("button", { type: "button", class: "small", ...(key ? tipAttrs("order", key) : {}) }, label)
    button.addEventListener("click", () => {
      els.cmd.value = text
      els.cmd.focus()
    })
    els.selected.append(button)
  }
  if (own.assembling || own.busy) return
  quick("Fish", `fish boat ${boat.id} with ${Math.max(1, Math.min(5, own.workers))} workers`)
  if (own.soldiers > 0 && own.unrest) quick("Quell", `quell boat ${boat.id} with ${Math.min(10, own.soldiers)} soldiers`)
  quick("Sail", `sail boat ${boat.id} to `)
  quick("Land", `land boat ${boat.id}`)
}

function renderSelected(current: StateMsg): void {
  els.selected.replaceChildren()
  const chosenBoat = selectedBoatId === null ? undefined : current.map.boats.find((item) => item.id === selectedBoatId)
  if (chosenBoat) return renderSelectedBoat(current, chosenBoat)
  const region = current.map.regions.find((item) => item.id === selectedId)
  if (!region) {
    els.selected.append(h("p", { class: "hint" }, "Select a region on the map."))
    return
  }
  appendRegionCard(current, region)
}

/** What can be seen of a region, the boats lying off it, and the commands that can be started from it. */
function appendRegionCard(current: StateMsg, region: StateMsg["map"]["regions"][number]): void {
  const sheet = [...(current.info?.ownRegions ?? []), ...(current.info?.vassalRegions ?? []), ...(current.info?.borderRegions ?? [])].find((item) => item.id === region.id)
  els.selected.append(h("h2", {}, `${region.name} (region ${region.id})`))
  // Each figure's name carries its hover text.
  const word = (key: string, label: string): HTMLElement => h("span", { class: "term", ...tipAttrs("region-var", key) }, label)
  const facts: (Node | string)[][] = [
    [word("terrain", "Terrain"), `: ${region.terrain}`],
    [word("owner", "Owner"), `: ${region.ownerName ?? "unclaimed"}${region.overlord ? ` (vassal of ${region.overlord.name})` : ""}`],
  ]
  if (sheet) {
    const harvest = sheet.harvestEvery ? ` (${sheet.harvestFood} food every ${sheet.harvestEvery} ticks, next in ${sheet.harvestIn})` : ""
    facts.push(
      [word("farmability", "Farmability"), ` ${sheet.farmabilityPct}`],
      [word("weather", `${sheet.temperature}° ${sheet.condition}`)],
      [
        word("workers", "Workers"), ` ${sheet.workers}, `, word("soldiers", "soldiers"), ` ${sheet.soldiers}, `, word("farmers", "farmers"), ` ${sheet.farmers}${harvest} (`,
        word("population", "population"), ` ${sheet.population} of ${sheet.popMax})`,
      ],
      ...(sheet.hero
        ? [[word("hero", "Hero"), sheet.hero === current.info?.status.name ? ": yours is here" : `: the hero of ${sheet.hero} is here`, ...knownAbilities(sheet.heroAbilities)]]
        : []),
      [word("training", "Training"), ` ${sheet.training}, `, word("defense", "defense"), ` ${sheet.defense}${sheet.heroDefense ? ` (+${sheet.heroDefense} from your hero)` : ""}, `, word("health", "health"), ` ${sheet.health}, `, word("morale", "morale"), ` ${sheet.morale}`],
      [word("food", "Food"), ` ${sheet.food}, `, word("timber", "timber"), ` ${sheet.timber}, `, word("ore", "ore"), ` ${sheet.ore}, `, word("stone", "stone"), ` ${sheet.stone}`],
    )
  }
  const line = h("p", { class: "facts" })
  facts.forEach((fact, index) => {
    if (index > 0) line.append(" · ")
    line.append(...fact)
  })
  els.selected.append(line)

  // Boats lying off this shore are listed here too, and can be chosen from the list.
  const lying = current.map.boats.filter((boat) => boat.regionId === region.id)
  for (const boat of lying) {
    const button = h("button", { type: "button", class: "small boat-pick", ...tipAttrs("boat", boat.id) }, `${boat.name} (${boat.ownerName})`)
    button.addEventListener("click", () => {
      selectedBoatId = boat.id
      render()
    })
    els.selected.append(button)
  }
  for (const sheet of current.info?.ownBoats ?? []) {
    if (sheet.regionId === region.id && sheet.assembling) els.selected.append(h("p", { class: "hint" }, `${sheet.name} is being assembled here.`))
  }

  const me = current.info?.status.nationId
  if (!me || current.flow.phase === "lobby") return // orders open when the game starts
  const fill = (text: string): void => {
    els.cmd.value = text
    els.cmd.focus()
  }
  const quick = (label: string, text: string): void => {
    const key = orderTipKey(text)
    const button = h("button", { type: "button", class: "small", ...(key ? tipAttrs("order", key) : {}) }, label)
    button.addEventListener("click", () => fill(text))
    els.selected.append(button)
  }
  const myStatus = current.info?.status
  // The hero, while it is free to take an order.
  const myHero = myStatus?.hero && !myStatus.hero.order && !myStatus.hero.boat ? myStatus.hero : null
  // A victor commands its vassals' regions as its own.
  const commanded = region.ownerId === me || (current.info?.vassalRegions.some((item) => item.id === region.id) ?? false)
  if (commanded) {
    quick("Develop", `develop farm at ${region.name} with 5 workers`)
    quick("Mine", `mine ore at ${region.name} with 5 workers`)
    if (!myStatus?.overlord) quick("Enlist", `enlist 5 workers at ${region.name}`)
    const mine = [...(current.info?.ownRegions ?? []), ...(current.info?.vassalRegions ?? [])].find((item) => item.id === region.id)
    if (mine && mine.soldiers > 0) quick("Quell", `quell ${Math.min(10, mine.soldiers)} soldiers at ${region.name}`)
    quick("Settle", `settle 5 workers at ${region.name}`)
    quick("Train", `train ${region.name} with 10 ore and 5 workers`)
    quick("Expand", `expand ${region.name} with 10 timber and 5 workers`)
    quick("Bolster", `bolster ${region.name} with 10 stone and 5 workers`)
    quick("Move from here", `move 5 workers from ${region.name} to `)
    if (myHero && myHero.regionId === region.id) quick("Move hero", "move hero to ")
    else if (myHero) quick("Move hero here", `move hero to ${region.name}`)
    // A vassal in revolt can still be talked round.
    if (region.ownerName && myStatus?.rebels.includes(region.ownerName)) quick("Declare peace", `declare peace with ${region.ownerName}`)
    quick("Trade", `trade 100 wealth for food at ${region.name}`)
    if (region.terrain === "coast") {
      // Where a boat of yours already lies, the same order loads more onto it.
      const moored = current.info?.ownBoats.some((item) => item.regionId === region.id && !item.assembling)
      if (moored) quick("Load boat", `assemble boat at ${region.name} with 10 food`)
      else quick("Assemble boat", `assemble boat at ${region.name} with 5 workers, 2 soldiers and 10 food`)
      if (myHero?.regionId === region.id) quick("Hero aboard boat", moored ? `assemble boat at ${region.name} with hero` : `assemble boat at ${region.name} with 5 workers, 2 soldiers, 10 food and hero`)
    }
  } else {
    const status = current.info?.status
    // A vassal's land stands with its victor: war, peace and alliances are with the victor.
    const stands = region.overlord?.name ?? region.ownerName
    const atWarWith = stands !== null && (status?.wars.some((item) => item.name === stands) ?? false)
    const alliedWith = stands !== null && (status?.alliances.some((item) => item.name === stands) ?? false)
    const isVassal = status?.overlord != null
    // Unclaimed land can be attacked at any time; another nation's only once war is declared on it. A vassal cannot attack at all.
    if (!isVassal && (region.ownerName === null || atWarWith)) {
      quick("Attack", `attack ${region.name} with 10 soldiers`)
      // With the hero go soldiers from where it stands.
      if (myHero) {
        const guard = [...(current.info?.ownRegions ?? []), ...(current.info?.vassalRegions ?? [])].find((item) => item.id === myHero.regionId)?.soldiers ?? 0
        quick("Attack with hero", `attack ${region.name} with ${guard > 0 ? `${Math.min(10, guard)} soldiers and hero` : "hero"}`)
      }
    }
    // The one thing a vassal may declare is war on its victor.
    if (isVassal && region.ownerName === status?.overlord) quick("Declare war", `declare war on ${status.overlord}`)
    if (stands && status && !isVassal) {
      const lordIsBot = current.map.nations.find((item) => item.id === (region.overlord?.id ?? region.ownerId))?.isBot ?? false
      if (atWarWith) {
        quick("Declare peace", `declare peace with ${stands}`)
        if (!lordIsBot) quick("Declare surrender", `declare surrender to ${stands}`)
      } else quick("Declare war", `declare war on ${stands}`)
      if (!alliedWith) quick("Declare alliance", `declare alliance with ${stands} for 100 ticks`)
    }
    // An ally's land can be sent goods, from any region of yours with a route through friendly land.
    const source = current.info?.ownRegions[0]
    if (source && region.ownerName && current.info?.status.alliances.some((item) => item.name === stands)) {
      quick("Send food here", `move 10 food from ${source.name} to ${region.name}`)
    }
  }
}

function renderEnding(current: StateMsg): void {
  const ending = current.ending
  els.ending.hidden = ending === null
  els.ending.classList.toggle("won", ending?.won === true)
  els.cmdForm.hidden = ending !== null || current.flow.phase === "lobby"
  els.taxForm.hidden = els.cmdForm.hidden
  els.taxNote.hidden = els.cmdForm.hidden
  if (!ending) return
  if (ending.won) {
    els.endingTitle.textContent = "Victory!"
    els.endingText.textContent =
      ending.reason === "last-standing"
        ? "Every other nation has fallen. Yours is the last one standing."
        : "Every surviving nation stands allied, and yours is the wealthiest of them."
  } else {
    els.endingTitle.textContent = "The game has ended"
    els.endingText.textContent =
      ending.reason === "last-standing" ? "Only one nation still holds land." : "Every surviving nation is allied with every other."
  }
}

function renderRequests(current: StateMsg): void {
  const requests = current.ending ? [] : (current.info?.status.allianceRequests ?? [])
  els.requests.hidden = requests.length === 0
  els.requestList.replaceChildren(
    ...requests.map((request) => {
      const reply = (accept: boolean): void => {
        send({ type: "alliance", requestId: request.id, accept })
      }
      const accept = h("button", { type: "button" }, "Accept")
      const decline = h("button", { type: "button" }, "Decline")
      accept.addEventListener("click", () => reply(true))
      decline.addEventListener("click", () => reply(false))
      const holds = `They hold ${request.fromRegions} region${request.fromRegions === 1 ? "" : "s"} and ${request.fromWealth} wealth.`
      if (request.kind === "surrender") {
        return h(
          "div",
          { class: "request" },
          h("p", {}, h("strong", {}, request.fromName), ` offers to surrender to you. ${holds}`),
          h("p", { class: "effects" }, `Accepting ends your war and makes them your vassal: half of their wealth comes to you at once, they keep their land, and they stand where you stand in war, peace and alliance. Morale in all their regions becomes the median of yours. They can no longer enlist, attack or declare anything but war on you (after two such declarations, at least 40 ticks apart and with no peace between, they are free and at war with you), half of what they earn is yours, and you may give orders in their regions. Their land does not count towards your skill or your regions. Declining keeps the war on, and they cannot offer again for a while. Answer by tick ${request.expiresTick}.`),
          h("div", { class: "actions" }, accept, decline),
        )
      }
      if (request.kind === "peace" && request.fromName === current.info?.status.overlord) {
        return h(
          "div",
          { class: "request" },
          h("p", {}, h("strong", {}, request.fromName), `, your victor, offers peace. ${holds}`),
          h("p", { class: "effects" }, `Accepting ends your revolt: you stay their vassal, and the declarations of war you have made on them no longer count. Declining keeps your count, and they cannot offer again for a while. Answer by tick ${request.expiresTick}.`),
          h("div", { class: "actions" }, accept, decline),
        )
      }
      if (request.kind === "peace") {
        return h(
          "div",
          { class: "request" },
          h("p", {}, h("strong", {}, request.fromName), ` offers peace. ${holds}`),
          h("p", { class: "effects" }, `Accepting ends your war: neither side can attack the other's land, and attacks on the march are called off. No alliance comes with it. Declining keeps the war on, and they cannot offer again for a while. Answer by tick ${request.expiresTick}.`),
          h("div", { class: "actions" }, accept, decline),
        )
      }
      return h(
        "div",
        { class: "request" },
        h("p", {}, h("strong", {}, request.fromName), ` proposes an alliance. ${holds}`),
        h("p", { class: "effects" }, `The alliance would last ${request.lengthTicks} ticks from the moment you accept, and would end any war between you. Declining changes nothing, but they cannot ask again for a while. Answer by tick ${request.expiresTick}.`),
        h("div", { class: "actions" }, accept, decline),
      )
    }),
  )
}

function renderPanel(current: StateMsg): void {
  renderEnding(current)
  renderRequests(current)
  renderOffers(current)
  const info = current.info
  els.claim.hidden = info !== null || current.ending !== null
  els.game.hidden = info === null
  if (!info) {
    // During the map vote nobody can found a nation: the map may still change.
    if (current.flow.phase === "lobby" && current.flow.stage === "map") {
      homelandId = null
      els.claimNote.textContent = "Nations are founded once the map vote closes. Vote on the map in the lobby card."
      els.claimForm.hidden = true
      els.claimChoice.hidden = true
      return
    }
    const open = current.homelandsOpen
    els.claimNote.textContent =
      open > 0 ? `${open} of ${current.homelandsTotal} homelands are still open.` : "Every homeland has been claimed. You may watch the world unfold."
    els.claimForm.hidden = open === 0
    const home = current.map.regions.find((region) => region.id === homelandId)
    els.claimChoice.hidden = open === 0
    els.claimChoice.className = home ? "choice set" : "choice"
    if (home) {
      const repick = h("button", { type: "button", class: "small" }, "Pick again")
      repick.addEventListener("click", () => {
        homelandId = null
        render()
      })
      els.claimChoice.replaceChildren(
        h("span", {}, "Homeland: ", h("strong", {}, home.name), ` (${home.terrain}, region ${home.id}) `),
        repick,
      )
    } else {
      els.claimChoice.replaceChildren(h("span", {}, "Click an unclaimed region on the map to choose your homeland."))
    }
    els.claimSubmit.disabled = !home
    return
  }

  const status = info.status
  els.nationName.textContent = status.name
  els.wealth.replaceChildren(h("dl", { class: "stats" }, ...pairs([["Wealth", String(status.wealth)]])))
  // The tax box is not rebuilt each tick, so a rate being typed is left alone; it follows the server when not focused.
  if (document.activeElement !== els.tax) els.tax.value = String(status.economy.tax)
  els.taxNote.textContent = taxSummary(status.economy)
  els.status.replaceChildren(
    h(
      "dl",
      { class: "stats" },
      ...pairs([
        ["Skill", `${status.skill} (${status.maxActions} actions at once)`],
        ["Actions in progress", `${status.slotsUsed} / ${status.maxActions}`],
        ["Regions", String(status.regions)],
        ["Population", String(status.population)],
        ["Hero", heroLine(status.hero)],
        ...(status.hero?.abilities.length ? ([["Abilities", abilityList(status.hero.abilities)]] as [string, Node][]) : []),
        ...(status.overlord ? ([["Vassal of", `${status.overlord} (half of your earnings go to them${status.revolt?.declared ? `; war declared on them ${status.revolt.declared} of ${status.revolt.needed} times` : ""})`]] as [string, string][]) : []),
        ...(status.vassals.length ? ([["Vassals", status.vassals.map((name) => (status.rebels.includes(name) ? `${name} (in revolt)` : name)).join(", ")]] as [string, string][]) : []),
        ["Alliances", status.alliances.length ? status.alliances.map((item) => `${item.name} (until tick ${item.endsTick})`).join(", ") : "none"],
        ["Wars", status.wars.length ? status.wars.map((item) => `${item.name} (since tick ${item.sinceTick}${item.declaredByUs ? ", declared by you" : ""})`).join(", ") : "none"],
        ...(status.proposals.length ? ([["Proposals sent", status.proposals.map((item) => `${item.kind === "peace" ? "peace to" : item.kind === "surrender" ? "surrender to" : "alliance to"} ${item.toName} (answer due tick ${item.expiresTick})`).join(", ")]] as [string, string][]) : []),
        ["Conflicts", info.conflicts.length ? info.conflicts.map((item) => `${item.kind} in ${item.regionName} (${item.intensity})`).join("; ") : "none"],
      ]),
    ),
    ...(status.orders.length
      ? [h("p", {}, "In progress:"), h("ul", { class: "orders" }, ...status.orders.map(orderItem))]
      : [h("p", { class: "hint" }, "No orders in progress.")]),
  )
  els.cmd.placeholder = `develop farm at ${info.ownRegions[0]?.name ?? "Region"} with 10 workers`
  if (els.help.childElementCount === 0) els.help.append(
      ...HELP.map((group) => h("details", { class: "help-group" },
        h("summary", {}, group.title),
        h("ul", {}, ...group.lines.map((line) => {
          const key = orderTipKey(line)
          // The order's name in bold: "declare war", "sail boat", or the first word.
          const name = /^(?:declare (?:war|peace|alliance|surrender)|(?:quell|assemble|fish|sail|land) boat|\S+)/.exec(line)?.[0] ?? ""
          return h("li", key ? tipAttrs("order", key) : {}, h("strong", {}, name), line.slice(name.length))
        })),
      )),
    )
  els.own.replaceChildren(table(info.ownRegions, false))
  // A victor sees its vassals' regions too, since it may give orders in them.
  els.vassalTitle.hidden = info.vassalRegions.length === 0
  els.vassal.hidden = info.vassalRegions.length === 0
  els.vassal.replaceChildren(...(info.vassalRegions.length ? [table(info.vassalRegions, true)] : []))
  els.border.replaceChildren(info.borderRegions.length ? table(info.borderRegions, true) : h("p", { class: "hint" }, "None."))
}

/**
 * One order in progress, with a cross to cancel it. The cross must be clicked twice, like the admin reset, because a
 * cancelled order gives nothing back that it has already used. An order that has been cancelled but still fills its slot
 * is struck through until it is called off.
 */
function orderItem(order: StatusView["orders"][number]): HTMLElement {
  const key = orderTipKey(order.text)
  const text = `${order.text}, done at tick ${order.resolvesAtTick}`
  if (order.cancelAtTick !== null) {
    return h("li", { class: "cancelling" }, h("s", key ? tipAttrs("order", key) : {}, text), h("span", { class: "cancel-note" }, ` cancelled on tick ${order.cancelAtTick}`))
  }
  const armed = cancelArmed?.id === order.id
  const button = h(
    "button",
    {
      type: "button",
      class: armed ? "cancel-order confirm" : "cancel-order",
      "aria-label": armed ? "Click again to cancel the command" : "Cancel command",
      ...tipAttrs("cancel", "order"),
      ...(order.cancellable ? {} : { disabled: "" }),
    },
    armed ? "Cancel it?" : "×",
  )
  button.addEventListener("click", () => {
    if (cancelArmed?.id === order.id) {
      disarmCancel()
      send({ type: "cancel", orderId: order.id })
      return
    }
    disarmCancel()
    cancelArmed = { id: order.id, timer: window.setTimeout(() => { disarmCancel(); if (state) renderPanel(state) }, 8000) }
    if (state) renderPanel(state)
  })
  return h("li", {}, h("span", key ? tipAttrs("order", key) : {}, text), " ", button)
}

/** The names of a hero's abilities, each with what it does as hover text. */
function abilityList(abilities: AbilityView[]): HTMLElement {
  const list = h("span", {})
  abilities.forEach((ability, index) => list.append(...(index ? [", "] : []), h("span", { class: "term", ...tipAttrs("ability", `${ability.name}|${ability.text}`) }, ability.name)))
  return list
}

function knownAbilities(abilities: AbilityView[] | undefined): (Node | string)[] {
  if (!abilities) return []
  return abilities.length ? [" (", abilityList(abilities), ")"] : [" (no abilities)"]
}

/** The card that lets the player choose what its hero learns from its dealings with other nations. */
function renderOffers(current: StateMsg): void {
  const offers = current.ending ? [] : (current.info?.status.hero?.offers ?? [])
  els.offers.hidden = offers.length === 0
  els.offerList.replaceChildren(
    ...offers.map((offer) => {
      const both = offer.picks >= offer.options.length && offer.options.length > 1
      return h(
        "div",
        { class: "request" },
        h("p", {}, "From your dealings with ", h("strong", {}, offer.nationName), offer.options.length === 1 ? ", the ability left:" : both ? ", you may take both, one at a time:" : ", choose one:"),
        ...offer.options.map((ability) => {
          const take = h("button", { type: "button" }, ability.name)
          take.addEventListener("click", () => send({ type: "ability", nationId: offer.nationId, ability: ability.id }))
          return h("div", { class: "ability-choice" }, take, h("span", { class: "effects" }, ability.text))
        }),
      )
    }),
  )
}

function heroLine(hero: StatusView["hero"]): string {
  if (!hero) return "none (a lost hero never returns)"
  if (hero.boat) return `power ${hero.power}, aboard ${hero.boat} off ${hero.regionName}`
  return `power ${hero.power}, ${hero.order ? `away from ${hero.regionName}: ${hero.order}` : `in ${hero.regionName}`}`
}

let cancelArmed: { id: string; timer: number } | null = null
function disarmCancel(): void {
  if (cancelArmed) window.clearTimeout(cancelArmed.timer)
  cancelArmed = null
}

function taxSummary(economy: StatusView["economy"]): string {
  const morale = economy.moraleLoss > 0 ? `-${economy.moraleLoss} morale per region` : economy.moraleLoss < 0 ? `+${-economy.moraleLoss} morale per region` : "no morale change"
  const tribute = economy.tribute > 0 ? `, ${economy.tribute} of it to your victor` : ""
  return `Each tick: +${economy.income} from taxes${tribute}, -${economy.upkeep} upkeep, ${morale}.`
}

function pairs(rows: [string, string | Node][]): HTMLElement[] {
  return rows.flatMap(([label, value]) => [h("dt", Object.hasOwn(NATION_TIPS, label) ? { class: "term", ...tipAttrs("nation", label) } : {}, label), h("dd", {}, value)])
}

function table(rows: RegionSheet[], showOwner: boolean): HTMLElement {
  const cells: Record<string, (row: RegionSheet) => string> = {
    Region: (row) => `${row.name} (${row.id})`,
    Owner: (row) => row.owner,
    Wkr: (row) => String(row.workers),
    Sol: (row) => String(row.soldiers),
    Frm: (row) => String(row.farmers),
    Pop: (row) => `${row.population}/${row.popMax}`,
    Trn: (row) => String(row.training),
    Def: (row) => String(row.defense),
    HP: (row) => String(row.health),
    Mor: (row) => String(row.morale),
    Food: (row) => String(row.food),
    Tim: (row) => String(row.timber),
    Ore: (row) => String(row.ore),
    Stn: (row) => String(row.stone),
    Wx: (row) => `${row.temperature}° ${row.condition}`,
  }
  const columns = TABLE_COLUMNS.filter((column) => showOwner || column.label !== "Owner")
  return h(
    "table",
    {},
    h("thead", {}, h("tr", {}, ...columns.map((column) => h("th", { class: "term", ...tipAttrs("region-var", column.tip) }, column.label)))),
    h("tbody", {}, ...rows.map((row) => h("tr", {}, ...columns.map((column) => h("td", {}, cells[column.label]!(row)))))),
  )
}

const PAST_WORDS = { finished: "finished", cancelled: "cancelled", interrupted: "stopped" } as const

/** One finished command, laid out like the "In progress" line of the nation card. */
function pastItem(past: StatusView["history"][number]): HTMLElement {
  const key = orderTipKey(past.text)
  const text = h("span", key ? tipAttrs("order", key) : {}, past.text)
  const body = past.outcome === "finished" ? text : h("s", key ? tipAttrs("order", key) : {}, past.text)
  const how = h("span", { class: "how" }, `${PAST_WORDS[past.outcome]} on tick ${past.endedTick}, begun on tick ${past.startedTick}`)
  return h("li", { class: "past" }, h("span", { class: "tick" }, `t${past.endedTick}`), body, how)
}

/** An event's words, with every region named in them turned into a button that brings the map to it. */
function withPlaces(text: string, current: StateMsg): (string | HTMLElement)[] {
  return splitPlaces(text, current.map.regions, current.map.nations).map((part) => {
    if (typeof part === "string") return part
    const link = h("button", { type: "button", class: "place", title: `Show ${part.name} on the map` }, part.name)
    link.addEventListener("click", () => {
      const region = state?.map.regions.find((item) => item.id === part.regionId)
      if (region) glideTo(region, true)
    })
    return link
  })
}

function renderLog(current: StateMsg): void {
  const status = current.info?.status ?? null
  // Spectators and players who have not founded a nation have no commands to look back on.
  if (!status) chronicleTab = "events"
  const past = chronicleTab === "past"
  els.tabEvents.setAttribute("aria-selected", String(!past))
  els.tabPast.setAttribute("aria-selected", String(past))
  els.tabPast.disabled = status === null
  if (past && status) {
    // The newest is at the top and the oldest at the bottom.
    els.log.replaceChildren(...(status.history.length ? status.history.map(pastItem) : [h("li", { class: "empty" }, "No command has finished yet.")]))
    return
  }
  const items = [...current.log].reverse().map((entry) => {
    const li = h("li", { class: entry.audience === "public" ? "" : "private" }, h("span", { class: "tick" }, `t${entry.tick}`), ...withPlaces(entry.text, current))
    if (entry.narration) li.append(h("em", {}, ...withPlaces(entry.narration, current)))
    return li
  })
  els.log.replaceChildren(...items)
}

function chooseChronicleTab(tab: "events" | "past"): void {
  chronicleTab = tab
  els.log.scrollTop = 0
  if (state) renderLog(state)
}
els.tabEvents.addEventListener("click", () => chooseChronicleTab("events"))
els.tabPast.addEventListener("click", () => chooseChronicleTab("past"))

/** "5m 03s", or "2h 05m" for longer. */
function leftText(ms: number): string {
  const total = Math.ceil(Math.max(0, ms) / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const pad = (n: number): string => String(n).padStart(2, "0")
  return hours > 0 ? `${hours}h ${pad(minutes)}m` : `${minutes}m ${pad(seconds)}s`
}

/** "one tick an hour", "one tick every 45 seconds". */
function paceText(seconds: number): string {
  if (seconds % 3600 === 0) return seconds === 3600 ? "one tick an hour" : `one tick every ${seconds / 3600} hours`
  if (seconds % 60 === 0) return seconds === 60 ? "one tick a minute" : `one tick every ${seconds / 60} minutes`
  return `one tick every ${seconds} seconds`
}

/** The voting card at the top right. It is there only while the lobby is open. */
function renderLobby(current: StateMsg): void {
  const flow = current.flow
  const open = flow.phase === "lobby" && current.ending === null
  els.lobby.hidden = !open
  if (!open) return
  els.lobbyStart.hidden = true
  if (flow.stage === "map") return renderMapVote(current)
  els.lobbyTitle.textContent = "Choose a game mode"
  const claimed = current.info !== null
  els.lobbyNote.textContent = claimed
    ? "Vote on how fast this game runs. The most votes wins; a tie goes to the mode that got there first, and with no votes the game is Classic."
    : "Found a nation and pick a homeland on the map first. Only nations can vote."
  els.lobbyModes.replaceChildren(
    ...flow.modes.map((mode) => {
      const votes = flow.votes[mode.id] ?? 0
      const button = h(
        "button",
        { type: "button", class: flow.myVote === mode.id ? "mode chosen" : "mode", ...tipAttrs("mode", mode.id), ...(claimed ? {} : { disabled: "" }) },
        h("strong", {}, mode.label),
        h("span", { class: "pace" }, mode.escalates ? `${paceText(mode.tickSeconds)}, slowing as nations grow` : paceText(mode.tickSeconds)),
        h("span", { class: "count" }, `${votes} vote${votes === 1 ? "" : "s"}`),
      )
      button.addEventListener("click", () => {
        awaitingVote = true
        send({ type: "vote", mode: mode.id })
      })
      return button
    }),
  )
  els.lobbyClear.hidden = flow.myVote === null
  renderClock()
}

/** "5 minutes", "90 seconds": how long a vote lasts, for the lobby text. */
function lastsText(seconds: number): string {
  if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60} minute${seconds === 60 ? "" : "s"}`
  return `${seconds} second${seconds === 1 ? "" : "s"}`
}

/** The first stage of the lobby: everyone present votes on the map. Nobody can found a nation until it closes. */
function renderMapVote(current: StateMsg): void {
  const flow = current.flow
  els.lobbyStart.hidden = flow.started
  if (!flow.started) {
    els.lobbyTitle.textContent = "Start the game"
    els.lobbyNote.textContent =
      `Nothing is decided yet. Anyone here can press Start to open the voting, which lasts ${lastsText(flow.voteSeconds)}: first the map, then, once nations are founded, the game's speed.`
    els.lobbyModes.replaceChildren()
    els.lobbyClear.hidden = true
    renderClock()
    return
  }
  els.lobbyTitle.textContent = "Choose the map"
  els.lobbyNote.textContent =
    "Vote on the map for this game: a randomly made landmass, or the real world in 55 regions with real populations. The most votes wins; a tie goes to the map that got there first, and with no votes at all the game is a toss-up between the two. Nations are founded once this vote closes, and then you vote on the game's speed."
  els.lobbyModes.replaceChildren(
    ...flow.maps.map((map) => {
      const votes = flow.mapVotes[map.id] ?? 0
      const button = h(
        "button",
        { type: "button", class: flow.myMapVote === map.id ? "mode chosen" : "mode", ...tipAttrs("mode", `map-${map.id}`) },
        h("strong", {}, map.label),
        h("span", { class: "pace" }, map.id === "world" ? "55 real regions" : "20 to 100 regions"),
        h("span", { class: "count" }, `${votes} vote${votes === 1 ? "" : "s"}`),
      )
      button.addEventListener("click", () => {
        awaitingVote = true
        send({ type: "map-vote", map: map.id })
      })
      return button
    }),
  )
  els.lobbyClear.hidden = flow.myMapVote === null
  renderClock()
}

function renderClock(): void {
  if (!state) return
  const now = Date.now() + clockOffset
  const flow = state.flow
  const lobby = flow.phase === "lobby" && state.ending === null
  if (lobby) {
    const closes = flow.lobbyEndsAt === null ? null : leftText(flow.lobbyEndsAt - now)
    const what = flow.stage === "map" ? "map vote" : "speed vote"
    els.clock.textContent = closes === null ? (flow.stage === "map" ? "Lobby · waiting for someone to press Start" : "Lobby · waiting for the first nation") : `Lobby · ${what} closes in ${closes}`
    els.lobbyTimer.textContent =
      closes === null
        ? flow.stage === "map"
          ? `The map vote opens when someone presses Start, and lasts ${lastsText(flow.voteSeconds)}.`
          : `The speed vote waits for the first nation to be founded, and then lasts ${lastsText(flow.voteSeconds)}.`
        : `The ${what} closes in ${closes}.`
  } else if (state.ending) {
    els.clock.textContent = `Tick ${state.tick} · game over`
  } else {
    els.clock.textContent = state.nextTickAt === null ? `Tick ${state.tick}` : `Tick ${state.tick} · next in ${leftText(state.nextTickAt - now)}`
  }
  els.endingNext.textContent = flow.rematchAt === null ? "" : `A new lobby opens in ${leftText(flow.rematchAt - now)}.`
}

els.lobbyStart.addEventListener("click", () => send({ type: "start" }))

els.lobbyClear.addEventListener("click", () => {
  awaitingVote = true
  if (state?.flow.stage === "map") send({ type: "map-vote", map: null })
  else send({ type: "vote", mode: null })
})

// ---- input ----------------------------------------------------------------
els.claimForm.addEventListener("submit", (event) => {
  event.preventDefault()
  els.claimMsg.textContent = ""
  if (homelandId === null) {
    say(els.claimMsg, "Click an unclaimed region on the map to choose your homeland first.", false)
    return
  }
  send({ type: "claim", name: els.claimName.value, invite: els.claimInvite.value, regionId: homelandId })
})

/** The admin's skip button is there only while the lobby is, and says what pressing it will do. */
function renderAdminSkip(current: StateMsg): void {
  els.adminSkip.hidden = current.flow.phase !== "lobby" || current.ending !== null
  els.adminSkip.textContent = current.flow.stage === "map" ? "Skip to the speed vote" : "Skip and start the game"
}
els.adminSkip.addEventListener("click", () => {
  if (!state || !requireSignIn()) return
  disarmAdmin()
  els.adminMsg.textContent = ""
  send({ type: "admin", action: "skip", stage: state.flow.stage })
})

// Admin: sign in once with the password; every other control then works without it.
let adminSignedIn = false
/** Held in memory only, never stored, to sign in again after a dropped connection. */
let adminPassword: string | null = null
let passwordTried: string | null = null
function signIn(): void {
  const given = els.adminKey.value
  if (adminSignedIn) {
    els.adminKey.value = ""
    say(els.adminAuthMsg, "Already signed in.", true)
    return
  }
  if (!given) {
    say(els.adminAuthMsg, "Password rejected.", false)
    return
  }
  passwordTried = given
  send({ type: "admin", action: "login", key: given })
}
function requireSignIn(): boolean {
  if (adminSignedIn) return true
  say(els.adminMsg, "Sign in first: type the password and press Enter.", false)
  return false
}
// Within the admin card Enter does one thing: it submits the password. It never presses a button or sends another field,
// so a button left in focus cannot be set off again by a stray keypress.
els.admin.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return
  event.preventDefault()
  if (event.target === els.adminKey && !event.repeat && !event.isComposing) signIn()
})

function hideClickLog(): void {
  els.adminClickLog.hidden = true
  els.adminClickLog.replaceChildren()
  els.adminClicksHide.hidden = true
  els.adminClicksShow.textContent = "Show click log"
}
/** One fold for each nation, in the order the server sorted them; folds left open stay open on a refresh. */
function renderClickLog(groups: ClickGroup[]): void {
  const open = new Set(Array.from(els.adminClickLog.querySelectorAll("details[open]")).map((item) => item.getAttribute("data-nation")))
  const folds = groups.map((group) => {
    const name = group.nation ?? "No nation"
    const summary = `${name} · ${group.entries.length} entr${group.entries.length === 1 ? "y" : "ies"}`
    const rows = group.entries.map((entry) =>
      h("li", {}, h("time", { datetime: new Date(entry.at).toISOString() }, new Date(entry.at).toLocaleString()), `${entry.what}${entry.admin ? " (admin)" : ""}`),
    )
    const fold = h("details", { "data-nation": group.nation ?? "" }, h("summary", {}, summary), h("ol", {}, ...rows))
    fold.open = open.has(group.nation ?? "")
    return fold
  })
  els.adminClickLog.replaceChildren(...(folds.length ? folds : [h("p", { class: "hint" }, "Nothing has been logged yet.")]))
  els.adminClickLog.hidden = false
  els.adminClicksHide.hidden = false
  els.adminClicksShow.textContent = "Refresh click log"
}
els.adminClicksShow.addEventListener("click", () => {
  if (requireSignIn()) send({ type: "admin", action: "clicks" })
})
els.adminClicksHide.addEventListener("click", hideClickLog)

/** What a click landed on, in a few words. Names of controls and places only: never anything a visitor has typed. */
function clickedThing(target: Element): string | null {
  const spot = target.closest('[data-tip-kind="region"], [data-tip-kind="boat"]')
  if (spot?.closest("#map")) {
    const id = Number(spot.getAttribute("data-tip-key"))
    if (spot.getAttribute("data-tip-kind") === "boat") return `map: Boat ${id}`
    return `map: ${state?.map.regions.find((region) => region.id === id)?.name ?? `region ${id}`}`
  }
  const field = target.closest("input, select, textarea")
  if (field) return `field: ${field.getAttribute("aria-label") ?? field.id}`
  const control = target.closest('button, a, summary, [role="button"]')
  if (control) {
    const label = (control.getAttribute("aria-label") ?? control.textContent ?? "").replace(/\s+/g, " ").trim()
    return `button: ${(label || control.getAttribute("title") || control.id || "unnamed").slice(0, 60)}`
  }
  // A click on a label is followed by one on its field, which is the one worth keeping.
  if (target.closest("label")) return null
  return `page: ${target.closest("[id]")?.id ?? "background"}`
}
function logPress(target: Element): void {
  const what = clickedThing(target)
  if (what !== null) send({ type: "click", what })
}
// Both are caught on the way down, before any handler redraws the thing that was pressed.
document.addEventListener(
  "click",
  (event) => {
    // The click that ends a drag of the map picks nothing, so it is not logged.
    if (!suppressClick && event.target instanceof Element) logPress(event.target)
  },
  { capture: true },
)
// The map's regions and boats are buttons drawn in the picture: Enter or Space presses them without any click event.
document.addEventListener(
  "keydown",
  (event) => {
    if ((event.key !== "Enter" && event.key !== " ") || event.repeat || !(event.target instanceof SVGElement)) return
    if (event.target.getAttribute("role") === "button") logPress(event.target)
  },
  { capture: true },
)

// Admin: removing or banning a player. Both remove a nation, which cannot be undone, so each button is clicked twice.
let removeArmed: number | null = null
let removeArmedFor: "remove" | "ban" | null = null
let removeChoices = ""
function disarmRemove(): void {
  if (removeArmed !== null) window.clearTimeout(removeArmed)
  removeArmed = null
  removeArmedFor = null
  els.adminRemove.textContent = "Remove nation"
  els.adminBan.textContent = "Ban player"
  els.adminRemove.classList.remove("confirm")
  els.adminBan.classList.remove("confirm")
}
/** Lists the players' nations (never the bots') for the admin to choose from, keeping the choice made across updates. */
function renderAdminPlayers(current: StateMsg): void {
  const players = current.map.nations.filter((nation) => !nation.isBot)
  els.adminPlayers.hidden = players.length === 0
  const choices = JSON.stringify(players.map((nation) => [nation.id, nation.name]))
  if (choices === removeChoices) return
  removeChoices = choices
  const chosen = els.adminNation.value
  els.adminNation.replaceChildren(h("option", { value: "" }, "Choose a nation"), ...players.map((nation) => h("option", { value: nation.id }, nation.name)))
  els.adminNation.value = players.some((nation) => nation.id === chosen) ? chosen : ""
  if (els.adminNation.value !== chosen) disarmRemove()
}
// Choosing another nation takes back the first click, so a confirmation never lands on the wrong one.
els.adminNation.addEventListener("change", disarmRemove)
function pressNationButton(action: "remove" | "ban"): void {
  if (!requireSignIn()) return
  const nationId = els.adminNation.value
  if (!nationId) {
    say(els.adminMsg, `Choose a nation to ${action}.`, false)
    return
  }
  if (removeArmedFor !== action) {
    disarmAdmin()
    disarmRemove()
    const button = action === "ban" ? els.adminBan : els.adminRemove
    button.textContent = `Click again to ${action} ${els.adminNation.selectedOptions[0]?.text ?? "it"}`
    button.classList.add("confirm")
    removeArmedFor = action
    removeArmed = window.setTimeout(disarmRemove, 8000)
    els.adminMsg.textContent = ""
    return
  }
  disarmRemove()
  send({ type: "admin", action, nationId })
}
els.adminRemove.addEventListener("click", () => pressNationButton("remove"))
els.adminBan.addEventListener("click", () => pressNationButton("ban"))

let banChoices = ""
/** The banned players, each with a button to lift the ban. */
function renderAdminBans(current: StateMsg): void {
  const bans = current.bans ?? []
  const choices = JSON.stringify(bans)
  if (choices === banChoices) return
  banChoices = choices
  els.adminBanNone.hidden = bans.length > 0
  els.adminBanList.replaceChildren(
    ...bans.map((ban) => {
      const button = h("button", { type: "button", class: "small" }, "Unban")
      button.addEventListener("click", () => {
        if (!requireSignIn()) return
        els.adminMsg.textContent = ""
        send({ type: "admin", action: "unban", banId: ban.id })
      })
      return h("li", {}, h("span", {}, ban.name), button)
    }),
  )
}

// Admin: the button must be clicked twice, because restarting cannot be undone.
let adminArmed: number | null = null
function disarmAdmin(): void {
  if (adminArmed !== null) window.clearTimeout(adminArmed)
  adminArmed = null
  els.adminSubmit.textContent = "Restart the world"
  els.adminSubmit.classList.remove("confirm")
}
els.adminToggle.addEventListener("click", () => {
  els.admin.hidden = !els.admin.hidden
  if (!els.admin.hidden) {
    // Show the pace now in force, as a starting point to edit.
    if (!els.adminSeconds.value && state) els.adminSeconds.placeholder = String(Math.round(state.tickMs / 1000))
    els.adminKey.focus()
  }
})
// The form is never submitted: Enter is handled above, and each control has its own button.
els.adminForm.addEventListener("submit", (event) => event.preventDefault())
els.adminSpeed.addEventListener("click", () => {
  if (!requireSignIn()) return
  disarmAdmin()
  const text = els.adminSeconds.value.trim()
  const seconds = /^\d+$/.test(text) ? Number(text) : Number.NaN
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400) {
    say(els.adminMsg, "A tick must last a whole number of seconds, from 1 to 86400.", false)
    return
  }
  els.adminMsg.textContent = ""
  send({ type: "admin", action: "speed", seconds })
})
// The restart button must be clicked twice, because restarting cannot be undone.
els.adminSubmit.addEventListener("click", () => {
  if (!requireSignIn()) return
  if (adminArmed === null) {
    els.adminSubmit.textContent = "Click again to erase everything"
    els.adminSubmit.classList.add("confirm")
    adminArmed = window.setTimeout(disarmAdmin, 8000)
    els.adminMsg.textContent = ""
    return
  }
  disarmAdmin()
  send({ type: "admin", action: "reset" })
})

els.cmdForm.addEventListener("submit", (event) => {
  event.preventDefault()
  const text = els.cmd.value.trim()
  if (!text) return
  els.cmdMsg.textContent = ""
  send({ type: "command", text })
})

els.taxForm.addEventListener("submit", (event) => {
  event.preventDefault()
  const text = els.tax.value.trim()
  const percent = /^\d+$/.test(text) ? Number(text) : Number.NaN
  if (!Number.isInteger(percent) || percent < 0 || percent > 100 || percent % 10 !== 0) {
    say(els.cmdMsg, "Taxation goes in steps of 10, from 0 to 100.", false)
    return
  }
  els.cmdMsg.textContent = ""
  send({ type: "tax", percent })
})

function chooseChatTab(tab: "global" | "private"): void {
  chatTab = tab
  els.chatMsg.textContent = ""
  chatDrawn = ""
  if (state) renderChat(state)
}
els.tabGlobal.addEventListener("click", () => chooseChatTab("global"))
els.tabPrivate.addEventListener("click", () => chooseChatTab("private"))
els.chatPartner.addEventListener("change", () => {
  chatPartner = els.chatPartner.value || null
  els.chatMsg.textContent = ""
  chatDrawn = ""
  if (state) renderChat(state)
})
els.chatForm.addEventListener("submit", (event) => {
  event.preventDefault()
  const text = els.chatInput.value.trim()
  if (!text) return
  if (chatTab === "private" && !chatPartner) return
  els.chatMsg.textContent = ""
  chatLastAttempt = text
  send({ type: "chat", scope: chatTab, ...(chatTab === "private" ? { to: chatPartner } : {}), text })
  els.chatInput.value = ""
})
// Messages that arrived while the tab was hidden count as read once the player comes back.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && state) renderChat(state)
})

els.zoomIn.addEventListener("click", () => setZoom(scaleNow() * 1.25))
els.zoomOut.addEventListener("click", () => setZoom(scaleNow() / 1.25))
els.zoomFit.addEventListener("click", () => setZoom("fit"))
els.zoomHome.addEventListener("click", () => {
  const id = state?.info?.ownRegions[0]?.id
  const region = state?.map.regions.find((item) => item.id === id)
  if (region) glideTo(region)
})
window.addEventListener("resize", () => {
  if (zoom === "fit") sizeMap()
})

// ---- hover text -------------------------------------------------------------
// One floating box serves every tooltip. Elements opt in with data-tip-kind and data-tip-key; the text is looked up when the
// pointer arrives, so it always matches the latest state. The page is redrawn on every tick, so the box is re-checked after each draw.
const tipBox = h("div", { id: "tip", role: "tooltip", hidden: "" })
document.body.append(tipBox)
let tipFor: Element | null = null
let tipPointer: { x: number; y: number } | null = null

function tipContent(el: Element): Node[] | null {
  const kind = el.getAttribute("data-tip-kind")
  const key = el.getAttribute("data-tip-key") ?? ""
  const plain = (tip: Tip | undefined): Node[] | null => {
    if (!tip) return null
    const out: Node[] = [h("strong", { class: "tip-title" }, tip.title), h("p", {}, tip.text)]
    if (tip.pros) out.push(h("p", { class: "tip-pro" }, h("b", {}, "+ "), tip.pros))
    if (tip.cons) out.push(h("p", { class: "tip-con" }, h("b", {}, "− "), tip.cons))
    return out
  }
  if (kind === "order") return plain(ORDER_TIPS[key])
  if (kind === "region-var") return plain(Object.hasOwn(REGION_TIPS, key) ? REGION_TIPS[key] : undefined)
  if (kind === "nation") return plain(Object.hasOwn(NATION_TIPS, key) ? NATION_TIPS[key] : undefined)
  if (kind === "mode") return plain(Object.hasOwn(MODE_TIPS, key) ? MODE_TIPS[key] : undefined)
  if (kind === "ability") {
    const [title = "", text = ""] = key.split("|")
    return plain({ title, text })
  }
  if (kind === "cancel") return [h("p", {}, "cancel command.")]
  if (kind === "mark" && state) {
    const [mark, id] = key.split(":")
    const region = state.map.regions.find((item) => String(item.id) === id)
    if (!region || (mark !== "village" && mark !== "farmhouse" && mark !== "castle")) return null
    return [h("p", {}, markHover(mark, region.name))]
  }
  if (kind === "boat" && state) {
    const boat = state.map.boats.find((item) => String(item.id) === key)
    if (!boat) return null
    const region = state.map.regions.find((item) => item.id === boat.regionId)
    const own = state.info?.ownBoats.find((item) => item.id === boat.id)
    const sheet = own ?? state.info?.borderBoats.find((item) => item.id === boat.id)
    const hover = boatHover({ id: boat.id, name: boat.name, regionName: region?.name ?? `region ${boat.regionId}`, ownerName: boat.ownerName }, sheet, own !== undefined)
    return [h("strong", { class: "tip-title" }, hover.title), ...hover.lines.map((text) => h("p", {}, text))]
  }
  if (kind === "region" && state) {
    const region = state.map.regions.find((item) => String(item.id) === key)
    if (!region) return null
    const sheet = [...(state.info?.ownRegions ?? []), ...(state.info?.vassalRegions ?? []), ...(state.info?.borderRegions ?? [])].find((item) => item.id === region.id)
    const hover = regionHover(region, sheet)
    return [h("strong", { class: "tip-title" }, hover.title), ...hover.lines.map((text) => h("p", {}, text))]
  }
  return null
}

function placeTip(): void {
  const gap = 14
  const box = tipBox.getBoundingClientRect()
  let x: number
  let y: number
  if (tipPointer) {
    x = tipPointer.x + gap
    y = tipPointer.y + gap
  } else if (tipFor) {
    const at = tipFor.getBoundingClientRect()
    x = at.left
    y = at.bottom + 6
  } else return
  if (x + box.width > window.innerWidth - 8) x = Math.max(8, (tipPointer ? tipPointer.x - gap : x) - box.width)
  if (y + box.height > window.innerHeight - 8) y = Math.max(8, (tipPointer ? tipPointer.y - gap : y) - box.height)
  tipBox.style.left = `${Math.round(x)}px`
  tipBox.style.top = `${Math.round(y)}px`
}

function showTip(el: Element): void {
  const content = tipContent(el)
  if (!content) return hideTip()
  tipFor = el
  tipBox.replaceChildren(...content)
  tipBox.hidden = false
  placeTip()
}

function hideTip(): void {
  tipFor = null
  tipBox.hidden = true
}

/** After the page is redrawn the element under the pointer is a new one, so look again. */
function refreshTip(): void {
  if (tipBox.hidden) return
  const el = tipPointer ? document.elementFromPoint(tipPointer.x, tipPointer.y)?.closest("[data-tip-kind]") : tipFor?.isConnected ? tipFor : null
  if (el) showTip(el)
  else hideTip()
}

document.addEventListener("pointerover", (event) => {
  if (event.pointerType !== "mouse" || drag) return
  tipPointer = { x: event.clientX, y: event.clientY }
  const el = (event.target as Element).closest?.("[data-tip-kind]")
  if (el) showTip(el)
  else hideTip()
})
document.addEventListener("pointermove", (event) => {
  if (event.pointerType !== "mouse") return
  tipPointer = { x: event.clientX, y: event.clientY }
  if (drag?.moved) hideTip()
  else if (!tipBox.hidden) placeTip()
})
document.addEventListener("pointerdown", hideTip)
document.documentElement.addEventListener("pointerleave", hideTip)
document.addEventListener("focusin", (event) => {
  const target = event.target as Element
  const el = target.closest?.("[data-tip-kind]")
  if (el && target.matches(":focus-visible")) {
    tipPointer = null
    showTip(el)
  }
})
document.addEventListener("focusout", () => {
  if (!tipPointer) hideTip()
})
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") hideTip()
})

// Drag the map to pan it.
let drag: { x: number; y: number; left: number; top: number; moved: boolean } | null = null
let suppressClick = false
els.mapScroll.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return
  drag = { x: event.clientX, y: event.clientY, left: els.mapScroll.scrollLeft, top: els.mapScroll.scrollTop, moved: false }
})
window.addEventListener("pointermove", (event) => {
  if (!drag) return
  const dx = event.clientX - drag.x
  const dy = event.clientY - drag.y
  if (!drag.moved && Math.hypot(dx, dy) > 5) {
    drag.moved = true
    els.mapScroll.classList.add("dragging")
  }
  if (drag.moved) {
    els.mapScroll.scrollLeft = drag.left - dx
    els.mapScroll.scrollTop = drag.top - dy
  }
})
window.addEventListener("pointerup", () => {
  if (drag?.moved) {
    suppressClick = true
    window.setTimeout(() => {
      suppressClick = false
    }, 0)
  }
  drag = null
  els.mapScroll.classList.remove("dragging")
})
// A drag should not also count as a click on the region underneath.
els.mapScroll.addEventListener(
  "click",
  (event) => {
    if (suppressClick) {
      event.stopPropagation()
      suppressClick = false
    }
  },
  true,
)

window.setInterval(renderClock, 1000)
connect()
