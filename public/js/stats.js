// Averages and totals from replayed turns. Shared by the browser and server.
// Each turn needs: scored, darts, turn, bust, checkout, atDouble, legDarts, detail.

export function summarise(turns) {
  const s = {
    turns: 0, points: 0, darts: 0, f9Points: 0, f9Darts: 0, t60: 0, t100: 0, t140: 0, t180: 0,
    high: 0, checkouts: 0, highCheckout: 0, bestLeg: null, doublesThrown: 0, doublesHit: 0, busts: 0, doubles: {},
  };
  for (const v of turns) {
    s.turns++;
    s.points += v.scored;
    s.darts += v.darts;
    if (v.turn <= 3) { s.f9Points += v.scored; s.f9Darts += v.darts; }
    if (v.scored === 180) s.t180++;
    else if (v.scored >= 140) s.t140++;
    else if (v.scored >= 100) s.t100++;
    else if (v.scored >= 60) s.t60++;
    if (v.bust) s.busts++;
    s.high = Math.max(s.high, v.scored);
    if (v.checkout) {
      s.checkouts++;
      s.highCheckout = Math.max(s.highCheckout, v.scored);
      if (s.bestLeg === null || v.legDarts < s.bestLeg) s.bestLeg = v.legDarts;
    }
    // Turns with an unknown count are left out of both sides of the percentage.
    if (v.atDouble != null) {
      s.doublesThrown += v.atDouble;
      if (v.checkout) s.doublesHit++;
    }
    for (const d of v.detail || []) {
      if (!d.target) continue;
      const row = (s.doubles[d.target] ??= { thrown: 0, hit: 0 });
      row.thrown++;
      if (d.hit) row.hit++;
    }
  }
  s.average = s.darts ? (s.points / s.darts) * 3 : null;
  s.first9 = s.f9Darts ? (s.f9Points / s.f9Darts) * 3 : null;
  s.checkoutPct = s.doublesThrown ? (s.doublesHit / s.doublesThrown) * 100 : null;
  return s;
}
