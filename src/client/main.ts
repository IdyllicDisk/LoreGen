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
}
interface MapView {
  regions: RegionPublic[]
  nations: { id: string; name: string; color: string; isBot: boolean }[]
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
  alliances: { name: string; strength: number }[]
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
  training: number
  health: number
  morale: number
}
interface InfoReport {
  tick: number
  status: StatusView
  ownRegions: RegionSheet[]
  borderRegions: RegionSheet[]
  conflicts: { kind: string; regionId: number; regionName: string; intensity: number }[]
}
interface LogEntry {
  id: number
  tick: number
  audience: string
  text: string
  narration?: string
}
interface StateMsg {
  type: "state"
  tick: number
  tickMs: number
  serverTime: number
  nextTickAt: number
  homelandsTotal: number
  homelandsOpen: number
  map: MapView
  info: InfoReport | null
  log: LogEntry[]
}
type ServerMsg =
  | StateMsg
  | { type: "config"; inviteRequired: boolean }
  | { type: "hello"; loggedIn: boolean; nationId: string | null }
  | { type: "claimed"; token: string; nationId: string }
  | { type: "result"; ok: boolean; message: string }
  | { type: "error"; message: string }

const SVG_NS = "http://www.w3.org/2000/svg"
const TOKEN_KEY = "loregen.token"
const HELP = [
  "develop <farm|timber|ore|stone> at <region> with <n> workers",
  "move <n> <workers|soldiers> from <region> to <region>",
  "attack <region> [from <region>] with <n> soldiers",
  "ally <nation>",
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

// ---- state ----------------------------------------------------------------
let socket: WebSocket | null = null
let retryMs = 1000
let state: StateMsg | null = null
let inviteRequired = false
let selectedId: number | null = null
let clockOffset = 0

const els = {
  conn: $("conn"),
  clock: $("clock"),
  map: document.getElementById("map") as unknown as SVGSVGElement,
  selected: $("selected"),
  claim: $("claim"),
  claimNote: $("claim-note"),
  claimForm: $<HTMLFormElement>("claim-form"),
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
      break
    case "hello":
      if (!message.loggedIn && loadToken()) saveToken(null)
      break
    case "claimed":
      saveToken(message.token)
      els.claimMsg.textContent = ""
      break
    case "result":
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
      render()
      break
  }
}

// ---- rendering ------------------------------------------------------------
function render(): void {
  if (!state) return
  renderMap(state)
  renderSelected(state)
  renderPanel(state)
  renderLog(state)
  renderClock()
}

function renderMap(current: StateMsg): void {
  const regions = current.map.regions
  const byId = new Map(regions.map((region) => [region.id, region]))
  const mine = new Set(current.info?.ownRegions.map((region) => region.id) ?? [])
  els.map.replaceChildren()
  for (const region of regions) {
    for (const other of region.neighbors) {
      const to = byId.get(other)
      if (to && other > region.id) els.map.append(s("line", { class: "edge", x1: region.x, y1: region.y, x2: to.x, y2: to.y }))
    }
  }
  for (const region of regions) {
    const classes = ["region"]
    if (mine.has(region.id)) classes.push("own")
    if (region.id === selectedId) classes.push("sel")
    const claimed = region.color !== null
    const ink = claimed ? "#ffffff" : "#2b2418"
    const group = s(
      "g",
      { class: classes.join(" "), tabindex: 0, role: "button", "aria-label": `${region.name}, ${region.terrain}, ${region.ownerName ?? "unclaimed"}` },
      s("rect", { x: region.x - 62, y: region.y - 38, width: 124, height: 76, rx: 10, fill: region.color ?? "#d9ceb2" }),
      s("text", { class: "rname", x: region.x, y: region.y - 6, "text-anchor": "middle", fill: ink }, region.name),
      s("text", { class: "rsub", x: region.x, y: region.y + 12, "text-anchor": "middle", fill: ink }, `${region.terrain} · #${region.id}`),
      s("text", { class: "rsub", x: region.x, y: region.y + 27, "text-anchor": "middle", fill: ink }, region.ownerName ?? "unclaimed"),
    )
    const choose = (): void => {
      selectedId = region.id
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
}

function renderSelected(current: StateMsg): void {
  els.selected.replaceChildren()
  const region = current.map.regions.find((item) => item.id === selectedId)
  if (!region) {
    els.selected.append(h("p", { class: "hint" }, "Select a region on the map."))
    return
  }
  const sheet = [...(current.info?.ownRegions ?? []), ...(current.info?.borderRegions ?? [])].find((item) => item.id === region.id)
  els.selected.append(h("h2", {}, `${region.name} (region ${region.id})`))
  const facts = [`Terrain: ${region.terrain}`, `Owner: ${region.ownerName ?? "unclaimed"}`]
  if (sheet) {
    facts.push(
      `Farmability ${sheet.farmabilityPct}`,
      `${sheet.temperature}° ${sheet.condition}`,
      `Workers ${sheet.workers}, soldiers ${sheet.soldiers}`,
      `Food ${sheet.food}, timber ${sheet.timber}, ore ${sheet.ore}, stone ${sheet.stone}`,
    )
  }
  els.selected.append(h("p", {}, facts.join(" · ")))

  const me = current.info?.status.nationId
  if (!me) return
  const fill = (text: string): void => {
    els.cmd.value = text
    els.cmd.focus()
  }
  const quick = (label: string, text: string): void => {
    const button = h("button", { type: "button", class: "small" }, label)
    button.addEventListener("click", () => fill(text))
    els.selected.append(button)
  }
  if (region.ownerId === me) {
    quick("Develop here", `develop farm at ${region.name} with 5 workers`)
    quick("Move from here", `move 5 workers from ${region.name} to `)
  } else {
    quick("Attack", `attack ${region.name} with 10 soldiers`)
    if (region.ownerName) quick("Seek alliance", `ally ${region.ownerName}`)
  }
}

function renderPanel(current: StateMsg): void {
  const info = current.info
  els.claim.hidden = info !== null
  els.game.hidden = info === null
  if (!info) {
    const open = current.homelandsOpen
    els.claimNote.textContent =
      open > 0 ? `${open} of ${current.homelandsTotal} homelands are still open.` : "Every homeland has been claimed. You may watch the world unfold."
    els.claimForm.hidden = open === 0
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
        ["Alliances", status.alliances.length ? status.alliances.map((item) => `${item.name} (${item.strength})`).join(", ") : "none"],
        ["Conflicts", info.conflicts.length ? info.conflicts.map((item) => `${item.kind} in ${item.regionName} (${item.intensity})`).join("; ") : "none"],
      ]),
    ),
    ...(status.orders.length
      ? [h("p", {}, "In progress:"), h("ul", {}, ...status.orders.map((order) => h("li", {}, `${order.text}, done at tick ${order.resolvesAtTick}`)))]
      : [h("p", { class: "hint" }, "No orders in progress.")]),
  )
  if (els.help.childElementCount === 0) els.help.append(...HELP.map((line) => h("li", {}, line)))
  els.own.replaceChildren(table(info.ownRegions, false))
  els.border.replaceChildren(info.borderRegions.length ? table(info.borderRegions, true) : h("p", { class: "hint" }, "None."))
}

function pairs(rows: [string, string][]): HTMLElement[] {
  return rows.flatMap(([label, value]) => [h("dt", {}, label), h("dd", {}, value)])
}

function table(rows: RegionSheet[], showOwner: boolean): HTMLElement {
  const columns: [string, (row: RegionSheet) => string][] = [
    ["Region", (row) => `${row.name} (${row.id})`],
    ...(showOwner ? ([["Owner", (row) => row.owner]] as [string, (row: RegionSheet) => string][]) : []),
    ["Wkr", (row) => String(row.workers)],
    ["Sol", (row) => String(row.soldiers)],
    ["Trn", (row) => String(row.training)],
    ["HP", (row) => String(row.health)],
    ["Mor", (row) => String(row.morale)],
    ["Food", (row) => String(row.food)],
    ["Tim", (row) => String(row.timber)],
    ["Ore", (row) => String(row.ore)],
    ["Stn", (row) => String(row.stone)],
    ["Wx", (row) => `${row.temperature}° ${row.condition}`],
  ]
  return h(
    "table",
    {},
    h("thead", {}, h("tr", {}, ...columns.map(([label]) => h("th", {}, label)))),
    h("tbody", {}, ...rows.map((row) => h("tr", {}, ...columns.map(([, get]) => h("td", {}, get(row)))))),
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

function renderClock(): void {
  if (!state) return
  const remaining = Math.max(0, state.nextTickAt - (Date.now() + clockOffset))
  const total = Math.ceil(remaining / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const pad = (n: number): string => String(n).padStart(2, "0")
  const left = hours > 0 ? `${hours}h ${pad(minutes)}m` : `${minutes}m ${pad(seconds)}s`
  els.clock.textContent = `Tick ${state.tick} · next in ${left}`
}

// ---- input ----------------------------------------------------------------
els.claimForm.addEventListener("submit", (event) => {
  event.preventDefault()
  els.claimMsg.textContent = ""
  send({ type: "claim", name: els.claimName.value, invite: els.claimInvite.value })
})

els.cmdForm.addEventListener("submit", (event) => {
  event.preventDefault()
  const text = els.cmd.value.trim()
  if (!text) return
  els.cmdMsg.textContent = ""
  send({ type: "command", text })
})

window.setInterval(renderClock, 1000)
connect()
