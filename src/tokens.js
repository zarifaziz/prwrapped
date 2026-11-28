// The token slide's comparison: one set line per size of count, chosen by the count alone.
//
// Every line pictures the count as one token per metre, per second or per year, so none of them needs a guess about
// how many words a token is. The constants are published figures:
//   400 m          one lap of a standard outdoor running track in lane 1 (World Athletics Track and Field Facilities Manual)
//   42,195 m       the marathon (World Athletics Technical Rules, road races)
//   86,400 s       one day
//   40,075,017 m   the Earth's equatorial circumference (WGS 84 ellipsoid, radius 6,378,137 m, rounded up)
//   768,800,000 m  to the Moon and back, at NASA's average distance of 384,400 km each way
//   14 billion     above the age of the universe, 13.787 ± 0.020 billion years (Planck 2018 results VI), so "every year
//                  since the Big Bang" holds wherever in that range the true age is
export const LAP = 400n, MARATHON = 42195n, DAY = 86400n, EARTH = 40075017n, MOON_RETURN = 768800000n, BIG_BANG = 14000000000n;

const fmt = (n) => Number(n).toLocaleString("en-US");

// How many times unit goes into n, never rounded up: one decimal under 10 ("9.6"), whole from 10 ("23").
export function multiple(n, unit) {
  const tenths = (BigInt(n) * 10n) / unit;
  return tenths >= 100n || tenths % 10n === 0n ? fmt(tenths / 10n) : `${tenths / 10n}.${tenths % 10n}`;
}
const of = (n, unit, one, many) => { const x = multiple(n, unit); return `${x} ${x === "1" ? one : many}`; };

// Lowest count first. A count takes the last band it reaches, so every multiple printed is at least 1.
export const LADDER = [
  { from: 1n, line: () => "At one token a metre, that is less than one lap of a running track.", tail: "Barely warmed up." },
  { from: LAP, line: (n) => `At one token a metre, that is ${of(n, LAP, "lap", "laps")} of a running track.`, tail: "A light jog." },
  { from: MARATHON, line: (n) => `At one token a metre, that is ${of(n, MARATHON, "marathon", "marathons")}.`, tail: "No medal, though." },
  { from: 1000000n, line: (n) => `Read out at one token a second, that takes ${fmt(BigInt(n) / DAY)} full days.`, tail: "No sleeping." },
  { from: EARTH, line: (n) => `At one token a metre, that is ${of(n, EARTH, "lap", "laps")} of the Earth.`, tail: "The long way round." },
  { from: MOON_RETURN, line: (n) => `At one token a metre, that is to the Moon and back ${multiple(n, MOON_RETURN) === "1" ? "once" : `${multiple(n, MOON_RETURN)} times`}.`, tail: "No flag was planted." },
  { from: BIG_BANG, line: (n) => (BigInt(n) < 2n * BIG_BANG ? "That is more tokens than there have been years since the Big Bang." : `That is ${fmt(BigInt(n) / BIG_BANG)} tokens for every year since the Big Bang.`), tail: "The universe got more done." },
];

// total: a positive whole number of tokens.
export function analogy(total) {
  const band = LADDER.findLast((b) => BigInt(total) >= b.from);
  return { line: band.line(total), tail: band.tail };
}
