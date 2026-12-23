// Hover text for the game's orders, region figures and nation figures.
// Pure data and string-building, with no DOM, so the tests can check it against the simulation's own constants.
// The client shares no imports with the server, so the numbers here are written out; src/model/tips.test.ts keeps them honest.

export interface Tip {
  title: string
  text: string
  /** What the thing is good for. */
  pros?: string
  /** What it costs or risks. */
  cons?: string
}

/** Orders, keyed by the word a command starts with. A declare order is keyed by its first two words: "declare war" is "declare-war". */
export const ORDER_TIPS: Record<string, Tip> = {
  develop: {
    title: "Develop",
    text: "Put idle workers on the land. Farming adds the harvest to the region's food and earns the same amount in wealth. Timber, ore or stone sells the region's stock for 2, 3 and 2 wealth each. The workers come home when it finishes, sooner with more workers and better land.",
    pros: "The main way to earn wealth, and farming feeds the region too.",
    cons: "The workers are tied up until it ends. Farming wears farmability by 10% of the yield, and riots or bandits cut the yield.",
  },
  mine: {
    title: "Mine",
    text: "Send idle workers to dig timber, ore or stone into the region's stock. It always takes 4 ticks, however many workers. Ore comes best from mountains and hills, timber from forest, stone from mountains and hills.",
    pros: "Stock feeds Train, Expand and Bolster, and can be sold later with Develop.",
    cons: "It earns no wealth by itself, and poor terrain yields less than 1 per worker, though every Mine brings in at least 1.",
  },
  enlist: {
    title: "Enlist",
    text: "Turn idle workers into soldiers. It takes 1 tick for every 5 recruits, and at least 2.",
    pros: "Soldiers defend the region and are the only ones who can attack.",
    cons: "Recruits start at training 10, which drags the region's average down. Soldiers cannot work or farm, and cannot go back to being workers.",
  },
  quell: {
    title: "Quell",
    text: "Send soldiers of a region of yours, or aboard one of your boats, against its bandits and riots. It takes 1 tick for every 5 soldiers, and at least 2. Each soldier gives it a 10% chance to work, so 10 or more cannot fail. If it works, each conflict there loses 8 to 28 intensity; either way the place loses 1 to 4 morale, and the soldiers return.",
    pros: "Bandits and riots stop cutting yields, stealing and killing, without needing 6 soldiers standing there.",
    cons: "The soldiers are away while they work, so the region is guarded by fewer, and they can still be hurt there. Fewer than 10 soldiers can fail, and then the morale is lost for nothing. More soldiers also take longer to come back.",
  },
  settle: {
    title: "Settle",
    text: "Turn idle workers into farmers. A region with farmers harvests 20 food on a cycle. The more farmers in a region, the fewer ticks for it to produce food (1 farmer takes 22 ticks while 50 farmers take 2, the fastest it gets).",
    pros: "Steady food whatever the weather, and food drives population growth.",
    cons: "Each harvest wears 2 points of farmability. Farmers cannot be turned back, and no longer take orders.",
  },
  train: {
    title: "Train",
    text: "Spend ore and workers to drill the region's soldiers: +1 training for each ore, up to 100. It takes 2 worker-ticks per ore, and at least 2 ticks.",
    pros: "Trained soldiers fight harder (strength scales with 50 + training) and march faster.",
    cons: "Needs soldiers already there. The ore is gone even if the order is interrupted, and later recruits pull the average down.",
  },
  expand: {
    title: "Expand",
    text: "Spend timber and workers to raise the region's population max: +1 for each timber, up to 100. It takes 2 worker-ticks per timber, and at least 2 ticks.",
    pros: "More room means faster growth and space for people to move in or settle.",
    cons: "The timber is gone even if the order is interrupted, and the workers are busy until it ends.",
  },
  bolster: {
    title: "Bolster",
    text: "Spend stone and workers to fortify the region: +1 defense for each stone, up to 100. It takes 2 worker-ticks per stone, and at least 2 ticks.",
    pros: "Each point adds 1% to the defenders' strength.",
    cons: "Helps only when you are attacked. The stone is spent even if the order is interrupted, and at 50 defense a black border shows everyone the region is strong.",
  },
  move: {
    title: "Move",
    text: "Send workers, soldiers, food, timber, ore or stone from one region of yours to another, or send any of them to a region of an ally, where they become theirs. Travel time depends on path length, terrain, weather and, for soldiers, training. Your hero can go too, alone or with soldiers, at the pace of the slower of them (it keeps pace with soldiers of training 50).",
    pros: "Rebalances people and supplies, such as food to a starving region or soldiers to a border, and lets you help an ally.",
    cons: "The route must run through your land and your allies' land, never unclaimed or hostile regions. A region you took by sea is cut off until land of yours or an ally's joins it. People in transit cannot work or fight, the destination needs room under its population max, and if the pact ends, or the destination is captured, before they arrive, they turn back to where they set out from (and are lost if that region has fallen too).",
  },
  attack: {
    title: "Attack",
    text: "Send idle soldiers from one of your regions against a region you can reach through your own land. If you do not say where from, they set out from your closest region (by path cost) that has enough idle soldiers. If your strength beats the defenders' you take the region, and loot 12% of its owner's wealth (half the food, if it was unclaimed). Another nation's land can only be attacked once you have declared war on it; unclaimed land, at any time. Your hero can attack with soldiers from the region it stands in, or alone, and enters the region if you win.",
    pros: "The only way to gain regions, which raise your skill and so your action slots.",
    cons: "A failed attack loses at least half the soldiers. A hero cannot be killed by one, but has a 50% chance of losing 1 power, never below 1. Defenders gain from terrain (mountains +60%) and defense, and storms or snow weaken you by 15%. If peace is made while your soldiers march, the attack is called off and they come home.",
  },
  trade: {
    title: "Trade",
    text: "Spend wealth to buy workers, food, timber, ore or stone: 10 wealth for each unit, delivered 3 ticks later. Soldiers and farmers cannot be bought: Enlist and Settle turn workers into them.",
    pros: "Fills any gap at once, with no workers or good terrain needed.",
    cons: "Dear: Develop earns only 1 to 3 wealth per unit. Bought workers still need room in the region.",
  },
  assemble: {
    title: "Assemble boat",
    text: "Only on a coast region you own. Put workers, soldiers, farmers, food, timber, ore and stone from the region aboard a new boat, which floats off its shores after 2 ticks. Anything you leave out is 0, but a boat needs at least 1 worker, soldier or farmer aboard. Your hero can go aboard too, and is enough of a crew by itself. Only one boat can lie off a shore: where one of yours already lies and is idle, the same order loads more onto it (for 2 ticks), and then it needs no new people.",
    pros: "The only way across the sea, and to an island no path reaches: carry a whole expedition, with its supplies, to any other shore, and top it up from the quay.",
    cons: "The people and goods leave the region until the boat lands, the order holds a slot for 2 ticks, and everything aboard is lost if the boat is sunk.",
  },
  fish: {
    title: "Fish",
    text: "Send idle workers aboard a boat to fish off the shore it lies at. It takes as long and yields as much as a farm Develop on that region's land, but the catch comes aboard the boat as food, and earns the same in wealth. Workers return to the boat when it ends.",
    pros: "Feeds the crew at sea, earns wealth, and unlike farming it never wears the shore's farmability.",
    cons: "It needs a boat, which costs an action and people who can no longer enlist, settle or expand. The boat takes one order at a time.",
  },
  sail: {
    title: "Sail",
    text: "Move a boat to the shores of any other region. It takes 1 tick for every 200 of path length between the two regions along the borders, and at least 1. If an enemy boat lies there, every soldier aboard attacks it.",
    pros: "Reaches regions your land does not, and a win sinks the other boat, or drives it to a free shore beside it if a hero is aboard.",
    cons: "A failed attack fails the voyage and the boat stays where it was. It is refused a shore where your own boat, or one of a nation you are not at war with, already lies. If that boat arrives there while you are still on your way, yours puts in at the last free shore on its route instead, or stays put if none is free. Hunger and unrest still follow the boat.",
  },
  land: {
    title: "Land",
    text: "Bring everyone and everything aboard ashore at the coast region the boat lies off, after 2 ticks. At a region of yours they join it, if there is room. At anyone else's, every soldier aboard, and your hero if it is there, attacks first, and a win takes the region.",
    pros: "Delivers an army or settlers across the sea, and the boat's cargo with them.",
    cons: "A failed landing leaves the boat afloat with its survivors. It is refused if the shore is not a coast region, or the shore is not yours and neither soldiers nor your hero are aboard.",
  },
  "declare-war": {
    title: "Declare war",
    text: "Declare war on another nation. It takes 4 ticks, like any declaration, and needs no answer. Only at war can you attack its land or land a boat's soldiers there; unclaimed land can be attacked at any time. The war lasts until you make peace or ally. A vassal can declare war on its victor alone: after two declarations, at least 40 ticks apart and with no peace between them, it is free and at war with it.",
    pros: "Opens that nation's land to your attacks, and its boats to your boats.",
    cons: "Their land is open to their attacks too. If you were allied, the alliance ends and every region of yours loses 10 morale; war on anyone else costs no morale. After declaring war on a nation you cannot declare war on it again for 40 ticks, even if you have made peace.",
  },
  "declare-peace": {
    title: "Declare peace",
    text: "Offer peace to a nation you are at war with. It takes 4 ticks to deliver; then they have 12 ticks to accept or decline (a bot always accepts). Peace simply ends the war: no alliance comes with it. A victor can also offer it to a vassal that has declared war on it once: if the vassal accepts, its count starts over.",
    pros: "Ends the fighting: neither side can attack the other's land, and attacks already marching are called off.",
    cons: "They may refuse, and a refused or ignored offer cannot be repeated for 40 ticks. Only possible during a war, or a vassal's revolt.",
  },
  "declare-surrender": {
    title: "Declare surrender",
    text: "Offer to surrender to a nation you are at war with. It takes 4 ticks to deliver; then they have 12 ticks to accept or decline. Only a player can take a surrender, never a bot, and a bot never offers one. If they accept, you become their vassal: half your wealth goes to them at once, morale in all your regions becomes the median of their regions', your war with them ends, and from then on you are at war and allied as they are.",
    pros: "Ends the war with them and keeps all your land. They must also defend you, since your enemies are now theirs.",
    cons: "Your hero is lost for good. A vassal cannot enlist, attack or declare anything but war on its victor, which frees it the second time. Half of its taxes and develop income goes to the victor, who may give orders in its regions. Only possible during a war.",
  },
  "declare-alliance": {
    title: "Declare alliance",
    text: "Propose an alliance to another nation for 1 to 1000 ticks. It takes 4 ticks to deliver; then they have 12 ticks to answer (a bot always accepts). Allowed during a war: allying ends it.",
    pros: "Move people and goods into each other's land, and if every surviving nation is allied, the wealthiest wins.",
    cons: "They may refuse, and a refused or ignored proposal cannot be repeated for 40 ticks. A declaration of war by either side ends it.",
  },
}

/** The key into ORDER_TIPS for the start of a command or an order description, or null if it is not an order. */
export function orderTipKey(text: string): string | null {
  const words = text.trim().toLowerCase().split(/\s+/)
  const word = words[0] ?? ""
  const key = word === "declare" ? `declare-${words[1] ?? ""}` : word
  return Object.prototype.hasOwnProperty.call(ORDER_TIPS, key) ? key : null
}

/** Region figures, keyed by what they are. The same figures are shown spelled out on the region card and abbreviated in the tables. */
export const REGION_TIPS: Record<string, Tip> = {
  region: { title: "Region", text: "The region's name and number. Commands accept either." },
  owner: { title: "Owner", text: "The nation that holds the region." },
  terrain: {
    title: "Terrain",
    text: "Decides what mining yields, how slowly armies cross it, and how well it defends: mountains +60% for defenders, hills +35%, forest +20%, desert +5%, plains and coast none.",
  },
  farmability: {
    title: "Farmability",
    text: "How fertile the land is, 0 to 100. It sets how much a farm Develop yields. Rain adds 5 a tick, a storm takes 5 a tick, snow takes 10 a tick, and every region gains 1 every 10 ticks. Farm Develop wears it by 10% of the yield, and each farmer harvest wears 2.",
  },
  weather: {
    title: "Temperature and weather",
    text: "Farming suits 8 to 26 degrees best and falls off in cold and heat. Rain refills farmability. Storms and snow slow travel by 40% and weaken attackers, and rain or heat slow it by 15%. Snow, heat and storms also cost every region a nation holds 1 health a tick.",
  },
  workers: {
    title: "Workers",
    text: "Idle people who can take orders. Develop, Mine, Enlist, Settle, Train, Expand and Bolster all use workers, who are away until the order ends. Only workers are born, while there is food and room.",
  },
  soldiers: {
    title: "Soldiers",
    text: "Idle soldiers. They defend the region and can be sent to Attack or Move. Made by Enlist, and they cannot work.",
  },
  farmers: {
    title: "Farmers",
    text: "Settled people who harvest 20 food on a cycle. The more farmers in a region, the fewer ticks for it to produce food (1 farmer takes 22 ticks while 50 farmers take 2, the fastest it gets). Each harvest wears 2 farmability, and a region with no farmability waits. There is no limit on farmers beyond the region's population max.",
  },
  population: {
    title: "Population",
    text: "Workers (including those away on orders), soldiers and farmers in the region, plus anyone aboard a boat that set out from it (they count here until they land elsewhere), out of its population max. Growth slows as it fills and stops at the max. Everyone eats: 1 food per 20 people each tick. Raise the max with Expand.",
  },
  training: {
    title: "Training",
    text: "How drilled the soldiers are, 0 to 100. Fighting strength scales with 50 + training, and trained soldiers march faster. New recruits start at 10. Raised by Train, using ore.",
  },
  defense: {
    title: "Defense",
    text: "Fortification, 0 to 100. Each point adds 1% to the defenders' strength. At 50 a black border shows it on the map. Raised by Bolster, using stone.",
  },
  health: {
    title: "Health",
    text: "0 to 100. Scales both fighting strength and population growth; in battle it counts as at least 1, so soldiers always have some strength. People who arrive bring their health with them, and the region takes the average of everyone who belongs there. It recovers 1 a tick, up to 80, while the region is calm and began the tick with food, and every worker born adds 1 (up to 100). It falls 3 to 6 a tick in a region or boat that began the tick with no food, 1 a tick under snow, heat or a storm, and 1 to 3 a tick during riots.",
  },
  morale: {
    title: "Morale",
    text: "0 to 100. Scales fighting strength and population growth. It falls by 1 a tick with no food, 2 a tick while bandits are about, 2 when wildlife strikes or a rioter kills a soldier, and 10 in every region when your nation declares war on an ally. It recovers slowly, up to 70, while the region is fed and free of bandits. Below 28 a riot can start.",
  },
  boat: {
    title: "Boat",
    text: "A boat floats off the shores of a region and carries workers, soldiers, farmers and goods. Its people eat 1 food per 20 each tick, and it suffers hunger, bandits and riots like a region (a boat that begins a tick with no food loses 3 to 6 health), but nobody is born aboard. Click it to give it orders: Fish, Sail or Land. A boat with nobody left aboard drifts away. You can see what is aboard another nation's boat when it lies off a region next to one of your boats.",
  },
  food: {
    title: "Food",
    text: "The region's store. Births need it and grow in proportion to it, and people eat 1 per 20 of them each tick. At zero, morale falls by 1 a tick, and a region that began the tick with none loses 3 to 6 health. Made by farmers and farm Develop, or bought with Trade.",
  },
  hero: {
    title: "Hero",
    text: "A star on the map marks a region where a hero stands. Its owner's soldiers there defend with it. You can see that another nation's hero is in a region beside yours, but not how strong it is. A hero away on an order has no star, and one aboard a boat has it on the boat.",
  },
  timber: { title: "Timber", text: "The region's stock. Expand spends 1 per point of population max. Develop sells it for 2 wealth each. Mine adds to it." },
  ore: { title: "Ore", text: "The region's stock. Train spends 1 per point of training. Develop sells it for 3 wealth each. Mine adds to it." },
  stone: { title: "Stone", text: "The region's stock. Bolster spends 1 per point of defense. Develop sells it for 2 wealth each. Mine adds to it." },
}

/** The game modes players vote on, keyed by mode id. */
export const MODE_TIPS: Record<string, Tip> = {
  campaign: {
    title: "Campaign",
    text: "Starts at one tick every minute and slows as nations grow: 2 minutes once half the players reach skill 2, 2 hours at skill 3, 4 hours at skill 4 and 8 hours at skill 5. Bots, vassals and players who have lost everything are not counted. A long game played over days, and you can check in now and then.",
    pros: "Time to plan, trade and bargain, and it fits around a busy day.",
    cons: "Slow. It needs players who keep coming back, and a game takes a long while to finish.",
  },
  classic: {
    title: "Classic",
    text: "One tick every 45 seconds. A live game: orders finish within minutes.",
    pros: "Quick games you can finish in a sitting. It is the mode if nobody votes.",
    cons: "You need to be at the keyboard, and what you do not watch changes without you.",
  },
  frenzy: {
    title: "Frenzy",
    text: "One tick every 25 seconds. The fastest game: orders, harvests, weather and raids all come round quickly.",
    pros: "Short, tense games.",
    cons: "Demands constant attention, and a slow reply can cost you a region.",
  },
  "map-random": {
    title: "Random land",
    text: "A landmass made fresh for this game: 20 to 100 regions joined by paths, with terrain, people and stores rolled from the seed. Every homeland starts with 40 workers and 28 soldiers.",
    pros: "Nobody knows the map in advance, and every start is equal.",
    cons: "No familiar geography to plan around.",
  },
  "map-world": {
    title: "World map",
    text: "The real world in 55 regions, joined by land borders only: an army cannot cross water, so the seas are crossed by boat. Each region starts with its real people (one per 20 million) and real stores, so India begins with 85 and Greenland with 1; your homeland keeps them, and its economy adds to your treasury.",
    pros: "Familiar geography, and a real choice of where to start: crowded and rich, or empty and remote.",
    cons: "Starts are not equal: a small homeland is easy prey.",
  },
}

/** The tables' abbreviated headings and the figure each stands for. */
export const TABLE_COLUMNS: { label: string; tip: string }[] = [
  { label: "Region", tip: "region" },
  { label: "Owner", tip: "owner" },
  { label: "Wkr", tip: "workers" },
  { label: "Sol", tip: "soldiers" },
  { label: "Frm", tip: "farmers" },
  { label: "Pop", tip: "population" },
  { label: "Trn", tip: "training" },
  { label: "Def", tip: "defense" },
  { label: "HP", tip: "health" },
  { label: "Mor", tip: "morale" },
  { label: "Food", tip: "food" },
  { label: "Tim", tip: "timber" },
  { label: "Ore", tip: "ore" },
  { label: "Stn", tip: "stone" },
  { label: "Wx", tip: "weather" },
]

/** Your nation's figures, keyed by the label the panel shows. */
export const NATION_TIPS: Record<string, Tip> = {
  Wealth: {
    title: "Wealth",
    text: "Your treasury. Develop and taxes earn it; upkeep (2 per square root of your regions, plus 2 per square root of your soldiers, rounded up) and Trade spend it, Trade at 10 wealth a unit. An empty treasury costs every region 2 morale a tick, down to no lower than 20, and gives each region a 1% chance a tick that a soldier disbands. Conquerors loot 12% of it when they take a region from you, and if every survivor is allied the wealthiest nation wins.",
  },
  Taxation: {
    title: "Taxation",
    text: "The rate you tax your people each tick, in steps of 10. Every region you hold pays (its population + its morale) x the rate x 0.5 in wealth, rounded up, and counts everyone on orders or aboard boats that set out from it. Below 50 morale it pays less in proportion: half as much at 25, nothing at 0. Taxes cost morale: every region loses 1 morale a tick for each 10 points of rate above 10%, up to 9 at 100%. At 10% nothing is lost, and at 0% each region gains 1. Upkeep is paid out of the same treasury, and an empty one costs every region 2 morale a tick, down to no lower than 20, and gives each region a 1% chance a tick that a soldier disbands.",
  },
  Skill: {
    title: "Skill",
    text: "Everyone starts at 1, which allows two actions at once. Earned by the most regions you have ever held: 2 at 3 regions, 3 at 6, 4 at 10, 5 at 15. Each level adds one action slot, so more orders can run at once. It is never lost.",
  },
  "Actions in progress": {
    title: "Actions in progress",
    text: "Orders under way against the number you may run at once. Every order holds a slot until it resolves, so a new order is refused when they are all taken.",
  },
  Regions: { title: "Regions", text: "How many regions you hold now. Taking more raises your skill. Lose them all and your nation falls." },
  Population: { title: "Population", text: "Workers, soldiers and farmers across all your regions. People on the move are counted too." },
  Hero: {
    title: "Hero",
    text: "One person who can move and attack, alone or with soldiers. Each point of power fights like 5 soldiers of its side, in attack or in defense of the region it stands in. It starts at power 1. If the region it stands in is captured, it loses 1 power and falls back to your nearest region by path or sea; away on an order or aboard a boat, it is safe from that. It adds nothing to fights between boats, but a beaten boat with a hero aboard escapes to a free shore beside it if there is one. It is lost for good at 0 power, if it has no region of yours to go back to, or if you surrender.",
  },
  Abilities: {
    title: "Abilities",
    text: "What your hero has learned, up to 10. Another player's nation holds two abilities for your hero, always the same two. Each time you declare war on that nation, send it a proposal or accept one of its, you may take one of them. Bots teach nothing.",
  },
  Alliances: {
    title: "Alliances",
    text: "Nations allied with you, and the tick each pact ends. A declaration of war by either side breaks the pact. If every surviving nation is allied, the game ends.",
  },
  Wars: {
    title: "Wars",
    text: "Nations you are at war with. Only at war can either side attack the other's land. A war lasts until one side offers peace and the other accepts, or the two ally. Declaring war on an ally costs every region of the declaring nation 10 morale; on anyone else, nothing.",
  },
  "Proposals sent": {
    title: "Proposals sent",
    text: "Alliance offers still waiting for an answer. Each lapses after 12 ticks, and a refused or lapsed one cannot be repeated for 40.",
  },
  Conflicts: {
    title: "Conflicts",
    text: "Bandits and riots in your regions. Their intensity, at most 100, is the percentage cut from what workers produce there, and population stops growing. Bandits can appear where 20 or more workers and farmers live with 5 or fewer soldiers (6% a tick with none, 1% with 5). Each tick they steal 1 to 5 of one resource, and 6 soldiers drive them out. Riots can start below 28 morale. Each tick they cost 1 to 3 health and may kill a soldier, and they fade once morale is back to 50.",
  },
}

export interface HoverRegion {
  id: number
  name: string
  terrain: string
  ownerName: string | null
  marks: { village: boolean; castle: boolean; farmhouse: boolean; fortified: boolean }
}

export interface HoverSheet {
  farmabilityPct: number
  temperature: number
  condition: string
  workers: number
  soldiers: number
  farmers: number
  popMax: number
  population: number
  training: number
  defense: number
  health: number
  morale: number
  food: number
  timber: number
  ore: number
  stone: number
}

/** A short version of the region card, for hovering over a region on the map. */
export function regionHover(region: HoverRegion, sheet?: HoverSheet): { title: string; lines: string[] } {
  const lines = [`${region.terrain} · ${region.ownerName ?? "unclaimed"}`]
  const shown = (["village", "farmhouse", "castle", "fortified"] as const).filter((mark) => region.marks[mark])
  if (shown.length) lines.push(`Shows: ${shown.join(", ")}`)
  if (sheet) {
    lines.push(
      `Farmability ${sheet.farmabilityPct} · ${sheet.temperature}° ${sheet.condition}`,
      `Workers ${sheet.workers} · soldiers ${sheet.soldiers} · farmers ${sheet.farmers} · pop ${sheet.population}/${sheet.popMax}`,
      `Training ${sheet.training} · defense ${sheet.defense} · health ${sheet.health} · morale ${sheet.morale}`,
      `Food ${sheet.food} · timber ${sheet.timber} · ore ${sheet.ore} · stone ${sheet.stone}`,
    )
  } else {
    lines.push("Figures show only for your regions and the ones that border them.")
  }
  return { title: `${region.name} (region ${region.id})`, lines }
}

export interface HoverBoat {
  id: number
  name: string
  regionName: string
  ownerName: string
}

export interface HoverBoatSheet {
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
  assembling: boolean
  unrest: string | null
}

/** A short version of the boat card, for hovering over a boat on the map. Only the owner's own boats show what is aboard. */
export function boatHover(boat: HoverBoat, sheet?: HoverBoatSheet, own = true): { title: string; lines: string[] } {
  const lines = [`Off ${boat.regionName} · ${boat.ownerName}`]
  if (sheet) {
    lines.push(
      `Workers ${sheet.workers}${sheet.fishing ? ` (+${sheet.fishing} fishing)` : ""} · soldiers ${sheet.soldiers} · farmers ${sheet.farmers}`,
      `Training ${sheet.training} · health ${sheet.health} · morale ${sheet.morale}`,
      `Food ${sheet.food} · timber ${sheet.timber} · ore ${sheet.ore} · stone ${sheet.stone}`,
    )
    // What another nation's boat is doing is not shown, only what is aboard.
    if (own) lines.push(sheet.assembling ? "Being assembled" : sheet.order ? `Busy: ${sheet.order}` : "Idle")
    if (own && sheet.unrest) lines.push(`Trouble aboard: ${sheet.unrest}`)
  } else {
    lines.push("What is aboard shows only for your own boats and boats beside them.")
  }
  return { title: boat.name, lines }
}

export type MarkKind = "village" | "farmhouse" | "castle"

/** How many workers, farmers or soldiers a region needs before its town, farmhouse or castle shows on the map. */
export const MARK_MIN = 20

const MARK_WORDS: Record<MarkKind, { thing: string; people: string }> = {
  village: { thing: "Town", people: "workers" },
  farmhouse: { thing: "Farm", people: "farmers" },
  castle: { thing: "Castle", people: "soldiers" },
}

/** Hover text for a picture on the map that stands for a region's people. */
export function markHover(kind: MarkKind, regionName: string): string {
  const word = MARK_WORDS[kind]
  return `${word.thing} of ${regionName}. This indicates that at least ${MARK_MIN} ${word.people} live in the region.`
}
