import { createHash } from 'node:crypto';
import { fitValuationModel, starterBaselineUsd } from './radar-model.mjs';

// A peer with several listings must stay on the same side of the split.
function tokenGroup(peer) {
  if (peer.gecko_id) return 'gecko/' + peer.gecko_id;
  if (peer.symbol) return 'symbol/' + peer.symbol.toUpperCase();
  return 'slug/' + peer.slug;
}

export function checkPeerRanking(peers, snapshotDate) {
  const folds = Array.from({ length: 5 }, () => []);
  const groups = new Set();
  for (const peer of peers) {
    const group = tokenGroup(peer);
    groups.add(group);
    const hash = createHash('sha256').update(group).digest().readUInt32BE(0);
    folds[hash % folds.length].push(peer);
  }
  let correct = 0, starterCorrect = 0, pairs = 0, tested = 0, covered = 0;
  let absoluteError = 0, starterError = 0;
  for (const [fold, heldOut] of folds.entries()) {
    const training = folds.filter((_, index) => index !== fold).flat();
    if (!training.length || !heldOut.length) continue;
    const model = fitValuationModel(training, snapshotDate);
    const predictions = heldOut.map(peer => {
      const prediction = model.predictLog(peer);
      const actual = Math.log(peer.mcap_usd);
      const starter = Math.log(starterBaselineUsd(snapshotDate, peer));
      const error = Math.abs(actual - prediction.logPred);
      absoluteError += error;
      starterError += Math.abs(actual - starter);
      if (error <= 0.6745 * prediction.sigma) covered++;
      tested++;
      return { actual, fitted: prediction.logPred, starter, group: tokenGroup(peer) };
    });
    for (const [index, left] of predictions.entries()) {
      for (const right of predictions.slice(index + 1)) {
        if (left.group === right.group || left.actual === right.actual) continue;
        const truth = Math.sign(left.actual - right.actual);
        correct += (1 + truth * Math.sign(left.fitted - right.fitted)) / 2;
        starterCorrect += (1 + truth * Math.sign(left.starter - right.starter)) / 2;
        pairs++;
      }
    }
  }
  return {
    groups: groups.size, tested, pairs, covered, correct, starterCorrect,
    modelError: tested ? Math.exp(absoluteError / tested) : null,
    starterError: tested ? Math.exp(starterError / tested) : null
  };
}
