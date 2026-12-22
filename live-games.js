/* ==========================================================================
   LOST SOUND — LIVE GAMES MODULE (JS)
   - Token Mode A: Initial 2,000 tokens; only increases via active play/wins.
   - Only Stage speakers play; audience watches live via Supabase Broadcast.
   - Adds "لایو گیم" + controller icon next to live indicator.
   - Games: Poker (2-6), Hokm (4), Mafia (group), Mensch/Ludo (4).
   ========================================================================== */

(function(){
  const INITIAL_TOKENS = 2000;
  const LOCAL_TOKEN_KEY = "ls_game_tokens_v1";
  let gameChannel = null;
  let activeGameState = null; // { game, roomId, turnIdx, players, ... }
  let myTokens = INITIAL_TOKENS;
  let soloBotMode = false;
  let micTurnMode = true;
  let mafiaScenarioKey = "godfather";

  const MAFIA_SCENARIOS = {
    classic: {
      name: "کلاسیک",
      roles: ["گاد (راوی)", "مافیا", "دکتر", "کارآگاه", "شهروند"]
    },
    godfather: {
      name: "پدرخوانده",
      roles: ["گاد (راوی)", "پدرخوانده", "مافیا", "دکتر", "کارآگاه", "حرفه‌ای", "شهروند"]
    },
    bazpors: {
      name: "شب‌های مافیا (بازپرس)",
      roles: ["گاد (راوی)", "رئیس مافیا", "تروریست", "دکتر", "بازپرس", "نگهبان", "شهروند"]
    },
    chaos: {
      name: "جنون نقش‌ها",
      roles: ["گاد (راوی)", "پدرخوانده", "جادوگر", "دکتر", "کارآگاه", "فدایی", "شهروند"]
    }
  };

  async function applyLocalMicState(shouldEnable){
    const myId = window.currentUser?.id ? String(currentUser.id) : "";
    if (Array.isArray(window.liveRoomParticipants) && myId) {
      const me = window.liveRoomParticipants.find(p => String(p.user_id) === myId);
      if (me) me.is_muted = !shouldEnable;
    }
    const micBtn = document.getElementById("liveMicToggleBtn");
    if (micBtn) micBtn.classList.toggle("muted", !shouldEnable);

    try {
      if (window.lkRoomInstance?.localParticipant) {
        await window.lkRoomInstance.localParticipant.setMicrophoneEnabled(Boolean(shouldEnable));
      } else if (window.zegoEngine && window.zegoLocalStream) {
        window.zegoEngine.mutePublishStreamAudio(window.zegoLocalStream, !shouldEnable);
      } else if (window.dailyCallFrame) {
        await window.dailyCallFrame.setLocalAudio(Boolean(shouldEnable));
      } else if (window.agoraLocalAudioTrack) {
        await window.agoraLocalAudioTrack.setMuted(!shouldEnable);
      }
    } catch (e) {
      // Mic-less devices should never crash game/room state
    }
  }

  function syncMicForGameState(state){
    if (!state || !micTurnMode) return;
    const myId = window.currentUser?.id ? String(currentUser.id) : "";
    if (!myId) return;
    const mode = state.micMode || "turn"; // 'god' | 'turn' | 'open'
    if (mode === "open") {
      applyLocalMicState(true);
      return;
    }
    if (mode === "god") {
      applyLocalMicState(String(state.godId || "") === myId);
      return;
    }
    const cur = state.players?.[state.turnIdx];
    const isMyTurn = cur && String(cur.userId) === myId;
    const isGod = String(state.godId || "") === myId;
    applyLocalMicState(Boolean(isMyTurn || isGod));
  }

  function buildPlayersWithBots(stage, targetCount){
    const players = stage.map(p => ({
      userId: String(p.user_id),
      name: p.display_name || p.username || "Player",
      isBot: false
    }));
    let botNum = 1;
    while (players.length < targetCount) {
      players.push({
        userId: `bot-${targetCount}-${botNum}-${randomInt(9999)}`,
        name: `🤖 Bot ${botNum}`,
        isBot: true
      });
      botNum++;
    }
    return players.slice(0, targetCount);
  }

  function getMyTokenBalance(){
    const saved = Number(localStorage.getItem(LOCAL_TOKEN_KEY));
    if (Number.isFinite(saved) && saved >= 0) myTokens = saved;
    else { myTokens = INITIAL_TOKENS; localStorage.setItem(LOCAL_TOKEN_KEY, String(INITIAL_TOKENS)); }
    return myTokens;
  }

  async function syncTokensFromServer(){
    if (!window.currentUser || !window.supabaseClient) return getMyTokenBalance();
    try {
      const { data } = await supabaseClient
        .from("user_game_tokens")
        .select("tokens")
        .eq("user_id", currentUser.id)
        .maybeSingle();
      if (data && Number.isFinite(Number(data.tokens))) {
        myTokens = Number(data.tokens);
        localStorage.setItem(LOCAL_TOKEN_KEY, String(myTokens));
      } else {
        await supabaseClient.from("user_game_tokens").upsert({
          user_id: currentUser.id,
          tokens: INITIAL_TOKENS,
          games_played: 0
        });
        myTokens = INITIAL_TOKENS;
      }
    } catch (e) {}
    updateTokenPillUI();
    return myTokens;
  }

  async function awardTokensForPlay(delta, reason){
    myTokens = Math.max(0, getMyTokenBalance() + delta);
    localStorage.setItem(LOCAL_TOKEN_KEY, String(myTokens));
    updateTokenPillUI();
    if (window.currentUser && window.supabaseClient) {
      try {
        await supabaseClient.rpc("apply_game_token_delta", {
          p_delta: delta,
          p_reason: reason || "live_game"
        });
      } catch (e) {}
    }
  }

  function updateTokenPillUI(){
    const el = document.getElementById("lgTokenCountVal");
    if (el) el.textContent = getMyTokenBalance().toLocaleString();
  }

  function getStagePlayers(){
    const list = Array.isArray(window.liveRoomParticipants) ? window.liveRoomParticipants : [];
    const hostId = window.currentLiveRoom ? String(currentLiveRoom.host_user_id || "") : "";
    const stage = list.filter(p =>
      p && (
        p.role === "host" ||
        p.role === "speaker" ||
        Boolean(p.is_speaker) ||
        (hostId && String(p.user_id) === hostId)
      )
    );

    const seen = new Set();
    const uniqueStage = [];
    for (const p of stage) {
      const uid = String(p.user_id || "");
      if (!uid || seen.has(uid)) continue;
      seen.add(uid);
      uniqueStage.push(p);
    }

    // DOM fallback (independent of mic / LiveKit errors)
    const overlayOpen = Boolean(document.getElementById("liveVoiceRoomOverlay")?.classList.contains("open"));
    if (overlayOpen) {
      document.querySelectorAll("#liveRoomSpeakersGrid .live-speaker-card").forEach((card, idx) => {
        const uid = String(card.getAttribute("data-live-speaker-card") || card.getAttribute("data-live-user-cell") || "");
        const label = (card.querySelector(".live-speaker-footer")?.textContent || "").replace("✦", "").trim() || `Speaker ${idx + 1}`;
        const resolvedId = uid || (idx === 0 && window.currentUser?.id ? String(window.currentUser.id) : `dom-sp-${idx}`);
        if (!seen.has(resolvedId)) {
          seen.add(resolvedId);
          uniqueStage.push({ user_id: resolvedId, display_name: label, role: idx === 0 ? "host" : "speaker" });
        }
      });
    }

    if (!uniqueStage.length && window.currentUser) {
      const uid = String(currentUser.id);
      if (!hostId || hostId === uid || overlayOpen) {
        uniqueStage.push({
          user_id: uid,
          display_name: window.currentProfile?.display_name || currentUser.email?.split("@")[0] || "Host",
          role: "host"
        });
      }
    }
    return uniqueStage;
  }

  function amIOnStage(){
    const uid = window.currentUser?.id ? String(window.currentUser.id) : "";
    if (!uid) return false;
    const stage = getStagePlayers();
    if (stage.some(p => String(p.user_id) === uid)) return true;
    const hostId = window.currentLiveRoom?.host_user_id ? String(window.currentLiveRoom.host_user_id) : "";
    if (hostId && hostId === uid) return true;
    const overlayOpen = document.getElementById("liveVoiceRoomOverlay")?.classList.contains("open");
    const list = Array.isArray(window.liveRoomParticipants) ? window.liveRoomParticipants : [];
    const meInRoom = list.find(p => String(p.user_id) === uid);
    if (overlayOpen && meInRoom && meInRoom.role !== "listener") return true;
    return false;
  }

  function ensureGameOverlay(){
    if (document.getElementById("lgOverlay")) return;
    const div = document.createElement("div");
    div.id = "lgOverlay";
    div.className = "lg-overlay";
    div.innerHTML = `
      <div class="lg-header">
        <button type="button" class="lg-btn" onclick="LostSoundGames.closeOverlay()">✕ بستن</button>
        <div id="lgHeaderTitle" style="font-size:14px;font-weight:900;">🎮 لایو گیم</div>
        <div class="lg-token-pill">🪙 <span id="lgTokenCountVal">2,000</span></div>
      </div>
      <div id="lgBody" style="flex:1;overflow-y:auto;padding:8px 0;"></div>
    `;
    document.body.appendChild(div);
  }

  function injectGameButtonInLiveRoom(){
    const row = document.querySelector(".live-ctrl-icons-row");
    if (!row || document.getElementById("lgOpenRoomBtn")) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = "lgOpenRoomBtn";
    btn.className = "lg-room-game-btn";
    btn.title = "لایو گیم";
    btn.innerHTML = `<span style="font-size:20px;">🎮</span>`;
    btn.onclick = () => LostSoundGames.openMenu();
    row.insertBefore(btn, row.children[2] || null);
  }

  function setLiveGameBadgeVisible(gameName){
    const titlePill = document.getElementById("liveRoomHeaderTitle");
    if (!titlePill) return;
    let badge = document.getElementById("lgActiveHeaderBadge");
    if (gameName) {
      if (!badge) {
        badge = document.createElement("span");
        badge.id = "lgActiveHeaderBadge";
        badge.className = "lg-live-game-badge";
        titlePill.prepend(badge);
      }
      badge.textContent = `🎮 لایو گیم: ${gameName}`;
    } else if (badge) {
      badge.remove();
    }
  }

  function setupGameChannel(roomId){
    if (!window.supabaseClient || !roomId) return;
    if (gameChannel) {
      try { supabaseClient.removeChannel(gameChannel); } catch (e) {}
    }
    gameChannel = supabaseClient
      .channel(`live-game-${roomId}`, { config: { broadcast: { self: true } } })
      .on("broadcast", { event: "game_state" }, ({ payload }) => {
        if (!payload) return;
        activeGameState = payload.state;
        setLiveGameBadgeVisible(activeGameState ? activeGameState.label : null);
        syncMicForGameState(activeGameState);
        if (document.getElementById("lgOverlay")?.classList.contains("open")) {
          renderActiveGame();
        }
      })
      .subscribe();
  }

  function broadcastState(state){
    activeGameState = state;
    setLiveGameBadgeVisible(state ? state.label : null);
    syncMicForGameState(state);
    if (gameChannel) {
      gameChannel.send({ type: "broadcast", event: "game_state", payload: { state } }).catch(()=>{});
    }
    renderActiveGame();
  }

  // ---------- MULTI-ALGORITHM CRYPTO RNG & DECK HELPER ----------
  const SUITS = ["♠","♥","♦","♣"];
  const RANKS = ["2","3","4","5","6","7","8","9","10","J","Q","K","A"];
  let rngRoundCounter = 0;

  function randomUint32(){
    if (window.crypto && typeof window.crypto.getRandomValues === "function") {
      const arr = new Uint32Array(1);
      window.crypto.getRandomValues(arr);
      return arr[0];
    }
    return ((Math.random() * 0xffffffff) >>> 0);
  }

  function randomInt(maxExclusive){
    if (maxExclusive <= 1) return 0;
    const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
    let r = randomUint32();
    let guard = 0;
    while (r >= limit && guard++ < 16) r = randomUint32();
    return r % maxExclusive;
  }

  function randomDice(sides = 6){
    return randomInt(sides) + 1;
  }

  function fisherYatesShuffle(arr){
    const d = arr.slice();
    for (let i = d.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [d[i], d[j]] = [d[j], d[i]];
    }
    return d;
  }

  function riffleShuffle(arr){
    const d = arr.slice();
    const mid = Math.floor(d.length / 2) + (randomInt(3) - 1);
    const left = d.slice(0, Math.max(1, mid));
    const right = d.slice(Math.max(1, mid));
    const out = [];
    let li = 0, ri = 0;
    while (li < left.length || ri < right.length) {
      if (li < left.length && (ri >= right.length || randomInt(2) === 0)) out.push(left[li++]);
      else if (ri < right.length) out.push(right[ri++]);
    }
    return out;
  }

  function buildShuffledDeck(){
    const base = [];
    for (const s of SUITS) for (const r of RANKS) base.push({ s, r, red: s === "♥" || s === "♦" });
    const algo = rngRoundCounter++ % 3;
    let deck = fisherYatesShuffle(base);
    if (algo === 1) {
      deck = riffleShuffle(deck);
      deck = fisherYatesShuffle(deck);
    } else if (algo === 2) {
      const cut = randomInt(deck.length);
      deck = deck.slice(cut).concat(deck.slice(0, cut));
      deck = fisherYatesShuffle(riffleShuffle(deck));
    }
    return deck;
  }
  function cardHTML(c, hidden = false){
    if (hidden || !c) return `<div class="lg-card back">?</div>`;
    return `<div class="lg-card ${c.red ? "red" : ""}">${c.r}<span>${c.s}</span></div>`;
  }

  // ---------- MENU ----------
  function renderMenu(){
    const body = document.getElementById("lgBody");
    if (!body) return;
    const onStage = amIOnStage();
    const stageCount = getStagePlayers().length;
    body.innerHTML = `
      ${!onStage ? `<div class="lg-spectator-banner">شما در حال تماشای لایو هستید — فقط افراد روی استیج بازی می‌کنند</div>` : ""}
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;padding:8px 12px;border-radius:12px;background:rgba(255,255,255,0.06);">
        <div style="font-size:12px;color:rgba(255,255,255,0.82);">
          افراد روی استیج: <strong>${stageCount}</strong> نفر (بدون نیاز به میکروفون)
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="lg-btn ${micTurnMode ? "primary" : ""}" onclick="LostSoundGames.toggleMicTurnMode()">
            ${micTurnMode ? "🎙️ میکروفون نوبتی: روشن" : "🎙️ میکروفون نوبتی: خاموش"}
          </button>
          <button type="button" class="lg-btn ${soloBotMode ? "primary" : ""}" onclick="LostSoundGames.toggleSoloBotMode()">
            ${soloBotMode ? "🤖 بات: روشن" : "🤖 بات: خاموش"}
          </button>
        </div>
      </div>
      <div class="lg-mode-grid">
        <div class="lg-mode-card" onclick="LostSoundGames.startGame('poker')">
          <div style="font-size:28px;">🃏</div>
          <h4>پوکر</h4>
          <p>۲ تا ۶ نفره روی استیج</p>
        </div>
        <div class="lg-mode-card" onclick="LostSoundGames.startGame('hokm')">
          <div style="font-size:28px;">👑</div>
          <h4>حکم</h4>
          <p>دقیقاً ۴ نفره (۲ تیم)</p>
        </div>
        <div class="lg-mode-card" onclick="LostSoundGames.startGame('mensch')">
          <div style="font-size:28px;">🎲</div>
          <h4>منچ</h4>
          <p>۴ نفره کلاسیک</p>
        </div>
        <div class="lg-mode-card" onclick="LostSoundGames.startGame('mafia')">
          <div style="font-size:28px;">🕵️</div>
          <h4>مافیا</h4>
          <p>گاد + نقش‌های کامل</p>
          <select onclick="event.stopPropagation(); LostSoundGames.setMafiaScenario(this.value);" style="margin-top:6px;width:100%;background:rgba(0,0,0,0.45);color:#fff;border:1px solid rgba(255,255,255,0.2);border-radius:8px;padding:4px 6px;font-size:11px;">
            ${Object.entries(MAFIA_SCENARIOS).map(([k, v]) => `<option value="${k}" ${mafiaScenarioKey === k ? "selected" : ""}>سناریو ${v.name}</option>`).join("")}
          </select>
        </div>
      </div>
      ${activeGameState ? `<button type="button" class="lg-btn primary" style="width:100%;" onclick="LostSoundGames.renderActiveGame()">ورود / تماشای بازی فعال: ${activeGameState.label}</button>` : ""}
    `;
  }

  // ---------- START GAMES ----------
  function startGame(type){
    if (!amIOnStage()) return toast("فقط افراد روی استیج می‌توانند بازی را شروع کنند.");
    let stage = getStagePlayers().map(p => ({
      userId: String(p.user_id),
      name: p.display_name || p.username || "Player"
    }));
    if (stage.length === 1 && window.currentLiveRoom && Array.isArray(window.liveRoomParticipants)) {
      const extra = window.liveRoomParticipants
        .filter(p => p && p.role !== "listener" && !stage.some(s => s.userId === String(p.user_id)))
        .map(p => ({ userId: String(p.user_id), name: p.display_name || p.username || "Player" }));
      stage = stage.concat(extra);
    }

    const useBots = soloBotMode || stage.length === 1;

    if (type === "poker") {
      const targetCount = stage.length >= 2 && stage.length <= 6 ? stage.length : (useBots ? Math.max(2, Math.min(6, stage.length || 2)) : 0);
      if (!targetCount) return toast("پوکر نیاز به ۲ تا ۶ نفر روی استیج دارد (یا حالت بات را روشن کنید).");
      const players = buildPlayersWithBots(stage, targetCount);
      const deck = buildShuffledDeck();
      const hands = {};
      players.forEach(p => { hands[p.userId] = [deck.pop(), deck.pop()]; });
      const community = [deck.pop(), deck.pop(), deck.pop(), deck.pop(), deck.pop()];
      broadcastState({
        game: "poker", label: players.some(p => p.isBot) ? "پوکر (+بات)" : "پوکر",
        players, turnIdx: randomInt(players.length),
        hands, community, revealedCount: 3, pot: players.length * 100
      });
      awardTokensForPlay(25, "poker_start");
    } else if (type === "hokm") {
      if (stage.length !== 4 && !useBots) {
        return toast("بازی حکم ۴ نفره است (یا حالت بات را روشن کنید).");
      }
      const players = buildPlayersWithBots(stage, 4);
      const deck = buildShuffledDeck();
      const hands = {};
      players.forEach(p => { hands[p.userId] = deck.splice(0, 5); });
      const trump = SUITS[randomInt(4)];
      broadcastState({
        game: "hokm", label: players.some(p => p.isBot) ? "حکم (+بات)" : "حکم",
        players, turnIdx: randomInt(4),
        hands, trump, trick: [], scores: [0, 0]
      });
      awardTokensForPlay(25, "hokm_start");
    } else if (type === "mensch") {
      if (stage.length !== 4 && !useBots) {
        return toast("منچ ۴ نفره است (یا حالت بات را روشن کنید).");
      }
      const players = buildPlayersWithBots(stage, 4);
      const colors = ["r", "b", "g", "y"];
      const colorNames = ["قرمز", "آبی", "سبز", "زرد"];
      const coloredPlayers = players.map((p, i) => ({
        ...p, color: colors[i], colorName: colorNames[i],
        pieces: [-1, -1, -1, -1]
      }));
      broadcastState({
        game: "mensch", label: coloredPlayers.some(p => p.isBot) ? "منچ (+بات)" : "منچ ۴ نفره",
        players: coloredPlayers, turnIdx: randomInt(4), dice: null, lastNote: "شروع بازی منچ با تاس تصادفی!"
      });
      awardTokensForPlay(25, "mensch_start");
    } else if (type === "mafia") {
      const scenario = MAFIA_SCENARIOS[mafiaScenarioKey] || MAFIA_SCENARIOS.godfather;
      const minSeats = Math.max(3, stage.length);
      const targetSeats = soloBotMode ? Math.max(scenario.roles.length, minSeats) : minSeats;
      const players = buildPlayersWithBots(stage, targetSeats);
      const godPlayer = players[0];
      const otherPlayers = fisherYatesShuffle(players.slice(1));
      const poolRoles = fisherYatesShuffle(scenario.roles.filter(r => !r.startsWith("گاد")));
      const roles = {};
      roles[godPlayer.userId] = "گاد (راوی)";
      otherPlayers.forEach((p, idx) => {
        roles[p.userId] = poolRoles[idx % poolRoles.length] || (idx === 0 ? "مافیا" : "شهروند");
      });
      broadcastState({
        game: "mafia",
        label: `مافیا (${scenario.name})`,
        scenarioName: scenario.name,
        godId: godPlayer.userId,
        players,
        turnIdx: 0,
        micMode: "god",
        roles,
        phase: "معرفی نقش‌ها و شروع شب (میکروفون گاد باز)"
      });
      awardTokensForPlay(25, "mafia_start");
    }
  }

  // ---------- RENDER ACTIVE GAME ----------
  function renderActiveGame(){
    const body = document.getElementById("lgBody");
    if (!body) return;
    if (!activeGameState) return renderMenu();

    const s = activeGameState;
    const myId = window.currentUser ? String(currentUser.id) : "";
    const isPlayer = s.players.some(p => p.userId === myId);
    const spectatorBar = !isPlayer ? `<div class="lg-spectator-banner">حالت تماشاگر — بازی زنده استیج</div>` : "";

    if (s.game === "poker") {
      const comm = s.community.slice(0, s.revealedCount).map(c => cardHTML(c)).join("");
      const myHand = (s.hands[myId] || []).map(c => cardHTML(c)).join("");
      body.innerHTML = `
        ${spectatorBar}
        <div class="lg-players-bar">
          ${s.players.map((p, i) => `<div class="lg-player-chip ${i === s.turnIdx ? "turn" : ""}">${p.name}</div>`).join("")}
        </div>
        <div class="lg-table">
          <div style="text-align:center;font-size:12px;font-weight:900;color:#fbbf24;">مجموع پات: ${s.pot} توکن</div>
          <div class="lg-cards-row">${comm}</div>
          <div style="text-align:center;">
            <div style="font-size:10px;opacity:0.8;margin-bottom:4px;">${isPlayer ? "کارت‌های دست شما" : "کارت‌های بازیکنان مخفی است"}</div>
            <div class="lg-cards-row">${isPlayer ? myHand : cardHTML(null, true) + cardHTML(null, true)}</div>
          </div>
        </div>
        <div class="lg-controls-row">
          ${isPlayer ? `
            <button class="lg-btn primary" onclick="LostSoundGames.pokerAction('call')">کال (+100)</button>
            <button class="lg-btn" onclick="LostSoundGames.pokerAction('reveal')">باز کردن کارت میز</button>
            <button class="lg-btn danger" onclick="LostSoundGames.endGame()">پایان</button>
          ` : `<button class="lg-btn" onclick="LostSoundGames.openMenu()">بازگشت به منو</button>`}
        </div>
      `;
    } else if (s.game === "hokm") {
      const myHand = (s.hands[myId] || []).map((c, idx) => `<div onclick="LostSoundGames.playHokmCard(${idx})">${cardHTML(c)}</div>`).join("");
      const trickHtml = s.trick.map(t => `<div style="text-align:center;">${cardHTML(t.card)}<div style="font-size:9px;margin-top:2px;">${t.name}</div></div>`).join("");
      body.innerHTML = `
        ${spectatorBar}
        <div class="lg-players-bar">
          ${s.players.map((p, i) => `<div class="lg-player-chip ${i === s.turnIdx ? "turn" : ""}">${p.name} (تیم ${(i % 2) + 1})</div>`).join("")}
        </div>
        <div class="lg-table">
          <div style="text-align:center;font-size:13px;font-weight:900;">حکم: <span style="font-size:18px;">${s.trump}</span> • امتیاز تیم‌ها: ${s.scores[0]} - ${s.scores[1]}</div>
          <div class="lg-cards-row">${trickHtml || "<span style='opacity:0.6;font-size:12px;'>منتظر بازی اول...</span>"}</div>
          <div class="lg-cards-row">${isPlayer ? myHand : "<span style='opacity:0.7;font-size:12px;'>در حال تماشای حکم ۴ نفره</span>"}</div>
        </div>
        <div class="lg-controls-row">
          ${isPlayer ? `<button class="lg-btn danger" onclick="LostSoundGames.endGame()">پایان بازی</button>` : `<button class="lg-btn" onclick="LostSoundGames.openMenu()">بازگشت</button>`}
        </div>
      `;
    } else if (s.game === "mensch") {
      renderMenschBoard(body, s, spectatorBar, isPlayer, myId);
    } else if (s.game === "mafia") {
      const myRole = s.roles[myId] || "تماشاگر";
      const isGod = String(s.godId || "") === myId;
      const curSpeaker = s.players[s.turnIdx] || s.players[0];
      const micLabel = s.micMode === "open" ? "آزاد (همه)" : (s.micMode === "god" ? "فقط گاد" : `نوبتی: ${curSpeaker?.name || ""}`);
      body.innerHTML = `
        ${spectatorBar}
        <div class="lg-table" style="gap:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;">
            <span style="font-size:12px;font-weight:900;color:#fbbf24;">سناریو: ${escapeHTML(s.scenarioName || "کلاسیک")}</span>
            <span style="font-size:11px;padding:3px 9px;border-radius:99px;background:rgba(34,229,132,0.16);color:#22e584;font-weight:800;">🎙️ ${escapeHTML(micLabel)}</span>
          </div>
          <div style="text-align:center;">
            <div style="font-size:13px;font-weight:800;opacity:0.9;">فاز فعلی: ${escapeHTML(s.phase)}</div>
            <div style="font-size:21px;font-weight:900;color:#fbbf24;margin-top:4px;">نقش شما: ${escapeHTML(myRole)}</div>
          </div>
          <div class="lg-players-bar">
            ${s.players.map((p, i) => {
              const roleTxt = (isGod || p.userId === myId) ? ` • ${s.roles[p.userId] || ""}` : "";
              return `<div class="lg-player-chip ${i === s.turnIdx ? "turn" : ""}">${escapeHTML(p.name)}${escapeHTML(roleTxt)}</div>`;
            }).join("")}
          </div>
        </div>
        <div class="lg-controls-row" style="flex-wrap:wrap;">
          ${isGod ? `
            <button class="lg-btn primary" onclick="LostSoundGames.nextMafiaMicTurn()">🎙️ نوبت بعدی</button>
            <button class="lg-btn" onclick="LostSoundGames.setMafiaMicMode('god')">میکروفون گاد</button>
            <button class="lg-btn" onclick="LostSoundGames.setMafiaMicMode('open')">بحث آزاد</button>
            <button class="lg-btn" onclick="LostSoundGames.toggleMafiaPhase()">شب / روز</button>
          ` : (isPlayer ? `<button class="lg-btn" onclick="LostSoundGames.toggleMafiaPhase()">تغییر فاز شب/روز</button>` : "")}
          ${isPlayer ? `<button class="lg-btn danger" onclick="LostSoundGames.endGame()">پایان بازی</button>` : `<button class="lg-btn" onclick="LostSoundGames.openMenu()">بازگشت</button>`}
        </div>
      `;
    }
  }

  // ---------- MENSCH (4-PLAYER LUDO) ----------
  const MENSCH_PATH = [
    [6,0],[6,1],[6,2],[6,3],[6,4],[5,4],[4,4],[3,4],[2,4],[1,4],
    [0,4],[0,5],[0,6],[1,6],[2,6],[3,6],[4,6],[5,6],[6,6],[6,7],
    [6,8],[6,9],[6,10],[5,10],[4,10],[4,9],[4,8],[4,7],[4,6],[3,6],
    [2,6],[1,6],[0,6],[0,5],[0,4],[4,0],[4,1],[4,2],[4,3],[5,0]
  ];
  const START_OFFSET = { r: 0, b: 10, g: 20, y: 30 };

  function renderMenschBoard(body, s, spectatorBar, isPlayer, myId){
    const curPlayer = s.players[s.turnIdx];
    const isMyTurn = isPlayer && curPlayer && curPlayer.userId === myId;
    let cells = [];
    for (let r = 0; r < 11; r++) {
      for (let c = 0; c < 11; c++) {
        let cls = "lg-m-cell";
        if (r < 4 && c < 4) cls += " home-r";
        else if (r < 4 && c > 6) cls += " home-b";
        else if (r > 6 && c > 6) cls += " home-g";
        else if (r > 6 && c < 4) cls += " home-y";
        else if (r === 5 || c === 5 || r === 4 || r === 6 || c === 4 || c === 6) cls += " path";
        cells.push(`<div class="${cls}" data-mr="${r}" data-mc="${c}"></div>`);
      }
    }

    body.innerHTML = `
      ${spectatorBar}
      <div class="lg-players-bar">
        ${s.players.map((p, i) => `<div class="lg-player-chip ${i === s.turnIdx ? "turn" : ""}">● ${p.name} (${p.colorName})</div>`).join("")}
      </div>
      <div class="lg-mensch-wrap">
        <div style="font-size:12px;color:#fbbf24;font-weight:800;">نوبت: ${curPlayer?.name || ""} (${curPlayer?.colorName || ""}) • ${s.lastNote || ""}</div>
        <div id="lgMenschBoard" class="lg-mensch-board">${cells.join("")}</div>
        <div class="lg-controls-row">
          ${isMyTurn ? `<button class="lg-dice-btn" onclick="LostSoundGames.rollMenschDice()">🎲 تاس بریز ${s.dice ? `(${s.dice})` : ""}</button>` : `<span style="font-size:12px;opacity:0.75;">تاس فعلی: ${s.dice || "—"}</span>`}
          ${isPlayer ? `<button class="lg-btn danger" onclick="LostSoundGames.endGame()">پایان بازی</button>` : ""}
        </div>
      </div>
    `;

    // Place pieces
    const boardEl = document.getElementById("lgMenschBoard");
    if (!boardEl) return;
    s.players.forEach((p, pIdx) => {
      p.pieces.forEach((pos, idx) => {
        let rr, cc;
        if (pos === -1) {
          const base = pIdx === 0 ? [1,1] : pIdx === 1 ? [1,8] : pIdx === 2 ? [8,8] : [8,1];
          rr = base[0] + (idx > 1 ? 1 : 0);
          cc = base[1] + (idx % 2);
        } else {
          const pathIdx = (START_OFFSET[p.color] + pos) % MENSCH_PATH.length;
          [rr, cc] = MENSCH_PATH[pathIdx];
        }
        const cell = boardEl.querySelector(`[data-mr="${rr}"][data-mc="${cc}"]`);
        if (cell) {
          const dot = document.createElement("div");
          dot.className = `lg-m-piece ${p.color}`;
          dot.onclick = () => {
            if (isMyTurn && s.dice) moveMenschPiece(idx);
          };
          cell.appendChild(dot);
        }
      });
    });
  }

  function rollMenschDice(){
    if (!activeGameState || activeGameState.game !== "mensch") return;
    const d = randomDice(6);
    activeGameState.dice = d;
    activeGameState.lastNote = `تاس ${d} آمد! روی یکی از مهره‌هایتان بزنید.`;
    broadcastState(activeGameState);
  }

  function moveMenschPiece(pieceIdx){
    const s = activeGameState;
    if (!s || !s.dice) return;
    const p = s.players[s.turnIdx];
    const d = s.dice;
    if (p.pieces[pieceIdx] === -1) {
      if (d === 6) p.pieces[pieceIdx] = 0;
      else {
        s.lastNote = "برای بیرون آمدن از خانه باید ۶ بیاورید.";
        s.dice = null;
        s.turnIdx = (s.turnIdx + 1) % 4;
        broadcastState(s);
        return;
      }
    } else {
      p.pieces[pieceIdx] = Math.min(39, p.pieces[pieceIdx] + d);
    }
    s.lastNote = `${p.name} مهره را ${d} خانه حرکت داد.`;
    if (d !== 6) s.turnIdx = (s.turnIdx + 1) % 4;
    s.dice = null;
    broadcastState(s);
  }

  function pokerAction(act){
    const s = activeGameState;
    if (!s) return;
    if (act === "call") {
      s.pot += 100;
      s.turnIdx = (s.turnIdx + 1) % s.players.length;
    } else if (act === "reveal") {
      s.revealedCount = Math.min(5, s.revealedCount + 1);
    }
    broadcastState(s);
  }

  function playHokmCard(idx){
    const s = activeGameState;
    if (!s || !window.currentUser) return;
    const myId = String(currentUser.id);
    if (s.players[s.turnIdx]?.userId !== myId) return toast("نوبت شما نیست.");
    const hand = s.hands[myId] || [];
    const card = hand.splice(idx, 1)[0];
    if (!card) return;
    s.trick.push({ userId: myId, name: s.players[s.turnIdx].name, card });
    s.turnIdx = (s.turnIdx + 1) % 4;
    if (s.trick.length === 4) {
      s.scores[0] += 1;
      s.trick = [];
    }
    broadcastState(s);
  }

  function toggleMafiaPhase(){
    if (!activeGameState) return;
    activeGameState.phase = activeGameState.phase.includes("روز") ? "شب (تصمیم مافیا)" : "روز (بحث صوتی)";
    broadcastState(activeGameState);
  }

  function endGame(){
    broadcastState(null);
    renderMenu();
  }

  function openMenu(){
    ensureGameOverlay();
    syncTokensFromServer();
    document.getElementById("lgOverlay").classList.add("open");
    renderMenu();
  }

  function closeOverlay(){
    document.getElementById("lgOverlay")?.classList.remove("open");
  }

  // Hook into existing Live Room open flow + MutationObserver fallback
  function watchLiveRoomOverlay(){
    const overlay = document.getElementById("liveVoiceRoomOverlay");
    if (!overlay) return;

    const syncWhenOpen = () => {
      if (!overlay.classList.contains("open")) return;
      injectGameButtonInLiveRoom();
      const roomId = window.currentLiveRoom?.id;
      if (roomId) setupGameChannel(roomId);
      if (activeGameState?.label) setLiveGameBadgeVisible(activeGameState.label);
    };

    const observer = new MutationObserver(syncWhenOpen);
    observer.observe(overlay, { attributes: true, attributeFilter: ["class"] });

    document.addEventListener("DOMContentLoaded", syncWhenOpen);
    syncWhenOpen();
  }

  if (typeof window.openLiveVoiceRoom === "function") {
    const _origOpen = window.openLiveVoiceRoom;
    window.openLiveVoiceRoom = async function(roomId){
      await _origOpen(roomId);
      setTimeout(() => {
        injectGameButtonInLiveRoom();
        setupGameChannel(roomId);
      }, 300);
    };
  }

  watchLiveRoomOverlay();

  function toggleSoloBotMode(){
    soloBotMode = !soloBotMode;
    renderMenu();
    toast(soloBotMode ? "حالت بات برای پر کردن صندلی‌های خالی روشن شد." : "حالت بات خاموش شد.");
  }

  function toggleMicTurnMode(){
    micTurnMode = !micTurnMode;
    if (!micTurnMode) applyLocalMicState(true);
    else if (activeGameState) syncMicForGameState(activeGameState);
    renderMenu();
    toast(micTurnMode ? "کنترل نوبتی میکروفون روشن شد." : "کنترل نوبتی میکروفون خاموش شد.");
  }

  function setMafiaScenario(key){
    if (MAFIA_SCENARIOS[key]) {
      mafiaScenarioKey = key;
      toast(`سناریو «${MAFIA_SCENARIOS[key].name}» انتخاب شد.`);
    }
  }

  function nextMafiaMicTurn(){
    if (!activeGameState || activeGameState.game !== "mafia") return;
    const len = activeGameState.players.length || 1;
    activeGameState.turnIdx = (activeGameState.turnIdx + 1) % len;
    activeGameState.micMode = "turn";
    const cur = activeGameState.players[activeGameState.turnIdx];
    activeGameState.phase = `نوبت صحبت: ${cur?.name || "بازیکن"}`;
    broadcastState(activeGameState);
  }

  function setMafiaMicMode(mode){
    if (!activeGameState || activeGameState.game !== "mafia") return;
    activeGameState.micMode = mode;
    if (mode === "god") activeGameState.phase = "صحبت گاد (راوی)";
    else if (mode === "open") activeGameState.phase = "بحث آزاد روز (میکروفون همه باز)";
    broadcastState(activeGameState);
  }

  window.LostSoundGames = {
    openMenu, closeOverlay, startGame, renderActiveGame,
    pokerAction, playHokmCard, rollMenschDice, toggleMafiaPhase, endGame,
    toggleSoloBotMode, toggleMicTurnMode, setMafiaScenario, nextMafiaMicTurn, setMafiaMicMode
  };
})();
