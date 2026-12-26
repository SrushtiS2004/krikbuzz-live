import 'dotenv/config';
import { prisma } from '../src/db/prisma.js';
import { hashPassword, normalizeEmail } from '../src/utils/auth.js';

const DEMO_MATCH = {
  id: 'demo',
  title: 'India vs Australia',
  teamA: 'India',
  teamAShort: 'IND',
  teamB: 'Australia',
  teamBShort: 'AUS',
  oversPerInnings: 20,
};

const PLAYERS = [
  // India (IND)
  { name: 'Rohit Sharma', team: 'IND', role: 'BATSMAN' },
  { name: 'Yashasvi Jaiswal', team: 'IND', role: 'BATSMAN' },
  { name: 'Virat Kohli', team: 'IND', role: 'BATSMAN' },
  { name: 'Suryakumar Yadav', team: 'IND', role: 'BATSMAN' },
  { name: 'Rishabh Pant', team: 'IND', role: 'WICKET_KEEPER' },
  { name: 'Hardik Pandya', team: 'IND', role: 'ALL_ROUNDER' },
  { name: 'Ravindra Jadeja', team: 'IND', role: 'ALL_ROUNDER' },
  { name: 'Axar Patel', team: 'IND', role: 'ALL_ROUNDER' },
  { name: 'Kuldeep Yadav', team: 'IND', role: 'BOWLER' },
  { name: 'Jasprit Bumrah', team: 'IND', role: 'BOWLER' },
  { name: 'Arshdeep Singh', team: 'IND', role: 'BOWLER' },

  // Australia (AUS)
  { name: 'Travis Head', team: 'AUS', role: 'BATSMAN' },
  { name: 'Mitchell Marsh', team: 'AUS', role: 'ALL_ROUNDER' },
  { name: 'Steve Smith', team: 'AUS', role: 'BATSMAN' },
  { name: 'Glenn Maxwell', team: 'AUS', role: 'ALL_ROUNDER' },
  { name: 'Marcus Stoinis', team: 'AUS', role: 'ALL_ROUNDER' },
  { name: 'Tim David', team: 'AUS', role: 'BATSMAN' },
  { name: 'Josh Inglis', team: 'AUS', role: 'WICKET_KEEPER' },
  { name: 'Pat Cummins', team: 'AUS', role: 'BOWLER' },
  { name: 'Mitchell Starc', team: 'AUS', role: 'BOWLER' },
  { name: 'Adam Zampa', team: 'AUS', role: 'BOWLER' },
  { name: 'Josh Hazlewood', team: 'AUS', role: 'BOWLER' },
];

async function main() {
  const match = await prisma.match.upsert({
    where: { id: DEMO_MATCH.id },
    update: {
      title: DEMO_MATCH.title,
      teamA: DEMO_MATCH.teamA,
      teamAShort: DEMO_MATCH.teamAShort,
      teamB: DEMO_MATCH.teamB,
      teamBShort: DEMO_MATCH.teamBShort,
      oversPerInnings: DEMO_MATCH.oversPerInnings,
    },
    create: {
      ...DEMO_MATCH,
      status: 'LIVE',
      currentCycleNumber: 1,
      currentInningsNumber: 1,
      lastBallSeq: 0,
    },
  });

  for (const player of PLAYERS) {
    await prisma.player.upsert({
      where: {
        matchId_team_name: {
          matchId: match.id,
          team: player.team,
          name: player.name,
        },
      },
      update: {
        role: player.role,
      },
      create: {
        matchId: match.id,
        name: player.name,
        team: player.team,
        role: player.role,
      },
    });
  }

  const cycle = await prisma.matchCycle.upsert({
    where: {
      matchId_cycleNumber: {
        matchId: match.id,
        cycleNumber: 1,
      },
    },
    update: {},
    create: {
      matchId: match.id,
      cycleNumber: 1,
      status: 'LIVE',
    },
  });

  const innings = await prisma.innings.upsert({
    where: {
      matchCycleId_inningsNumber: {
        matchCycleId: cycle.id,
        inningsNumber: 1,
      },
    },
    update: {},
    create: {
      matchCycleId: cycle.id,
      inningsNumber: 1,
      battingTeam: match.teamAShort,
      bowlingTeam: match.teamBShort,
      status: 'LIVE',
    },
  });

  console.log('Seed completed:', {
    matchId: match.id,
    cycleId: cycle.id,
    inningsId: innings.id,
    playerCount: PLAYERS.length,
  });

  await seedAdminUser();
}

export async function seedAdminUser() {
  const adminEmail = normalizeEmail(process.env.ADMIN_EMAIL);
  const adminPassword = process.env.ADMIN_PASSWORD || '';
  const adminName = (process.env.ADMIN_NAME || 'Krikbuzz Admin').trim();

  if (!adminEmail || !adminPassword) {
    console.log(
      'Skipping admin seed: ADMIN_EMAIL and ADMIN_PASSWORD must both be set.'
    );
    return null;
  }

  const passwordHash = await hashPassword(adminPassword);

  const admin = await prisma.user.upsert({
    where: { email: adminEmail },
    update: {
      name: adminName,
      passwordHash,
      role: 'ADMIN',
    },
    create: {
      name: adminName,
      email: adminEmail,
      passwordHash,
      role: 'ADMIN',
    },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
    },
  });

  console.log('Admin user ensured:', { id: admin.id, email: admin.email, role: admin.role });
  return admin;
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
