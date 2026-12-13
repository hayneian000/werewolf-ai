// Scripted bots for the Werewolf demo. Pure logic, no DOM, no network.
//
// Each bot keeps a private suspicion score per seat and updates it only
// from information that seat is allowed to have:
// - Villagers: public debate, votes, reveals, night deaths.
// - Seer: the above plus its own checks.
// - Wolves: the above plus knowing their partner.
// No bot reads another seat's hidden role. The controller passes each bot
// a public context (claims, heat, vote history) and the bot decides.

export const TUNING = {
  // How much an accusation moves other bots toward the target.
  accuseWeight: 0.9,
  // How much a defense lowers suspicion of the defended seat.
  defendWeight: 0.3,
  // Staying quiet for a day.
  quietWeight: 0.4,
  // Voting out a revealed villager / seer, or a revealed wolf.
  votedVillagerWeight: 1.1,
  votedWolfWeight: -1.6,
  abstainWeight: 0.25,
  // A claimed seer naming a wolf, scaled by each bot's trust.
  claimWolfWeight: 6.0,
  claimClearWeight: -3.2,
  // Vote noise: keeps bots beatable and breaks perfect coordination.
  voteNoise: 0.3,
  // Chance a villager bot follows a trusted claimed-seer wolf call at vote
  // time even if its own suspicion points elsewhere.
  followClaimChance: 0.96,
  // Chance a wolf buses a partner who is claimed against and likely doomed.
  busChance: 0.55,
  // Chance a pressured wolf fake-claims seer.
  fakeClaimChance: 0.25,
  // Chance the real seer claims the day it finds a wolf.
  seerClaimOnWolfChance: 1.0,
  // Chance the real seer claims on day 2+ with only clears to share.
  seerClaimClearsChance: 0.9,
};

export function pick(rand, arr) {
  return arr[Math.floor(rand() * arr.length)];
}

function shuffled(rand, arr) {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export class BotBrain {
  constructor(seat, role, rand, wolfPartners = []) {
    this.seat = seat;
    this.role = role;
    this.wolfPartners = wolfPartners;
    // Personality, fixed for the game.
    this.trust = 0.65 + rand() * 0.6; // trust in claims and accusations
    this.aggression = 0.6 + rand() * 0.8; // how hard it pushes its read
    this.noise = 0.7 + rand() * 0.7; // personal vote noise scale
    this.talkative = rand();
    // Private suspicion per seat. Small random gut reads to start.
    this.suspicion = Array.from({ length: 7 }, (_, i) =>
      i === seat ? -99 : rand() * 0.7,
    );
    for (const partner of wolfPartners) this.suspicion[partner] = -99;
    this.checks = []; // seer only: { targetId, result }
    this.hasClaimedSeer = false;
    this.fakeClaimTarget = null;
  }

  knowsWolf(id) {
    return this.checks.some((c) => c.targetId === id && c.result === 'Wolf');
  }

  knowsClear(id) {
    return this.checks.some((c) => c.targetId === id && c.result === 'Not Wolf');
  }

  topSuspect(aliveIds, exclude = []) {
    let best = null;
    let bestScore = -Infinity;
    for (const id of aliveIds) {
      if (id === this.seat || exclude.includes(id)) continue;
      if (this.suspicion[id] > bestScore) {
        bestScore = this.suspicion[id];
        best = id;
      }
    }
    return best;
  }
}

// ---------------------------------------------------------------------------
// Night decisions
// ---------------------------------------------------------------------------

/**
 * Wolf kill choice. Scores non-wolf targets by threat: a claimed seer
 * first, then players who accused a wolf, voted a wolf out, are cleared
 * and trusted, or are simply active and persuasive. Uses public info only.
 */
export function chooseWolfKill(brain, ctx, rand) {
  const candidates = ctx.alive.filter(
    (id) => id !== brain.seat && !brain.wolfPartners.includes(id),
  );
  let best = null;
  let bestScore = -Infinity;
  let bestReason = 'a quiet threat';
  for (const id of candidates) {
    let score = rand() * 1.4;
    let reason = 'they feel trusted and hard to vote out';
    const claim = ctx.claims.find((c) => c.seat === id);
    if (claim) {
      score += 6;
      reason = 'they claimed seer and will keep naming names';
    }
    if (ctx.clearedByClaim.includes(id)) {
      score += 2.2;
      reason = 'a seer claim cleared them, so the village will never vote them';
    }
    const accusedWolf = ctx.accusations.some(
      (a) => a.speaker === id && (a.target === brain.seat || brain.wolfPartners.includes(a.target)),
    );
    if (accusedWolf) {
      score += 2.0;
      reason = 'they are pointing at us and getting louder';
    }
    if (ctx.votedOutWolf.includes(id)) {
      score += 1.8;
      reason = 'they helped vote out a wolf and the village trusts them now';
    }
    const messages = ctx.messageCounts[id] || 0;
    score += Math.min(messages, 4) * 0.35;
    // Trusted players (low public heat) are hard to eliminate by vote.
    score += Math.max(0, 1.6 - (ctx.heat[id] || 0)) * 0.5;
    if (score > bestScore) {
      bestScore = score;
      best = id;
      bestReason = reason;
    }
  }
  return { targetId: best, reason: bestReason };
}

/** Seer check choice: highest suspicion not yet checked, with some noise. */
export function chooseSeerCheck(brain, ctx, rand) {
  const candidates = ctx.alive.filter(
    (id) => id !== brain.seat && !brain.checks.some((c) => c.targetId === id),
  );
  const pool = candidates.length ? candidates : ctx.alive.filter((id) => id !== brain.seat);
  let best = null;
  let bestScore = -Infinity;
  for (const id of pool) {
    const score = brain.suspicion[id] + rand() * 0.8;
    if (score > bestScore) {
      bestScore = score;
      best = id;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Debate
// ---------------------------------------------------------------------------

const ACCUSE_TEMPLATES = [
  (t, r) => `I keep coming back to ${t}. ${r}`,
  (t, r) => `${t} is where my vote is leaning. ${r}`,
  (t, r) => `Look at ${t} for a second. ${r}`,
  (t, r) => `My read right now: ${t} is a wolf. ${r}`,
  (t, r) => `I do not trust ${t}. ${r}`,
  (t, r) => `Can we talk about ${t}? ${r}`,
];

const DEFEND_TEMPLATES = [
  (t, r) => `I think ${t} is fine, honestly. ${r}`,
  (t, r) => `Not ${t}. ${r}`,
  (t, r) => `I would not vote ${t} today. ${r}`,
  (t, r) => `${t} reads village to me. ${r}`,
];

const SELF_DEFEND_TEMPLATES = [
  (a) => `${a} is pushing me hard, and I get why, but voting me out wastes the day. Look at who benefits.`,
  (a) => `I am village. If ${a} gets me voted out, ask tomorrow why they were so sure.`,
  (a) => `Pushing the loudest person is the easy wolf play, ${a}. I am not it.`,
  (a) => `Vote me if you must, but you will learn nothing except that ${a} led you there.`,
];

const AGREE_TEMPLATES = [
  (t) => `That tracks. ${t} has been on my list too.`,
  (t) => `Agreed on ${t}. The pieces fit.`,
  (t) => `Yes. ${t} first, then we re-read everyone who defended them.`,
  (t) => `I was about to say the same about ${t}.`,
];

const PUSHBACK_TEMPLATES = [
  (t) => `I am not sold on ${t}. That feels like the easy vote.`,
  (t) => `Careful with ${t}. Wolves love a bandwagon they did not have to start.`,
  (t) => `Maybe, but ${t} is not my top read. I want to hear more first.`,
];

/** A public, state-driven reason to suspect a seat. Never uses hidden info. */
export function suspicionReason(ctx, targetId, rand) {
  const reasons = [];
  if (ctx.quietSeats.includes(targetId)) {
    reasons.push('They have barely said anything, and quiet seats survive too easily here.');
  }
  if (ctx.votedForVillager.includes(targetId)) {
    reasons.push('They helped vote out a villager yesterday.');
  }
  if (ctx.defendedWolf.includes(targetId)) {
    reasons.push('They defended a seat that flipped wolf. That is hard to explain away.');
  }
  if (ctx.accusedClear.includes(targetId)) {
    reasons.push('They pushed hard on someone a seer claim had cleared.');
  }
  if (ctx.bandwagonedWithWolf.includes(targetId)) {
    reasons.push('Their vote landed right alongside a known wolf.');
  }
  if ((ctx.heat[targetId] || 0) >= 2) {
    reasons.push('I am not the only one who sees it, either.');
  }
  if (!reasons.length) {
    reasons.push(
      pick(rand, [
        'It is a gut read, but their votes do not match their words.',
        'Their story keeps shifting depending on who is under pressure.',
        'They agree with everyone and commit to nothing. Classic wolf posture.',
        'Something about how they joined the last push felt rehearsed.',
      ]),
    );
  }
  return pick(rand, reasons);
}

/**
 * Decide one debate message for a bot. Returns
 * { type: 'accuse'|'defend'|'claim-seer'|'quiet', targetId, clears, text }
 * The controller applies the public effects (suspicion updates, claims).
 */
export function decideDebate(brain, ctx, rand) {
  const name = (id) => ctx.names[id];
  const aliveOthers = ctx.alive.filter((id) => id !== brain.seat);
  const accusedBy = ctx.accusationsToday.filter((a) => a.target === brain.seat);
  const underPressure = (ctx.heat[brain.seat] || 0) >= 2 || accusedBy.length >= 2;
  const existingClaims = ctx.claims.filter((c) => c.seat !== brain.seat);

  // Real seer: claim when it has a living wolf, on day 2+ with clears,
  // or when the village is about to vote it out.
  if (brain.role === 'seer' && !brain.hasClaimedSeer) {
    const foundWolf = brain.checks.find(
      (c) => c.result === 'Wolf' && ctx.alive.includes(c.targetId),
    );
    const clears = brain.checks
      .filter((c) => c.result === 'Not Wolf' && ctx.alive.includes(c.targetId))
      .map((c) => c.targetId);
    const shouldClaim =
      (foundWolf && (ctx.round >= 2 || rand() < TUNING.seerClaimOnWolfChance)) ||
      (ctx.round >= 2 && clears.length > 0 && rand() < TUNING.seerClaimClearsChance) ||
      (underPressure && (foundWolf || clears.length > 0));
    if (shouldClaim) {
      brain.hasClaimedSeer = true;
      const clearText = clears.length
        ? ` I have also cleared ${clears.map(name).join(' and ')}.`
        : '';
      const text = foundWolf
        ? `Time to say it plainly. I am the seer. I checked ${name(foundWolf.targetId)} and they are a wolf.${clearText} Vote there today.`
        : `I am the seer, and I am claiming before the wolves pick me off quietly.${clearText} I have not found a wolf yet, so use my clears and vote outside them.`;
      return { type: 'claim-seer', targetId: foundWolf ? foundWolf.targetId : null, clears, text };
    }
  }

  // Wolf under real pressure, or a partner claimed against: sometimes
  // fake-claim seer to split the village.
  if (brain.role === 'wolf' && !brain.hasClaimedSeer) {
    const partnerClaimedAgainst = existingClaims.some((c) =>
      brain.wolfPartners.includes(c.wolfTarget),
    );
    const noClaimYet = existingClaims.length === 0;
    const tempted =
      partnerClaimedAgainst ||
      (underPressure && rand() < TUNING.fakeClaimChance) ||
      (ctx.round >= 2 && noClaimYet && rand() < 0.16);
    if (tempted) {
      const targets = aliveOthers.filter((id) => !brain.wolfPartners.includes(id));
      const target = targets.sort((a, b) => (ctx.heat[b] || 0) - (ctx.heat[a] || 0))[0];
      if (target !== undefined) {
        brain.hasClaimedSeer = true;
        brain.fakeClaimTarget = target;
        // Half the time, "clear" the partner to shield them.
        const partnerAlive = brain.wolfPartners.find((id) => ctx.alive.includes(id));
        const clears = partnerAlive !== undefined && rand() < 0.5 ? [partnerAlive] : [];
        const clearText = clears.length ? ` I checked ${name(clears[0])} earlier and they are clear.` : '';
        const counter = existingClaims.length
          ? ' The other claim is the wolf play, not mine.'
          : '';
        return {
          type: 'claim-seer',
          targetId: target,
          clears,
          text: `I did not want to claim yet, but I am the seer. ${name(target)} is a wolf, I checked them myself.${clearText}${counter}`,
        };
      }
    }
  }

  // Already claimed (real or fake): keep pushing the claim.
  if (brain.hasClaimedSeer) {
    const claim = ctx.claims.find((c) => c.seat === brain.seat);
    if (claim && claim.wolfTarget !== null && ctx.alive.includes(claim.wolfTarget)) {
      return {
        type: 'accuse',
        targetId: claim.wolfTarget,
        clears: [],
        text: pick(rand, [
          `My check stands. ${name(claim.wolfTarget)} is a wolf. Do not let the day drift.`,
          `I already told you what I found. ${name(claim.wolfTarget)} today, then re-read the defenses.`,
        ]),
      };
    }
  }

  // Accused today: defend self and counter-accuse sometimes.
  if (accusedBy.length && rand() < 0.75) {
    const accuser = accusedBy[accusedBy.length - 1].speaker;
    if (rand() < 0.45 && brain.role !== 'wolf') {
      // Villagers counter-accuse based on genuine suspicion.
      const target = brain.topSuspect(ctx.alive);
      if (target !== null && target !== accuser) {
        return {
          type: 'accuse',
          targetId: target,
          clears: [],
          text: `${pick(rand, SELF_DEFEND_TEMPLATES)(name(accuser))} My vote is on ${name(target)}. ${suspicionReason(ctx, target, rand)}`,
        };
      }
    }
    if (brain.role === 'wolf' && rand() < 0.6) {
      // Wolves deflect onto a villager with public heat.
      const targets = aliveOthers.filter((id) => !brain.wolfPartners.includes(id));
      const target = targets.sort((a, b) => (ctx.heat[b] || 0) - (ctx.heat[a] || 0))[0];
      if (target !== undefined) {
        return {
          type: 'accuse',
          targetId: target,
          clears: [],
          text: `${pick(rand, SELF_DEFEND_TEMPLATES)(name(accuser))} If you want a wolf, look at ${name(target)}. ${suspicionReason(ctx, target, rand)}`,
        };
      }
    }
    return {
      type: 'defend',
      targetId: brain.seat,
      clears: [],
      text: pick(rand, SELF_DEFEND_TEMPLATES)(name(accuser)),
    };
  }

  // Follow a claimed seer's wolf call out loud (villagers and seer).
  if (brain.role !== 'wolf') {
    const claim = existingClaims.find(
      (c) => c.wolfTarget !== null && ctx.alive.includes(c.wolfTarget),
    );
    if (claim && !brain.knowsClear(claim.wolfTarget) && rand() < 0.7) {
      return {
        type: 'accuse',
        targetId: claim.wolfTarget,
        clears: [],
        text: pick(rand, [
          `${name(claim.seat)} claimed seer and named ${name(claim.wolfTarget)}. Until that is disproven, I am voting there.`,
          `If ${name(claim.seat)} is lying we will know tomorrow. Today, ${name(claim.wolfTarget)} is the vote.`,
          `A seer claim is testable. Vote ${name(claim.wolfTarget)} and the flip tells us about ${name(claim.seat)} too.`,
        ]),
      };
    }
  }

  // Default: accuse the top suspect, or defend a clear / trusted seat.
  let target;
  if (brain.role === 'wolf' && ctx.round >= 1 && rand() < 0.28) {
    const partner = brain.wolfPartners.find((id) => ctx.alive.includes(id));
    if (partner !== undefined && (ctx.heat[partner] || 0) < 2) {
      return {
        type: 'accuse',
        targetId: partner,
        clears: [],
        text: pick(rand, [
          `I am not fully sold on ${name(partner)} either, if I am honest. Something there feels off.`,
          `${name(partner)} has been agreeable with everyone. I want a real read from them.`,
          `Keep an eye on ${name(partner)}. Too smooth so far.`,
        ]),
      };
    }
    target = null;
  }
  if (brain.role === 'wolf' && (target === null || target === undefined)) {
    // Push the villager the table already suspects most. Never the partner.
    const targets = aliveOthers.filter((id) => !brain.wolfPartners.includes(id));
    target = targets.sort(
      (a, b) => (ctx.heat[b] || 0) + rand() * 0.8 - ((ctx.heat[a] || 0) + rand() * 0.8),
    )[0];
  } else {
    target = brain.topSuspect(ctx.alive);
  }

  // Occasionally defend a seat the bot trusts instead of accusing.
  const trusted = aliveOthers
    .filter((id) => brain.suspicion[id] < 0.1)
    .sort((a, b) => brain.suspicion[a] - brain.suspicion[b])[0];
  if (trusted !== undefined && rand() < 0.18 && brain.role !== 'wolf') {
    const reason = ctx.clearedByClaim.includes(trusted)
      ? 'A seer claim cleared them and nothing since has contradicted it.'
      : 'Their votes have been clean and they say what they think early.';
    return {
      type: 'defend',
      targetId: trusted,
      clears: [],
      text: pick(rand, DEFEND_TEMPLATES)(name(trusted), reason),
    };
  }

  if (target === null || target === undefined) {
    return { type: 'quiet', targetId: null, clears: [], text: 'I need to hear more before I point at anyone.' };
  }
  return {
    type: 'accuse',
    targetId: target,
    clears: [],
    text: pick(rand, ACCUSE_TEMPLATES)(name(target), suspicionReason(ctx, target, rand)),
  };
}

/** Short reaction after the human (or another seat) takes a stance. */
export function decideReaction(brain, ctx, stance, rand) {
  const name = (id) => ctx.names[id];
  if (stance.targetId === brain.seat && stance.type === 'accuse') {
    return {
      type: 'defend',
      targetId: brain.seat,
      clears: [],
      text: pick(rand, SELF_DEFEND_TEMPLATES)(name(stance.speaker)),
    };
  }
  if (stance.type === 'accuse' && stance.targetId !== null) {
    const agrees =
      brain.role === 'wolf'
        ? !brain.wolfPartners.includes(stance.targetId)
        : brain.suspicion[stance.targetId] > 0.8;
    return {
      type: agrees ? 'accuse' : 'defend',
      targetId: stance.targetId,
      clears: [],
      text: agrees
        ? pick(rand, AGREE_TEMPLATES)(name(stance.targetId))
        : pick(rand, PUSHBACK_TEMPLATES)(name(stance.targetId)),
    };
  }
  if (stance.type === 'claim-seer') {
    const skeptical = brain.role === 'seer' || rand() < 0.3;
    return {
      type: 'quiet',
      targetId: null,
      clears: [],
      text: skeptical
        ? `A claim from ${name(stance.speaker)}. Noted. The flip will tell us if it was honest.`
        : `Okay, ${name(stance.speaker)} claims seer. That is testable, and I lean toward testing it.`,
    };
  }
  return {
    type: 'quiet',
    targetId: null,
    clears: [],
    text: pick(rand, [
      'Noted. I am still weighing where my vote lands.',
      'Hmm. That does not move me much either way.',
      'Fair enough. Let us see how the votes fall.',
    ]),
  };
}

// ---------------------------------------------------------------------------
// Voting
// ---------------------------------------------------------------------------

/**
 * Vote choice. Returns a seat id or null to abstain.
 * Villagers and the seer vote their suspicion, usually follow a trusted
 * claimed-seer wolf call, and respect claimed clears. Wolves coordinate
 * on the most-suspected villager, avoid voting their partner, and only
 * bus a partner who is claimed against and likely doomed anyway.
 */
export function decideVote(brain, ctx, rand) {
  const aliveOthers = ctx.alive.filter((id) => id !== brain.seat);

  if (brain.role === 'wolf') {
    const partner = brain.wolfPartners.find((id) => ctx.alive.includes(id));
    const partnerClaimedAgainst = ctx.claims.some((c) => c.wolfTarget === partner);
    if (
      partner !== undefined &&
      partnerClaimedAgainst &&
      (ctx.heat[partner] || 0) >= 2.5 &&
      rand() < TUNING.busChance
    ) {
      return partner; // bus the doomed partner for cover
    }
    // If this wolf fake-claimed, vote its own claim target for consistency.
    if (brain.fakeClaimTarget !== null && ctx.alive.includes(brain.fakeClaimTarget)) {
      return brain.fakeClaimTarget;
    }
    const targets = aliveOthers.filter((id) => !brain.wolfPartners.includes(id));
    // Coordinate: both wolves see the same public heat, so they tend to
    // land on the same villager without any private vote chat.
    let best = null;
    let bestScore = -Infinity;
    for (const id of targets) {
      const score = (ctx.heat[id] || 0) * 0.7 + rand() * 2.4 * brain.noise;
      if (score > bestScore) {
        bestScore = score;
        best = id;
      }
    }
    return best;
  }

  // Seer with a known living wolf votes there.
  const knownWolf = brain.checks.find(
    (c) => c.result === 'Wolf' && ctx.alive.includes(c.targetId),
  );
  if (knownWolf) return knownWolf.targetId;

  // Follow a claimed seer's wolf call, unless this bot knows better
  // (it is the real seer, or it cleared that seat itself).
  const claim = ctx.claims.find(
    (c) => c.seat !== brain.seat && c.wolfTarget !== null && ctx.alive.includes(c.wolfTarget),
  );
  if (
    claim &&
    brain.role !== 'seer' &&
    !brain.knowsClear(claim.wolfTarget) &&
    rand() < TUNING.followClaimChance * Math.min(1, brain.trust)
  ) {
    return claim.wolfTarget;
  }

  let best = null;
  let bestScore = -Infinity;
  for (const id of aliveOthers) {
    if (brain.knowsClear(id)) continue;
    let score = brain.suspicion[id] * brain.aggression + (ctx.heat[id] || 0) * 0.75;
    score += (rand() - 0.5) * 2 * TUNING.voteNoise * brain.noise;
    if (ctx.clearedByClaim.includes(id)) score -= 1.5;
    if (score > bestScore) {
      bestScore = score;
      best = id;
    }
  }
  // Rare abstain when the bot has no real read, mostly on day 1.
  if (bestScore < 0.15 && rand() < 0.25) return null;
  return best;
}

export { shuffled };
