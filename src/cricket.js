// Pure cricket rules and the ball simulator. No database, no network.
const MAX_OVERS = 20;
const BUCKETS = ['0-5', '6-10', '11+'];

const TEAMS = [
  { name: 'Hyderabad Hawks', players: ['Arjun Rao', 'Kiran Reddy', 'Sameer Khan', 'Vikram Das', 'Nikhil Varma', 'Rahul Iyer', 'Farhan Ali', 'Teja Kumar', 'Manoj Pillai', 'Irfan Shaik', 'Dev Naidu'] },
  { name: 'Mumbai Mariners', players: ['Rohan Patil', 'Aditya Shah', 'Yash Mehta', 'Kunal Joshi', 'Pranav Desai', 'Harsh Gupta', 'Sohail Mirza', 'Omkar Sawant', 'Ritesh Nair', 'Aman Verma', 'Jay Thakur'] },
];

const bucketFor = (runs) => (runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+');

// 10 points for the right bucket, 3 for a neighbouring one, otherwise 0.
function pointsFor(predicted, actual) {
  const gap = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(actual));
  return gap === 0 ? 10 : gap === 1 ? 3 : 0;
}

const oversText = (legalBalls) => `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
const runRate = (runs, legalBalls) => (legalBalls ? Number(((runs * 6) / legalBalls).toFixed(2)) : 0);

function newInnings(game = 1, innings = 1, target = null) {
  return { game, innings, target, runs: 0, wickets: 0, legalBalls: 0, striker: 0, nonStriker: 1, nextBatter: 2 };
}

const battingTeam = (s) => TEAMS[(s.innings - 1) % 2];
const bowlingTeam = (s) => TEAMS[s.innings % 2];

const inningsOver = (s) =>
  s.wickets >= 10 || s.legalBalls >= MAX_OVERS * 6 || (s.target !== null && s.runs >= s.target);

function randomOutcome(rnd = Math.random) {
  const r = rnd();
  if (r < 0.04) return { batRuns: 0, extra: 'wide', wicket: false };
  if (r < 0.05) return { batRuns: 0, extra: 'noball', wicket: false };
  if (r < 0.10) return { batRuns: 0, extra: null, wicket: true };
  const table = [[0.40, 0], [0.70, 1], [0.79, 2], [0.81, 3], [0.93, 4], [1, 6]];
  const x = (r - 0.10) / 0.90;
  return { batRuns: table.find(([limit]) => x < limit)[1], extra: null, wicket: false };
}

// Applies one delivery. Returns the new state and the ball record; inputs are not changed.
function applyBall(state, outcome) {
  const s = { ...state };
  const team = battingTeam(s);
  const bowlers = bowlingTeam(s).players.slice(6);
  const over = Math.floor(s.legalBalls / 6) + 1;
  const legal = !outcome.extra;
  const runs = outcome.batRuns + (outcome.extra ? 1 : 0);
  const ball = {
    game: s.game,
    innings: s.innings,
    over,
    ball: (s.legalBalls % 6) + 1,
    legal,
    runs,
    batRuns: outcome.batRuns,
    extra: outcome.extra,
    wicket: outcome.wicket,
    batter: team.players[s.striker],
    bowler: bowlers[(over - 1) % bowlers.length],
    battingTeam: team.name,
    target: s.target,
  };
  s.runs += runs;
  if (legal) s.legalBalls += 1;
  if (outcome.wicket) {
    s.wickets += 1;
    s.striker = Math.min(s.nextBatter, 10);
    s.nextBatter += 1;
  } else if (outcome.batRuns % 2 === 1) {
    [s.striker, s.nonStriker] = [s.nonStriker, s.striker];
  }
  if (legal && s.legalBalls % 6 === 0) [s.striker, s.nonStriker] = [s.nonStriker, s.striker];
  ball.score = { runs: s.runs, wickets: s.wickets, overs: oversText(s.legalBalls), runRate: runRate(s.runs, s.legalBalls) };
  ball.overComplete = (legal && s.legalBalls % 6 === 0) || inningsOver(s);
  ball.inningsComplete = inningsOver(s);
  return { state: s, ball };
}

// What comes after a finished innings: the chase, or a brand new game.
function nextInnings(s) {
  return s.innings === 1 ? newInnings(s.game, 2, s.runs + 1) : newInnings(s.game + 1, 1);
}

module.exports = {
  MAX_OVERS, BUCKETS, TEAMS, bucketFor, pointsFor, oversText, runRate,
  newInnings, nextInnings, inningsOver, battingTeam, applyBall, randomOutcome,
};
