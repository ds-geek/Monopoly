/**
 * The conventional 40-square board and its title deeds. Static data only: ownership,
 * mortgages and buildings live in the game state, keyed by the same ids.
 */

const street = (id, name, group, price, buildCost, rents) => ({ id, name, kind: "street", group, price, mortgage: price / 2, buildCost, rents });
const railroad = (id, name) => ({ id, name, kind: "railroad", group: "Railroad", price: 200, mortgage: 100 });
const utility = (id, name) => ({ id, name, kind: "utility", group: "Utility", price: 150, mortgage: 75 });
const special = (id, name, kind, extra = {}) => ({ id, name, kind, ...extra });

export const SQUARES = [
  special("go", "GO", "go"),
  street("mediterranean", "Mediterranean Avenue", "Brown", 60, 50, [2, 10, 30, 90, 160, 250]),
  special("chest-1", "Community Chest", "chest"),
  street("baltic", "Baltic Avenue", "Brown", 60, 50, [4, 20, 60, 180, 320, 450]),
  special("income-tax", "Income Tax", "tax", { amount: 200 }),
  railroad("reading-railroad", "Reading Railroad"),
  street("oriental", "Oriental Avenue", "Light Blue", 100, 50, [6, 30, 90, 270, 400, 550]),
  special("chance-1", "Chance", "chance"),
  street("vermont", "Vermont Avenue", "Light Blue", 100, 50, [6, 30, 90, 270, 400, 550]),
  street("connecticut", "Connecticut Avenue", "Light Blue", 120, 50, [8, 40, 100, 300, 450, 600]),
  special("jail", "Jail / Just Visiting", "jail"),
  street("st-charles", "St. Charles Place", "Pink", 140, 100, [10, 50, 150, 450, 625, 750]),
  utility("electric-company", "Electric Company"),
  street("states", "States Avenue", "Pink", 140, 100, [10, 50, 150, 450, 625, 750]),
  street("virginia", "Virginia Avenue", "Pink", 160, 100, [12, 60, 180, 500, 700, 900]),
  railroad("pennsylvania-railroad", "Pennsylvania Railroad"),
  street("st-james", "St. James Place", "Orange", 180, 100, [14, 70, 200, 550, 750, 950]),
  special("chest-2", "Community Chest", "chest"),
  street("tennessee", "Tennessee Avenue", "Orange", 180, 100, [14, 70, 200, 550, 750, 950]),
  street("new-york", "New York Avenue", "Orange", 200, 100, [16, 80, 220, 600, 800, 1000]),
  special("free-parking", "Free Parking", "parking"),
  street("kentucky", "Kentucky Avenue", "Red", 220, 150, [18, 90, 250, 700, 875, 1050]),
  special("chance-2", "Chance", "chance"),
  street("indiana", "Indiana Avenue", "Red", 220, 150, [18, 90, 250, 700, 875, 1050]),
  street("illinois", "Illinois Avenue", "Red", 240, 150, [20, 100, 300, 750, 925, 1100]),
  railroad("bo-railroad", "B. & O. Railroad"),
  street("atlantic", "Atlantic Avenue", "Yellow", 260, 150, [22, 110, 330, 800, 975, 1150]),
  street("ventnor", "Ventnor Avenue", "Yellow", 260, 150, [22, 110, 330, 800, 975, 1150]),
  utility("water-works", "Water Works"),
  street("marvin-gardens", "Marvin Gardens", "Yellow", 280, 150, [24, 120, 360, 850, 1025, 1200]),
  special("go-to-jail", "Go to Jail", "gotojail"),
  street("pacific", "Pacific Avenue", "Green", 300, 200, [26, 130, 390, 900, 1100, 1275]),
  street("north-carolina", "North Carolina Avenue", "Green", 300, 200, [26, 130, 390, 900, 1100, 1275]),
  special("chest-3", "Community Chest", "chest"),
  street("pennsylvania-avenue", "Pennsylvania Avenue", "Green", 320, 200, [28, 150, 450, 1000, 1200, 1400]),
  railroad("short-line", "Short Line"),
  special("chance-3", "Chance", "chance"),
  street("park-place", "Park Place", "Dark Blue", 350, 200, [35, 175, 500, 1100, 1300, 1500]),
  special("luxury-tax", "Luxury Tax", "tax", { amount: 100 }),
  street("boardwalk", "Boardwalk", "Dark Blue", 400, 200, [50, 200, 600, 1400, 1700, 2000])
].map((square, index) => Object.freeze({ ...square, index }));

export const BOARD_SIZE = SQUARES.length;
export const JAIL_INDEX = SQUARES.findIndex(square => square.kind === "jail");
export const OWNABLE_KINDS = new Set(["street", "railroad", "utility"]);
export const DEEDS = SQUARES.filter(square => OWNABLE_KINDS.has(square.kind));
export const DEED = Object.fromEntries(DEEDS.map(deed => [deed.id, deed]));
export const GROUP_COLORS = {
  Brown: "#8a5a3c", "Light Blue": "#8fd0f0", Pink: "#d6489b", Orange: "#f28c28", Red: "#e03131",
  Yellow: "#f2d024", Green: "#2f9e44", "Dark Blue": "#2b4ac2", Railroad: "#3d3d3d", Utility: "#8a8f98"
};
export const GROUP_SIZES = DEEDS.reduce((sizes, deed) => {
  if (deed.kind === "street") sizes[deed.group] = (sizes[deed.group] || 0) + 1;
  return sizes;
}, {});

export function deed(id) {
  const found = DEED[id];
  if (!found) throw new Error("Property not found.");
  return found;
}

/** Find a square from loose spoken or typed text ("boardwalk", "B&O", "electric"). */
/**
 * The square a name means. Where several fit, a street before a railroad ("Pennsylvania" is the avenue),
 * then the first one ahead of square `from` (a token moving "to Chance" goes to the next Chance).
 */
export function findSquare(text, { from = null } = {}) {
  const needle = String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (!needle) return null;
  const normalized = SQUARES.map(square => ({ square, name: square.name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() }));
  const ahead = item => (Number.isInteger(from) ? (item.square.index - from - 1 + SQUARES.length) % SQUARES.length : item.square.index);
  const best = list => list.sort((a, b) => Number(b.square.kind === "street") - Number(a.square.kind === "street") || ahead(a) - ahead(b))[0]?.square;
  return best(normalized.filter(item => item.name === needle))
    || best(normalized.filter(item => item.name.startsWith(needle)))
    || best(normalized.filter(item => needle.length >= 4 && item.name.includes(needle)))
    || null;
}
