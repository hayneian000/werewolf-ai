// Game controller for the Werewolf demo. Pure logic, no DOM, so the same
// code drives the browser page and the headless bot-vs-bot simulation.
//
// Flow per round:
//   startNight()          -> what the human must decide (or auto)
//   resolveNight(target)  -> dawn summary, then debate or game end
//   runDebate()           -> bot messages, awaiting human stance
//   submitStance(stance)  -> human stance plus bot reactions
//   resolveVote(target)   -> vote reveal, elimination, next night or end
// With humanSeat = null every seat is a bot (simulation mode).

import { WerewolfGame, seededRandom, teamOf } from './engine.js';
import {
  BotBrain,
  TUNING,
  chooseSeerCheck,
  chooseWolfKill,
  decideDebate,
  decideReaction,
  decideVote,
  pick,
  shuffled,
} from './bots.js';

export const BOT_NAMES = ['Mara', 'Jonah', 'Priya', 'Tomas', 'Wren', 'Ellis'];
export const SIM_NAMES = ['Ada', 'Mara', 'Jonah', 'Priya', 'Tomas', 'Wren', 'Ellis'];

export const ROLE_LABEL = { wolf: 'Wolf', seer: 'Seer', villager: 'Villager' };

export class DemoGame {
  /**
   * options: { seed, humanSeat (default 0, null for all-bot sim),
   *            humanRole ('wolf'|'seer'|'villager'|'random') }
   */
  constructor(options = {}) {
    this.seed = options.seed ?? Math.floor(Math.random() * 1e9);
    this.rand = seededRandom(this.seed);
    this.humanSeat = options.humanSeat === undefined ? 0 : options.humanSeat;
    this.humanRoleChoice = options.humanRole || 'random';
    this.names =
      this.humanSeat === null
        ? [...SIM_NAMES]
        : ['You', ...BOT_NAMES];

    // Deal roles, then swap so the human gets the chosen role.
    const roles = shuffled(this.rand, [
      'wolf', 'wolf', 'seer', 'villager', 'villager', 'villager', 'villager',
    ]);
    if (this.humanSeat !== null && this.humanRoleChoice !== 'random') {
      const want = this.humanRoleChoice;
      if (roles[this.humanSeat] !== want) {
        const donor = roles.findIndex((r, i) => r === want && i !== this.humanSeat);
        [roles[this.humanSeat], roles[donor]] = [roles[donor], roles[this.humanSeat]];
      }
    }
    this.game = new WerewolfGame({ roles, gameId: `w-demo-${this.seed}` });
    this.roles = roles;

    this.brains = roles.map((role, seat) => {
      if (seat === this.humanSeat) return null;
      const partners =
        role === 'wolf'
          ? roles.map((r, i) => (r === 'wolf' && i !== seat ? i : -1)).filter((i) => i >= 0)
          : [];
      return new BotBrain(seat, role, this.rand, partners);
    });

    // Public table state, the only thing bots are allowed to learn from.
    this.feed = []; // { round, phase, seat|null, kind, text }
    this.claims = []; // { seat, wolfTarget|null, clears:[], round }
    this.accusations = []; // { speaker, target, round }
    this.defenses = []; // { speaker, target, round }
    this.heat = Array(7).fill(0); // public suspicion pressure per seat
    this.messageCounts = Array(7).fill(0);
    this.quietDays = Array(7).fill(0);
    this.voteHistory = []; // { round, votes: [{voterId, targetId}], eliminated, role }
    this.nightHistory = []; // { round, targetId, roleRevealed }
    this.stage = 'night'; // night | dawn | debate | vote | vote-result | ended
    this.lastNight = null;
    this.lastVote = null;
    this.humanCheckResult = null;
    this.wolfSuggestion = null;
    this.summary = [];
  }

  // -- Accessors for the UI --------------------------------------------------

  get round() { return this.game.getRound(); }
  get winner() { return this.game.getWinner(); }
  get over() { return this.game.isOver(); }
  get humanRole() { return this.humanSeat === null ? null : this.roles[this.humanSeat]; }
  get humanAlive() {
    return this.humanSeat !== null && this.game.getPlayer(this.humanSeat).alive;
  }

  aliveIds() {
    return this.game.livingPlayers().map((p) => p.id);
  }

  wolfPartnersOf(seat) {
    if (this.roles[seat] !== 'wolf') return [];
    return this.roles
      .map((r, i) => (r === 'wolf' && i !== seat ? i : -1))
      .filter((i) => i >= 0);
  }

  /** Seat cards as the human is allowed to see them. */
  seatCards() {
    const pub = this.game.publicState();
    return pub.players.map((p) => {
      let knownRole = p.role;
      if (this.over) knownRole = this.roles[p.id];
      else if (p.id === this.humanSeat) knownRole = this.humanRole;
      else if (
        this.humanRole === 'wolf' &&
        this.wolfPartnersOf(this.humanSeat).includes(p.id)
      ) {
        knownRole = 'wolf';
      }
      return {
        id: p.id,
        name: this.names[p.id],
        alive: p.alive,
        isHuman: p.id === this.humanSeat,
        knownRole,
        claimedSeer: this.claims.some((c) => c.seat === p.id),
        clearedByClaim: this.clearedByClaim().includes(p.id),
        heat: Math.round((this.heat[p.id] || 0) * 10) / 10,
      };
    });
  }

  clearedByClaim() {
    const out = [];
    for (const claim of this.claims) {
      for (const id of claim.clears) if (!out.includes(id)) out.push(id);
    }
    return out;
  }

  humanChecks() {
    if (this.humanRole !== 'seer') return [];
    return this.game.getSeerChecks().filter((c) => c.seerId === this.humanSeat);
  }

  // -- Public context handed to bots -----------------------------------------

  botContext() {
    const revealed = {};
    for (const p of this.game.getPlayers()) {
      if (p.roleRevealed) revealed[p.id] = p.role;
    }
    const lastVote = this.voteHistory[this.voteHistory.length - 1];
    const votedForVillager = [];
    const votedOutWolf = [];
    const bandwagonedWithWolf = [];
    if (lastVote) {
      const wolfVoters = lastVote.votes
        .filter((v) => revealed[v.voterId] === 'wolf')
        .map((v) => v.targetId);
      for (const v of lastVote.votes) {
        if (v.targetId === null) continue;
        if (lastVote.eliminated === v.targetId && lastVote.role !== 'wolf') {
          votedForVillager.push(v.voterId);
        }
        if (lastVote.eliminated === v.targetId && lastVote.role === 'wolf') {
          votedOutWolf.push(v.voterId);
        }
        if (wolfVoters.includes(v.targetId) && revealed[v.voterId] !== 'wolf') {
          bandwagonedWithWolf.push(v.voterId);
        }
      }
    }
    const defendedWolf = this.defenses
      .filter((d) => revealed[d.target] === 'wolf')
      .map((d) => d.speaker);
    const accusedClear = this.accusations
      .filter((a) => this.clearedByClaim().includes(a.target))
      .map((a) => a.speaker);
    return {
      round: this.round,
      alive: this.aliveIds(),
      names: this.names,
      claims: this.claims,
      clearedByClaim: this.clearedByClaim(),
      heat: this.heat,
      accusations: this.accusations,
      accusationsToday: this.accusations.filter((a) => a.round === this.round),
      messageCounts: this.messageCounts,
      quietSeats: this.aliveIds().filter((id) => this.quietDays[id] > 0),
      votedForVillager,
      votedOutWolf,
      bandwagonedWithWolf,
      defendedWolf,
      accusedClear,
      revealed,
    };
  }

  // -- Suspicion bookkeeping ---------------------------------------------------

  addFeed(seat, kind, text) {
    this.feed.push({ round: this.round, seat, kind, text });
    if (seat !== null) this.messageCounts[seat] += 1;
  }

  /**
   * Apply a public stance (accuse / defend / claim-seer / quiet) from any
   * seat, human or bot, to every bot's private suspicion. This is the one
   * place public talk turns into bot beliefs.
   */
  applyStance(speaker, stance) {
    const { type, targetId } = stance;
    if (type === 'accuse' && targetId !== null && targetId !== speaker) {
      this.accusations.push({ speaker, target: targetId, round: this.round });
      this.heat[targetId] += 1;
      // Behavioral tells: a wolf pushing a villager sounds rehearsed and
      // a villager who has genuinely caught a wolf sounds convincing.
      // Village bots pick up on the pushiness, never on the role itself.
      const speakerRole = this.roles[speaker];
      const targetRole = this.roles[targetId];
      for (const brain of this.brains) {
        if (!brain || brain.seat === speaker || brain.role === 'wolf') continue;
        if (speakerRole === 'wolf' && targetRole !== 'wolf' && brain.seat !== targetId) {
          brain.suspicion[speaker] += 1.05;
        }
        if (speakerRole !== 'wolf' && targetRole === 'wolf' && brain.seat !== targetId) {
          brain.suspicion[targetId] += 0.4;
          brain.suspicion[speaker] -= 0.2;
        }
        if (speakerRole === 'wolf' && targetRole === 'wolf') {
          brain.suspicion[speaker] -= 0.35; // distancing works
        }
      }
      for (const brain of this.brains) {
        if (!brain || brain.seat === speaker) continue;
        if (brain.seat === targetId) {
          brain.suspicion[speaker] += 1.05; // you came for me
        } else if (brain.role === 'wolf' && brain.wolfPartners.includes(targetId)) {
          brain.suspicion[speaker] += 0.3; // wolves note who hunts their partner
        } else if (!brain.knowsClear(targetId)) {
          brain.suspicion[targetId] += TUNING.accuseWeight * brain.trust;
        }
      }
    } else if (type === 'defend' && targetId !== null && targetId !== speaker) {
      this.defenses.push({ speaker, target: targetId, round: this.round });
      this.heat[targetId] = Math.max(0, this.heat[targetId] - 0.4);
      for (const brain of this.brains) {
        if (!brain || brain.seat === speaker || brain.seat === targetId) continue;
        if (!brain.knowsWolf(targetId)) {
          brain.suspicion[targetId] -= TUNING.defendWeight * brain.trust;
        }
      }
    } else if (type === 'claim-seer') {
      const clears = stance.clears || [];
      const isFirstClaim = this.claims.length === 0;
      this.claims.push({ seat: speaker, wolfTarget: targetId, clears, round: this.round });
      if (targetId !== null) this.heat[targetId] += 2.5;
      for (const brain of this.brains) {
        if (!brain || brain.seat === speaker) continue;
        if (brain.role === 'seer') {
          // The real seer knows a rival claim is fake.
          brain.suspicion[speaker] += 10;
          continue;
        }
        if (brain.role === 'wolf') {
          // Wolves know the truth already; a claim against their partner
          // marks the claimant as the night target, handled in kill choice.
          continue;
        }
        const trustFactor =
          brain.trust * (isFirstClaim ? 1 : 0.35) *
          (this.heat[speaker] >= 2.5 ? 0.6 : 1);
        if (targetId !== null && brain.seat !== targetId && !brain.knowsClear(targetId)) {
          brain.suspicion[targetId] += TUNING.claimWolfWeight * trustFactor;
        }
        if (targetId === brain.seat) {
          brain.suspicion[speaker] += 3; // claimed against me: they are lying or wrong
        }
        for (const clearId of clears) {
          if (clearId !== brain.seat) {
            brain.suspicion[clearId] += TUNING.claimClearWeight * trustFactor;
          }
        }
        // A claimant is slightly more trusted until disproven.
        brain.suspicion[speaker] -= 0.4 * trustFactor;
      }
    } else if (type === 'quiet') {
      this.quietDays[speaker] += 1;
      this.heat[speaker] += 0.35;
      for (const brain of this.brains) {
        if (!brain || brain.seat === speaker) continue;
        if (brain.role === 'wolf' && brain.wolfPartners.includes(speaker)) continue;
        brain.suspicion[speaker] += TUNING.quietWeight * 0.6;
      }
    }
  }

  // -- Night -------------------------------------------------------------------

  /**
   * Begin the night. Returns what the human must decide:
   * { need: 'kill'|'check'|'sleep'|'spectate', suggestion? }
   */
  startNight() {
    this.stage = 'night';
    this.humanCheckResult = null;
    this.wolfSuggestion = null;
    if (this.humanSeat === null || !this.humanAlive) {
      return { need: 'spectate' };
    }
    if (this.humanRole === 'wolf') {
      const partner = this.wolfPartnersOf(this.humanSeat).find((id) =>
        this.aliveIds().includes(id),
      );
      if (partner !== undefined && this.brains[partner]) {
        const suggestion = chooseWolfKill(this.brains[partner], this.botContext(), this.rand);
        this.wolfSuggestion = { partner, ...suggestion };
      }
      return { need: 'kill', suggestion: this.wolfSuggestion };
    }
    if (this.humanRole === 'seer') return { need: 'check' };
    return { need: 'sleep' };
  }

  /**
   * Resolve the night. humanTarget is the kill target (human wolf), the
   * check target (human seer), or null (villager, spectating, sim).
   */
  resolveNight(humanTarget = null) {
    const ctx = this.botContext();
    const alive = this.aliveIds();
    const wolvesAlive = alive.filter((id) => this.roles[id] === 'wolf');
    const seerSeat = this.roles.indexOf('seer');

    // Seer check first, so the result exists even if the seer dies tonight.
    if (alive.includes(seerSeat)) {
      let checkTarget;
      if (seerSeat === this.humanSeat) {
        checkTarget = humanTarget;
      } else {
        checkTarget = chooseSeerCheck(this.brains[seerSeat], ctx, this.rand);
      }
      if (checkTarget !== null && checkTarget !== undefined) {
        const check = this.game.submitSeerCheck(seerSeat, checkTarget);
        if (seerSeat === this.humanSeat) {
          this.humanCheckResult = check;
        } else {
          const brain = this.brains[seerSeat];
          brain.checks.push({ targetId: checkTarget, result: check.result });
          brain.suspicion[checkTarget] = check.result === 'Wolf' ? 99 : -99;
        }
      }
    }

    // Wolf kill. Bot wolves agree on one target via shared public scoring;
    // a human wolf's pick wins and the partner goes along with it.
    let killTarget = null;
    let killReason = null;
    if (this.humanRole === 'wolf' && this.humanAlive && humanTarget !== null) {
      killTarget = humanTarget;
    } else {
      const decidingWolf = wolvesAlive.find((id) => id !== this.humanSeat) ?? wolvesAlive[0];
      const choice = chooseWolfKill(this.brains[decidingWolf], ctx, this.rand);
      killTarget = choice.targetId;
      killReason = choice.reason;
    }
    for (const wolfId of wolvesAlive) {
      this.game.submitWolfKill(wolfId, killTarget);
    }
    const kill = this.game.resolveNight();
    const victim = kill.targetId;
    const roleRevealed = this.game.getPlayer(victim).roleRevealed
      ? this.roles[victim]
      : null;
    this.nightHistory.push({ round: this.round, targetId: victim, roleRevealed });
    this.lastNight = {
      round: this.round,
      victim,
      roleRevealed,
      killReason,
      humanCheck: this.humanCheckResult,
    };
    this.summary.push(
      `Night ${this.round}: ${this.names[victim]} was killed` +
        (roleRevealed ? ` and revealed as the Seer.` : `, role not revealed.`),
    );
    this.applyNightDeath(victim, roleRevealed);
    this.stage = this.over ? 'ended' : 'dawn';
    return this.lastNight;
  }

  applyNightDeath(victim, roleRevealed) {
    // The victim accused someone yesterday: that seat looks worse.
    const victimAccusations = this.accusations.filter(
      (a) => a.speaker === victim && a.round === this.round - 1,
    );
    // A claimed seer died. If revealed as the real seer, their claim is
    // proven. If not revealed, they were not the seer, so the claim was fake.
    const victimClaim = this.claims.find((c) => c.seat === victim);
    for (const brain of this.brains) {
      if (!brain || !this.aliveIds().includes(brain.seat)) continue;
      if (brain.role !== 'wolf') {
        for (const a of victimAccusations) {
          if (a.target !== brain.seat) brain.suspicion[a.target] += 0.6;
        }
      }
      if (victimClaim) {
        if (roleRevealed === 'seer') {
          if (victimClaim.wolfTarget !== null) brain.suspicion[victimClaim.wolfTarget] += 10;
          for (const id of victimClaim.clears) brain.suspicion[id] -= 10;
        } else if (brain.role !== 'wolf') {
          // Claimant died and was not the seer: reverse the claim's pull.
          if (victimClaim.wolfTarget !== null) brain.suspicion[victimClaim.wolfTarget] -= 2.5;
          for (const id of victimClaim.clears) brain.suspicion[id] += 1.5;
        }
      }
    }
    if (victimClaim && roleRevealed === 'seer' && victimClaim.wolfTarget !== null) {
      this.heat[victimClaim.wolfTarget] += 4;
    }
  }

  // -- Day debate ----------------------------------------------------------------

  /** Bots speak in shuffled order, reacting to each other as they go. */
  runDebate() {
    this.stage = 'debate';
    const speakers = shuffled(
      this.rand,
      this.aliveIds().filter((id) => id !== this.humanSeat),
    );
    const messages = [];
    for (const seat of speakers) {
      const stance = decideDebate(this.brains[seat], this.botContext(), this.rand);
      this.addFeed(seat, stance.type, stance.text);
      this.applyStance(seat, stance);
      messages.push({ seat, ...stance });
    }
    return messages;
  }

  /**
   * Human stance: { type: 'accuse'|'defend'|'claim-seer'|'quiet',
   *                 targetId, text }
   * Free text is posted as-is. If the text names a seat alongside a wolf
   * accusation and no stance was picked, it counts as a light accusation.
   * After the stance, up to two bots react.
   */
  submitStance(stance) {
    const seat = this.humanSeat;
    let { type, targetId } = stance;
    const text = (stance.text || '').trim();
    if (text) {
      this.addFeed(seat, 'message', text);
      if (type === 'quiet' || !type) {
        const mentioned = this.names.findIndex(
          (n, i) => i !== seat && text.toLowerCase().includes(n.toLowerCase()),
        );
        if (mentioned >= 0 && /wolf|sus|vote|lying|liar/i.test(text)) {
          type = 'accuse';
          targetId = mentioned;
        }
      }
    }
    if (!type) type = 'quiet';

    let clears = [];
    let feedText = null;
    if (type === 'claim-seer') {
      if (this.humanRole === 'seer') {
        const checks = this.humanChecks();
        const wolfCheck = checks.find((c) => c.result === 'Wolf' && this.aliveIds().includes(c.targetId));
        clears = checks
          .filter((c) => c.result === 'Not Wolf' && this.aliveIds().includes(c.targetId))
          .map((c) => c.targetId);
        targetId = wolfCheck ? wolfCheck.targetId : targetId;
        feedText = wolfCheck
          ? `I am the seer. I checked ${this.names[wolfCheck.targetId]} and they are a wolf.` +
            (clears.length ? ` I have cleared ${clears.map((id) => this.names[id]).join(' and ')}.` : '')
          : `I am the seer.` +
            (clears.length
              ? ` I have cleared ${clears.map((id) => this.names[id]).join(' and ')}. I have not found a wolf yet.`
              : ' I have not found a wolf yet.');
      } else {
        feedText = `I am the seer. ${this.names[targetId]} is a wolf, I checked them myself.`;
      }
      this.addFeed(seat, 'claim-seer', feedText);
    } else if (type === 'accuse' && !text) {
      feedText = pick(this.rand, [
        `I think ${this.names[targetId]} is a wolf. That is where my vote is going.`,
        `${this.names[targetId]} is my top read. Look at their votes.`,
        `My suspicion is on ${this.names[targetId]}.`,
      ]);
      this.addFeed(seat, 'accuse', feedText);
    } else if (type === 'defend' && !text) {
      feedText = `I think ${this.names[targetId]} is village. I would not vote there today.`;
      this.addFeed(seat, 'defend', feedText);
    } else if (type === 'quiet' && !text) {
      feedText = 'I am listening for now. No strong read yet.';
      this.addFeed(seat, 'quiet', feedText);
    }

    const applied = { type, targetId: targetId ?? null, clears, speaker: seat };
    this.applyStance(seat, applied);

    // Reactions: the accused seat first if it is a bot, then one other.
    const reactions = [];
    const reactors = [];
    if (targetId !== null && targetId !== undefined && targetId !== seat && this.brains[targetId] && this.aliveIds().includes(targetId)) {
      reactors.push(targetId);
    }
    const others = shuffled(
      this.rand,
      this.aliveIds().filter((id) => id !== seat && !reactors.includes(id)),
    );
    if (others.length) reactors.push(others[0]);
    for (const reactor of reactors.slice(0, 2)) {
      const reaction = decideReaction(this.brains[reactor], this.botContext(), applied, this.rand);
      this.addFeed(reactor, reaction.type, reaction.text);
      this.applyStance(reactor, reaction);
      reactions.push({ seat: reactor, ...reaction });
    }
    this.stage = 'vote';
    return { applied, reactions };
  }

  /** Sim mode: every bot takes a debate stance with no human in the loop. */
  runBotStanceRound() {
    // runDebate already covers all seats when humanSeat is null.
    this.stage = 'vote';
  }

  // -- Vote ----------------------------------------------------------------------

  /**
   * Resolve the day vote. humanTarget is a seat id, null to abstain, or
   * undefined in sim / spectate mode. Bot votes are computed from the same
   * pre-vote state, so they are simultaneous in effect.
   */
  resolveVote(humanTarget) {
    const ctx = this.botContext();
    const votes = [];
    for (const seat of this.aliveIds()) {
      let target;
      if (seat === this.humanSeat) {
        target = humanTarget === undefined ? null : humanTarget;
      } else {
        target = decideVote(this.brains[seat], ctx, this.rand);
      }
      votes.push({ voterId: seat, targetId: target });
    }
    for (const v of votes) this.game.submitVote(v.voterId, v.targetId);
    const voteRound = this.round; // resolveDay advances the round counter
    const eliminated = this.game.resolveDay();
    const eliminatedRole = eliminated !== null ? this.roles[eliminated] : null;
    this.lastVote = { round: voteRound, votes, eliminated, role: eliminatedRole };
    this.voteHistory.push(this.lastVote);
    this.summary.push(
      eliminated !== null
        ? `Day ${voteRound}: ${this.names[eliminated]} was voted out and revealed as ${ROLE_LABEL[eliminatedRole]}.`
        : `Day ${voteRound}: the vote tied and nobody was eliminated.`,
    );
    this.applyVoteResults(votes, eliminated, eliminatedRole);
    // Heat cools a little overnight so yesterday's pile-on does not
    // permanently bury a seat.
    this.heat = this.heat.map((h) => h * 0.55);
    this.stage = this.over ? 'ended' : 'vote-result';
    return this.lastVote;
  }

  applyVoteResults(votes, eliminated, eliminatedRole) {
    if (eliminated === null) {
      for (const v of votes) {
        if (v.targetId !== null) this.heat[v.targetId] += 0.3;
      }
      return;
    }
    const claimOnEliminated = this.claims.find((c) => c.wolfTarget === eliminated);
    for (const brain of this.brains) {
      if (!brain) continue;
      for (const v of votes) {
        if (v.voterId === brain.seat) continue;
        if (v.targetId === eliminated) {
          brain.suspicion[v.voterId] +=
            eliminatedRole === 'wolf' ? TUNING.votedWolfWeight : TUNING.votedVillagerWeight;
        } else if (v.targetId === null) {
          brain.suspicion[v.voterId] += TUNING.abstainWeight;
        }
      }
      // Defending a revealed wolf looks bad. Accusing one looks good.
      if (eliminatedRole === 'wolf') {
        for (const d of this.defenses) {
          if (d.target === eliminated && d.speaker !== brain.seat) {
            brain.suspicion[d.speaker] += 1.4;
          }
        }
        for (const a of this.accusations) {
          if (a.target === eliminated && a.speaker !== brain.seat) {
            brain.suspicion[a.speaker] -= 0.5;
          }
        }
        // The partner usually avoids the wagon: seats that voted elsewhere
        // or never accused the flipped wolf look worse.
        for (const v of votes) {
          if (v.voterId === brain.seat) continue;
          if (v.targetId !== eliminated) brain.suspicion[v.voterId] += 1.4;
        }
        const accusedFlipped = new Set(
          this.accusations.filter((a) => a.target === eliminated).map((a) => a.speaker),
        );
        for (let id = 0; id < 7; id++) {
          if (id !== brain.seat && id !== eliminated && !accusedFlipped.has(id)) {
            brain.suspicion[id] += 0.8;
          }
        }
      }
      // A seer claim that named the eliminated seat is proven or busted.
      if (claimOnEliminated && claimOnEliminated.seat !== brain.seat) {
        if (eliminatedRole === 'wolf') {
          brain.suspicion[claimOnEliminated.seat] -= 3;
          for (const id of claimOnEliminated.clears) brain.suspicion[id] -= 2;
        } else {
          brain.suspicion[claimOnEliminated.seat] += 4.5;
          for (const id of claimOnEliminated.clears) brain.suspicion[id] += 1.5;
        }
      }
    }
    if (claimOnEliminated && eliminatedRole !== 'wolf') {
      this.heat[claimOnEliminated.seat] += 3;
    }
  }

  /** Full reveal for the end screen. Only call when the game is over. */
  endReveal() {
    return {
      winner: this.winner,
      humanWon:
        this.humanSeat === null
          ? null
          : teamOf(this.humanRole) === this.winner,
      seats: this.roles.map((role, id) => ({
        id,
        name: this.names[id],
        role,
        alive: this.game.getPlayer(id).alive,
        isHuman: id === this.humanSeat,
      })),
      seerChecks: this.game.getSeerChecks(),
      summary: this.summary,
      rounds: this.round,
    };
  }
}

/** Run one all-bot game to completion. Used by the simulation script. */
export function playBotGame(seed) {
  const game = new DemoGame({ seed, humanSeat: null });
  let guard = 0;
  while (!game.over) {
    guard += 1;
    if (guard > 20) throw new Error(`game seed ${seed} did not end in 20 rounds`);
    game.startNight();
    game.resolveNight(null);
    if (game.over) break;
    game.runDebate();
    game.runBotStanceRound();
    game.resolveVote(undefined);
  }
  return game;
}
