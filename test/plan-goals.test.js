// Gear within reach for skills, fights in plans (combat levels and Mastery kill tasks), and your own goals
// going first.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createGameData } from '../engine/gamedata.js';
import { fightMethod } from '../engine/fight-method.js';
import { gearUpgrades, upgradeSources } from '../engine/gear-upgrades.js';
import { computeRates } from '../engine/rates.js';
import { describeStep, lockRoute, routeProgress } from '../engine/route-progress.js';
import { planRoute } from '../engine/route.js';
import { toolUpgrades } from '../engine/toolbelt-advice.js';
import { bestSustained, fightSupply, producerIndex, rankSkill } from '../engine/advisor.js';
import { buildEnemy, recommendStyle, scoreGear, sustainedXp } from '../engine/combat.js';

const gd = createGameData(JSON.parse(readFileSync(new URL('../data/companion-data.json', import.meta.url), 'utf8')));
const ID = (id) => `MelvorBase:${id}`;
const at = (level) => Object.fromEntries(gd.skills.map((s) => [s.id, level]));
const xpAt = (levels) => Object.fromEntries(Object.entries(levels).map(([s, l]) => [s, gd.xp.xpForLevel(l)]));

// A save with this bank and empty toolbelts, and the player state the engine reads from it.
function withSave({ bank = {}, levels = at(40) } = {}, run) {
  const was = [gd.player, gd.playerBonuses];
  gd.player = { toolbelts: {}, owned: { ...bank }, masteryRanks: {}, prayers: [], quests: null, enemiesKilled: null, slayerTasks: [], levels, foods: {} };
  gd.playerBonuses = [];
  try {
    return run({ toolbelts: {}, bank: { items: bank }, shopPurchases: {} }, levels);
  } finally {
    [gd.player, gd.playerBonuses] = was;
  }
}

test('gear within reach: toolbelt items you could get that make a skill better, and how', () => {
  withSave({}, (save, levels) => {
    const up = toolUpgrades(gd, save, { levels, xp: xpAt(levels) });
    const hunting = [...up.ready, ...up.soon].filter((r) => r.skill === 'Hunting');
    assert.ok(hunting.length, 'something for Hunting with empty toolbelts');
    for (const r of [...up.ready, ...up.soon]) {
      assert.ok(r.gain.score >= 0.002, `${r.item} helps (${r.gain.score})`);
      assert.ok(!(save.bank.items[r.item] > 0));
      assert.equal(gd.items[r.item].tool.slot, r.slot.fits);
    }
    for (const r of up.ready) assert.deepEqual(r.needs, [], 'you can get these now');
    for (const r of up.soon) assert.ok(r.needs.every((n) => n.level - levels[n.skill] <= 15), 'a few levels away');
    // What you own isn't suggested again.
    const item = hunting[0].item;
    const owned = withSave({ bank: { [item]: 1 } }, (s, lv) => toolUpgrades(gd, s, { levels: lv, xp: xpAt(lv) }));
    assert.ok(![...owned.ready, ...owned.soon].some((r) => r.item === item));
  });
});

test('a pickpocket that can kill you is not a way to get gear', () => {
  // Commoner Shoes come from the Capital Citizen, whose hits beat auto-eat at Hitpoints 10.
  const shoes = ID('CommonerShoes');
  const pick = (hitpoints) => withSave({ levels: { ...at(99), Hitpoints: hitpoints }, bank: { [ID('Glowfin')]: 10000 } }, (save, levels) => {
    gd.player.foods = { Thieving: ID('Glowfin') };
    return upgradeSources(gd, shoes, 1, { levels }).filter((s) => s.method?.key === 'Thieving/CapitalCitizen');
  });
  assert.equal(pick(10).length, 0);
  assert.equal(pick(99).length, 1, 'safe once auto-eat comes in time');
});

test('a fight in a plan: kills an hour and XP from the combat engine, ticked off by XP, kept across a restart', () => {
  const enemy = gd.enemies[0];
  const fight = { enemy: enemy.id, area: null, style: 'Melee', stance: 'Block', skill: 'Defence', killsPerHour: 100, xpPerHour: { Defence: 2000, Hitpoints: 700 }, profitPerHour: 50 };
  const m = fightMethod(gd, fight);
  const r = computeRates(gd, m, 40);
  assert.equal(r.cyclesPerHour, 100);
  assert.equal(r.xpPerHour, 2000);
  const levels = at(40);
  const xp = xpAt(levels);
  const leg = { kind: 'combat', skill: 'Defence', from: 40, to: 41, unlocks: [], steps: [{ kind: 'train', method: m, actions: 50, hours: 0.5, xpGain: 1000, xpAfter: xp.Defence + 1000, toLevel: 41, levelUps: [] }] };
  const locked = JSON.parse(JSON.stringify(lockRoute({ legs: [leg] })));
  // As after a restart: the method has to be made again from the plan.
  gd.methodByKey.delete(m.key);
  const p = routeProgress(gd, locked, { levels, xp: { ...xp, Defence: xp.Defence + 400 }, bank: {} });
  assert.equal(p.legs[0].steps[0].left.actions, 30, '600 XP left at 20 a kill');
  assert.match(describeStep(gd, p.step), new RegExp(`^Fight ${enemy.name} × 30`));
});

test("a fight's XP counts the time to get its runes: the whole run's worth, or an hour's", () => {
  const r = { xpPerHour: { Magic: 1000 }, combatXpPerHour: 1000, runesPerHour: [{ item: ID('ChaosRune'), perHour: 100 }], ammoPerHour: 0 };
  let asked = null;
  const supply = { xp: 2000, cost: (wants) => ((asked = wants), 2) };
  // Two hours of fighting, and two more to make the runes for them.
  assert.equal(sustainedXp(r, 'Magic', supply), 500);
  assert.deepEqual(asked, [{ item: ID('ChaosRune'), qty: 200 }]);
  assert.equal(sustainedXp(r, 'Magic', { cost: () => 0.5 }), 1000 / 1.5, 'an hour of it');
  assert.ok(sustainedXp(r, 'Magic', { cost: () => Infinity }) < 0.01, "runes nothing you can do makes: next to nothing");
  assert.equal(sustainedXp(r, 'Magic', null), 1000);
});

test('the spell for a run: a weaker one whose runes you have beats one you would make thousands of runes for', () => {
  const levels = at(30);
  withSave({ levels }, () => {
    const owned = new Map([[ID('FireStaff'), 1]]);
    const enemy = buildEnemy(gd, gd.enemies[0]);
    const pick = (chaos, supplied) => {
      const bank = { [ID('FireStaff')]: 1, [ID('FireRune')]: 1e6, [ID('MindRune')]: 1e6, [ID('RuneEssence')]: 1e6, [ID('ChaosRune')]: chaos };
      const supply = supplied ? fightSupply(producerIndex(gd, levels), bank, { xp: 100_000 }) : null;
      return scoreGear(gd, { style: 'Magic', gear: [ID('FireStaff')], owned, levels, bank, enemy, food: ID('Shrimp'), skill: 'Magic', supply }).kit.spell.id;
    };
    assert.equal(pick(5, false), 'FireBolt', 'without counting supplies: the strongest you have a cast of');
    assert.equal(pick(5, true), 'FireStrike', 'Fire Bolt would need thousands of Chaos Runes made first');
    assert.equal(pick(1e6, true), 'FireBolt', 'with the Chaos Runes in the bank');
  });
});

test('the Combat page counts an hour of runes: a spell you can keep casting, and gear upgrades judged the same way', () => {
  const levels = at(30);
  const bank = { [ID('FireStaff')]: 1, [ID('FireRune')]: 1e6, [ID('MindRune')]: 1e6, [ID('RuneEssence')]: 1e6, [ID('ChaosRune')]: 5, [ID('Shrimp')]: 1e4 };
  withSave({ levels, bank }, () => {
    const owned = new Map([[ID('FireStaff'), 1]]);
    const index = producerIndex(gd, levels);
    const recWith = (supply) => recommendStyle(gd, { style: 'Magic', owned, levels, bank, food: ID('Shrimp'), supply });
    assert.equal(recWith(null).gear.spell.id, 'FireBolt', 'without supplies: 5 Chaos Runes are a cast, so the strongest');
    const supply = fightSupply(index, bank);
    const rec = recWith(supply);
    assert.equal(rec.gear.spell.id, 'FireStrike', 'an hour of Fire Bolt needs hundreds of Chaos Runes made first');
    // Each swap picks its spell the same way, so a swap isn't credited with Fire Bolt's damage.
    const up = gearUpgrades(gd, { rec, owned, levels, bank, food: ID('Shrimp'), index, supply, includeOwned: true });
    const rows = [...up.ready, ...up.soon];
    assert.ok(rows.length > 0);
    assert.ok(!rows.some((r) => gd.items[r.item].equip.type === 'Ammo'), 'ammo does nothing for Magic');
    assert.ok(rows.every((r) => r.gainShare < 0.1), rows.map((r) => `${r.item} ${r.gainShare}`).join(', '));
  });
});

test('gear upgrades leave out a swap that another for the same slot beats and is no slower to get', () => {
  const levels = at(30);
  // Two wands you own but can't wear yet (Magic 40), each cutting its own rune. Most of an hour's Fire
  // Runes are in the bank; every Air Rune would have to be made.
  const bank = { [ID('FireStaff')]: 1, [ID('MysticFireWand')]: 1, [ID('MysticAirWand')]: 1, [ID('FireRune')]: 1500, [ID('RuneEssence')]: 1e6, [ID('MindRune')]: 1e6, [ID('ChaosRune')]: 1e6, [ID('Shrimp')]: 1e4 };
  withSave({ levels, bank }, () => {
    const owned = new Map([[ID('FireStaff'), 1], [ID('MysticFireWand'), 1], [ID('MysticAirWand'), 1]]);
    const index = producerIndex(gd, levels);
    const supply = fightSupply(index, bank);
    const rec = recommendStyle(gd, { style: 'Magic', owned, levels, bank, food: ID('Shrimp'), supply });
    const up = gearUpgrades(gd, { rec, owned, levels, bank, food: ID('Shrimp'), index, supply, includeOwned: true, xp: xpAt(levels), combatXp: { Magic: 10_000 } });
    const wands = [...up.ready, ...up.soon].filter((r) => /Mystic\w+Wand/.test(r.item));
    assert.deepEqual(wands.map((r) => r.item), [ID('MysticFireWand')], 'the Air one gains less and is no quicker to get');
  });
});

test('a fight in a plan uses up its runes and food: the plan makes what you are short of first, and older plans are made again', () => {
  const levels = at(40);
  const bank = { [ID('RuneEssence')]: 100_000, [ID('Shrimp')]: 10_000, [ID('FireRune')]: 100 };
  withSave({ levels, bank }, () => {
    const xp = xpAt(levels);
    const fight = { enemy: gd.enemies[0].id, area: null, style: 'Magic', stance: 'Offensive', skill: 'Magic', spell: 'FireBolt', gear: [ID('FireStaff')], food: ID('Shrimp'),
      killsPerHour: 1000, xpPerHour: { Magic: 5000, Hitpoints: 1600 }, profitPerHour: 0,
      supplies: [{ item: ID('FireRune'), perHour: 3000, kind: 'rune' }, { item: ID('ChaosRune'), perHour: 1000, kind: 'rune' }, { item: ID('Shrimp'), perHour: 20, kind: 'food' }] };
    const m = fightMethod(gd, fight);
    assert.deepEqual(computeRates(gd, m, 40).inputs.map((i) => [i.item, i.perHour]), fight.supplies.map((s) => [s.item, s.perHour]));
    const extras = [{ kind: 'combat', id: 'goal|Magic|42', skill: 'Magic', to: 42, item: null, itemSource: null, yours: true, value: 1, fight, reasons: [{ kind: 'goal', gain: 1, text: 'Your goal: Magic 42' }] }];
    const route = planRoute(gd, { levels, xp, bank, extras });
    const leg = route.legs[0];
    assert.equal(leg.id, 'goal|Magic|42');
    const fightAt = leg.steps.findIndex((st) => st.method.kind === 'fight');
    const fightHours = leg.steps[fightAt].hours;
    for (const rune of ['FireRune', 'ChaosRune']) {
      const at = leg.steps.findIndex((st) => st.item === ID(rune));
      assert.ok(at >= 0 && at < fightAt, `${rune} is made before the fight`);
      assert.ok(leg.steps[at].supply);
      const uses = fight.supplies.find((s) => s.item === ID(rune)).perHour * fightHours;
      assert.ok(leg.steps[at].qty >= uses - (bank[ID(rune)] ?? 0) - 1, `${rune}: enough for the fight`);
    }
    assert.ok(!leg.steps.some((st) => st.item === ID('Shrimp')), 'the bank has the food');
    assert.ok(leg.hours > fightHours * 1.2, 'making the runes takes time too');
    // Kept: the fight step knows what it uses, and you start by making runes (you have no Chaos Runes).
    const locked = JSON.parse(JSON.stringify(lockRoute(route)));
    const p = routeProgress(gd, locked, { levels, xp, bank });
    assert.equal(p.step.method.skill, 'Runecrafting');
    const kept = p.legs[0].steps.find((st) => st.method.kind === 'fight');
    assert.equal(kept.method.spell, 'FireBolt');
    assert.ok(kept.uses.get(ID('ChaosRune')) > 0);
    // A plan kept from before fights counted what they use: made again.
    delete locked.legs[0].steps.find((st) => st.fight).fight.supplies;
    assert.ok(routeProgress(gd, locked, { levels, xp, bank }).broken);
  });
});

test('your own goals go first, all the way to your target', () => {
  withSave({ levels: at(40) }, (save, levels) => {
    const xp = xpAt(levels);
    const free = planRoute(gd, { levels, xp, bank: {} });
    // A skill the plan wouldn't start with: your goal puts it first, to the level you set.
    const skill = gd.trainableSkills.find((s) => s !== free.legs[0].skill && gd.methodsBySkill[s].some((m) => m.level > 40 && m.level <= 45));
    const route = planRoute(gd, { levels, xp, bank: {}, targets: [{ skill, target: 45 }] });
    assert.equal(route.legs[0].skill, skill);
    assert.equal(route.legs[0].to, 45);
    assert.ok(route.legs[0].yours);
    assert.match(route.legs[0].reasons[0].text, new RegExp(`Your goal: .* 45`));
    // Reached already: no longer first.
    const done = planRoute(gd, { levels: { ...levels, [skill]: 45 }, xp: { ...xp, [skill]: gd.xp.xpForLevel(45) }, bank: {}, targets: [{ skill, target: 45 }] });
    assert.ok(!done.legs.some((l) => l.yours));
  });
});

test("a skill's best is one you can keep doing: not a recipe needing something nothing you can do makes", () => {
  withSave({ levels: at(64) }, (save, levels) => {
    const ranked = rankSkill(gd, 'Smithing', levels);
    assert.equal(ranked.best.method.id, 'StonersPickaxe', 'the raw ranking puts the one-off recipe first');
    const best = bestSustained(gd, ranked, producerIndex(gd, levels), gd.player.owned);
    assert.ok(best && best.method.id !== 'StonersPickaxe', `picked ${best?.method.name}`);
    assert.ok(best.materialHours > 0 && best.xpPerHour < best.rates.xpPerHour, 'its XP counts the time to get the bars');
    // With an hour's worth of damaged pickaxes and everything else in the bank, it is the best again.
    gd.player.owned = { [ID('StonersPickaxeDamaged')]: 1000, [ID('Stone')]: 10_000, [ID('AdamantiteBar')]: 10_000 };
    assert.equal(bestSustained(gd, ranked, producerIndex(gd, levels), gd.player.owned).method.id, 'StonersPickaxe');
  });
});
