// Moved into werewolf-ai with the playable demo (demo/). The controller
// it drives is demo/js/controller.js, the same code the browser page loads.
// Headless bot-vs-bot simulation for the Werewolf demo.
// Runs all 7 seats as bots through the same controller the browser page
// uses, asserts every game ends with a winner in bounded rounds, and
// reports the wolf / villager win split. Target: neither side above ~70%.
//
// Usage: node scripts/sim-demo.mjs [games] [seedStart]

import { playBotGame } from '../demo/js/controller.js';

const games = Number(process.argv[2] || 1000);
const seedStart = Number(process.argv[3] || 1);

let wolfWins = 0;
let villagerWins = 0;
let totalRounds = 0;
let maxRounds = 0;
const roundsHistogram = {};

for (let i = 0; i < games; i++) {
  const seed = seedStart + i;
  const game = playBotGame(seed);
  if (!game.over || !game.winner) {
    throw new Error(`seed ${seed}: game ended without a winner`);
  }
  if (game.round > 10) {
    throw new Error(`seed ${seed}: game ran ${game.round} rounds, over the bound`);
  }
  if (game.winner === 'wolves') wolfWins += 1;
  else villagerWins += 1;
  totalRounds += game.round;
  maxRounds = Math.max(maxRounds, game.round);
  roundsHistogram[game.round] = (roundsHistogram[game.round] || 0) + 1;
}

const pct = (n) => `${((n / games) * 100).toFixed(1)}%`;
console.log(`Werewolf bot-vs-bot simulation: ${games} games (seeds ${seedStart}..${seedStart + games - 1})`);
console.log(`  Wolves win:    ${wolfWins} (${pct(wolfWins)})`);
console.log(`  Villagers win: ${villagerWins} (${pct(villagerWins)})`);
console.log(`  Average rounds: ${(totalRounds / games).toFixed(2)}, max rounds: ${maxRounds}`);
console.log(`  Rounds histogram: ${JSON.stringify(roundsHistogram)}`);
const lopsided = wolfWins / games > 0.7 || villagerWins / games > 0.7;
console.log(lopsided ? '  RESULT: LOPSIDED (a side is above 70%)' : '  RESULT: balanced (neither side above 70%)');
process.exit(lopsided ? 1 : 0);
