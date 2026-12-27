import { prisma } from '../db/prisma.js';
import { matchEvents } from '../events/matchEvents.js';
import {
  calculateRequiredRunRate,
  calculateRunRate,
  computeInningsStats,
  deriveInningsPlayers,
  formatOvers,
  generateDeliveryOutcome,
} from './cricketEngine.js';
import {
  settleOverPredictions,
  settleRemainingInningsPredictions,
} from './predictionService.js';
import { enqueueBallCommentary, enqueueInningsSummary } from './aiService.js';
import { enqueueWicketPush } from './pushService.js';

export function formatBallPayload(ball, extra = {}) {
  return {
    type: 'ball',
    id: ball.id,
    seq: ball.seq,
    matchId: ball.matchId,
    matchCycleId: ball.matchCycleId,
    inningsId: ball.inningsId,
    inningsNumber: extra.inningsNumber ?? ball.innings?.inningsNumber ?? null,
    over: ball.over,
    ballInOver: ball.ballInOver,
    runs: ball.runs,
    extras: ball.extras,
    extraType: ball.extraType,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType,
    isLegal: ball.isLegal,
    commentary: ball.commentary,
    batsman: ball.batsman
      ? { id: ball.batsman.id, name: ball.batsman.name, team: ball.batsman.team }
      : undefined,
    bowler: ball.bowler
      ? { id: ball.bowler.id, name: ball.bowler.name, team: ball.bowler.team }
      : undefined,
    createdAt: ball.createdAt,
  };
}

export async function getMatchSummary(matchId) {
  const match = await prisma.match.findUnique({
    where: { id: matchId },
    include: {
      players: { orderBy: { id: 'asc' } },
      cycles: {
        where: { cycleNumber: undefined },
        orderBy: { cycleNumber: 'desc' },
        take: 2,
        include: {
          innings: { orderBy: { inningsNumber: 'asc' } },
        },
      },
    },
  });

  if (!match) return null;

  const activeCycle =
    match.cycles.find((c) => c.cycleNumber === match.currentCycleNumber) ||
    match.cycles[0];
  const previousCompletedCycle = match.cycles.find(
    (c) => c.status === 'COMPLETED'
  );

  const inningsList = activeCycle?.innings || [];
  const innings1 = inningsList.find((i) => i.inningsNumber === 1) || null;
  const innings2 = inningsList.find((i) => i.inningsNumber === 2) || null;
  const currentInnings =
    inningsList.find((i) => i.inningsNumber === match.currentInningsNumber) ||
    inningsList[inningsList.length - 1] ||
    null;

  const target =
    currentInnings?.inningsNumber === 2 && innings1 ? innings1.runs + 1 : null;

  let batting = [];
  let bowling = [];
  let recentBalls = [];

  if (currentInnings) {
    const playersById = new Map(match.players.map((p) => [p.id, p]));
    const inningsBalls = await prisma.ball.findMany({
      where: { inningsId: currentInnings.id },
      orderBy: { seq: 'asc' },
      include: { batsman: true, bowler: true },
    });

    const stats = computeInningsStats(inningsBalls, playersById);
    batting = stats.batting;
    bowling = stats.bowling;
    recentBalls = inningsBalls
      .slice(-12)
      .reverse()
      .map((b) =>
        formatBallPayload(b, { inningsNumber: currentInnings.inningsNumber })
      );
  }

  return {
    id: match.id,
    title: match.title,
    teamA: match.teamA,
    teamAShort: match.teamAShort,
    teamB: match.teamB,
    teamBShort: match.teamBShort,
    status: match.status,
    oversPerInnings: match.oversPerInnings,
    currentCycleNumber: match.currentCycleNumber,
    currentInningsNumber: match.currentInningsNumber,
    lastBallSeq: match.lastBallSeq,
    activeCycleId: activeCycle?.id || null,
    lastCompletedCycleResult: previousCompletedCycle?.winner || null,
    target,
    requiredRunRate: currentInnings
      ? calculateRequiredRunRate(
          target,
          currentInnings.runs,
          currentInnings.legalBalls,
          match.oversPerInnings
        )
      : null,
    currentInnings: currentInnings
      ? {
          id: currentInnings.id,
          inningsNumber: currentInnings.inningsNumber,
          battingTeam: currentInnings.battingTeam,
          bowlingTeam: currentInnings.bowlingTeam,
          runs: currentInnings.runs,
          wickets: currentInnings.wickets,
          legalBalls: currentInnings.legalBalls,
          overs: formatOvers(currentInnings.legalBalls),
          runRate: calculateRunRate(
            currentInnings.runs,
            currentInnings.legalBalls
          ),
          status: currentInnings.status,
          aiSummary: currentInnings.aiSummary,
        }
      : null,
    innings1Summary: innings1
      ? {
          battingTeam: innings1.battingTeam,
          runs: innings1.runs,
          wickets: innings1.wickets,
          overs: formatOvers(innings1.legalBalls),
          status: innings1.status,
          aiSummary: innings1.aiSummary,
        }
      : null,
    innings2Summary: innings2
      ? {
          battingTeam: innings2.battingTeam,
          runs: innings2.runs,
          wickets: innings2.wickets,
          overs: formatOvers(innings2.legalBalls),
          status: innings2.status,
          aiSummary: innings2.aiSummary,
        }
      : null,
    batting,
    bowling,
    recentBalls,
  };
}

export async function listMatches() {
  const matches = await prisma.match.findMany({
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });

  const summaries = await Promise.all(matches.map((m) => getMatchSummary(m.id)));
  return summaries.filter(Boolean);
}

export async function getBallsSince(matchId, sinceSeq = 0, limit = 500) {
  const balls = await prisma.ball.findMany({
    where: {
      matchId,
      seq: { gt: sinceSeq },
    },
    orderBy: { seq: 'asc' },
    take: limit,
    include: {
      batsman: true,
      bowler: true,
      innings: { select: { inningsNumber: true } },
    },
  });

  return balls.map((b) => formatBallPayload(b));
}

export async function simulateNextBall(matchId, presetOutcome) {
  const outcome = generateDeliveryOutcome(presetOutcome);

  const txResult = await prisma.$transaction(async (tx) => {
    // Atomically increment lastBallSeq on Match to guarantee monotonic seq per match
    const match = await tx.match.update({
      where: { id: matchId },
      data: { lastBallSeq: { increment: 1 } },
      include: { players: { orderBy: { id: 'asc' } } },
    });

    const cycle = await tx.matchCycle.findUnique({
      where: {
        matchId_cycleNumber: {
          matchId: match.id,
          cycleNumber: match.currentCycleNumber,
        },
      },
      include: { innings: { orderBy: { inningsNumber: 'asc' } } },
    });

    if (!cycle) {
      throw new Error(`Active cycle not found for match ${matchId}`);
    }

    const currentInnings = cycle.innings.find(
      (i) => i.inningsNumber === match.currentInningsNumber
    );

    if (!currentInnings) {
      throw new Error(`Active innings not found for cycle ${cycle.id}`);
    }

    const inningsBalls = await tx.ball.findMany({
      where: { inningsId: currentInnings.id },
      orderBy: { seq: 'asc' },
      select: {
        batsmanId: true,
        bowlerId: true,
        runs: true,
        isWicket: true,
        isLegal: true,
      },
    });

    const battingSquad = match.players.filter(
      (p) => p.team === currentInnings.battingTeam
    );
    const bowlingSquad = match.players.filter(
      (p) => p.team === currentInnings.bowlingTeam
    );

    const { striker, bowler, currentOver, ballInOver } = deriveInningsPlayers(
      battingSquad,
      bowlingSquad,
      inningsBalls,
      currentInnings.legalBalls
    );

    const createdBall = await tx.ball.create({
      data: {
        matchId: match.id,
        matchCycleId: cycle.id,
        inningsId: currentInnings.id,
        seq: match.lastBallSeq,
        over: currentOver,
        ballInOver,
        batsmanId: striker.id,
        bowlerId: bowler.id,
        runs: outcome.runs,
        extras: outcome.extras,
        extraType: outcome.extraType,
        isWicket: outcome.isWicket,
        wicketType: outcome.wicketType || null,
        isLegal: outcome.isLegal,
      },
      include: {
        batsman: true,
        bowler: true,
      },
    });

    const newRuns = currentInnings.runs + outcome.runs + outcome.extras;
    const newWickets = currentInnings.wickets + (outcome.isWicket ? 1 : 0);
    const newLegalBalls = currentInnings.legalBalls + (outcome.isLegal ? 1 : 0);
    const maxLegalBalls = match.oversPerInnings * 6;
    const maxWickets = Math.max(1, battingSquad.length - 1);

    const innings1 = cycle.innings.find((i) => i.inningsNumber === 1);
    const target =
      currentInnings.inningsNumber === 2 && innings1 ? innings1.runs + 1 : null;
    const chaseWon = target !== null && newRuns >= target;
    const inningsEnded =
      chaseWon || newWickets >= maxWickets || newLegalBalls >= maxLegalBalls;

    await tx.innings.update({
      where: { id: currentInnings.id },
      data: {
        runs: newRuns,
        wickets: newWickets,
        legalBalls: newLegalBalls,
        status: inningsEnded ? 'COMPLETED' : 'LIVE',
      },
    });

    let cycleCompleted = false;
    let winner = null;

    if (inningsEnded && currentInnings.inningsNumber === 1) {
      await tx.innings.create({
        data: {
          matchCycleId: cycle.id,
          inningsNumber: 2,
          battingTeam: match.teamBShort,
          bowlingTeam: match.teamAShort,
          status: 'LIVE',
        },
      });

      await tx.match.update({
        where: { id: match.id },
        data: { currentInningsNumber: 2 },
      });
    } else if (inningsEnded && currentInnings.inningsNumber === 2) {
      cycleCompleted = true;
      if (chaseWon) {
        winner = currentInnings.battingTeam;
      } else if (innings1 && newRuns === innings1.runs) {
        winner = 'TIE';
      } else {
        winner = innings1 ? innings1.battingTeam : currentInnings.bowlingTeam;
      }

      await tx.matchCycle.update({
        where: { id: cycle.id },
        data: {
          status: 'COMPLETED',
          winner,
          endedAt: new Date(),
        },
      });

      const nextCycleNumber = match.currentCycleNumber + 1;
      const nextCycle = await tx.matchCycle.create({
        data: {
          matchId: match.id,
          cycleNumber: nextCycleNumber,
          status: 'LIVE',
        },
      });

      await tx.innings.create({
        data: {
          matchCycleId: nextCycle.id,
          inningsNumber: 1,
          battingTeam: match.teamAShort,
          bowlingTeam: match.teamBShort,
          status: 'LIVE',
        },
      });

      await tx.match.update({
        where: { id: match.id },
        data: {
          currentCycleNumber: nextCycleNumber,
          currentInningsNumber: 1,
        },
      });
    }

    return {
      ball: formatBallPayload(createdBall, {
        inningsNumber: currentInnings.inningsNumber,
      }),
      scoreboard: {
        id: currentInnings.id,
        matchCycleId: cycle.id,
        cycleNumber: match.currentCycleNumber,
        inningsNumber: currentInnings.inningsNumber,
        battingTeam: currentInnings.battingTeam,
        bowlingTeam: currentInnings.bowlingTeam,
        runs: newRuns,
        wickets: newWickets,
        legalBalls: newLegalBalls,
        overs: formatOvers(newLegalBalls),
        runRate: calculateRunRate(newRuns, newLegalBalls),
        target,
        requiredRunRate: calculateRequiredRunRate(
          target,
          newRuns,
          newLegalBalls,
          match.oversPerInnings
        ),
        status: inningsEnded ? 'COMPLETED' : 'LIVE',
      },
      inningsCompleted: inningsEnded,
      completedInningsId: inningsEnded ? currentInnings.id : null,
      completedOver:
        outcome.isLegal && newLegalBalls % 6 === 0
          ? Math.floor(newLegalBalls / 6)
          : null,
      cycleId: cycle.id,
      inningsId: currentInnings.id,
      inningsNumber: currentInnings.inningsNumber,
      cycleCompleted,
      winner,
    };
  });

  const payload = {
    ...txResult.ball,
    scoreboard: txResult.scoreboard,
  };

  matchEvents.publishBall(matchId, payload);

  // Run prediction settlement after ball broadcast commits (never blocks live ball)
  if (txResult.completedOver) {
    await settleOverPredictions({
      matchId,
      inningsId: txResult.inningsId,
      over: txResult.completedOver,
    }).catch((err) =>
      console.error('Prediction over settlement error:', err.message)
    );
  }
  if (txResult.inningsCompleted && txResult.completedInningsId) {
    await settleRemainingInningsPredictions({
      matchId,
      inningsId: txResult.completedInningsId,
    }).catch((err) =>
      console.error('Prediction innings settlement error:', err.message)
    );
    enqueueInningsSummary(txResult.completedInningsId);
  }

  // Enqueue AI/fallback commentary asynchronously (never blocks simulation or WS ball)
  enqueueBallCommentary({
    matchId,
    ball: txResult.ball,
    scoreboard: txResult.scoreboard,
  });

  // Enqueue Web Push notification for wickets asynchronously (never blocks simulator)
  if (txResult.ball.isWicket) {
    enqueueWicketPush({
      matchId,
      ball: txResult.ball,
      scoreboard: txResult.scoreboard,
    });
  }

  const matchSummary = await getMatchSummary(matchId);

  return {
    ball: txResult.ball,
    match: matchSummary,
    meta: txResult,
  };
}
