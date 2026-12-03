import { TERRAIN_FILL, landPatches } from "./landmass.js"
import type { LandPatch } from "./landmass.js"
import { MODE_TIPS, NATION_TIPS, ORDER_TIPS, REGION_TIPS, TABLE_COLUMNS, boatHover, orderTipKey, regionHover } from "./tips.js"
import type { Tip } from "./tips.js"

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
  unrest: "riot" | "bandits" | null
}
interface MapView {
  regions: RegionPublic[]
  nations: { id: string; name: string; color: string; isBot: boolean }[]
  boats: BoatPublic[]
}
interface StatusView {
  nationId: string
  name: string
  color: string
  wealth: number
  skill: number
  maxActions: number
  slotsUsed: number
  regions: number
  population: number
  orders: { id: string; text: string; resolvesAtTick: number }[]
  alliances: { name: string; endsTick: number }[]
  allianceRequests: AllianceRequestView[]
  proposals: { toName: string; expiresTick: number }[]
}
interface AllianceRequestView {
  id: string
  fromName: string
  fromRegions: number
  fromWealth: number
  expiresTick: number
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
  onJobs: number
  quelling: number
  population: number
}
interface InfoReport {
  tick: number
  status: StatusView
  ownRegions: RegionSheet[]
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
}
interface FlowView {
  phase: "lobby" | "playing"
  /** When voting closes. Null until the first nation is founded. */
  lobbyEndsAt: number | null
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
type ServerMsg =
  | StateMsg
  | { type: "chat-history"; messages: ChatMsg[] }
  | { type: "chat"; message: ChatMsg }
  | { type: "chat-error"; message: string }
  | { type: "config"; inviteRequired: boolean; adminEnabled?: boolean }
  | { type: "admin"; ok: boolean; message: string }
  | { type: "reset" }
  | { type: "hello"; loggedIn: boolean; nationId: string | null }
  | { type: "claimed"; token: string; nationId: string }
  | { type: "result"; ok: boolean; message: string }
  | { type: "error"; message: string }

const SVG_NS = "http://www.w3.org/2000/svg"
const NODE_W = 104
const NODE_H = 60
/** Sprite sizes on the map, in map units. */
const SPRITE = { village: { w: 120, h: 27 }, farmhouse: { w: 68, h: 37 }, castle: { w: 48, h: 57 }, boat: { w: 37, h: 45 } }
/** Gap between a region's box and the boat lying off it. */
const BOAT_GAP = 8
/** Gap between a region's coloured box and the black border of a fortified region. */
const FORT_GAP = 5
const MAP_PAD = 100
const TOKEN_KEY = "loregen.token"
const CHAT_READ_KEY = "loregen.chatRead"
const CHAT_CLIENT_KEPT = 600
const HELP = [
  "develop <farm|timber|ore|stone> at <region> with <n> workers  (sells for wealth)",
  "mine <timber|ore|stone> at <region> with <n> workers  (adds to the region's stock)",
  "enlist <n> workers at <region>",
  "quell <n> soldiers at <region>  (10% chance per soldier, so 10 or more cannot fail: it cuts the intensity of its bandits and riots by 8 to 28, and costs 1 to 4 morale either way)",
  "quell boat <n> with <n> soldiers",
  "settle <n> workers at <region>  (they become farmers: the region harvests food every so many ticks, fewer with more farmers, down to 2 at 50)",
  "train <region> with <n> ore and <n> workers",
  "expand <region> with <n> timber and <n> workers",
  "bolster <region> with <n> stone and <n> workers",
  "move <n> <workers|soldiers|food|timber|ore|stone> from <region> to <region>  (sent to an ally's region, they become the ally's; the route may only cross your land and allies' land)",
  "attack <region> [from <region>] with <n> soldiers",
  "trade <n> wealth for <workers|soldiers|food|timber|ore|stone> [at <region>]  (10 wealth buys 1)",
  "ally <nation> for <n> ticks",
  "assemble boat at <coast region> with <n> workers, <n> soldiers, <n> farmers, <n> food, <n> timber, <n> ore, <n> stone  (leave out what you do not send; a boat needs at least one worker, soldier or farmer; where one of yours already lies it is loaded further)",
  "fish boat <n> with <n> workers",
  "sail boat <n> to <region>  (an enemy boat there is attacked)",
  "land boat <n>  (at a region that is not yours this is an attack)",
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

/** Attributes that give an element hover text. The text itself is looked up when the pointer arrives (see the tooltip section). */
function tipAttrs(kind: "order" | "region-var" | "nation" | "region" | "mode" | "boat", key: string | number): Record<string, string> {
  return { "data-tip-kind": kind, "data-tip-key": String(key) }
}

function loadToken(): string | undefined {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? undefined
  } catch {
    return undefined
  }
}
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
let centred = false
let chatMessages: ChatMsg[] = []
let chatTab: "global" | "private" = "global"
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
  cmdForm: $<HTMLFormElement>("cmd-form"),
  cmd: $<HTMLInputElement>("cmd"),
  cmdMsg: $("cmd-msg"),
  help: $("help"),
  own: $("own"),
  border: $("border"),
  log: $("log"),
  lobby: $("lobby"),
  lobbyNote: $("lobby-note"),
  lobbyModes: $("lobby-modes"),
  lobbyTimer: $("lobby-timer"),
  lobbyClear: $<HTMLButtonElement>("lobby-clear"),
  lobbyMsg: $("lobby-msg"),
  ending: $("ending"),
  endingTitle: $("ending-title"),
  endingText: $("ending-text"),
  endingNext: $("ending-next"),
  requests: $("requests"),
  requestList: $("request-list"),
  admin: $("admin"),
  adminToggle: $("admin-toggle"),
  adminForm: $<HTMLFormElement>("admin-form"),
  adminKey: $<HTMLInputElement>("admin-key"),
  adminSubmit: $<HTMLButtonElement>("admin-submit"),
  adminMsg: $("admin-msg"),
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
    send({ type: "hello", token: loadToken() })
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
    case "admin":
      disarmAdmin()
      els.adminKey.value = ""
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
  return Math.min(1, Math.max(0.6, (els.mapScroll.clientWidth || 700) / view.w))
}

function sizeMap(): void {
  const scale = scaleNow()
  els.map.setAttribute("viewBox", `${view.x} ${view.y} ${view.w} ${view.h}`)
  els.map.setAttribute("width", String(Math.round(view.w * scale)))
  els.map.setAttribute("height", String(Math.round(view.h * scale)))
}

/** Changes zoom while keeping whatever is at the middle of the window in the middle. */
function setZoom(next: "fit" | number): void {
  const box = els.mapScroll
  const before = scaleNow()
  const centreX = (box.scrollLeft + box.clientWidth / 2) / before + view.x
  const centreY = (box.scrollTop + box.clientHeight / 2) / before + view.y
  zoom = typeof next === "number" ? Math.min(2.5, Math.max(0.3, next)) : next
  sizeMap()
  const after = scaleNow()
  box.scrollLeft = (centreX - view.x) * after - box.clientWidth / 2
  box.scrollTop = (centreY - view.y) * after - box.clientHeight / 2
}

function centreOn(region: { x: number; y: number }): void {
  const scale = scaleNow()
  els.mapScroll.scrollLeft = (region.x - view.x) * scale - els.mapScroll.clientWidth / 2
  els.mapScroll.scrollTop = (region.y - view.y) * scale - els.mapScroll.clientHeight / 2
}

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

function renderMap(current: StateMsg): void {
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
  for (const region of regions) {
    for (const other of region.neighbors) {
      const to = byId.get(other)
      if (!to || other < region.id) continue
      const line = { x1: region.x, y1: region.y, x2: to.x, y2: to.y }
      casing.append(s("line", { class: "edge-casing", ...line }))
      paths.append(s("line", { class: "edge", ...line }))
    }
  }
  els.map.append(casing, paths)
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
    // What the region has built shows on the land around it: a village above, a farmhouse to the left, a castle to the right.
    const sprites: SVGElement[] = []
    if (marks.village) sprites.push(s("image", { class: "sprite village", href: "img/village.png", x: region.x - SPRITE.village.w / 2, y: top - SPRITE.village.h - 2, width: SPRITE.village.w, height: SPRITE.village.h }))
    if (marks.farmhouse) sprites.push(s("image", { class: "sprite farmhouse", href: "img/farmhouse.png", x: left - SPRITE.farmhouse.w - 4, y: bottom - SPRITE.farmhouse.h, width: SPRITE.farmhouse.w, height: SPRITE.farmhouse.h }))
    if (marks.castle) sprites.push(s("image", { class: "sprite castle", href: "img/castle.png", x: right + 4, y: bottom - SPRITE.castle.h, width: SPRITE.castle.w, height: SPRITE.castle.h }))
    // A region with strong defences gets a black border just outside its coloured area.
    const ring: SVGElement[] = marks.fortified
      ? [s("rect", { class: "fortified", x: left - FORT_GAP, y: top - FORT_GAP, width: NODE_W + 2 * FORT_GAP, height: NODE_H + 2 * FORT_GAP, rx: 9 + FORT_GAP, fill: "none" })]
      : []
    const group = s(
      "g",
      { class: classes.join(" "), tabindex: 0, role: "button", "aria-label": `${region.name}, ${region.terrain}, ${region.ownerName ?? "unclaimed"}`, ...tipAttrs("region", region.id) },
      ...sprites,
      ...ring,
      s("rect", { x: region.x - NODE_W / 2, y: region.y - NODE_H / 2, width: NODE_W, height: NODE_H, rx: 9, fill: region.color ?? "#d9ceb2" }),
      s("text", { class: "rname", x: region.x, y: region.y - 8, "text-anchor": "middle", fill: ink }, region.name),
      s("text", { class: "rsub", x: region.x, y: region.y + 7, "text-anchor": "middle", fill: ink }, `${region.terrain} · #${region.id}`),
      s("text", { class: "rsub", x: region.x, y: region.y + 21, "text-anchor": "middle", fill: ink }, region.ownerName ?? "unclaimed"),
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

  // Boats lie in the ocean beside the region they are off, on the side away from its neighbours, drawn over the regions.
  for (const boat of current.map.boats) {
    const region = byId.get(boat.regionId)
    if (!region) continue
    const spot = boatSpot(region, byId)
    const halo = s("ellipse", { class: "boat-halo", cx: spot.x, cy: spot.y + SPRITE.boat.h / 2 - 4, rx: SPRITE.boat.w / 2 + 6, ry: 8, fill: boat.color })
    const picture = s("image", { class: "boat-sprite", href: "img/boat.png", x: spot.x - SPRITE.boat.w / 2, y: spot.y - SPRITE.boat.h / 2, width: SPRITE.boat.w, height: SPRITE.boat.h })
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

interface Box {
  x1: number
  y1: number
  x2: number
  y2: number
}

function overlaps(a: Box, b: Box): boolean {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1
}

/** The map area a region's box and the sprites it shows cover. */
function regionBoxes(region: RegionPublic): Box[] {
  const left = region.x - NODE_W / 2
  const right = region.x + NODE_W / 2
  const top = region.y - NODE_H / 2
  const bottom = region.y + NODE_H / 2
  const boxes: Box[] = [{ x1: left - FORT_GAP, y1: top - FORT_GAP, x2: right + FORT_GAP, y2: bottom + FORT_GAP }]
  if (region.marks.village) boxes.push({ x1: region.x - SPRITE.village.w / 2, y1: top - SPRITE.village.h - 2, x2: region.x + SPRITE.village.w / 2, y2: top - 2 })
  if (region.marks.farmhouse) boxes.push({ x1: left - SPRITE.farmhouse.w - 4, y1: bottom - SPRITE.farmhouse.h, x2: left - 4, y2: bottom })
  if (region.marks.castle) boxes.push({ x1: right + 4, y1: bottom - SPRITE.castle.h, x2: right + 4 + SPRITE.castle.w, y2: bottom })
  return boxes
}

/**
 * The centre of the boat lying off a region. The ocean is on the side away from the region's neighbours, so the boat goes out
 * from the region's box in the direction that points furthest that way without landing on a sprite or another region's box.
 */
function boatSpot(region: RegionPublic, byId: Map<number, RegionPublic>): { x: number; y: number } {
  const around = region.neighbors.map((id) => byId.get(id)).filter((item): item is RegionPublic => item !== undefined)
  let awayX = 0
  let awayY = 1
  if (around.length > 0) {
    const mx = around.reduce((sum, item) => sum + item.x, 0) / around.length
    const my = around.reduce((sum, item) => sum + item.y, 0) / around.length
    const length = Math.hypot(region.x - mx, region.y - my)
    if (length > 1e-6) {
      awayX = (region.x - mx) / length
      awayY = (region.y - my) / length
    }
  }
  const own = regionBoxes(region)
  const others: Box[] = []
  for (const other of byId.values()) if (other.id !== region.id && Math.hypot(other.x - region.x, other.y - region.y) < 400) others.push(...regionBoxes(other))
  let best: { x: number; y: number; score: number } | null = null
  for (let step = 0; step < 16; step++) {
    const angle = (step * Math.PI) / 8
    const dx = Math.cos(angle)
    const dy = Math.sin(angle)
    const reachX = Math.abs(dx) > 1e-6 ? NODE_W / 2 / Math.abs(dx) : Infinity
    const reachY = Math.abs(dy) > 1e-6 ? NODE_H / 2 / Math.abs(dy) : Infinity
    const out = Math.min(reachX, reachY) + BOAT_GAP + Math.max(SPRITE.boat.w, SPRITE.boat.h) / 2
    const x = region.x + dx * out
    const y = region.y + dy * out
    const boat: Box = { x1: x - SPRITE.boat.w / 2 - 3, y1: y - SPRITE.boat.h / 2 - 3, x2: x + SPRITE.boat.w / 2 + 3, y2: y + SPRITE.boat.h / 2 + 3 }
    const blocked = [...own.slice(1), ...others].some((box) => overlaps(boat, box))
    // A blocked direction still counts, but far behind any free one.
    const score = dx * awayX + dy * awayY - (blocked ? 10 : 0)
    if (!best || score > best.score) best = { x, y, score }
  }
  return best ? { x: best.x, y: best.y } : { x: region.x, y: region.y + NODE_H }
}

/** Before a nation is founded, the first unclaimed region the player clicks becomes their homeland. */
function pickHomeland(current: StateMsg, region: RegionPublic): void {
  if (current.info || current.homelandsOpen <= 0 || homelandId !== null) return
  if (region.ownerId !== null) {
    say(els.claimMsg, `${region.name} is held by ${region.ownerName ?? "another nation"}. Click an unclaimed region for your homeland.`, false)
    return
  }
  homelandId = region.id
  els.claimMsg.textContent = ""
}

/** The card for a selected boat: what anyone can see, and for its owner what is aboard and the boat's orders. */
function renderSelectedBoat(current: StateMsg, boat: BoatPublic): void {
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
  const back = h("button", { type: "button", class: "small" }, `Show ${region?.name ?? "region"}`)
  back.addEventListener("click", () => {
    selectedBoatId = null
    render()
  })
  els.selected.append(back)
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
  const sheet = [...(current.info?.ownRegions ?? []), ...(current.info?.borderRegions ?? [])].find((item) => item.id === region.id)
  els.selected.append(h("h2", {}, `${region.name} (region ${region.id})`))
  // Each figure's name carries its hover text.
  const word = (key: string, label: string): HTMLElement => h("span", { class: "term", ...tipAttrs("region-var", key) }, label)
  const facts: (Node | string)[][] = [
    [word("terrain", "Terrain"), `: ${region.terrain}`],
    [word("owner", "Owner"), `: ${region.ownerName ?? "unclaimed"}`],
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
      [word("training", "Training"), ` ${sheet.training}, `, word("defense", "defense"), ` ${sheet.defense}, `, word("health", "health"), ` ${sheet.health}, `, word("morale", "morale"), ` ${sheet.morale}`],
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
  if (region.ownerId === me) {
    quick("Develop", `develop farm at ${region.name} with 5 workers`)
    quick("Mine", `mine ore at ${region.name} with 5 workers`)
    quick("Enlist", `enlist 5 workers at ${region.name}`)
    const mine = current.info?.ownRegions.find((item) => item.id === region.id)
    if (mine && mine.soldiers > 0) quick("Quell", `quell ${Math.min(10, mine.soldiers)} soldiers at ${region.name}`)
    quick("Settle", `settle 5 workers at ${region.name}`)
    quick("Train", `train ${region.name} with 10 ore and 5 workers`)
    quick("Expand", `expand ${region.name} with 10 timber and 5 workers`)
    quick("Bolster", `bolster ${region.name} with 10 stone and 5 workers`)
    quick("Move from here", `move 5 workers from ${region.name} to `)
    quick("Trade", `trade 100 wealth for food at ${region.name}`)
    if (region.terrain === "coast") {
      // Where a boat of yours already lies, the same order loads more onto it.
      const moored = current.info?.ownBoats.some((item) => item.regionId === region.id && !item.assembling)
      if (moored) quick("Load boat", `assemble boat at ${region.name} with 10 food`)
      else quick("Assemble boat", `assemble boat at ${region.name} with 5 workers, 2 soldiers and 10 food`)
    }
  } else {
    quick("Attack", `attack ${region.name} with 10 soldiers`)
    if (region.ownerName) quick("Seek alliance", `ally ${region.ownerName} for 100 ticks`)
    // An ally's land can be sent goods, from any region of yours with a route through friendly land.
    const source = current.info?.ownRegions[0]
    if (source && region.ownerName && current.info?.status.alliances.some((item) => item.name === region.ownerName)) {
      quick("Send food here", `move 10 food from ${source.name} to ${region.name}`)
    }
  }
}

function renderEnding(current: StateMsg): void {
  const ending = current.ending
  els.ending.hidden = ending === null
  els.ending.classList.toggle("won", ending?.won === true)
  els.cmdForm.hidden = ending !== null || current.flow.phase === "lobby"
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
      return h(
        "div",
        { class: "request" },
        h("p", {}, h("strong", {}, request.fromName), ` proposes an alliance. They hold ${request.fromRegions} region${request.fromRegions === 1 ? "" : "s"} and ${request.fromWealth} wealth.`),
        h("p", { class: "effects" }, `The alliance would last ${request.lengthTicks} ticks from the moment you accept. Declining changes nothing, but they cannot ask again for a while. Answer by tick ${request.expiresTick}.`),
        h("div", { class: "actions" }, accept, decline),
      )
    }),
  )
}

function renderPanel(current: StateMsg): void {
  renderEnding(current)
  renderRequests(current)
  const info = current.info
  els.claim.hidden = info !== null || current.ending !== null
  els.game.hidden = info === null
  if (!info) {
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
  els.status.replaceChildren(
    h(
      "dl",
      { class: "stats" },
      ...pairs([
        ["Wealth", String(status.wealth)],
        ["Skill", `${status.skill} (${status.maxActions} actions at once)`],
        ["Actions in progress", `${status.slotsUsed} / ${status.maxActions}`],
        ["Regions", String(status.regions)],
        ["Population", String(status.population)],
        ["Alliances", status.alliances.length ? status.alliances.map((item) => `${item.name} (until tick ${item.endsTick})`).join(", ") : "none"],
        ...(status.proposals.length ? ([["Proposals sent", status.proposals.map((item) => `${item.toName} (answer due tick ${item.expiresTick})`).join(", ")]] as [string, string][]) : []),
        ["Conflicts", info.conflicts.length ? info.conflicts.map((item) => `${item.kind} in ${item.regionName} (${item.intensity})`).join("; ") : "none"],
      ]),
    ),
    ...(status.orders.length
      ? [h("p", {}, "In progress:"), h("ul", {}, ...status.orders.map((order) => {
        const key = orderTipKey(order.text)
        return h("li", key ? tipAttrs("order", key) : {}, `${order.text}, done at tick ${order.resolvesAtTick}`)
      }))]
      : [h("p", { class: "hint" }, "No orders in progress.")]),
  )
  els.cmd.placeholder = `develop farm at ${info.ownRegions[0]?.name ?? "Region"} with 10 workers`
  if (els.help.childElementCount === 0) els.help.append(
      ...HELP.map((line) => {
        const key = orderTipKey(line)
        return h("li", key ? tipAttrs("order", key) : {}, line)
      }),
    )
  els.own.replaceChildren(table(info.ownRegions, false))
  els.border.replaceChildren(info.borderRegions.length ? table(info.borderRegions, true) : h("p", { class: "hint" }, "None."))
}

function pairs(rows: [string, string][]): HTMLElement[] {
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

function renderLog(current: StateMsg): void {
  const items = [...current.log].reverse().map((entry) => {
    const li = h("li", { class: entry.audience === "public" ? "" : "private" }, h("span", { class: "tick" }, `t${entry.tick}`), entry.text)
    if (entry.narration) li.append(h("em", {}, entry.narration))
    return li
  })
  els.log.replaceChildren(...items)
}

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
        h("span", { class: "pace" }, paceText(mode.tickSeconds)),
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

function renderClock(): void {
  if (!state) return
  const now = Date.now() + clockOffset
  const flow = state.flow
  const lobby = flow.phase === "lobby" && state.ending === null
  if (lobby) {
    const closes = flow.lobbyEndsAt === null ? null : leftText(flow.lobbyEndsAt - now)
    els.clock.textContent = closes === null ? "Lobby · waiting for the first nation" : `Lobby · voting closes in ${closes}`
    els.lobbyTimer.textContent = closes === null ? "The vote opens when the first nation is founded, and then lasts 10 minutes." : `Voting closes in ${closes}.`
  } else if (state.ending) {
    els.clock.textContent = `Tick ${state.tick} · game over`
  } else {
    els.clock.textContent = state.nextTickAt === null ? `Tick ${state.tick}` : `Tick ${state.tick} · next in ${leftText(state.nextTickAt - now)}`
  }
  els.endingNext.textContent = flow.rematchAt === null ? "" : `A new lobby opens in ${leftText(flow.rematchAt - now)}.`
}

els.lobbyClear.addEventListener("click", () => {
  awaitingVote = true
  send({ type: "vote", mode: null })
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
  if (!els.admin.hidden) els.adminKey.focus()
})
els.adminForm.addEventListener("submit", (event) => {
  event.preventDefault()
  if (!els.adminKey.value) {
    say(els.adminMsg, "Enter the admin key.", false)
    return
  }
  if (adminArmed === null) {
    els.adminSubmit.textContent = "Click again to erase everything"
    els.adminSubmit.classList.add("confirm")
    adminArmed = window.setTimeout(disarmAdmin, 8000)
    els.adminMsg.textContent = ""
    return
  }
  disarmAdmin()
  send({ type: "admin", action: "reset", key: els.adminKey.value })
})

els.cmdForm.addEventListener("submit", (event) => {
  event.preventDefault()
  const text = els.cmd.value.trim()
  if (!text) return
  els.cmdMsg.textContent = ""
  send({ type: "command", text })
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
  if (region) centreOn(region)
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
    const sheet = [...(state.info?.ownRegions ?? []), ...(state.info?.borderRegions ?? [])].find((item) => item.id === region.id)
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
