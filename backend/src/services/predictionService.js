import { prisma } from '../db/prisma.js';
import { matchEvents } from '../events/matchEvents.js';

export const BUCKET_TO_ENUM = {
  '0-5': 'ZERO_TO_FIVE',
  '6-10': 'SIX_TO_TEN',
  '11+': 'ELEVEN_PLUS',
};

export const ENUM_TO_BUCKET = {
  ZERO_TO_FIVE: '0-5',
  SIX_TO_TEN: '6-10',
  ELEVEN_PLUS: '11+',
};

const BUCKET_ORDER = ['ZERO_TO_FIVE', 'SIX_TO_TEN', 'ELEVEN_PLUS'];

export function runsToBucketEnum(runs) {
  if (runs <= 5) return 'ZERO_TO_FIVE';
  if (runs <= 10) return 'SIX_TO_TEN';
  return 'ELEVEN_PLUS';
}

export function calculatePredictionPoints(predictedEnum, actualEnum) {
  const predictedIdx = BUCKET_ORDER.indexOf(predictedEnum);
  const actualIdx = BUCKET_ORDER.indexOf(actualEnum);
  if (predictedIdx === -1 || actualIdx === -1) return 0;
  const diff = Math.abs(predictedIdx - actualIdx);
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}

export async function submitPrediction({ matchId, userId, inningsNumber, over, bucket }) {
  const predictedBucket = BUCKET_TO_ENUM[bucket];
  if (!predictedBucket) {
    const err = new Error('Bucket must be one of "0-5", "6-10", or "11+"');
    err.status = 400;
    throw err;
  }

  if (!Number.isInteger(inningsNumber) || inningsNumber < 1 || inningsNumber > 2) {
    const err = new Error('Innings must be 1 or 2');
    err.status = 400;
    throw err;
  }

  if (!Number.isInteger(over) || over < 1) {
    const err = new Error('Over must be a positive integer');
    err.status = 400;
    throw err;
  }

  try {
    return await prisma.$transaction(async (tx) => {
      // Acquire row-level lock on Match to strictly serialize with concurrent ball commits
      const lockedRows = await tx.$queryRaw`
        SELECT id FROM "Match" WHERE id = ${matchId} FOR UPDATE
      `;
      if (!lockedRows || lockedRows.length === 0) {
        const err = new Error('Match not found');
        err.status = 404;
        throw err;
      }

      const match = await tx.match.findUnique({ where: { id: matchId } });

      if (over > match.oversPerInnings) {
        const err = new Error(`Over must be between 1 and ${match.oversPerInnings}`);
        err.status = 400;
        throw err;
      }

      const cycle = await tx.matchCycle.findUnique({
        where: {
          matchId_cycleNumber: {
            matchId: match.id,
            cycleNumber: match.currentCycleNumber,
          },
        },
        include: { innings: true },
      });

      if (!cycle) {
        const err = new Error('Active match cycle not found');
        err.status = 404;
        throw err;
      }

      if (inningsNumber < match.currentInningsNumber) {
        const err = new Error('Predictions for a completed innings are locked');
        err.status = 409;
        throw err;
      }

      let targetInnings = cycle.innings.find((i) => i.inningsNumber === inningsNumber);

      // Allow predicting an over in innings 2 before innings 2 starts
      if (!targetInnings && inningsNumber === 2) {
        targetInnings = await tx.innings.create({
          data: {
            matchCycleId: cycle.id,
            inningsNumber: 2,
            battingTeam: match.teamBShort,
            bowlingTeam: match.teamAShort,
            status: 'UPCOMING',
          },
        });
      }

      if (!targetInnings || targetInnings.status === 'COMPLETED') {
        const err = new Error('Predictions for this innings are locked');
        err.status = 409;
        throw err;
      }

      // Lock when the first delivery of the predicted over (including illegal) has occurred
      const startedBall = await tx.ball.findFirst({
        where: {
          inningsId: targetInnings.id,
          over: { gte: over },
        },
        select: { id: true, over: true },
      });

      if (startedBall) {
        const err = new Error(
          `Predictions for innings ${inningsNumber}, over ${over} are locked`
        );
        err.status = 409;
        throw err;
      }

      const prediction = await tx.prediction.create({
        data: {
          userId,
          matchCycleId: cycle.id,
          inningsId: targetInnings.id,
          over,
          predictedBucket,
        },
      });

      return {
        id: prediction.id,
        matchId,
        matchCycleId: prediction.matchCycleId,
        innings: inningsNumber,
        over: prediction.over,
        bucket: ENUM_TO_BUCKET[prediction.predictedBucket],
        isSettled: prediction.isSettled,
        pointsAwarded: prediction.pointsAwarded,
        createdAt: prediction.createdAt,
      };
    });
  } catch (err) {
    if (err?.code === 'P2002') {
      const dupErr = new Error('You have already submitted a prediction for this over');
      dupErr.status = 409;
      throw dupErr;
    }
    throw err;
  }
}

export async function settleOverPredictions({ matchId, inningsId, over }) {
  const unsettled = await prisma.prediction.findMany({
    where: {
      inningsId,
      over,
      isSettled: false,
    },
  });

  if (unsettled.length === 0) return 0;

  const balls = await prisma.ball.findMany({
    where: { inningsId, over },
    select: { runs: true, extras: true },
  });

  const totalRuns = balls.reduce((sum, b) => sum + b.runs + b.extras, 0);
  const actualBucket = runsToBucketEnum(totalRuns);

  let settledCount = 0;

  await prisma.$transaction(async (tx) => {
    for (const pred of unsettled) {
      const points = calculatePredictionPoints(pred.predictedBucket, actualBucket);
      const updated = await tx.prediction.updateMany({
        where: { id: pred.id, isSettled: false },
        data: {
          actualBucket,
          pointsAwarded: points,
          isSettled: true,
        },
      });
      settledCount += updated.count;
    }
  });

  if (settledCount > 0) {
    const leaderboard = await getLeaderboard(matchId);
    matchEvents.publishLeaderboard(matchId, {
      type: 'leaderboard',
      matchId,
      leaderboard,
    });
  }

  return settledCount;
}

export async function settleRemainingInningsPredictions({ matchId, inningsId }) {
  const unsettled = await prisma.prediction.findMany({
    where: {
      inningsId,
      isSettled: false,
    },
    select: { over: true },
    distinct: ['over'],
  });

  let totalSettled = 0;
  for (const row of unsettled) {
    totalSettled += await settleOverPredictions({
      matchId,
      inningsId,
      over: row.over,
    });
  }
  return totalSettled;
}

export async function getLeaderboard(matchId) {
  const grouped = await prisma.prediction.groupBy({
    by: ['userId'],
    where: {
      matchCycle: { matchId },
      isSettled: true,
    },
    _sum: { pointsAwarded: true },
    _count: { id: true },
  });

  if (grouped.length === 0) return [];

  const userIds = grouped.map((g) => g.userId);
  const [users, exactCounts] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, name: true },
    }),
    prisma.prediction.groupBy({
      by: ['userId'],
      where: {
        matchCycle: { matchId },
        isSettled: true,
        pointsAwarded: 10,
      },
      _count: { id: true },
    }),
  ]);

  const userMap = new Map(users.map((u) => [u.id, u.name]));
  const exactMap = new Map(exactCounts.map((e) => [e.userId, e._count.id]));

  const rows = grouped
    .map((g) => ({
      userId: g.userId,
      name: userMap.get(g.userId) || 'Fan',
      points: g._sum.pointsAwarded || 0,
      predictionsCount: g._count.id,
      exactMatches: exactMap.get(g.userId) || 0,
    }))
    .sort((a, b) => {
      if (b.points !== a.points) return b.points - a.points;
      if (b.exactMatches !== a.exactMatches) return b.exactMatches - a.exactMatches;
      return a.name.localeCompare(b.name);
    });

  return rows.map((row, index) => ({ rank: index + 1, ...row }));
}

export async function getUserPredictionsForMatch(matchId, userId) {
  const match = await prisma.match.findUnique({
    where: { id: matchId },
    select: { currentCycleNumber: true },
  });
  if (!match) return [];

  const predictions = await prisma.prediction.findMany({
    where: {
      userId,
      matchCycle: {
        matchId,
        cycleNumber: match.currentCycleNumber,
      },
    },
    include: {
      innings: { select: { inningsNumber: true } },
    },
    orderBy: [{ createdAt: 'desc' }],
  });

  return predictions.map((p) => ({
    id: p.id,
    innings: p.innings.inningsNumber,
    over: p.over,
    bucket: ENUM_TO_BUCKET[p.predictedBucket],
    actualBucket: p.actualBucket ? ENUM_TO_BUCKET[p.actualBucket] : null,
    pointsAwarded: p.pointsAwarded,
    isSettled: p.isSettled,
    createdAt: p.createdAt,
  }));
}
