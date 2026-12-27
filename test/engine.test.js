import test from 'node:test';
import assert from 'node:assert/strict';
import { replay, suggest, readTotal, attemptOptions, playDarts, checkConfig, dartScore, dartLabel, minDartsToFinish } from '../public/js/engine.js';
import { summarise } from '../public/js/stats.js';

const cfg = (o = {}) => ({ start: 501, in: 'single', out: 'double', format: 'first', legs: 1, ...o });
const T20 = [20, 3], D20 = [20, 2], S20 = [20, 1], MISS = [0, 0];
const two = ['a', 'b'];
const at = (remaining, isIn = true) => ({ remaining, isIn });

test('nine-dart leg', () => {
  const visits = [{ d: [T20, T20, T20] }, { t: 0 }, { d: [T20, T20, T20] }, { t: 0 }, { d: [T20, [19, 3], [12, 2]] }];
  const s = replay({ config: cfg(), players: two, visits });
  assert.equal(s.winner, 0);
  const sum = summarise(s.log.filter((v) => v.p === 0));
  assert.equal(sum.bestLeg, 9);
  assert.equal(sum.average, 167);
  assert.equal(sum.t180, 2);
  assert.equal(sum.highCheckout, 141);
  assert.equal(sum.checkoutPct, 100);
});

test('busts: overshoot, leaving 1, and finishing on a single', () => {
  for (const darts of [[T20], [[19, 1], S20], [S20, S20]]) {
    const r = playDarts(cfg(), at(40), darts);
    assert.deepEqual([r.bust, r.remaining, r.darts, r.scored], [true, 40, 3, 0]);
  }
  assert.equal(playDarts(cfg({ out: 'single' }), at(40), [S20, [19, 1]]).remaining, 1);
  assert.ok(playDarts(cfg({ out: 'master' }), at(60), [T20]).checkout);
  assert.ok(playDarts(cfg({ out: 'double' }), at(60), [T20]).bust);
  assert.ok(playDarts(cfg(), at(50), [[25, 2]]).checkout);
});

test('double in: nothing counts until a double', () => {
  const c = cfg({ start: 301, in: 'double' });
  const r = playDarts(c, at(301, false), [T20, D20, S20]);
  assert.deepEqual([r.scored, r.isIn, r.remaining], [60, true, 241]);
  assert.equal(playDarts(c, at(301, false), [T20, T20, T20]).isIn, false);
  assert.ok(readTotal(c, at(301, false), 180).error);
  assert.equal(readTotal(c, at(301, false), 170).score, 170);
});

test('typed totals', () => {
  const c = cfg();
  assert.ok(readTotal(c, at(501), 179).error);
  assert.ok(readTotal(c, at(501), 181).error);
  assert.equal(readTotal(c, at(100), 100).minDarts, 2);
  assert.equal(readTotal(c, at(170), 170).minDarts, 3);
  assert.ok(readTotal(c, at(159), 159).bust); // scorable, but no double finish
  assert.ok(readTotal(c, at(41), 40).bust);
  assert.throws(() => replay({ config: cfg({ start: 101 }), players: two, visits: [{ t: 101, u: 1 }] }));
});

test('no finishes from the bogey numbers', () => {
  for (const n of [169, 168, 166, 165, 163, 162, 159]) {
    assert.equal(minDartsToFinish(cfg(), at(n)), 0);
    assert.equal(suggest(cfg(), at(n)), null);
  }
});

test('every suggestion is a legal finish', () => {
  for (const out of ['single', 'double', 'master']) for (let n = 1; n <= 180; n++) for (const left of [1, 2, 3]) {
    const c = cfg({ out }), path = suggest(c, at(n), left);
    if (left === 3) assert.equal(!!path, minDartsToFinish(c, at(n)) > 0, `${out} ${n}`);
    if (!path) continue;
    assert.equal(path.reduce((a, d) => a + dartScore(d), 0), n);
    assert.ok(path.length <= left && playDarts(c, at(n), path).checkout);
  }
  const say = (n) => suggest(cfg(), at(n)).map(dartLabel).join(' ');
  assert.equal(say(170), 'T20 T20 Bull');
  assert.equal(say(100), 'T20 D20');
  assert.equal(say(40), 'D20');
  assert.equal(say(101), 'T20 9 D16');
});

test('darts at a double: typed totals agree with dart by dart', () => {
  assert.deepEqual(attemptOptions(cfg(), at(501), { total: 60 }), [0]);
  assert.deepEqual(attemptOptions(cfg(), at(40), { total: 0 }), [3]);
  assert.deepEqual(attemptOptions(cfg(), at(100), { total: 100, checkout: true, used: 2 }), [1]);
  assert.deepEqual(attemptOptions(cfg(), at(100), { total: 100, checkout: true, used: 3 }), [1, 2]);
  assert.deepEqual(attemptOptions(cfg({ out: 'master' }), at(40), { total: 0 }), []);
});

test('legs alternate the starter, and best of 3 ends at two', () => {
  const c = cfg({ start: 101, format: 'best', legs: 3 });
  const win = { d: [T20, [1, 1], D20] };
  let s = replay({ config: c, players: two, visits: [win] });
  assert.deepEqual([s.leg, s.current, s.winner], [2, 1, null]);
  s = replay({ config: c, players: two, visits: [win, { t: 0 }, win] });
  assert.equal(s.winner, 0);
  assert.throws(() => replay({ config: c, players: two, visits: [win, { t: 0 }, win, { t: 0 }] }));
});

test('bad setups are refused', () => {
  assert.ok(checkConfig(cfg({ format: 'best', legs: 4 }), 2));
  assert.ok(checkConfig(cfg({ format: 'best', legs: 3 }), 3));
  assert.equal(checkConfig(cfg({ legs: 4 }), 3), null);
  assert.throws(() => replay({ config: cfg(), players: two, visits: [{ d: [MISS, MISS] }] }));
  assert.throws(() => replay({ config: cfg(), players: two, visits: [{ d: [[25, 3], MISS, MISS] }] }));
});

test('unknown double counts stay out of checkout percentage', () => {
  const s = replay({ config: cfg({ start: 101 }), players: ['a'], visits: [{ t: 101, u: 3, a: null }] });
  assert.equal(summarise(s.log).checkoutPct, null);
});
