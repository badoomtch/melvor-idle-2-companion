// Gear you don't own yet that beats what you have for a fight, and how to get it: make it (with
// materials from your bank, else gathered or made first), buy it, get it as a drop from something
// you can already fight, or upgrade something in the bank (with `itemUpgrades`: you hold the gold, and
// the materials or a way to gather them). Items that need more levels (to make, upgrade or wear) come
// back as "soon", with the time to those levels. Isomorphic.
import { hoursToLevel, obtain } from './advisor.js';
import { buildEnemy, scoreGear, sustainedXp, weaponStyles, xpOf } from './combat.js';
import { GP, purchaseStatus } from './gamedata.js';
import { idleDanger } from './idle-danger.js';
import { upgradeNeeds } from './item-upgrades.js';
import { itemDetails, triesFor } from './lookup.js';
import { computeRates } from './rates.js';

const MIN_GAIN = 0.01; // ignore anything under 1% more XP...
const MIN_DAMAGE_CUT = 0.1; // ...unless it cuts the damage you take (and so the food you eat) by 10%
// A smaller gain is still worth it when it takes a few minutes to get: 0.2% more XP or 2% less damage
// from something you can make or buy in under 10 minutes (Studded Leather Chaps from 3 Iron Bars).
const QUICK_HOURS = 10 / 60;
const MIN_QUICK_GAIN = 0.002;
const MIN_QUICK_CUT = 0.02;
// The fight's numbers before and after, to say why it's better.
const fightNumbers = (r) => ({ killSeconds: r.killSeconds, hitChance: r.hitChance, maxHit: r.maxHit, enemyHitChance: r.enemyHitChance, foodPerHour: r.foodPerHour ?? 0, damageTakenPerKill: r.damageTakenPerKill ?? 0 });
const MAX_LEVELS_AWAY = 15; // "soon" means within this many levels in every skill it needs

const missingLevels = (gd, requires, levels) => (requires ?? []).filter((r) => r.type === 'level' && gd.levelOf(levels, r.skill) < r.level);

/**
 * @param rec recommendStyle() result: the gear to improve on and the fights it can do
 * @param xp { skill: current XP } for timing levels; combatXp { skill: best XP/h fighting }
 * @param itemUpgrades also count upgrades in the bank (source type 'upgrade': { upgrade, times, hours,
 *   gather }); off until the page shows them
 * @param includeOwned also gear you own but can't wear yet (source type 'own'): always "a few levels away"
 * @param supply the one `rec` was made with (fightSupply()), so each swap picks its spell and ammo the same way
 * @returns { ready: rows you can get now, soon: rows a few levels away }; each row: { item, slot, replaces,
 *   gain, gainShare, source: { type: 'make'|'buy'|'drop'|'upgrade'|'own', hours, ... }, needs: [{ skill, level, hours }], levelHours }
 */
export function gearUpgrades(gd, { rec, owned, levels, bank = {}, food = null, skill = null, index, purchased = {}, wallet = null, xp = {}, combatXp = null, itemUpgrades = false, includeOwned = false, supply = null }) {
  const g = rec?.gear;
  if (!g?.enemy) return { ready: [], soon: [] };
  const style = rec.style;
  const enemy = buildEnemy(gd, g.enemy);
  const base = xpOf(g.result, skill);
  if (!(base > 0)) return { ready: [], soon: [] };
  // With `supply`, gear is compared on the XP you keep once making its runes and ammo is counted.
  const kept = supply ? sustainedXp(g.result, skill, supply, g.player?.ammoId ?? null) : base;
  const stock = new Map(Object.entries(bank));
  const slotOpen = (slot) => (slot.requires ?? []).every((r) => r.type === 'level' && gd.levelOf(levels, r.skill) >= r.level);
  const twoHanded = (id) => gd.items[id]?.equip?.alsoOccupies?.includes('Offhand');
  const levelHours = new Map();
  const timeTo = (s, level) => {
    const key = `${s}|${level}`;
    if (!levelHours.has(key)) levelHours.set(key, hoursToLevel(gd, s, levels, xp[s] ?? 0, level, { bank, index, combatXp }));
    return levelHours.get(key);
  };
  const fightsByEnemy = new Map(rec.fights.filter((f) => !f.result.risky && f.result.killsPerHour > 0).map((f) => [f.enemy.id, f]));

  const rows = [];
  for (const [id, item] of Object.entries(gd.items)) {
    const eq = item.equip;
    const have = (owned.get(id) ?? 0) > 0;
    if (!eq || (have && !includeOwned)) continue;
    if (eq.type === 'Weapon' && !weaponStyles(gd, id).includes(style)) continue;
    // Too far off to be worth listing.
    const wear = missingLevels(gd, eq.requires, levels);
    // What you own and can wear is already in the gear above.
    if (have && !wear.length) continue;
    if (wear.some((r) => r.level - gd.levelOf(levels, r.skill) > MAX_LEVELS_AWAY)) continue;

    // Its best slot, swapped into the recommended gear (ammo: the best you'd have, with it added).
    let best = null;
    for (const slot of gd.combat.slots.filter((s) => s.fits === eq.type && slotOpen(s))) {
      const trial = { ...g.slots, [slot.id]: id };
      delete trial.Ammo;
      if (twoHanded(id)) delete trial.Offhand;
      if (eq.type === 'Offhand' && twoHanded(trial.Weapon)) continue;
      // Ammo is scored on its own, as if you had it: getting an hour's worth is its source's time.
      const ammo = eq.type === 'Ammo';
      const free = ammo && supply ? { ...supply, cost: (wants) => supply.cost(wants.filter((w) => w.item !== id)) } : supply;
      const r = scoreGear(gd, { style, gear: Object.values(trial), owned: ammo ? new Map([[id, 1e6]]) : new Map([...owned, [id, 1e6]]), levels, bank, enemy, area: g.area, food, skill, supply: free });
      if (!r || r.result.risky) continue;
      // r.score is the XP it keeps (risky fights are skipped above).
      const ref = kept;
      const gain = r.score - ref;
      const damageCut = g.result.hpLossPerHour > 0 ? 1 - r.result.hpLossPerHour / g.result.hpLossPerHour : 0;
      // Less damage only counts when it costs (almost) no XP; slower-but-safer is a trade, not an upgrade.
      const worth = Math.max(gain / ref / MIN_GAIN, gain >= -ref * 0.005 ? damageCut / MIN_DAMAGE_CUT : 0);
      const small = gain / ref >= MIN_QUICK_GAIN || (gain >= -ref * 0.005 && damageCut >= MIN_QUICK_CUT);
      if (!best || worth > best.worth) best = { slot: slot.id, gain, share: gain / ref, damageCut, worth, small, result: r.result };
    }
    if (!best || (best.worth < 1 && !best.small)) continue;

    // How to get it. Ammo is timed for an hour's worth.
    const qty = eq.type === 'Ammo' ? Math.max(1, Math.ceil(best.result.ammoPerHour ?? 1)) : 1;
    const sources = have ? [{ type: 'own', hours: 0 }] : upgradeSources(gd, id, qty, { levels, purchased, wallet, fightsByEnemy, itemUpgrades });
    rows.push({ item: id, slot: best.slot, replaces: g.slots[best.slot] ?? null, gain: best.gain, gainShare: best.share, damageCut: best.damageCut, worth: best.worth, qty, sources, wear,
      why: { enemy: g.enemy.name, before: fightNumbers(g.result), after: fightNumbers(best.result) } });
  }
  return finish(gd, rows, { levels, stock, index, timeTo, wallet });
}

/**
 * The ways to get `qty` of an item: make it (now, or with `needs` levels first), buy it for gold, get
 * it as a drop from a fight you can do (`fightsByEnemy`: enemy id -> rankFights() row), or upgrade
 * something (with `itemUpgrades`). Shared by combat gear and toolbelt items.
 */
export function upgradeSources(gd, id, qty, { levels, purchased = {}, wallet = null, fightsByEnemy = null, itemUpgrades = false }) {
  const sources = [];
  for (const source of itemDetails(gd, id).sources) {
    if (source.type === 'method') {
      const m = source.method;
      const req = gd.checkRequirements(m, levels);
      if (req.unknown.length || req.missing.some((r) => r.type !== 'level')) continue;
      const short = req.missing.filter((r) => r.type === 'level');
      // Not a pickpocket that can kill you while it runs (at your Hitpoints now, and its level if that's higher).
      if (idleDanger(gd, computeRates(gd, m, Math.max(gd.levelOf(levels, m.skill), m.level)))?.risky) continue;
      sources.push(short.length ? { type: 'make', method: m, needs: short } : { type: 'make', method: m });
    } else if (source.type === 'shop') {
      const p = source.purchase;
      if (!purchaseStatus(gd, p, levels, purchased).ok || p.costs.items.length || p.costs.currencies.some((c) => c.currency !== GP)) continue;
      const each = p.costs.currencies.reduce((s, c) => s + c.qty, 0) / (p.provides.items.find((i) => i.item === id)?.qty ?? 1);
      sources.push({ type: 'buy', purchase: p, gp: each * qty, hours: 0, afford: !wallet || (wallet[GP] ?? 0) >= each * qty });
    } else if (source.type === 'enemy') {
      const f = fightsByEnemy?.get(source.enemy.id);
      if (!f) continue;
      const kills = triesFor(source.chance, 0.5);
      sources.push({ type: 'drop', enemy: source.enemy, chance: source.chance, kills, hours: kills / f.result.killsPerHour });
    } else if (source.type === 'upgrade' && itemUpgrades) {
      // Ammo upgrades make a stack at a time (250 arrows), so only as many as an hour's worth needs.
      const u = source.upgrade;
      const req = gd.checkRequirements({ skill: null, level: 0, requires: u.requires }, levels);
      if (req.unknown.length || req.missing.some((r) => r.type !== 'level')) continue;
      const short = req.missing.filter((r) => r.type === 'level');
      sources.push({ type: 'upgrade', upgrade: u, times: Math.ceil(qty / u.qty), ...(short.length ? { needs: short } : {}) });
    }
  }
  return sources;
}

/**
 * Times rows ({ item, qty, sources, wear, worth }) and splits them into "get it now" and "a few levels
 * away", as gearUpgrades does. `timeTo(skill, level)` gives the hours to a level.
 */
export const timeUpgrades = (gd, rows, opts) => finish(gd, rows, opts);

// Times each source and splits the rows into "get it now" and "a few levels away".
function finish(gd, rows, { levels, stock, index, timeTo, wallet }) {
  const ready = [];
  const soon = [];
  for (const row of rows) {
    let now = null;
    let later = null;
    for (const s of row.sources) {
      if (s.type === 'make' && !s.needs) {
        const t = makeTime(gd, s.method, row.item, row.qty, levels, stock, index);
        if (t && (!now || t.hours < now.hours)) now = { ...s, ...t };
      } else if (s.type === 'upgrade' && !s.needs) {
        // Gold can't be gathered here, so it has to be in the wallet already.
        const t = upgradeNeeds(gd, s.upgrade, { levels, stock, wallet, index, times: s.times });
        if (!t.cantGather.length && t.currency.every((c) => !c.short) && (!now || t.hours < now.hours)) now = { ...s, hours: t.hours, gather: t.gather, currency: t.currency };
      } else if (s.type === 'make' || s.type === 'upgrade') {
        const levelsAway = s.needs.reduce((sum, r) => sum + r.level - gd.levelOf(levels, r.skill), 0);
        if (s.needs.every((r) => r.level - gd.levelOf(levels, r.skill) <= MAX_LEVELS_AWAY) && (!later || levelsAway < later.levelsAway)) later = { ...s, levelsAway };
      } else if ((s.type === 'buy' && s.afford) || s.type === 'drop' || s.type === 'own') {
        if (!now || s.hours < now.hours) now = s;
      }
    }
    // Levels still needed: to wear it, and to make it when that's the only way.
    const needs = [...row.wear, ...(now ? [] : later?.needs ?? [])];
    const bySkill = new Map();
    for (const r of needs) if ((bySkill.get(r.skill) ?? 0) < r.level) bySkill.set(r.skill, r.level);
    const need = [...bySkill].map(([skill, level]) => ({ skill, level, hours: timeTo(skill, level) }));
    const levelHours = need.reduce((s, r) => s + r.hours, 0);
    const source = now ?? later;
    if (!source) continue;
    // A small gain only when it's quick to get now.
    if (row.worth < 1 && !(now && !need.length && now.hours <= QUICK_HOURS)) continue;
    const out = { ...row, source, needs: need, levelHours };
    if (!need.length && now) ready.push(out);
    else if (Number.isFinite(levelHours)) soon.push(out);
  }
  // Most gain for the time it takes (anything under 5 minutes counts as 5), so quick wins come first.
  const quick = notBeaten(oneOfEach(ready));
  const later = notBeaten(oneOfEach(soon), quick);
  quick.sort((a, b) => b.worth / ((b.source.hours ?? 0) + 1 / 12) - a.worth / ((a.source.hours ?? 0) + 1 / 12));
  later.sort((a, b) => a.levelHours - b.levelHours || b.worth - a.worth);
  return { ready: quick, soon: later };
}

// Items that do exactly the same in the same slot (each element's Wizard Robes (u) for an Air spell) are
// listed once: the one made from what that slot holds now, else the quickest to get.
// Leaves out a swap that another for the same slot beats on XP and damage and is no slower to get
// (four Mystic wands, when the one you have is the best of them). `also`: rows that can beat these too.
function notBeaten(rows, also = []) {
  const time = (r) => (r.source.hours ?? 0) + (r.levelHours ?? 0);
  const beats = (o, r) => o !== r && o.slot === r.slot && o.gainShare >= r.gainShare && o.damageCut >= r.damageCut && time(o) <= time(r);
  return rows.filter((r) => r.slot == null || ![...rows, ...also].some((o) => beats(o, r)));
}

function oneOfEach(rows) {
  const same = (a, b) => a.slot === b.slot && Math.abs(a.gainShare - b.gainShare) < 0.001 && Math.abs(a.damageCut - b.damageCut) < 0.005;
  const fromWorn = (r) => r.source.type === 'upgrade' && r.source.upgrade.costs.items.some((c) => c.item === r.replaces);
  const hours = (r) => (r.source.hours ?? 0) + (r.levelHours ?? 0);
  const out = [];
  for (const row of rows) {
    const i = row.slot == null ? -1 : out.findIndex((o) => same(o, row));
    if (i < 0) out.push(row);
    else if (fromWorn(row) > fromWorn(out[i]) || (fromWorn(row) === fromWorn(out[i]) && hours(row) < hours(out[i]))) out[i] = row;
  }
  return out;
}

// Time to make qty of an item: the crafting, plus gathering or making any materials you're short of.
function makeTime(gd, method, item, qty, levels, stock, index) {
  const rates = computeRates(gd, method, gd.levelOf(levels, method.skill));
  const perHour = rates.outputs.find((o) => o.item === item)?.perHour ?? 0;
  if (!(perHour > 0)) return null;
  const work = qty / perHour;
  const gather = rates.inputs.map((i) => obtain(index, stock, i.item, i.perHour * work));
  if (gather.some((x) => !Number.isFinite(x.hours))) return null;
  return { hours: work + gather.reduce((s, x) => s + x.hours, 0), gather: gather.filter((x) => x.short > 0).map((x) => ({ ...x, qty: x.short })) };
}
