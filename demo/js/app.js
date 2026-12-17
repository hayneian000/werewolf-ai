// Browser UI for the playable Werewolf demo. Adapted from the demo page
// that first shipped on aiplaysboardgames.com (src/pages/play/werewolf.astro
// there); the game logic lives in controller.js, bots.js, and engine.js
// beside this file. No network calls: the whole game runs in the browser.

import { DemoGame, ROLE_LABEL } from "./controller.js";

const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));

let roleChoice = "random";
let game = null;
let stage = "start";
let needInfo = null;
let selectedTarget = null;
let stanceType = "accuse";
let stanceTarget = null;
let systemNotes = [];

const seedParam = new URLSearchParams(location.search).get("seed");
const baseSeed = seedParam !== null && seedParam !== "" ? Number(seedParam) : null;
let gamesPlayed = 0;

document.querySelectorAll("#ww-role-grid .ww-role-card").forEach((card) => {
  card.addEventListener("click", () => {
    roleChoice = card.dataset.role;
    document.querySelectorAll("#ww-role-grid .ww-role-card").forEach((c) => {
      c.classList.toggle("ww-selected", c === card);
      c.setAttribute("aria-checked", c === card ? "true" : "false");
    });
  });
});

$("ww-start-btn").addEventListener("click", () => startGame(roleChoice));

// Space or Enter starts the game from the start screen, so a player does
// not have to scroll to the Start button first. Ignored once a game is
// running, and when focus is on a button (which handles keys itself).
document.addEventListener("keydown", (e) => {
  if (e.key !== " " && e.key !== "Enter") return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if ($("ww-start").classList.contains("ww-hidden")) return;
  if (e.target instanceof HTMLElement && e.target.closest("button, a, input, select, textarea, summary, [contenteditable]")) return;
  e.preventDefault();
  startGame(roleChoice);
});

function startGame(choice) {
  gamesPlayed += 1;
  const seed = baseSeed !== null && Number.isFinite(baseSeed)
    ? baseSeed + gamesPlayed - 1
    : Math.floor(Math.random() * 1e9);
  game = new DemoGame({ seed, humanSeat: 0, humanRole: choice });
  systemNotes = [];
  $("ww-start").classList.add("ww-hidden");
  $("ww-end").classList.add("ww-hidden");
  $("ww-game").classList.remove("ww-hidden");
  note(`You are dealt the ${ROLE_LABEL[game.humanRole]} card. Seed ${seed}.`);
  if (game.humanRole === "wolf") {
    const partner = game.wolfPartnersOf(0)[0];
    note(`Your wolf partner is ${game.names[partner]}. Nobody else knows.`);
  }
  beginNight();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function note(text) {
  systemNotes.push({ round: game ? game.round : 1, text, afterFeed: game ? game.feed.length : 0 });
}

function setBanner(phase, prompt, night = false) {
  $("ww-phase").textContent = phase;
  $("ww-prompt").textContent = prompt;
  $("ww-banner").classList.toggle("ww-night", night);
}

function renderSeats() {
  $("ww-seats").innerHTML = game.seatCards().map((s) => {
    const chips = [];
    if (s.knownRole) {
      const cls = s.knownRole === "wolf" ? "ww-chip-wolf" : s.knownRole === "seer" ? "ww-chip-seer" : "";
      chips.push(`<span class="ww-chip ${cls}">${ROLE_LABEL[s.knownRole]}</span>`);
    }
    if (s.claimedSeer && s.alive) chips.push(`<span class="ww-chip ww-chip-seer">Claims seer</span>`);
    if (s.clearedByClaim && s.alive && !s.knownRole) chips.push(`<span class="ww-chip">Cleared by claim</span>`);
    if (s.alive && s.heat >= 2.5) chips.push(`<span class="ww-chip ww-chip-pressure">Under pressure</span>`);
    else if (s.alive && s.heat >= 1.2) chips.push(`<span class="ww-chip ww-chip-pressure">Suspected</span>`);
    return `<div class="ww-seat ${s.isHuman ? "ww-you" : ""} ${s.alive ? "" : "ww-dead"}">
      <div class="ww-seat-name">${esc(s.name)}${s.isHuman ? " (you)" : ""}</div>
      <div class="ww-seat-meta">Seat ${s.id + 1} - ${s.alive ? "Alive" : "Out"}</div>
      ${chips.join("")}
    </div>`;
  }).join("");
}

function renderFeed() {
  const items = [];
  let noteIdx = 0;
  const pushNotes = (upto) => {
    while (noteIdx < systemNotes.length && systemNotes[noteIdx].afterFeed <= upto) {
      items.push(`<li><span class="ww-who ww-system">Round ${systemNotes[noteIdx].round} - table</span><div class="ww-msg">${esc(systemNotes[noteIdx].text)}</div></li>`);
      noteIdx += 1;
    }
  };
  game.feed.forEach((entry, i) => {
    pushNotes(i);
    const who = entry.seat === null ? "Table" : game.names[entry.seat] + (entry.seat === 0 ? " (you)" : "");
    const cls = entry.kind === "claim-seer" ? "ww-claim" : "";
    items.push(`<li class="${cls}"><span class="ww-who">Day ${entry.round} - ${esc(who)}</span><div class="ww-msg">${esc(entry.text)}</div></li>`);
  });
  pushNotes(game.feed.length);
  $("ww-feed").innerHTML = items.length ? items.join("") : `<li class="ww-empty">No debate yet. The first night comes first.</li>`;
  const feed = $("ww-feed");
  feed.scrollTop = feed.scrollHeight;
}

function render() {
  renderSeats();
  renderFeed();
}

function targetButtons(targets, selected, onPick) {
  return `<div class="ww-targets">${targets.map((t) => `
    <button type="button" class="ww-target ${selected === t.id ? "ww-selected" : ""}" data-target="${t.id}">
      ${esc(t.label)}${t.sub ? `<small>${esc(t.sub)}</small>` : ""}
    </button>`).join("")}</div>`;
}

function wireTargets(container, onPick) {
  container.querySelectorAll("[data-target]").forEach((btn) => {
    btn.addEventListener("click", () => onPick(Number(btn.dataset.target)));
  });
}

function aliveTargets(exclude = []) {
  return game.aliveIds()
    .filter((id) => id !== 0 && !exclude.includes(id))
    .map((id) => ({ id, label: game.names[id], sub: `Seat ${id + 1}` }));
}

// -- Night ---------------------------------------------------------------

function beginNight(fresh = true) {
  stage = "night";
  if (fresh) {
    selectedTarget = null;
    needInfo = game.startNight();
  }
  const round = game.round;
  const action = $("ww-action");
  if (needInfo.need === "kill") {
    const partner = game.wolfPartnersOf(0).find((id) => game.aliveIds().includes(id));
    setBanner(`Night ${round}`, "Choose who the wolves kill tonight.", true);
    const suggestion = needInfo.suggestion;
    const suggestionHtml = suggestion
      ? `<p class="ww-result">${esc(game.names[suggestion.partner])}, your partner, suggests <strong>${esc(game.names[suggestion.targetId])}</strong> - ${esc(suggestion.reason)}.</p>`
      : `<p class="ww-dim">Your partner is out. The choice is yours alone.</p>`;
    const targets = aliveTargets(partner !== undefined ? [partner] : []);
    action.innerHTML = `<h3>Wolf kill</h3>${suggestionHtml}
      <p class="ww-dim">Pick a victim. Your partner goes along with your call.</p>
      ${targetButtons(targets, selectedTarget)}
      <button type="button" class="ww-btn ww-btn-solid" id="ww-confirm" disabled>Kill selected</button>`;
    wireTargets(action, (id) => { selectedTarget = id; beginNightKeep(); });
    $("ww-confirm").addEventListener("click", () => doNight(selectedTarget));
  } else if (needInfo.need === "check") {
    setBanner(`Night ${round}`, "Choose who to check.", true);
    const checked = new Set(game.humanChecks().map((c) => c.targetId));
    const targets = aliveTargets().map((t) => ({
      ...t,
      sub: checked.has(t.id) ? "Already checked" : t.sub,
    }));
    const checksHtml = game.humanChecks().length
      ? `<p class="ww-dim">Your checks so far: ${game.humanChecks().map((c) => `${esc(game.names[c.targetId])} - ${c.result}`).join("; ")}.</p>`
      : "";
    action.innerHTML = `<h3>Seer check</h3>${checksHtml}
      <p class="ww-dim">You will learn Wolf or Not Wolf. Only you see the result, until you choose to claim.</p>
      ${targetButtons(targets, selectedTarget)}
      <button type="button" class="ww-btn ww-btn-solid" id="ww-confirm" disabled>Check selected</button>`;
    wireTargets(action, (id) => { selectedTarget = id; beginNightKeep(); });
    $("ww-confirm").addEventListener("click", () => doNight(selectedTarget));
  } else if (needInfo.need === "sleep") {
    setBanner(`Night ${round}`, "You sleep. The wolves do not.", true);
    action.innerHTML = `<h3>Night ${round}</h3>
      <p class="ww-dim">As a villager you have no night action. Somewhere out there, the wolves are choosing.</p>
      <button type="button" class="ww-btn ww-btn-solid" id="ww-confirm">Sleep through the night</button>`;
    $("ww-confirm").addEventListener("click", () => doNight(null));
  } else {
    setBanner(`Night ${round}`, "You are out. Watch the village try to finish this.", true);
    action.innerHTML = `<h3>Spectating</h3>
      <p class="ww-dim">Your seat is empty, but the game goes on.</p>
      <button type="button" class="ww-btn ww-btn-solid" id="ww-confirm">Resolve the night</button>`;
    $("ww-confirm").addEventListener("click", () => doNight(null));
  }
  render();
}

// Re-render the night panel with the current selection kept.
function beginNightKeep() {
  const keep = selectedTarget;
  beginNight(false);
  selectedTarget = keep;
  document.querySelectorAll("#ww-action [data-target]").forEach((btn) => {
    btn.classList.toggle("ww-selected", Number(btn.dataset.target) === keep);
  });
  const confirm = $("ww-confirm");
  if (confirm) confirm.disabled = keep === null;
}

function doNight(target) {
  const result = game.resolveNight(target);
  const victimName = game.names[result.victim];
  let text = result.victim === 0
    ? "The wolves killed you in the night."
    : `${victimName} was killed in the night.`;
  if (result.roleRevealed === "seer") text += ` ${victimName} was the Seer, revealed on death.`;
  else text += " Their role is not revealed.";
  note(text);
  if (result.humanCheck) {
    note(`Your check: ${game.names[result.humanCheck.targetId]} is ${result.humanCheck.result === "Wolf" ? "a Wolf" : "Not Wolf"}.`);
  }
  if (game.over) return showEnd();
  stage = "dawn";
  setBanner(`Day ${game.round}`, `${victimName} is dead. The debate begins.`);
  const checkHtml = result.humanCheck
    ? `<p class="ww-result">Your check says <strong>${esc(game.names[result.humanCheck.targetId])}</strong> is <strong>${result.humanCheck.result === "Wolf" ? "a Wolf" : "Not Wolf"}</strong>.</p>`
    : "";
  $("ww-action").innerHTML = `<h3>Dawn, day ${game.round}</h3>
    <p class="ww-result">${esc(text)}</p>${checkHtml}
    <button type="button" class="ww-btn ww-btn-solid" id="ww-confirm">Hear the debate</button>`;
  $("ww-confirm").addEventListener("click", doDebate);
  render();
}

// -- Debate --------------------------------------------------------------

function doDebate() {
  game.runDebate();
  render();
  if (!game.humanAlive) {
    stage = "vote";
    setBanner(`Day ${game.round}`, "The living vote. You watch.");
    $("ww-action").innerHTML = `<h3>The vote</h3>
      <p class="ww-dim">You have no vote from beyond the grave.</p>
      <button type="button" class="ww-btn ww-btn-solid" id="ww-confirm">Reveal the votes</button>`;
    $("ww-confirm").addEventListener("click", () => doVote(undefined));
    return;
  }
  stage = "debate";
  stanceType = "accuse";
  stanceTarget = null;
  setBanner(`Day ${game.round}`, "Your turn to speak, then the vote.");
  renderStance();
}

function renderStance() {
  const action = $("ww-action");
  const needsTarget = stanceType === "accuse" || stanceType === "defend" ||
    (stanceType === "claim-seer" && game.humanRole !== "seer");
  const claimNote = stanceType === "claim-seer"
    ? game.humanRole === "seer"
      ? `<p class="ww-dim">You will claim seer and share your checks. Expect the wolves to come for you tonight.</p>`
      : `<p class="ww-dim">A bold lie. Pick who you will name as a wolf. If the flip proves you wrong, the village will come for you.</p>`
    : "";
  const stanceBtn = (type, label) =>
    `<button type="button" class="ww-stance-btn ${stanceType === type ? "ww-selected" : ""}" data-stance="${type}">${label}</button>`;
  action.innerHTML = `<h3>Take a stance</h3>
    <div class="ww-stance-row">
      ${stanceBtn("accuse", "Accuse")}
      ${stanceBtn("defend", "Defend")}
      ${stanceBtn("claim-seer", "Claim seer")}
      ${stanceBtn("quiet", "Stay quiet")}
    </div>
    ${claimNote}
    ${needsTarget ? targetButtons(aliveTargets(), stanceTarget) : ""}
    <label class="ww-fine" for="ww-message">Optional message to the table (bots react to your stance; naming a wolf in text counts as an accusation)</label>
    <textarea class="ww-textarea" id="ww-message" maxlength="280" placeholder="Say it like you mean it..."></textarea>
    <button type="button" class="ww-btn ww-btn-solid" id="ww-confirm" ${needsTarget && stanceTarget === null ? "disabled" : ""}>Speak, then vote</button>`;
  action.querySelectorAll("[data-stance]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const text = $("ww-message").value;
      stanceType = btn.dataset.stance;
      renderStance();
      $("ww-message").value = text;
    });
  });
  wireTargets(action, (id) => {
    const text = $("ww-message").value;
    stanceTarget = id;
    renderStance();
    $("ww-message").value = text;
  });
  $("ww-confirm").addEventListener("click", () => {
    const text = $("ww-message").value;
    game.submitStance({ type: stanceType, targetId: stanceTarget, text });
    render();
    renderVote();
  });
  render();
}

// -- Vote ------------------------------------------------------------------

function renderVote() {
  stage = "vote";
  selectedTarget = null;
  setBanner(`Day ${game.round}`, "Cast your vote. Plurality is eliminated, a tie eliminates nobody.");
  const action = $("ww-action");
  action.innerHTML = `<h3>Your vote</h3>
    <p class="ww-dim">Votes are simultaneous. The bots have already made up their minds based on the debate, including what you just said.</p>
    ${targetButtons(aliveTargets(), selectedTarget)}
    <button type="button" class="ww-btn ww-btn-solid" id="ww-confirm" disabled>Vote selected</button>
    <button type="button" class="ww-btn" id="ww-abstain">Abstain</button>`;
  wireTargets(action, (id) => {
    selectedTarget = id;
    action.querySelectorAll("[data-target]").forEach((btn) => {
      btn.classList.toggle("ww-selected", Number(btn.dataset.target) === id);
    });
    $("ww-confirm").disabled = false;
  });
  $("ww-confirm").addEventListener("click", () => doVote(selectedTarget));
  $("ww-abstain").addEventListener("click", () => doVote(null));
  render();
}

function doVote(target) {
  const result = game.resolveVote(target);
  const voteLines = result.votes.map((v) =>
    `<li>${esc(game.names[v.voterId])}${v.voterId === 0 ? " (you)" : ""} voted ${v.targetId === null ? "to abstain" : `for <strong>${esc(game.names[v.targetId])}</strong>`}</li>`,
  ).join("");
  let outcome;
  if (result.eliminated === null) {
    outcome = "The vote tied. Nobody is eliminated, and the wolves get another night.";
    note(`Day ${result.round}: the vote tied. Nobody was eliminated.`);
  } else {
    outcome = `${game.names[result.eliminated]} is voted out and revealed as ${ROLE_LABEL[result.role]}.`;
    note(`Day ${result.round}: ${outcome}`);
  }
  render();
  if (game.over) return showEnd(voteLines, outcome);
  stage = "vote-result";
  setBanner(`Day ${result.round} - result`, outcome);
  $("ww-action").innerHTML = `<h3>Votes revealed</h3>
    <ul class="ww-votes">${voteLines}</ul>
    <p class="ww-result">${esc(outcome)}</p>
    <button type="button" class="ww-btn ww-btn-solid" id="ww-confirm">Into night ${game.round}</button>`;
  $("ww-confirm").addEventListener("click", beginNight);
  render();
}

// -- End -------------------------------------------------------------------

function showEnd(voteLines = "", outcome = "") {
  stage = "ended";
  const reveal = game.endReveal();
  const winnerLabel = reveal.winner === "wolves" ? "The wolves win" : "The village wins";
  setBanner("Game over", `${winnerLabel}. ${reveal.humanWon ? "That includes you." : "That does not include you."}`);
  $("ww-action").innerHTML = `<h3>Final votes</h3>
    ${voteLines ? `<ul class="ww-votes">${voteLines}</ul>` : ""}
    ${outcome ? `<p class="ww-result">${esc(outcome)}</p>` : ""}
    <p class="ww-dim">Full reveal below.</p>`;
  const rows = reveal.seats.map((s) => `<tr>
    <td>Seat ${s.id + 1}</td>
    <td class="model-name">${esc(s.name)}${s.isHuman ? " (you)" : ""}</td>
    <td>${ROLE_LABEL[s.role]}</td>
    <td>${s.alive ? "Alive" : "Out"}</td>
  </tr>`).join("");
  const checks = reveal.seerChecks.length
    ? reveal.seerChecks.map((c) => `Night ${c.round}: ${esc(game.names[c.targetId])} - ${c.result}`).join("; ")
    : "No checks were made.";
  const summary = reveal.summary.map((line) => `<li>${esc(line)}</li>`).join("");
  const end = $("ww-end");
  end.innerHTML = `<p class="kicker">${reveal.humanWon ? "Victory" : "Defeat"} - ${reveal.rounds} round${reveal.rounds === 1 ? "" : "s"}</p>
    <h2>${winnerLabel}</h2>
    <p class="ww-dim">You played ${ROLE_LABEL[game.humanRole]}. Every role, now public:</p>
    <div class="table-wrap"><table class="ww-end-table">
      <thead><tr><th>Seat</th><th>Name</th><th>Role</th><th>Status</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <p class="ww-dim" style="margin-top:1rem">Seer checks: ${checks}.</p>
    <h3>Game summary</h3>
    <ul class="ww-votes">${summary}</ul>
    <button type="button" class="ww-btn ww-btn-solid" id="ww-again">Play again - same role choice</button>
    <button type="button" class="ww-btn" id="ww-repick">Change role</button>
    <p class="ww-links" style="margin-top:1rem">
      <a href="https://aiplaysboardgames.com/experiments/werewolf">About Experiment 002</a>
      <a href="https://github.com/hayneian000/werewolf-ai" rel="noopener">Engine on GitHub</a>
    </p>`;
  end.classList.remove("ww-hidden");
  $("ww-again").addEventListener("click", () => startGame(roleChoice));
  $("ww-repick").addEventListener("click", () => {
    $("ww-game").classList.add("ww-hidden");
    end.classList.add("ww-hidden");
    $("ww-start").classList.remove("ww-hidden");
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
  render();
  end.scrollIntoView({ behavior: "smooth", block: "start" });
}
