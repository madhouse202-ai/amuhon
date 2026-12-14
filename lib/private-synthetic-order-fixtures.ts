export const PRIVATE_SYNTHETIC_WORKS = Object.freeze([
  { id: "synthetic-story-01", title: "The Lantern on Cedar Hill", author: "Mina Aster (fictional)", text: "At dusk, a small lantern appeared beside the cedar path. Every evening, its warm light helped travelers find their way home. The keeper wrote a new note for each visitor, and the hill slowly became a place where neighbors met." },
  { id: "synthetic-story-02", title: "A Map Drawn by Rain", author: "Ren Rowan (fictional)", text: "Rain traced silver lines across the window. Ren followed them on a paper map, inventing rivers, bridges, and quiet villages. By morning the map had dried, but its imagined journey remained bright in memory." },
  { id: "synthetic-story-03", title: "The Bird Who Kept Time", author: "Sora Wren (fictional)", text: "A little bird visited the station clock every day. It sang when the hands met at noon, reminding the waiting people to look up and notice the sky. Soon the whole town paused to listen." },
] as const);

export type PrivateSyntheticWorkId = typeof PRIVATE_SYNTHETIC_WORKS[number]["id"];
