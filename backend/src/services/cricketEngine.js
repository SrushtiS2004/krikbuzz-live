export function formatOvers(legalBalls) {
  const completedOvers = Math.floor(legalBalls / 6);
  const ballsInCurrentOver = legalBalls % 6;
  return `${completedOvers}.${ballsInCurrentOver}`;
}

export function calculateRunRate(runs, legalBalls) {
  if (!legalBalls || legalBalls <= 0) return 0;
  return Number(((runs * 6) / legalBalls).toFixed(2));
}

export function calculateRequiredRunRate(target, currentRuns, legalBalls, maxOvers) {
  if (target == null) return null;
  const runsNeeded = Math.max(0, target - currentRuns);
  if (runsNeeded === 0) return 0;
  const remainingBalls = Math.max(0, maxOvers * 6 - legalBalls);
  if (remainingBalls === 0) return null;
  return Number(((runsNeeded * 6) / remainingBalls).toFixed(2));
}

const WICKET_TYPES = ['CAUGHT', 'BOWLED', 'LBW', 'RUN_OUT'];

const OUTCOME_PRESETS = {
  DOT: { runs: 0, extras: 0, extraType: 'NONE', isWicket: false, isLegal: true },
  ONE: { runs: 1, extras: 0, extraType: 'NONE', isWicket: false, isLegal: true },
  TWO: { runs: 2, extras: 0, extraType: 'NONE', isWicket: false, isLegal: true },
  THREE: { runs: 3, extras: 0, extraType: 'NONE', isWicket: false, isLegal: true },
  FOUR: { runs: 4, extras: 0, extraType: 'NONE', isWicket: false, isLegal: true },
  SIX: { runs: 6, extras: 0, extraType: 'NONE', isWicket: false, isLegal: true },
  WICKET: {
    runs: 0,
    extras: 0,
    extraType: 'NONE',
    isWicket: true,
    wicketType: 'CAUGHT',
    isLegal: true,
  },
  WIDE: { runs: 0, extras: 1, extraType: 'WIDE', isWicket: false, isLegal: false },
  NO_BALL: { runs: 1, extras: 1, extraType: 'NO_BALL', isWicket: false, isLegal: false },
};

export function generateDeliveryOutcome(presetKey) {
  if (presetKey && OUTCOME_PRESETS[presetKey]) {
    return { ...OUTCOME_PRESETS[presetKey] };
  }

  const roll = Math.random();
  if (roll < 0.30) return { ...OUTCOME_PRESETS.DOT };
  if (roll < 0.58) return { ...OUTCOME_PRESETS.ONE };
  if (roll < 0.70) return { ...OUTCOME_PRESETS.TWO };
  if (roll < 0.73) return { ...OUTCOME_PRESETS.THREE };
  if (roll < 0.85) return { ...OUTCOME_PRESETS.FOUR };
  if (roll < 0.91) return { ...OUTCOME_PRESETS.SIX };
  if (roll < 0.95) {
    const wicketType = WICKET_TYPES[Math.floor(Math.random() * WICKET_TYPES.length)];
    return { ...OUTCOME_PRESETS.WICKET, wicketType };
  }
  if (roll < 0.98) return { ...OUTCOME_PRESETS.WIDE };
  return { ...OUTCOME_PRESETS.NO_BALL };
}

export function deriveInningsPlayers(battingSquad, bowlingSquad, inningsBalls, currentLegalBalls) {
  const safeBatting = battingSquad.length >= 2 ? battingSquad : [...battingSquad];
  const bowlers = bowlingSquad.filter(
    (p) => p.role === 'BOWLER' || p.role === 'ALL_ROUNDER'
  );
  const safeBowlers = bowlers.length >= 2 ? bowlers : bowlingSquad;

  let strikerIdx = 0;
  let nonStrikerIdx = 1;
  let nextBatsmanIdx = 2;
  let legalCount = 0;

  for (const b of inningsBalls) {
    if (b.isLegal) {
      legalCount += 1;
    }

    if (b.isWicket) {
      if (nextBatsmanIdx < safeBatting.length) {
        strikerIdx = nextBatsmanIdx;
        nextBatsmanIdx += 1;
      }
    } else if (b.runs % 2 === 1) {
      [strikerIdx, nonStrikerIdx] = [nonStrikerIdx, strikerIdx];
    }

    if (b.isLegal && legalCount % 6 === 0) {
      [strikerIdx, nonStrikerIdx] = [nonStrikerIdx, strikerIdx];
    }
  }

  const currentOver = Math.floor(currentLegalBalls / 6) + 1;
  const currentBowler = safeBowlers[(currentOver - 1) % safeBowlers.length];

  return {
    striker: safeBatting[strikerIdx] || safeBatting[0],
    nonStriker: safeBatting[nonStrikerIdx] || safeBatting[1] || safeBatting[0],
    bowler: currentBowler || bowlingSquad[0],
    currentOver,
    ballInOver: (currentLegalBalls % 6) + 1,
  };
}

export function computeInningsStats(inningsBalls, playersById) {
  const battingMap = new Map();
  const bowlingMap = new Map();

  for (const ball of inningsBalls) {
    if (!battingMap.has(ball.batsmanId)) {
      const p = playersById.get(ball.batsmanId);
      battingMap.set(ball.batsmanId, {
        playerId: ball.batsmanId,
        name: p?.name || 'Unknown',
        runs: 0,
        ballsFaced: 0,
        fours: 0,
        sixes: 0,
        isOut: false,
        wicketType: null,
      });
    }
    const bat = battingMap.get(ball.batsmanId);
    bat.runs += ball.runs;
    if (ball.extraType !== 'WIDE') {
      bat.ballsFaced += 1;
    }
    if (ball.runs === 4) bat.fours += 1;
    if (ball.runs === 6) bat.sixes += 1;
    if (ball.isWicket) {
      bat.isOut = true;
      bat.wicketType = ball.wicketType || 'OUT';
    }

    if (!bowlingMap.has(ball.bowlerId)) {
      const p = playersById.get(ball.bowlerId);
      bowlingMap.set(ball.bowlerId, {
        playerId: ball.bowlerId,
        name: p?.name || 'Unknown',
        legalBalls: 0,
        runsConceded: 0,
        wickets: 0,
      });
    }
    const bowl = bowlingMap.get(ball.bowlerId);
    if (ball.isLegal) {
      bowl.legalBalls += 1;
    }
    if (ball.extraType === 'NONE' || ball.extraType === 'WIDE' || ball.extraType === 'NO_BALL') {
      bowl.runsConceded += ball.runs + ball.extras;
    }
    if (ball.isWicket && ball.wicketType !== 'RUN_OUT') {
      bowl.wickets += 1;
    }
  }

  const batting = Array.from(battingMap.values()).map((b) => ({
    ...b,
    strikeRate:
      b.ballsFaced > 0 ? Number(((b.runs * 100) / b.ballsFaced).toFixed(1)) : 0,
  }));

  const bowling = Array.from(bowlingMap.values()).map((bw) => ({
    ...bw,
    overs: formatOvers(bw.legalBalls),
    economy:
      bw.legalBalls > 0
        ? Number(((bw.runsConceded * 6) / bw.legalBalls).toFixed(2))
        : 0,
  }));

  return { batting, bowling };
}
