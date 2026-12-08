// A fight as a method, for plans: train a combat skill, or work on a Mastery Guild kill task, by fighting
// one enemy with one style and stance. It carries the combat engine's numbers from when the plan was made
// (kills an hour, XP an hour for each skill, GP an hour) and how it's set up (gear, spell, food), with
// what it uses up an hour (runes, ammo, food) as its inputs, so the route, its progress and the page
// treat it like any other method: computeRates() gives its rates, the plan gets you the runes and food it
// needs first, and it's registered in gd.methodByKey under its key (not in gd.methods: nothing gathers or
// makes with it). Isomorphic.

/**
 * @param fight { enemy (id), area (id), style, stance, skill (the combat skill the step trains),
 *   killsPerHour, xpPerHour: { skill: XP an hour }, profitPerHour, spell? (id), gear? (item ids), food? (item id),
 *   supplies?: [{ item, perHour, kind: 'rune'|'ammo'|'food' }], prayerPointsPerHour? }
 */
export function fightMethod(gd, fight) {
  const key = `Fight/${fight.enemy}/${fight.style}/${fight.stance ?? '-'}/${fight.skill}${fight.spell ? `/${String(fight.spell).split(':').pop()}` : ''}`;
  const supplies = (fight.supplies ?? []).filter((s) => s.item && s.perHour > 0).map((s) => ({ item: s.item, perHour: s.perHour, kind: s.kind }));
  const sig = JSON.stringify([fight.killsPerHour, supplies]);
  const had = gd.methodByKey.get(key);
  if (had?.kind === 'fight' && had.sig === sig) return had;
  const enemy = gd.enemies.find((e) => e.id === fight.enemy);
  const m = {
    key,
    id: key,
    kind: 'fight',
    skill: fight.skill,
    name: enemy?.name ?? fight.enemy,
    icon: enemy?.icon ?? null,
    level: 1,
    requires: [],
    enemy: fight.enemy,
    area: fight.area ?? null,
    style: fight.style,
    stance: fight.stance ?? null,
    spell: fight.spell ?? null,
    gear: fight.gear ?? null,
    food: fight.food ?? null,
    sig,
    fight: { killsPerHour: fight.killsPerHour, xpPerHour: { ...fight.xpPerHour }, profitPerHour: fight.profitPerHour ?? 0, prayerPointsPerHour: fight.prayerPointsPerHour ?? 0,
      supplies: supplies.map((s) => ({ ...s, value: (gd.itemValue?.(s.item) ?? 0) * s.perHour })) },
  };
  gd.methodByKey.set(key, m);
  return m;
}

// What a locked plan keeps of a fight method, to make it again after a restart (fightMethod(gd, data)).
export const fightData = (m) => ({ enemy: m.enemy, area: m.area, style: m.style, stance: m.stance, skill: m.skill, spell: m.spell, gear: m.gear, food: m.food,
  killsPerHour: m.fight.killsPerHour, xpPerHour: m.fight.xpPerHour, profitPerHour: m.fight.profitPerHour, prayerPointsPerHour: m.fight.prayerPointsPerHour,
  supplies: m.fight.supplies.map(({ item, perHour, kind }) => ({ item, perHour, kind })) });

/**
 * A fight from the combat engine, as fightMethod() data: `g` is optimiseGear()'s pick or a rankFights() row
 * ({ enemy, area, player, result }), fought in `style` with `food`, training `skill`.
 */
export function fightFrom(g, { style, skill, food = null, stance = undefined }) {
  const r = g.result;
  const p = g.player;
  const supplies = r.runesPerHour.map((x) => ({ item: x.item, perHour: x.perHour, kind: 'rune' }));
  if (p?.ammoId && r.ammoPerHour > 0) supplies.push({ item: p.ammoId, perHour: r.ammoPerHour, kind: 'ammo' });
  if (food && r.foodPerHour > 0) supplies.push({ item: food, perHour: r.foodPerHour, kind: 'food' });
  return {
    enemy: g.enemy.id,
    area: g.area?.id ?? g.area ?? null,
    style,
    stance: stance !== undefined ? stance : g.stance ?? p?.build?.stance ?? null,
    skill,
    killsPerHour: r.killsPerHour,
    xpPerHour: r.xpPerHour,
    profitPerHour: r.profitPerHour ?? 0,
    spell: (g.spell ?? p?.spell)?.id ?? null,
    gear: g.gear ?? p?.build?.gear ?? null,
    food: r.foodPerHour > 0 ? food : null,
    supplies,
    prayerPointsPerHour: r.prayerPointsPerHour ?? 0,
  };
}

// A fight method's rates, in computeRates' shape: one kill per action, using up its runes, ammo and food.
// The level doesn't change them (they're from when the plan was made).
export function fightRates(method) {
  const f = method.fight;
  const perHour = Math.max(f.killsPerHour, 1e-9);
  return {
    key: method.key,
    method,
    adjusted: method,
    level: 1,
    msPerCycle: 3.6e6 / perHour,
    slowMsPerXp: 3.6e6 / perHour,
    cyclesPerHour: perHour,
    completionsPerHour: perHour,
    hits: null,
    xpPerHour: f.xpPerHour[method.skill] ?? 0,
    outputs: [],
    inputs: (f.supplies ?? []).map((s) => ({ item: s.item, perHour: s.perHour, value: s.value ?? 0, kind: s.kind })),
    currencies: {},
    grossPerHour: Math.max(0, f.profitPerHour),
    costPerHour: Math.max(0, -f.profitPerHour),
    profitPerHour: f.profitPerHour,
    successChance: null,
    hpLossPerHour: 0,
    food: null,
    passive: false,
    note: `${method.style}${method.stance ? `, ${method.stance} stance` : ''}`,
    toolUse: [],
  };
}
