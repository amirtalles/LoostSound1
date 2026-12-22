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

    if (!uniqueStage.length && window.currentUser && hostId && String(currentUser.id) === hostId) {
      return [{
        user_id: currentUser.id,
        display_name: window.currentProfile?.display_name || currentUser.email?.split("@")[0] || "Host",
        role: "host"
      }];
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
        if (document.getElementById("lgOverlay")?.classList.contains("open")) {
          renderActiveGame();
        }
      })
      .subscribe();
  }

  function broadcastState(state){
    activeGameState = state;
    setLiveGameBadgeVisible(state ? state.label : null);
    if (gameChannel) {
      gameChannel.send({ type: "broadcast", event: "game_state", payload: { state } }).catch(()=>{});
    }
    renderActiveGame();
  }

  // ---------- DECK HELPER ----------
  const SUITS = ["♠","♥","♦","♣"];
  const RANKS = ["2","3","4","5","6","7","8","9","10","J","Q","K","A"];
  function buildShuffledDeck(){
    const d = [];
    for (const s of SUITS) for (const r of RANKS) d.push({ s, r, red: s === "♥" || s === "♦" });
    for (let i = d.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [d[i], d[j]] = [d[j], d[i]];
    }
    return d;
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
      <div style="text-align:center;font-size:12px;color:rgba(255,255,255,0.72);margin-bottom:8px;">
        افراد روی استیج: <strong>${stageCount}</strong> نفر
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
          <p>گروهی با نقش مخفی</p>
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

    if (type === "poker") {
      if (stage.length < 2 || stage.length > 6) {
        return toast("پوکر نیاز به ۲ تا ۶ نفر روی استیج دارد.");
      }
      const deck = buildShuffledDeck();
      const hands = {};
      stage.forEach(p => { hands[p.userId] = [deck.pop(), deck.pop()]; });
      const community = [deck.pop(), deck.pop(), deck.pop(), deck.pop(), deck.pop()];
      broadcastState({
        game: "poker", label: "پوکر", players: stage, turnIdx: 0,
        hands, community, revealedCount: 3, pot: stage.length * 100
      });
      awardTokensForPlay(25, "poker_start");
    } else if (type === "hokm") {
      if (stage.length !== 4) {
        return toast("بازی حکم دقیقاً نیاز به ۴ نفر روی استیج دارد.");
      }
      const deck = buildShuffledDeck();
      const hands = {};
      stage.forEach(p => { hands[p.userId] = deck.splice(0, 5); });
      const trump = SUITS[Math.floor(Math.random() * 4)];
      broadcastState({
        game: "hokm", label: "حکم", players: stage, turnIdx: 0,
        hands, trump, trick: [], scores: [0, 0]
      });
      awardTokensForPlay(25, "hokm_start");
    } else if (type === "mensch") {
      if (stage.length !== 4) {
        return toast("منچ ۴ نفره نیاز به ۴ نفر روی استیج دارد.");
      }
      const colors = ["r", "b", "g", "y"];
      const colorNames = ["قرمز", "آبی", "سبز", "زرد"];
      const players = stage.map((p, i) => ({
        ...p, color: colors[i], colorName: colorNames[i],
        pieces: [-1, -1, -1, -1] // -1 = در خانه، 0..39 = روی مسیر
      }));
      broadcastState({
        game: "mensch", label: "منچ ۴ نفره", players, turnIdx: 0, dice: null, lastNote: "شروع بازی منچ!"
      });
      awardTokensForPlay(25, "mensch_start");
    } else if (type === "mafia") {
      if (stage.length < 3) {
        return toast("مافیا حداقل نیاز به ۳ نفر روی استیج دارد.");
      }
      const roles = {};
      const mafiaIdx = Math.floor(Math.random() * stage.length);
      stage.forEach((p, idx) => { roles[p.userId] = idx === mafiaIdx ? "مافیا" : "شهروند"; });
      broadcastState({
        game: "mafia", label: "مافیا", players: stage, roles, phase: "روز (بحث صوتی)"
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
      body.innerHTML = `
        ${spectatorBar}
        <div class="lg-table" style="text-align:center;justify-content:center;gap:14px;">
          <div style="font-size:14px;font-weight:900;">فاز فعلی: ${s.phase}</div>
          <div style="font-size:20px;font-weight:900;color:#fbbf24;">نقش شما: ${myRole}</div>
          <div class="lg-players-bar">
            ${s.players.map(p => `<div class="lg-player-chip">${p.name}</div>`).join("")}
          </div>
        </div>
        <div class="lg-controls-row">
          ${isPlayer ? `
            <button class="lg-btn primary" onclick="LostSoundGames.toggleMafiaPhase()">تغییر فاز شب/روز</button>
            <button class="lg-btn danger" onclick="LostSoundGames.endGame()">پایان بازی</button>
          ` : `<button class="lg-btn" onclick="LostSoundGames.openMenu()">بازگشت</button>`}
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
    const d = Math.floor(Math.random() * 6) + 1;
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

  window.LostSoundGames = {
    openMenu, closeOverlay, startGame, renderActiveGame,
    pokerAction, playHokmCard, rollMenschDice, toggleMafiaPhase, endGame
  };
})();
