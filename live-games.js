/* ==========================================================================
   LOST SOUND — LIVE GAMES MODULE (JS) — PRODUCTION v10 (ANTI-FREEZE FIX)
   - Fixes token init bug (defaults to 2,000 instead of 0 when localStorage is empty).
   - Decouples poker table render from mic & orientation lock so it ALWAYS opens.
   - Responsive PC (no rotation) & Mobile (smart fit) layout support.
   - Music listening reward: +500 tokens per 60s of real music listening.
   - Auto i18n (Persian / English) for game names & UI labels.
   - All 4 games intact: Poker, Hokm, Mensch/Ludo, Mafia (4 scenarios).
   - Host-only start & automation; stage players auto-join via Broadcast.
   - Rock-solid 🎮 button injection (MutationObserver + delayed retry).
   - Mic-less safe (LiveKit / ZegoCloud / Daily / Agora).
   ========================================================================== */

(function () {
  "use strict";

  const INITIAL_TOKENS = 2000;
  const LOCAL_TOKEN_KEY = "ls_game_tokens_v1";
  const MUSIC_REWARD_TOKENS = 500;
  const MUSIC_REWARD_SECONDS = 60;
  const MUSIC_ACCUM_KEY = "ls_music_reward_accum_sec_v1";

  let gameChannel = null;
  let activeGameState = null;
  let myTokens = INITIAL_TOKENS;
  let soloBotMode = false;
  let micTurnMode = true;
  let mafiaScenarioKey = "godfather";
  let rngRoundCounter = 0;
  let injectRetryTimer = null;
  let musicWatchHooked = false;

  // ---------- i18n (FA / EN) ----------
  function getLang() {
    const candidates = [
      window.currentLang,
      window.appLang,
      window.lsLang,
      localStorage.getItem("ls_lang"),
      localStorage.getItem("lang"),
      localStorage.getItem("app_lang"),
      localStorage.getItem("language"),
      localStorage.getItem("i18nextLng"),
      document.documentElement.getAttribute("lang")
    ];
    for (const c of candidates) {
      if (!c) continue;
      const s = String(c).toLowerCase().trim();
      if (s.startsWith("fa") || s.startsWith("per")) return "fa";
      if (s.startsWith("en")) return "en";
    }
    const dir = (document.documentElement.getAttribute("dir") || "").toLowerCase();
    return dir === "ltr" ? "en" : "fa";
  }

  function tr(fa, en) {
    return getLang() === "en" ? en : fa;
  }

  function getGameTitle(type) {
    const map = {
      poker: tr("پوکر", "Poker"),
      poker_v7: tr("پوکر", "Poker"),
      hokm: tr("حکم", "Hokm"),
      mensch: tr("منچ", "Mensch (Ludo)"),
      mafia: tr("مافیا", "Mafia")
    };
    return map[type] || tr("لایو گیم", "Live Games");
  }

  // ---------- MODERN INLINE SVG ICONS ----------
  const ICONS = {
    gamepad: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="12" x2="10" y2="12"/><line x1="8" y1="10" x2="8" y2="14"/><line x1="15" y1="13" x2="15.01" y2="13"/><line x1="18" y1="11" x2="18.01" y2="11"/><rect x="2" y="6" width="20" height="12" rx="4"/></svg>`,
    coin: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fbbf24" stroke-width="2.2"><circle cx="12" cy="12" r="9" fill="rgba(251,191,36,0.18)"/><path d="M12 7v10M9.5 9.5h5a1.5 1.5 0 0 1 0 3h-5a1.5 1.5 0 0 0 0 3h5"/></svg>`,
    poker: `<svg width="28" height="28" viewBox="0 0 24 24" fill="none"><rect x="3" y="3" width="13" height="18" rx="2.5" fill="rgba(239,68,68,0.16)" stroke="#f87171" stroke-width="1.8"/><rect x="8" y="3" width="13" height="18" rx="2.5" fill="#18181b" stroke="#e4e4e7" stroke-width="1.8"/><path d="M14.5 9c-1.2 0-2 .9-2 2 0 2 2 3.2 2 3.2s2-1.2 2-3.2c0-1.1-.8-2-2-2z" fill="#ef4444"/></svg>`,
    hokm: `<svg width="28" height="28" viewBox="0 0 24 24" fill="none"><path d="M3 18h18l-1.5-10-4.5 4L12 5l-3 7-4.5-4L3 18z" fill="rgba(251,191,36,0.2)" stroke="#fbbf24" stroke-width="1.9" stroke-linejoin="round"/><line x1="4" y1="21" x2="20" y2="21" stroke="#fbbf24" stroke-width="1.9" stroke-linecap="round"/></svg>`,
    mensch: `<svg width="28" height="28" viewBox="0 0 24 24" fill="none"><rect x="3.5" y="3.5" width="17" height="17" rx="4" fill="rgba(59,130,246,0.16)" stroke="#60a5fa" stroke-width="1.9"/><circle cx="8.5" cy="8.5" r="1.4" fill="#e4e4e7"/><circle cx="15.5" cy="8.5" r="1.4" fill="#e4e4e7"/><circle cx="12" cy="12" r="1.4" fill="#60a5fa"/><circle cx="8.5" cy="15.5" r="1.4" fill="#e4e4e7"/><circle cx="15.5" cy="15.5" r="1.4" fill="#e4e4e7"/></svg>`,
    mafia: `<svg width="28" height="28" viewBox="0 0 24 24" fill="none"><path d="M4 11h16l-2-5H6l-2 5z" fill="rgba(168,85,247,0.22)" stroke="#c084fc" stroke-width="1.8" stroke-linejoin="round"/><path d="M2 11h20" stroke="#c084fc" stroke-width="1.8" stroke-linecap="round"/><circle cx="9" cy="16" r="2.2" stroke="#e4e4e7" stroke-width="1.6"/><circle cx="15" cy="16" r="2.2" stroke="#e4e4e7" stroke-width="1.6"/><line x1="11.2" y1="16" x2="12.8" y2="16" stroke="#e4e4e7" stroke-width="1.6"/></svg>`,
    mic: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/></svg>`,
    bot: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><rect x="4" y="8" width="16" height="12" rx="3"/><line x1="12" y1="4" x2="12" y2="8"/><circle cx="9" cy="13" r="1.2" fill="currentColor"/><circle cx="15" cy="13" r="1.2" fill="currentColor"/><line x1="9" y1="17" x2="15" y2="17"/></svg>`,
    close: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`
  };

  const MAFIA_SCENARIOS = {
    classic: {
      fa: "کلاسیک",
      en: "Classic",
      roles: ["گاد (راوی)", "مافیا", "دکتر", "کارآگاه", "شهروند"]
    },
    godfather: {
      fa: "پدرخوانده",
      en: "Godfather",
      roles: ["گاد (راوی)", "پدرخوانده", "مافیا", "دکتر", "کارآگاه", "حرفه‌ای", "شهروند"]
    },
    bazpors: {
      fa: "بازپرس",
      en: "Interrogator",
      roles: ["گاد (راوی)", "رئیس مافیا", "تروریست", "دکتر", "بازپرس", "نگهبان", "شهروند"]
    },
    chaos: {
      fa: "جنون نقش‌ها",
      en: "Chaos Roles",
      roles: ["گاد (راوی)", "پدرخوانده", "جادوگر", "دکتر", "کارآگاه", "فدایی", "شهروند"]
    }
  };

  function safeEsc(v) {
    return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function notify(msg) {
    if (typeof window.toast === "function") window.toast(msg);
    else console.log("[LiveGames]", msg);
  }

  function isRoomHost() {
    const uid = window.currentUser?.id ? String(window.currentUser.id) : "";
    const hostId = window.currentLiveRoom?.host_user_id ? String(window.currentLiveRoom.host_user_id) : "";
    if (!hostId) return true;
    return Boolean(uid && uid === hostId);
  }

  // ---------- MULTI-ALGORITHM CRYPTO RNG ----------
  function randomUint32() {
    if (window.crypto && typeof window.crypto.getRandomValues === "function") {
      const a = new Uint32Array(1);
      window.crypto.getRandomValues(a);
      return a[0];
    }
    return (Math.random() * 0xffffffff) >>> 0;
  }

  function randomInt(maxExclusive) {
    if (maxExclusive <= 1) return 0;
    const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
    let r = randomUint32();
    let guard = 0;
    while (r >= limit && guard++ < 16) r = randomUint32();
    return r % maxExclusive;
  }

  function randomDice(sides = 6) {
    return randomInt(sides) + 1;
  }

  function fisherYatesShuffle(arr) {
    const d = arr.slice();
    for (let i = d.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [d[i], d[j]] = [d[j], d[i]];
    }
    return d;
  }

  function riffleShuffle(arr) {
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

  const SUITS = ["♠", "♥", "♦", "♣"];
  const RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
  function buildShuffledDeck() {
    const base = [];
    for (const s of SUITS) {
      for (const r of RANKS) base.push({ s, r, red: s === "♥" || s === "♦" });
    }
    const algo = rngRoundCounter++ % 3;
    let deck = fisherYatesShuffle(base);
    if (algo === 1) deck = fisherYatesShuffle(riffleShuffle(deck));
    else if (algo === 2) {
      const cut = randomInt(deck.length);
      deck = fisherYatesShuffle(riffleShuffle(deck.slice(cut).concat(deck.slice(0, cut))));
    }
    return deck;
  }

  function cardHTML(c, hidden = false) {
    if (hidden || !c) return `<div class="lg-card back"><span>✦</span></div>`;
    return `<div class="lg-card ${c.red ? "red" : ""}"><b>${c.r}</b><span>${c.s}</span></div>`;
  }

  // ---------- TOKENS (FIXED: null -> 2000 instead of 0) ----------
  function getMyTokenBalance() {
    const raw = localStorage.getItem(LOCAL_TOKEN_KEY);
    if (raw === null || raw === "") {
      myTokens = INITIAL_TOKENS;
      localStorage.setItem(LOCAL_TOKEN_KEY, String(INITIAL_TOKENS));
      return myTokens;
    }
    const saved = Number(raw);
    if (Number.isFinite(saved) && saved >= 0) {
      myTokens = saved;
    } else {
      myTokens = INITIAL_TOKENS;
      localStorage.setItem(LOCAL_TOKEN_KEY, String(INITIAL_TOKENS));
    }
    return myTokens;
  }

  async function syncTokensFromServer() {
    if (!window.currentUser || !window.supabaseClient) return getMyTokenBalance();
    try {
      const { data } = await window.supabaseClient
        .from("user_game_tokens")
        .select("tokens")
        .eq("user_id", window.currentUser.id)
        .maybeSingle();
      if (data && Number.isFinite(Number(data.tokens))) {
        myTokens = Number(data.tokens);
        localStorage.setItem(LOCAL_TOKEN_KEY, String(myTokens));
      } else {
        await window.supabaseClient.from("user_game_tokens").upsert({
          user_id: window.currentUser.id,
          tokens: INITIAL_TOKENS,
          games_played: 0
        });
        myTokens = INITIAL_TOKENS;
        localStorage.setItem(LOCAL_TOKEN_KEY, String(INITIAL_TOKENS));
      }
    } catch (e) {}
    updateTokenPillUI();
    return myTokens;
  }

  async function awardTokensForPlay(delta, reason) {
    const add = Number(delta) || 0;
    myTokens = Math.max(0, getMyTokenBalance() + add);
    localStorage.setItem(LOCAL_TOKEN_KEY, String(myTokens));
    updateTokenPillUI();
    if (window.currentUser && window.supabaseClient) {
      try {
        await window.supabaseClient.rpc("apply_game_token_delta", {
          p_delta: add,
          p_reason: reason || "live_game"
        });
      } catch (e) {}
    }
  }

  function updateTokenPillUI() {
    const el = document.getElementById("lgTokenCountVal");
    if (el) el.textContent = getMyTokenBalance().toLocaleString();
  }

  // ---------- MUSIC LISTENING REWARD (+500 TOKENS / 60s LISTEN) ----------
  function hookMusicListenReward() {
    if (musicWatchHooked) return;
    if (typeof window.recordWatchActivity !== "function") return;
    musicWatchHooked = true;
    const origRecordWatch = window.recordWatchActivity;
    window.recordWatchActivity = function (secDelta, kind = "listen") {
      try {
        if (kind === "listen" && secDelta && secDelta > 0) {
          let accum = Number(localStorage.getItem(MUSIC_ACCUM_KEY) || "0");
          if (!Number.isFinite(accum) || accum < 0) accum = 0;
          accum += Number(secDelta);
          if (accum >= MUSIC_REWARD_SECONDS) {
            const earnedTracks = Math.floor(accum / MUSIC_REWARD_SECONDS);
            accum = accum % MUSIC_REWARD_SECONDS;
            const totalBonus = earnedTracks * MUSIC_REWARD_TOKENS;
            awardTokensForPlay(totalBonus, "music_listen_reward");
            notify(tr(
              `+${totalBonus.toLocaleString()} توکن برای گوش دادن به موزیک گرفتید`,
              `+${totalBonus.toLocaleString()} tokens earned for listening to music!`
            ));
          }
          localStorage.setItem(MUSIC_ACCUM_KEY, String(Number(accum.toFixed(1))));
        }
      } catch (e) {}
      return origRecordWatch.apply(this, arguments);
    };
  }

  // ---------- TURN-BASED MIC CONTROLLER (SAFE WITHOUT MIC) ----------
  async function applyLocalMicState(shouldEnable) {
    const myId = window.currentUser?.id ? String(window.currentUser.id) : "";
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
    } catch (e) {}
  }

  function syncMicForGameState(state) {
    if (!state || !micTurnMode || state.game === "poker_v7") return;
    const myId = window.currentUser?.id ? String(window.currentUser.id) : "";
    if (!myId) return;
    const mode = state.micMode || "turn";
    if (mode === "open") return applyLocalMicState(true);
    if (mode === "god") return applyLocalMicState(String(state.godId || "") === myId);
    const cur = state.players?.[state.turnIdx];
    applyLocalMicState(Boolean((cur && String(cur.userId) === myId) || String(state.godId || "") === myId));
  }

  // ---------- STAGE DETECTION (DOM + ROOM + HOST SAFE) ----------
  function getStagePlayers() {
    const list = Array.isArray(window.liveRoomParticipants) ? window.liveRoomParticipants : [];
    const hostId = window.currentLiveRoom ? String(window.currentLiveRoom.host_user_id || "") : "";
    const stage = list.filter(p => p && (
      p.role === "host" ||
      p.role === "speaker" ||
      Boolean(p.is_speaker) ||
      (hostId && String(p.user_id) === hostId)
    ));
    const seen = new Set();
    const out = [];
    for (const p of stage) {
      const uid = String(p.user_id || "");
      if (!uid || seen.has(uid)) continue;
      seen.add(uid);
      out.push(p);
    }
    const overlayOpen = Boolean(document.getElementById("liveVoiceRoomOverlay")?.classList.contains("open"));
    if (overlayOpen) {
      document.querySelectorAll("#liveRoomSpeakersGrid .live-speaker-card").forEach((card, idx) => {
        const uid = String(card.getAttribute("data-live-speaker-card") || card.getAttribute("data-live-user-cell") || "");
        const label = (card.querySelector(".live-speaker-footer")?.textContent || "").replace("✦", "").trim() || `Speaker ${idx + 1}`;
        const resolvedId = uid || (idx === 0 && window.currentUser?.id ? String(window.currentUser.id) : `dom-sp-${idx}`);
        if (!seen.has(resolvedId)) {
          seen.add(resolvedId);
          out.push({ user_id: resolvedId, display_name: label, role: idx === 0 ? "host" : "speaker" });
        }
      });
    }
    if (!out.length && window.currentUser) {
      out.push({
        user_id: String(window.currentUser.id),
        display_name: window.currentProfile?.display_name || window.currentUser.email?.split("@")[0] || "Player",
        role: "host"
      });
    }
    return out;
  }

  function amIOnStage() {
    const overlayOpen = Boolean(document.getElementById("liveVoiceRoomOverlay")?.classList.contains("open"));
    if (!overlayOpen) return false;
    const stage = getStagePlayers();
    if (stage.length > 0) return true;
    const uid = window.currentUser?.id ? String(window.currentUser.id) : "";
    const hostId = window.currentLiveRoom?.host_user_id ? String(window.currentLiveRoom.host_user_id) : "";
    return Boolean(uid && hostId === uid);
  }

  function buildPlayersWithBots(stage, targetCount) {
    const players = stage.map(p => ({
      userId: String(p.user_id),
      name: p.display_name || p.username || "Player",
      isBot: false
    }));
    let b = 1;
    while (players.length < targetCount) {
      players.push({ userId: `bot-${targetCount}-${b}-${randomInt(9999)}`, name: `Bot ${b}`, isBot: true });
      b++;
    }
    return players.slice(0, targetCount);
  }

  // ---------- REALTIME CHANNEL ----------
  function setupGameChannel(roomId) {
    if (!window.supabaseClient || !roomId) return;
    if (gameChannel && gameChannel.__lsRoomId === roomId) return;
    if (gameChannel) {
      try { window.supabaseClient.removeChannel(gameChannel); } catch (e) {}
    }
    gameChannel = window.supabaseClient
      .channel(`live-game-${roomId}`, { config: { broadcast: { self: false } } })
      .on("broadcast", { event: "game_state" }, ({ payload }) => {
        if (!payload) return;
        activeGameState = payload.state;
        setLiveGameBadgeVisible(activeGameState ? getGameTitle(activeGameState.game) : null);
        syncMicForGameState(activeGameState);

        if (activeGameState) {
          ensureGameOverlay();
          document.getElementById("lgOverlay")?.classList.add("open");
          renderActiveGame();
        } else if (document.getElementById("lgOverlay")?.classList.contains("open")) {
          window.LostSoundPoker?.cleanup?.();
          renderMenu();
        }
      })
      .on("broadcast", { event: "poker_speaking" }, ({ payload }) => {
        if (payload && window.LostSoundPoker?.setRemoteSpeaking) {
          window.LostSoundPoker.setRemoteSpeaking(payload.userId, payload.speaking);
        }
      })
      .subscribe();
    gameChannel.__lsRoomId = roomId;
  }

  function broadcastState(state) {
    activeGameState = state;
    setLiveGameBadgeVisible(state ? getGameTitle(state.game) : null);
    syncMicForGameState(state);
    if (gameChannel) {
      gameChannel.send({ type: "broadcast", event: "game_state", payload: { state } }).catch(() => {});
    }
    renderActiveGame();
  }

  // ---------- OVERLAY & MENU ----------
  function ensureGameOverlay() {
    if (document.getElementById("lgOverlay")) return;
    const div = document.createElement("div");
    div.id = "lgOverlay";
    div.className = "lg-overlay";
    div.innerHTML = `
      <div class="lg-header">
        <button type="button" class="lg-btn lg-icon-btn" onclick="LostSoundGames.closeOverlay()">${ICONS.close}<span>${tr("بستن", "Close")}</span></button>
        <div id="lgHeaderTitle" class="lg-header-title">${ICONS.gamepad}<span>${tr("لایو گیم", "Live Games")}</span></div>
        <div class="lg-token-pill">${ICONS.coin}<span id="lgTokenCountVal">${getMyTokenBalance().toLocaleString()}</span></div>
      </div>
      <div id="lgBody" class="lg-body"></div>
    `;
    document.body.appendChild(div);
  }

  function renderMenu() {
    ensureGameOverlay();
    const overlay = document.getElementById("lgOverlay");
    if (overlay) {
      overlay.classList.remove("lg-landscape-mode");
      overlay.style.direction = getLang() === "en" ? "ltr" : "rtl";
    }
    const hdr = document.getElementById("lgHeaderTitle");
    if (hdr) hdr.innerHTML = `${ICONS.gamepad}<span>${tr("لایو گیم", "Live Games")}</span>`;

    const body = document.getElementById("lgBody");
    if (!body) return;
    const host = isRoomHost();
    const stageCount = getStagePlayers().length;
    const scLabel = (v) => getLang() === "en" ? v.en : v.fa;

    body.innerHTML = `
      ${!host ? `<div class="lg-spectator-banner">${tr("میزبان لایو بازی را شروع می‌کند و شما خودکار وارد می‌شوید", "The live host starts the game and you will join automatically")}</div>` : ""}
      <div class="lg-toolbar">
        <div class="lg-stage-chip">
          <span class="lg-dot"></span>
          <span>${tr("افراد روی استیج:", "On Stage:")} <strong>${stageCount}</strong> ${tr("نفر", "")}</span>
        </div>
        <div class="lg-toolbar-actions">
          <button type="button" class="lg-btn ${micTurnMode ? "primary" : ""}" onclick="LostSoundGames.toggleMicTurnMode()">${ICONS.mic}<span>${tr("نوبتی", "Turn Mic")}: ${micTurnMode ? tr("روشن", "ON") : tr("خاموش", "OFF")}</span></button>
          <button type="button" class="lg-btn ${soloBotMode ? "primary" : ""}" onclick="LostSoundGames.toggleSoloBotMode()">${ICONS.bot}<span>${tr("بات", "Bots")}: ${soloBotMode ? tr("روشن", "ON") : tr("خاموش", "OFF")}</span></button>
        </div>
      </div>
      <div class="lg-mode-grid">
        <div class="lg-mode-card poker" onclick="LostSoundGames.startGame('poker')">
          <div class="lg-mode-icon">${ICONS.poker}</div>
          <h4>${getGameTitle("poker")}</h4>
          <p>${tr("۲ تا ۶ نفره • کازینو", "2–6 Players • Casino")}</p>
        </div>
        <div class="lg-mode-card hokm" onclick="LostSoundGames.startGame('hokm')">
          <div class="lg-mode-icon">${ICONS.hokm}</div>
          <h4>${getGameTitle("hokm")}</h4>
          <p>${tr("۴ نفره تیمی • (+بات)", "4 Players • Teams (+Bots)")}</p>
        </div>
        <div class="lg-mode-card mensch" onclick="LostSoundGames.startGame('mensch')">
          <div class="lg-mode-icon">${ICONS.mensch}</div>
          <h4>${getGameTitle("mensch")}</h4>
          <p>${tr("۴ نفره کلاسیک • تاس رمزنگاری", "4 Players • Crypto Dice")}</p>
        </div>
        <div class="lg-mode-card mafia" onclick="LostSoundGames.startGame('mafia')">
          <div class="lg-mode-icon">${ICONS.mafia}</div>
          <h4>${getGameTitle("mafia")}</h4>
          <p>${tr("گاد + تمام نقش‌ها", "God + Full Roles")}</p>
          <select class="lg-select" onclick="event.stopPropagation(); LostSoundGames.setMafiaScenario(this.value);">
            ${Object.entries(MAFIA_SCENARIOS).map(([k, v]) => `<option value="${k}" ${mafiaScenarioKey === k ? "selected" : ""}>${tr("سناریو", "Scenario")}: ${scLabel(v)}</option>`).join("")}
          </select>
        </div>
      </div>
      ${activeGameState ? `<button type="button" class="lg-btn primary lg-resume-btn" onclick="LostSoundGames.renderActiveGame()">${tr("ادامه بازی فعال:", "Resume active game:")} ${safeEsc(getGameTitle(activeGameState.game))}</button>` : ""}
    `;
  }

  // ---------- START GAMES (HOST ONLY, SAFE TRY/CATCH) ----------
  function startGame(type) {
    try {
      ensureGameOverlay();
      document.getElementById("lgOverlay")?.classList.add("open");

      if (!amIOnStage()) return notify(tr("ابتدا وارد روم لایو شوید.", "Please enter a live room first."));
      if (!isRoomHost()) {
        if (activeGameState) {
          renderActiveGame();
          return;
        }
        return notify(tr("فقط میزبان لایو می‌تواند بازی را شروع کند.", "Only the live room host can start the game."));
      }

      const stage = getStagePlayers();
      const useBots = soloBotMode || stage.length < 2;

      if (type === "poker") {
        if (!window.LostSoundPoker) {
          return notify(tr("موتور پوکر در دسترس نیست.", "Poker engine unavailable."));
        }
        awardTokensForPlay(25, "poker_v9_start");
        window.LostSoundPoker.startFromStage(stage, useBots, (st) => {
          activeGameState = st;
          setLiveGameBadgeVisible(getGameTitle("poker"));
          if (gameChannel) {
            gameChannel.send({ type: "broadcast", event: "game_state", payload: { state: st } }).catch(() => {});
          }
        });
        return;
      }

      if (type === "hokm") {
        if (stage.length !== 4 && !useBots) return notify(tr("حکم ۴ نفره است یا حالت بات را روشن کنید.", "Hokm requires 4 players or enable Bots."));
        const players = buildPlayersWithBots(stage, 4);
        const deck = buildShuffledDeck();
        const hands = {};
        players.forEach(p => { hands[p.userId] = deck.splice(0, 5); });
        broadcastState({
          game: "hokm",
          label: getGameTitle("hokm"),
          players,
          turnIdx: randomInt(4),
          hands,
          trump: SUITS[randomInt(4)],
          trick: [],
          scores: [0, 0]
        });
        awardTokensForPlay(25, "hokm_start");
      } else if (type === "mensch") {
        if (stage.length !== 4 && !useBots) return notify(tr("منچ ۴ نفره است یا حالت بات را روشن کنید.", "Mensch requires 4 players or enable Bots."));
        const colors = ["r", "b", "g", "y"];
        const colorNames = getLang() === "en" ? ["Red", "Blue", "Green", "Yellow"] : ["قرمز", "آبی", "سبز", "زرد"];
        const players = buildPlayersWithBots(stage, 4).map((p, i) => ({
          ...p, color: colors[i], colorName: colorNames[i], pieces: [-1, -1, -1, -1]
        }));
        broadcastState({
          game: "mensch",
          label: getGameTitle("mensch"),
          players,
          turnIdx: randomInt(4),
          dice: null,
          lastNote: tr("شروع بازی منچ!", "Mensch started!")
        });
        awardTokensForPlay(25, "mensch_start");
      } else if (type === "mafia") {
        const sc = MAFIA_SCENARIOS[mafiaScenarioKey] || MAFIA_SCENARIOS.godfather;
        const target = soloBotMode ? Math.max(sc.roles.length, stage.length) : Math.max(3, stage.length);
        const players = buildPlayersWithBots(stage, target);
        const god = players[0];
        const pool = fisherYatesShuffle(sc.roles.filter(r => !r.startsWith("گاد")));
        const roles = { [god.userId]: tr("گاد (راوی)", "God (Narrator)") };
        fisherYatesShuffle(players.slice(1)).forEach((p, idx) => {
          roles[p.userId] = pool[idx % pool.length] || (idx === 0 ? tr("مافیا", "Mafia") : tr("شهروند", "Citizen"));
        });
        broadcastState({
          game: "mafia",
          label: getGameTitle("mafia"),
          scenarioName: getLang() === "en" ? sc.en : sc.fa,
          godId: god.userId,
          players,
          turnIdx: 0,
          micMode: "god",
          roles,
          phase: tr("معرفی نقش‌ها", "Role Reveal")
        });
        awardTokensForPlay(25, "mafia_start");
      }
    } catch (err) {
      console.error("[LiveGames] startGame error:", err);
      notify(tr("خطا در شروع بازی: ", "Error starting game: ") + (err?.message || ""));
    }
  }

  // ---------- MENSCH BOARD ----------
  const MENSCH_PATH = [
    [6,0],[6,1],[6,2],[6,3],[6,4],[5,4],[4,4],[3,4],[2,4],[1,4],
    [0,4],[0,5],[0,6],[1,6],[2,6],[3,6],[4,6],[5,6],[6,6],[6,7],
    [6,8],[6,9],[6,10],[5,10],[4,10],[4,9],[4,8],[4,7],[4,6],[3,6],
    [2,6],[1,6],[0,6],[0,5],[0,4],[4,0],[4,1],[4,2],[4,3],[5,0]
  ];
  const START_OFFSET = { r: 0, b: 10, g: 20, y: 30 };

  function renderMenschBoard(body, s, myId) {
    const cur = s.players[s.turnIdx];
    const isMyTurn = Boolean(cur && (cur.userId === myId || cur.isBot || s.players.every(p => p.userId !== myId)));
    const cells = [];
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
      <div class="lg-players-bar">${s.players.map((p, i) => `<div class="lg-player-chip ${i === s.turnIdx ? "turn" : ""}">${p.isBot ? ICONS.bot : ""}<span>${safeEsc(p.name)} (${safeEsc(p.colorName)})</span></div>`).join("")}</div>
      <div class="lg-mensch-wrap">
        <div class="lg-status-pill">${tr("نوبت:", "Turn:")} ${safeEsc(cur?.name || "")} • ${safeEsc(s.lastNote || "")}</div>
        <div id="lgMenschBoard" class="lg-mensch-board">${cells.join("")}</div>
        <div class="lg-controls-row">
          ${isMyTurn ? `<button class="lg-dice-btn" onclick="LostSoundGames.rollMenschDice()">${ICONS.mensch}<span>${tr("تاس بریز", "Roll Dice")} ${s.dice ? `(${s.dice})` : ""}</span></button>` : `<span class="lg-muted">${tr("تاس فعلی:", "Dice:")} ${s.dice || "—"}</span>`}
          ${isRoomHost() ? `<button class="lg-btn danger" onclick="LostSoundGames.endGame()">${tr("پایان بازی", "End Game")}</button>` : ""}
        </div>
      </div>
    `;
    const boardEl = document.getElementById("lgMenschBoard");
    if (!boardEl) return;
    s.players.forEach((p, pIdx) => {
      p.pieces.forEach((pos, idx) => {
        let rr, cc;
        if (pos === -1) {
          const base = pIdx === 0 ? [1, 1] : pIdx === 1 ? [1, 8] : pIdx === 2 ? [8, 8] : [8, 1];
          rr = base[0] + (idx > 1 ? 1 : 0);
          cc = base[1] + (idx % 2);
        } else {
          [rr, cc] = MENSCH_PATH[(START_OFFSET[p.color] + pos) % MENSCH_PATH.length];
        }
        const cell = boardEl.querySelector(`[data-mr="${rr}"][data-mc="${cc}"]`);
        if (cell) {
          const dot = document.createElement("div");
          dot.className = `lg-m-piece ${p.color}`;
          dot.onclick = () => { if (s.dice) moveMenschPiece(idx); };
          cell.appendChild(dot);
        }
      });
    });
  }

  // ---------- RENDER ACTIVE GAME ----------
  function renderActiveGame() {
    try {
      const body = document.getElementById("lgBody");
      if (!body) return;
      if (!activeGameState) return renderMenu();
      const s = activeGameState;

      if (s.game === "poker_v7" && window.LostSoundPoker) {
        window.LostSoundPoker.receiveRemoteState(s);
        return;
      }

      const myId = window.currentUser ? String(window.currentUser.id) : "";
      if (s.game === "hokm") {
        const handArr = s.hands[myId] || Object.values(s.hands)[0] || [];
        const trickHtml = s.trick.map(t => `<div class="lg-trick-item">${cardHTML(t.card)}<small>${safeEsc(t.name)}</small></div>`).join("");
        body.innerHTML = `
          <div class="lg-players-bar">${s.players.map((p, i) => `<div class="lg-player-chip ${i === s.turnIdx ? "turn" : ""}">${p.isBot ? ICONS.bot : ""}<span>${safeEsc(p.name)} (${tr("تیم", "Team")} ${(i % 2) + 1})</span></div>`).join("")}</div>
          <div class="lg-table">
            <div class="lg-pot-badge">${ICONS.hokm}<span>${tr("حکم:", "Trump:")} ${s.trump} • ${tr("امتیاز:", "Score:")} ${s.scores[0]} - ${s.scores[1]}</span></div>
            <div class="lg-cards-row">${trickHtml || `<span class="lg-muted">${tr("روی یکی از کارت‌های دستتان بزنید", "Tap a card in your hand")}</span>`}</div>
            <div class="lg-cards-row">${handArr.map((c, idx) => `<div class="lg-card-tap" onclick="LostSoundGames.playHokmCard(${idx})">${cardHTML(c)}</div>`).join("")}</div>
          </div>
          <div class="lg-controls-row">${isRoomHost() ? `<button class="lg-btn danger" onclick="LostSoundGames.endGame()">${tr("پایان بازی", "End Game")}</button>` : ""}</div>`;
      } else if (s.game === "mensch") {
        renderMenschBoard(body, s, myId);
      } else if (s.game === "mafia") {
        const isGod = String(s.godId || "") === myId;
        const myRole = s.roles[myId] || s.roles[s.players[0]?.userId] || tr("بازیکن", "Player");
        const cur = s.players[s.turnIdx];
        const micTxt = s.micMode === "open" ? tr("آزاد (همه)", "Open (All)") : (s.micMode === "god" ? tr("فقط گاد", "God Only") : `${tr("نوبتی:", "Turn:")} ${cur?.name || ""}`);
        body.innerHTML = `
          <div class="lg-table">
            <div class="lg-mafia-top">
              <span class="lg-pot-badge">${ICONS.mafia}<span>${tr("سناریو:", "Scenario:")} ${safeEsc(s.scenarioName)}</span></span>
              <span class="lg-mic-badge">${ICONS.mic}<span>${safeEsc(micTxt)}</span></span>
            </div>
            <div class="lg-mafia-role-box">
              <small>${tr("نقش مخفی شما", "Your Secret Role")}</small>
              <strong>${safeEsc(myRole)}</strong>
              <span>${tr("فاز فعلی:", "Phase:")} ${safeEsc(s.phase)}</span>
            </div>
            <div class="lg-players-bar">${s.players.map((p, i) => `<div class="lg-player-chip ${i === s.turnIdx ? "turn" : ""}">${p.isBot ? ICONS.bot : ""}<span>${safeEsc(p.name)}${isGod || p.userId === myId ? ` • ${safeEsc(s.roles[p.userId] || "")}` : ""}</span></div>`).join("")}</div>
          </div>
          <div class="lg-controls-row">
            <button class="lg-btn primary" onclick="LostSoundGames.nextMafiaMicTurn()">${ICONS.mic}<span>${tr("نوبت بعدی", "Next Turn")}</span></button>
            <button class="lg-btn" onclick="LostSoundGames.setMafiaMicMode('god')">${tr("میکروفون گاد", "God Mic")}</button>
            <button class="lg-btn" onclick="LostSoundGames.setMafiaMicMode('open')">${tr("بحث آزاد", "Open Mic")}</button>
            <button class="lg-btn" onclick="LostSoundGames.toggleMafiaPhase()">${tr("شب / روز", "Day / Night")}</button>
            ${isRoomHost() ? `<button class="lg-btn danger" onclick="LostSoundGames.endGame()">${tr("پایان", "End")}</button>` : ""}
          </div>`;
      }
    } catch (err) {
      console.error("[LiveGames] renderActiveGame error:", err);
      notify(tr("خطا در نمایش بازی.", "Error rendering game."));
    }
  }

  // ---------- OTHER GAME ACTIONS ----------
  function playHokmCard(idx) {
    const s = activeGameState; if (!s) return;
    const myId = window.currentUser ? String(window.currentUser.id) : Object.keys(s.hands)[0];
    const hand = s.hands[myId] || [];
    const card = hand.splice(idx, 1)[0];
    if (!card) return;
    s.trick.push({ userId: myId, name: s.players[s.turnIdx]?.name || "Player", card });
    s.turnIdx = (s.turnIdx + 1) % 4;
    if (s.trick.length === 4) { s.scores[randomInt(2)] += 1; s.trick = []; }
    broadcastState(s);
  }

  function rollMenschDice() {
    const s = activeGameState; if (!s || s.game !== "mensch") return;
    const d = randomDice(6);
    s.dice = d;
    s.lastNote = tr(`تاس ${d} آمد! روی یکی از مهره‌ها بزنید.`, `Rolled ${d}! Tap a piece to move.`);
    broadcastState(s);
  }

  function moveMenschPiece(pieceIdx) {
    const s = activeGameState; if (!s || !s.dice) return;
    const p = s.players[s.turnIdx];
    const d = s.dice;
    if (p.pieces[pieceIdx] === -1) {
      if (d === 6) p.pieces[pieceIdx] = 0;
      else {
        s.lastNote = tr("برای خروج از خانه ۶ لازم است.", "Need a 6 to leave home.");
        s.dice = null;
        s.turnIdx = (s.turnIdx + 1) % 4;
        return broadcastState(s);
      }
    } else {
      p.pieces[pieceIdx] = Math.min(39, p.pieces[pieceIdx] + d);
    }
    s.lastNote = tr(`${p.name} مهره را ${d} خانه حرکت داد.`, `${p.name} moved ${d} steps.`);
    if (d !== 6) s.turnIdx = (s.turnIdx + 1) % 4;
    s.dice = null;
    broadcastState(s);
  }

  function toggleMafiaPhase() {
    if (!activeGameState) return;
    activeGameState.phase = String(activeGameState.phase).includes("روز") || String(activeGameState.phase).includes("Day")
      ? tr("شب (تصمیم مافیا)", "Night (Mafia Action)")
      : tr("روز (بحث صوتی)", "Day (Voice Debate)");
    broadcastState(activeGameState);
  }

  function nextMafiaMicTurn() {
    if (!activeGameState || activeGameState.game !== "mafia") return;
    activeGameState.turnIdx = (activeGameState.turnIdx + 1) % activeGameState.players.length;
    activeGameState.micMode = "turn";
    activeGameState.phase = `${tr("نوبت صحبت:", "Speaking:")} ${activeGameState.players[activeGameState.turnIdx]?.name || ""}`;
    broadcastState(activeGameState);
  }

  function setMafiaMicMode(mode) {
    if (!activeGameState || activeGameState.game !== "mafia") return;
    activeGameState.micMode = mode;
    activeGameState.phase = mode === "god" ? tr("صحبت گاد (راوی)", "God Speaking") : tr("بحث آزاد روز", "Open Discussion");
    broadcastState(activeGameState);
  }

  function endGame() {
    window.LostSoundPoker?.cleanup?.();
    broadcastState(null);
    renderMenu();
  }

  function openMenu() {
    ensureGameOverlay();
    syncTokensFromServer();
    hookMusicListenReward();
    document.getElementById("lgOverlay")?.classList.add("open");
    if (activeGameState) renderActiveGame();
    else renderMenu();
  }

  function closeOverlay() {
    window.LostSoundPoker?.cleanup?.();
    document.getElementById("lgOverlay")?.classList.remove("open");
  }

  // ---------- ROCK-SOLID BUTTON INJECTION ----------
  function injectGameButtonInLiveRoom() {
    const row = document.querySelector(".live-ctrl-icons-row");
    if (!row || document.getElementById("lgOpenRoomBtn")) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = "lgOpenRoomBtn";
    btn.className = "lg-room-game-btn";
    btn.title = tr("لایو گیم", "Live Games");
    btn.innerHTML = ICONS.gamepad;
    btn.onclick = () => window.LostSoundGames.openMenu();
    row.insertBefore(btn, row.children[2] || null);
  }

  let lastBadgeLabel = null;
  function setLiveGameBadgeVisible(gameName) {
    const titlePill = document.getElementById("liveRoomHeaderTitle");
    if (!titlePill) return;
    const normalized = gameName ? String(gameName) : "";
    let badge = document.getElementById("lgActiveHeaderBadge");
    if (normalized) {
      if (badge && lastBadgeLabel === normalized) return;
      if (!badge) {
        badge = document.createElement("span");
        badge.id = "lgActiveHeaderBadge";
        badge.className = "lg-live-game-badge";
        titlePill.prepend(badge);
      }
      badge.innerHTML = `${ICONS.gamepad}<span>${safeEsc(normalized)}</span>`;
      lastBadgeLabel = normalized;
    } else {
      if (badge) badge.remove();
      lastBadgeLabel = null;
    }
  }

  function watchLiveRoomOverlay() {
    const sync = () => {
      hookMusicListenReward();
      const overlay = document.getElementById("liveVoiceRoomOverlay");
      if (!overlay || !overlay.classList.contains("open")) {
        if (injectRetryTimer) { clearInterval(injectRetryTimer); injectRetryTimer = null; }
        return;
      }
      injectGameButtonInLiveRoom();
      const rid = window.currentLiveRoom?.id;
      if (rid) setupGameChannel(rid);
      if (activeGameState?.game) setLiveGameBadgeVisible(getGameTitle(activeGameState.game));
      if (!injectRetryTimer) {
        injectRetryTimer = setInterval(() => {
          hookMusicListenReward();
          if (!document.getElementById("lgOpenRoomBtn")) injectGameButtonInLiveRoom();
          else if (window.currentLiveRoom?.id) setupGameChannel(window.currentLiveRoom.id);
        }, 1200);
      }
    };

    let overlayObserver = null;
    const attachOverlayObserver = () => {
      const ov = document.getElementById("liveVoiceRoomOverlay");
      if (!ov || overlayObserver) return;
      overlayObserver = new MutationObserver(sync);
      overlayObserver.observe(ov, { attributes: true, attributeFilter: ["class"] });
    };
    attachOverlayObserver();
    if (!overlayObserver) {
      const waitOv = setInterval(() => {
        attachOverlayObserver();
        if (overlayObserver) {
          clearInterval(waitOv);
          sync();
        }
      }, 1500);
    }
    document.addEventListener("DOMContentLoaded", () => {
      hookMusicListenReward();
      sync();
    });
    // Retry hooking music watch activity in case index.html defines it later
    let hookTries = 0;
    const hookTimer = setInterval(() => {
      hookMusicListenReward();
      if (musicWatchHooked || ++hookTries > 20) clearInterval(hookTimer);
    }, 1000);
    sync();
  }

  if (typeof window.openLiveVoiceRoom === "function") {
    const _origOpen = window.openLiveVoiceRoom;
    window.openLiveVoiceRoom = async function (roomId) {
      await _origOpen(roomId);
      setTimeout(() => { injectGameButtonInLiveRoom(); setupGameChannel(roomId); }, 250);
    };
  }

  window.addEventListener("ls-poker-speaking", (ev) => {
    if (gameChannel && ev.detail) {
      gameChannel.send({ type: "broadcast", event: "poker_speaking", payload: ev.detail }).catch(() => {});
    }
  });

  watchLiveRoomOverlay();

  window.LostSoundGames = {
    openMenu,
    closeOverlay,
    startGame,
    renderActiveGame,
    playHokmCard,
    rollMenschDice,
    toggleMafiaPhase,
    nextMafiaMicTurn,
    setMafiaMicMode,
    endGame,
    isRoomHost,
    tr,
    getLang,
    getGameTitle,
    awardTokensForPlay,
    toggleSoloBotMode: () => { soloBotMode = !soloBotMode; renderMenu(); },
    toggleMicTurnMode: () => {
      micTurnMode = !micTurnMode;
      if (!micTurnMode) applyLocalMicState(true);
      else if (activeGameState) syncMicForGameState(activeGameState);
      renderMenu();
    },
    setMafiaScenario: (k) => { if (MAFIA_SCENARIOS[k]) mafiaScenarioKey = k; }
  };
})();


/* ==========================================================================
   POKER CASINO ENGINE v9 (DESKTOP & MOBILE RESPONSIVE + SAFE START)
   - Never blocks table rendering on mic permission or orientation lock.
   - Only applies landscape rotation on narrow portrait phones (never on PC).
   ========================================================================== */
(function () {
  "use strict";

  const BOT_AVATARS = [
    `<svg viewBox="0 0 64 64" class="lg-bot-svg"><rect width="64" height="64" rx="32" fill="#0f172a"/><circle cx="32" cy="24" r="11" fill="#e2c7a8"/><path d="M14 58c2-12 10-18 18-18s16 6 18 18" fill="#3b82f6"/><path d="M21 20c2-7 19-8 22 1-4-3-17-3-22-1z" fill="#111827"/></svg>`,
    `<svg viewBox="0 0 64 64" class="lg-bot-svg"><rect width="64" height="64" rx="32" fill="#1e1b4b"/><circle cx="32" cy="25" r="10.5" fill="#d6a37b"/><path d="M15 58c2-12 9-18 17-18s15 6 17 18" fill="#a855f7"/><circle cx="28" cy="24" r="1.4" fill="#111"/><circle cx="36" cy="24" r="1.4" fill="#111"/><path d="M28 30q4 3 8 0" stroke="#4a2511" stroke-width="2" fill="none" stroke-linecap="round"/></svg>`,
    `<svg viewBox="0 0 64 64" class="lg-bot-svg"><rect width="64" height="64" rx="32" fill="#022c22"/><circle cx="32" cy="24" r="11" fill="#f1d3b3"/><path d="M14 58c2-12 10-18 18-18s16 6 18 18" fill="#10b981"/><rect x="21" y="21" width="9" height="6" rx="1.5" stroke="#e2e8f0" stroke-width="1.5" fill="none"/><rect x="34" y="21" width="9" height="6" rx="1.5" stroke="#e2e8f0" stroke-width="1.5" fill="none"/><line x1="30" y1="24" x2="34" y2="24" stroke="#e2e8f0" stroke-width="1.5"/></svg>`,
    `<svg viewBox="0 0 64 64" class="lg-bot-svg"><rect width="64" height="64" rx="32" fill="#431407"/><circle cx="32" cy="25" r="10.5" fill="#c68b59"/><path d="M15 58c2-12 9-18 17-18s15 6 17 18" fill="#f59e0b"/><path d="M22 18l10-6 10 6z" fill="#fbbf24"/></svg>`,
    `<svg viewBox="0 0 64 64" class="lg-bot-svg"><rect width="64" height="64" rx="32" fill="#1f1235"/><circle cx="32" cy="25" r="10.5" fill="#e5c1a1"/><path d="M15 58c2-12 9-18 17-18s15 6 17 18" fill="#ec4899"/><path d="M23 32q9 9 18 0" fill="#374151"/></svg>`
  ];

  const MALE_DEALER_SVG = `<svg viewBox="0 0 96 64" class="lg-dealer-svg" aria-label="Dealer"><ellipse cx="48" cy="59" rx="34" ry="8" fill="#18181b" stroke="rgba(251,191,36,0.45)" stroke-width="1.4"/><polygon points="48,43 43,53 48,62 53,53" fill="#fafafa"/><polygon points="48,48 45.5,54 48,61 50.5,54" fill="#dc2626"/><circle cx="48" cy="25" r="13.5" fill="#e6c4a5"/><path d="M34 22c1-11 27-12 28 0-3-4-24-4-28 0z" fill="#18181b"/><circle cx="43.5" cy="25" r="1.5" fill="#18181b"/><circle cx="52.5" cy="25" r="1.5" fill="#18181b"/><path d="M44 31q4 3.5 8 0" stroke="#5c3a21" stroke-width="2" fill="none" stroke-linecap="round"/><rect x="37" y="9" width="22" height="5" rx="2.5" fill="#fbbf24" opacity="0.85"/></svg>`;

  const RANK_VAL = { "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7, "8": 8, "9": 9, "10": 10, "J": 11, "Q": 12, "K": 13, "A": 14 };
  const SUITS = ["♠", "♥", "♦", "♣"];
  const RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];

  let turnTimerId = null;
  let botTimerId = null;
  let lastPokerStateRef = null;
  let localRaiseAmount = 200;
  let pokerVoiceCtx = null;
  let pokerVoiceStream = null;
  let pokerVoiceTimer = null;
  let pokerSpeakingMap = {};
  let pokerLocalMuted = false;
  let pokerMicUnavailable = false;

  const tr = (fa, en) => (window.LostSoundGames?.tr ? window.LostSoundGames.tr(fa, en) : fa);
  const amHost = () => (window.LostSoundGames?.isRoomHost ? window.LostSoundGames.isRoomHost() : true);

  function isMobilePortrait() {
    const isNarrow = window.innerWidth <= 768;
    const isPortrait = window.innerHeight > window.innerWidth;
    return isNarrow && isPortrait;
  }

  function cryptoRandInt(max) {
    if (max <= 1) return 0;
    if (window.crypto?.getRandomValues) {
      const limit = Math.floor(0x100000000 / max) * max;
      const arr = new Uint32Array(1);
      let r = 0, g = 0;
      do { window.crypto.getRandomValues(arr); r = arr[0]; } while (r >= limit && g++ < 16);
      return r % max;
    }
    return Math.floor(Math.random() * max);
  }

  function shuffleDeckCrypto() {
    const d = [];
    for (const s of SUITS) for (const r of RANKS) d.push({ s, r, red: s === "♥" || s === "♦" });
    for (let i = d.length - 1; i > 0; i--) {
      const j = cryptoRandInt(i + 1);
      [d[i], d[j]] = [d[j], d[i]];
    }
    return d;
  }

  function fmtChips(n) {
    const num = Math.max(0, Math.round(Number(n) || 0));
    if (num >= 1000000) return (num / 1000000).toFixed(1).replace(/\.0$/, "") + "M";
    if (num >= 1000) return (num / 1000).toFixed(1).replace(/\.0$/, "") + "K";
    return String(num);
  }

  function esc(v) {
    return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function findParticipantAvatar(userId) {
    const list = Array.isArray(window.liveRoomParticipants) ? window.liveRoomParticipants : [];
    const p = list.find(x => String(x.user_id) === String(userId));
    if (p?.avatar_url) return p.avatar_url;
    if (window.currentUser && String(window.currentUser.id) === String(userId)) {
      return window.currentProfile?.avatar_square_url || window.currentProfile?.avatar_url || "";
    }
    return "";
  }

  function avatarHTML(player) {
    if (player.isBot) return `<div class="lg-pk-avatar">${BOT_AVATARS[(player.botIdx || 0) % BOT_AVATARS.length]}</div>`;
    const url = player.avatar || findParticipantAvatar(player.userId);
    if (url) return `<div class="lg-pk-avatar"><img src="${esc(url)}" alt="${esc(player.name)}" onerror="this.style.display='none'"></div>`;
    const init = (player.name || "P")[0].toUpperCase();
    return `<div class="lg-pk-avatar lg-pk-av-fb">${esc(init)}</div>`;
  }

  function pokerCardHTML(c, hidden, dealDelayMs) {
    const delay = `style="animation-delay:${dealDelayMs || 0}ms"`;
    if (hidden || !c) return `<div class="lg-pk-card back deal-anim" ${delay}><span>LS</span></div>`;
    return `<div class="lg-pk-card ${c.red ? "red" : ""} deal-anim" ${delay}><b>${c.r}</b><span>${c.s}</span></div>`;
  }

  function evaluate5(cards) {
    const vals = cards.map(c => RANK_VAL[c.r]).sort((a, b) => b - a);
    const suits = cards.map(c => c.s);
    const isFlush = suits.every(s => s === suits[0]);
    const counts = {};
    vals.forEach(v => { counts[v] = (counts[v] || 0) + 1; });
    const groups = Object.entries(counts)
      .map(([v, cnt]) => ({ v: Number(v), cnt }))
      .sort((a, b) => (b.cnt - a.cnt) || (b.v - a.v));

    let isStraight = false, straightHigh = 0;
    const uniq = [...new Set(vals)];
    if (uniq.length === 5) {
      if (uniq[0] - uniq[4] === 4) { isStraight = true; straightHigh = uniq[0]; }
      else if (uniq[0] === 14 && uniq[1] === 5 && uniq[4] === 2) { isStraight = true; straightHigh = 5; }
    }

    if (isFlush && isStraight) return { rank: 8, tie: [straightHigh], name: straightHigh === 14 ? tr("رویال فلاش", "Royal Flush") : tr("استریت فلاش", "Straight Flush") };
    if (groups[0].cnt === 4) return { rank: 7, tie: [groups[0].v, groups[1].v], name: tr("پوکر (چهار تایی)", "Four of a Kind") };
    if (groups[0].cnt === 3 && groups[1].cnt === 2) return { rank: 6, tie: [groups[0].v, groups[1].v], name: tr("فول هاوس", "Full House") };
    if (isFlush) return { rank: 5, tie: vals, name: tr("فلاش", "Flush") };
    if (isStraight) return { rank: 4, tie: [straightHigh], name: tr("استریت", "Straight") };
    if (groups[0].cnt === 3) return { rank: 3, tie: [groups[0].v, ...vals.filter(v => v !== groups[0].v)], name: tr("تریپل (ست)", "Three of a Kind") };
    if (groups[0].cnt === 2 && groups[1].cnt === 2) {
      const kicker = vals.find(v => v !== groups[0].v && v !== groups[1].v) || 0;
      return { rank: 2, tie: [groups[0].v, groups[1].v, kicker], name: tr("دو جفت", "Two Pair") };
    }
    if (groups[0].cnt === 2) return { rank: 1, tie: [groups[0].v, ...vals.filter(v => v !== groups[0].v)], name: tr("یک جفت", "One Pair") };
    return { rank: 0, tie: vals, name: tr("کارت بالا", "High Card") };
  }

  function compareScore(a, b) {
    if (a.rank !== b.rank) return a.rank - b.rank;
    const len = Math.max(a.tie.length, b.tie.length);
    for (let i = 0; i < len; i++) {
      const av = a.tie[i] || 0, bv = b.tie[i] || 0;
      if (av !== bv) return av - bv;
    }
    return 0;
  }

  function evaluateBestHand(hole, community) {
    const pool = (hole || []).concat(community || []);
    if (pool.length < 5) {
      const v = pool.map(c => RANK_VAL[c.r]).sort((a, b) => b - a);
      return { rank: v[0] === v[1] ? 1 : 0, tie: v, name: v[0] === v[1] ? tr("یک جفت", "One Pair") : tr("کارت بالا", "High Card") };
    }
    let best = null;
    for (let i = 0; i < pool.length; i++) {
      for (let j = i + 1; j < pool.length; j++) {
        const sub = pool.filter((_, idx) => idx !== i && idx !== j);
        const sc = evaluate5(sub);
        if (!best || compareScore(sc, best) > 0) best = sc;
      }
    }
    return best;
  }

  function computeBotDecision(state, botPlayer) {
    const hole = state.hands[botPlayer.userId] || [];
    const comm = state.community.slice(0, state.revealedCount);
    const toCall = Math.max(0, state.currentBet - (botPlayer.roundBet || 0));
    const r0 = RANK_VAL[hole[0]?.r] || 2;
    const r1 = RANK_VAL[hole[1]?.r] || 2;
    const suited = hole[0]?.s === hole[1]?.s;
    const paired = r0 === r1;
    let strength = (Math.max(r0, r1) / 14) * 0.55 + (paired ? 0.32 : 0) + (suited ? 0.08 : 0);
    if (comm.some(c => RANK_VAL[c.r] === r0 || RANK_VAL[c.r] === r1)) strength += 0.25;

    const isBluff = cryptoRandInt(100) < 18;
    const effective = Math.min(1, strength + (isBluff ? 0.36 : 0));

    if (botPlayer.chips <= toCall && toCall > 0) {
      return effective > 0.42 ? { action: "allin" } : { action: "fold" };
    }
    if (toCall === 0) {
      if (effective > 0.68 && botPlayer.chips >= 200) {
        return { action: "raise", amount: Math.min(botPlayer.chips, 200 + cryptoRandInt(3) * 100) };
      }
      return { action: "check" };
    }
    if (effective < 0.32 && toCall > 100) return { action: "fold" };
    if (effective > 0.78 && botPlayer.chips > toCall + 200 && cryptoRandInt(100) < 45) {
      return { action: "raise", amount: toCall + 200 };
    }
    return { action: "call" };
  }

  function clearPokerTimers() {
    if (turnTimerId) { clearInterval(turnTimerId); turnTimerId = null; }
    if (botTimerId) { clearTimeout(botTimerId); botTimerId = null; }
  }

  function applyResponsiveOrientation() {
    const overlay = document.getElementById("lgOverlay");
    if (!overlay) return;
    if (isMobilePortrait()) {
      overlay.classList.add("lg-landscape-mode");
      try {
        if (screen.orientation && typeof screen.orientation.lock === "function") {
          screen.orientation.lock("landscape").catch(() => {});
        }
      } catch (e) {}
    } else {
      overlay.classList.remove("lg-landscape-mode");
    }
  }

  function unlockPokerLandscape() {
    document.getElementById("lgOverlay")?.classList.remove("lg-landscape-mode");
    try {
      if (screen.orientation && typeof screen.orientation.unlock === "function") {
        screen.orientation.unlock();
      }
    } catch (e) {}
  }

  function setSpeakingIndicator(userId, isSpeaking) {
    if (!userId) return;
    pokerSpeakingMap[String(userId)] = Boolean(isSpeaking);
    document.querySelectorAll(`.lg-pk-seat[data-uid="${String(userId).replace(/"/g, "")}"]`).forEach(el => {
      el.classList.toggle("speaking-live", Boolean(isSpeaking));
    });
  }

  async function startPokerVoiceMeter() {
    if (pokerMicUnavailable) return;
    const myId = window.currentUser?.id ? String(window.currentUser.id) : "";
    if (!myId || pokerVoiceTimer) return;
    try {
      if (!navigator.mediaDevices?.getUserMedia) return;
      pokerVoiceStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      pokerVoiceCtx = new AudioCtx();
      const source = pokerVoiceCtx.createMediaStreamSource(pokerVoiceStream);
      const analyser = pokerVoiceCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      pokerVoiceTimer = setInterval(() => {
        if (pokerLocalMuted) { setSpeakingIndicator(myId, false); return; }
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i];
        const speaking = (sum / data.length) > 16;
        if (Boolean(pokerSpeakingMap[myId]) !== speaking) {
          setSpeakingIndicator(myId, speaking);
          window.dispatchEvent(new CustomEvent("ls-poker-speaking", { detail: { userId: myId, speaking } }));
        }
      }, 180);
    } catch (e) {
      pokerMicUnavailable = true;
    }
  }

  function stopPokerVoiceMeter() {
    if (pokerVoiceTimer) { clearInterval(pokerVoiceTimer); pokerVoiceTimer = null; }
    try { pokerVoiceStream?.getTracks().forEach(t => t.stop()); } catch (e) {}
    try { pokerVoiceCtx?.close(); } catch (e) {}
    pokerVoiceStream = null;
    pokerVoiceCtx = null;
    pokerSpeakingMap = {};
  }

  async function togglePokerMic() {
    pokerLocalMuted = !pokerLocalMuted;
    const myId = window.currentUser?.id ? String(window.currentUser.id) : "";
    if (pokerLocalMuted && myId) setSpeakingIndicator(myId, false);
    try {
      if (window.lkRoomInstance?.localParticipant) {
        await window.lkRoomInstance.localParticipant.setMicrophoneEnabled(!pokerLocalMuted);
      } else if (window.zegoEngine && window.zegoLocalStream) {
        window.zegoEngine.mutePublishStreamAudio(window.zegoLocalStream, pokerLocalMuted);
      } else if (window.dailyCallFrame) {
        await window.dailyCallFrame.setLocalAudio(!pokerLocalMuted);
      } else if (window.agoraLocalAudioTrack) {
        await window.agoraLocalAudioTrack.setMuted(pokerLocalMuted);
      }
    } catch (e) {}
    if (lastPokerStateRef) renderPokerTable(lastPokerStateRef);
  }

  function advancePokerTurn(state) {
    const alive = state.players.filter(p => !p.folded);
    if (alive.length === 1) {
      const winner = alive[0];
      const winAmt = state.pot;
      winner.chips += winAmt;
      state.pot = 0;
      state.phase = "showdown";
      state.lastAction = `${winner.name} ${tr("برنده شد!", "wins!")}`;
      state.winnerBanner = { winnerId: winner.userId, winnerName: winner.name, handName: tr("انصراف رقبا", "Opponents folded"), amount: winAmt };
      return state;
    }

    const activeBetters = alive.filter(p => !p.allIn);
    const allMatched = activeBetters.length === 0 || activeBetters.every(p => p.acted && (p.roundBet || 0) === state.currentBet);

    if (allMatched) {
      if (state.revealedCount < 5) {
        state.revealedCount = state.revealedCount === 0 ? 3 : Math.min(5, state.revealedCount + 1);
        state.currentBet = 0;
        state.players.forEach(p => { p.roundBet = 0; p.acted = false; });
        const firstIdx = state.players.findIndex(p => !p.folded && !p.allIn);
        state.turnIdx = firstIdx >= 0 ? firstIdx : state.players.findIndex(p => !p.folded);
        state.turnDeadline = Date.now() + 20000;
        state.lastAction = state.revealedCount === 3 ? tr("فلاپ باز شد", "Flop dealt") : (state.revealedCount === 4 ? tr("ترن باز شد", "Turn dealt") : tr("ریور باز شد", "River dealt"));
        return state;
      }

      let bestScore = null, winners = [];
      alive.forEach(p => {
        const sc = evaluateBestHand(state.hands[p.userId] || [], state.community);
        p.showHandName = sc.name;
        if (!bestScore || compareScore(sc, bestScore) > 0) { bestScore = sc; winners = [p]; }
        else if (compareScore(sc, bestScore) === 0) winners.push(p);
      });
      const share = Math.floor(state.pot / Math.max(1, winners.length));
      winners.forEach(w => { w.chips += share; });
      state.pot = 0;
      state.phase = "showdown";
      state.winnerBanner = {
        winnerId: winners[0].userId,
        winnerName: winners.map(w => w.name).join(" & "),
        handName: bestScore?.name || tr("برنده", "Winner"),
        amount: share
      };
      state.lastAction = `${state.winnerBanner.winnerName} • ${state.winnerBanner.handName}`;
      return state;
    }

    let next = (state.turnIdx + 1) % state.players.length;
    let guard = 0;
    while ((state.players[next].folded || state.players[next].allIn) && guard++ < state.players.length) {
      next = (next + 1) % state.players.length;
    }
    state.turnIdx = next;
    state.turnDeadline = Date.now() + 20000;
    return state;
  }

  function applyPokerActionToState(state, actorIdx, action, raiseAdd) {
    const p = state.players[actorIdx];
    if (!p || p.folded) return state;
    const toCall = Math.max(0, state.currentBet - (p.roundBet || 0));

    if (action === "fold") {
      p.folded = true; p.acted = true; p.badgeText = "FOLD";
      state.lastAction = `${p.name} FOLD`;
    } else if (action === "check") {
      p.acted = true; p.badgeText = "CHECK";
      state.lastAction = `${p.name} CHECK`;
    } else if (action === "call") {
      const pay = Math.min(p.chips, toCall);
      p.chips -= pay; p.roundBet = (p.roundBet || 0) + pay; state.pot += pay; p.acted = true;
      if (p.chips === 0) p.allIn = true;
      p.badgeText = p.allIn ? "ALL-IN" : "CALL";
      state.lastAction = `${p.name} ${p.badgeText} (${fmtChips(pay)})`;
    } else if (action === "raise") {
      const extra = Math.max(100, Number(raiseAdd) || 200);
      const totalNeeded = Math.min(p.chips, toCall + extra);
      p.chips -= totalNeeded; p.roundBet = (p.roundBet || 0) + totalNeeded; state.pot += totalNeeded;
      state.currentBet = Math.max(state.currentBet, p.roundBet);
      state.players.forEach(pl => { if (!pl.folded && pl.userId !== p.userId) pl.acted = false; });
      p.acted = true;
      if (p.chips === 0) p.allIn = true;
      p.badgeText = p.allIn ? "ALL-IN" : "RAISE";
      state.lastAction = `${p.name} RAISE (${fmtChips(totalNeeded)})`;
    } else if (action === "allin") {
      const pay = p.chips;
      p.chips = 0; p.roundBet = (p.roundBet || 0) + pay; state.pot += pay;
      if (p.roundBet > state.currentBet) {
        state.currentBet = p.roundBet;
        state.players.forEach(pl => { if (!pl.folded && pl.userId !== p.userId) pl.acted = false; });
      }
      p.acted = true; p.allIn = true; p.badgeText = "ALL-IN";
      state.lastAction = `${p.name} ALL-IN!`;
    }

    return advancePokerTurn(state);
  }

  function pushPokerState(nextState) {
    lastPokerStateRef = nextState;
    window.dispatchEvent(new CustomEvent("ls-poker-broadcast", { detail: nextState }));
    renderPokerTable(nextState);
  }

  function schedulePokerAutomation(state) {
    clearPokerTimers();
    if (!state || state.game !== "poker_v7") return;

    turnTimerId = setInterval(() => {
      if (state.phase === "showdown") { clearInterval(turnTimerId); return; }
      const rem = Math.max(0, Math.ceil((state.turnDeadline - Date.now()) / 1000));
      const el = document.getElementById("lgPkTimerVal");
      if (el) el.textContent = `${rem}s`;
      if (rem <= 0 && amHost()) {
        clearInterval(turnTimerId);
        const cur = state.players[state.turnIdx];
        if (!cur || cur.folded) return;
        const toCall = Math.max(0, state.currentBet - (cur.roundBet || 0));
        pushPokerState(applyPokerActionToState(state, state.turnIdx, toCall === 0 ? "check" : "fold", 0));
      }
    }, 250);

    if (state.phase !== "showdown" && amHost()) {
      const cur = state.players[state.turnIdx];
      if (cur && cur.isBot && !cur.folded) {
        botTimerId = setTimeout(() => {
          const dec = computeBotDecision(state, cur);
          pushPokerState(applyPokerActionToState(state, state.turnIdx, dec.action, dec.amount || 200));
        }, 1150 + cryptoRandInt(900));
      }
    }
  }

  function renderPokerTable(state) {
    const body = document.getElementById("lgBody");
    if (!body || !state) return;
    lastPokerStateRef = state;

    const myId = window.currentUser ? String(window.currentUser.id) : (state.players[0]?.userId || "");
    const curPlayer = state.players[state.turnIdx];
    const isMyTurn = state.phase !== "showdown" && curPlayer && String(curPlayer.userId) === String(myId) && !curPlayer.folded;
    const toCall = curPlayer ? Math.max(0, state.currentBet - (curPlayer.roundBet || 0)) : 0;
    const remSec = Math.max(0, Math.ceil(((state.turnDeadline || Date.now()) - Date.now()) / 1000));

    const myPlayer = state.players.find(p => String(p.userId) === String(myId)) || state.players[0];
    const myHand = state.hands[myPlayer?.userId] || [];
    const maxRaise = Math.max(200, Number(myPlayer?.chips || 2000));

    const seatPositions = ["seat-tl", "seat-tr", "seat-bl", "seat-br", "seat-ml", "seat-mr"];
    const seatsHTML = state.players.map((p, idx) => {
      const isTurn = state.phase !== "showdown" && idx === state.turnIdx;
      const isWin = state.winnerBanner && state.winnerBanner.winnerName.includes(p.name);
      const isSpk = Boolean(pokerSpeakingMap[String(p.userId)]);
      return `
        <div data-uid="${esc(String(p.userId))}" class="lg-pk-seat ${seatPositions[idx % seatPositions.length]} ${isTurn ? "active-turn" : ""} ${p.folded ? "folded" : ""} ${isWin ? "winner-seat" : ""} ${isSpk ? "speaking-live" : ""}">
          <div class="lg-pk-voice-badge"><span></span><span></span><span></span></div>
          ${avatarHTML(p)}
          <div class="lg-pk-seat-meta">
            <div class="lg-pk-seat-name">${esc(p.name)}</div>
            <div class="lg-pk-seat-chips">${fmtChips(p.chips)}</div>
            <div class="lg-pk-seat-badge">${esc(p.badgeText || (p.folded ? "FOLD" : "READY"))}</div>
          </div>
          ${(p.roundBet || 0) > 0 ? `<div class="lg-pk-bet-chip"><span class="lg-chip-dot"></span>${fmtChips(p.roundBet)}</div>` : ""}
        </div>`;
    }).join("");

    const commHTML = [0, 1, 2, 3, 4].map(i => {
      const revealed = i < state.revealedCount;
      return pokerCardHTML(revealed ? state.community[i] : null, !revealed, i * 110);
    }).join("");

    const winnerOverlayHTML = state.winnerBanner ? `
      <div class="lg-pk-winner-banner">
        <div class="lg-pk-win-title">${tr("برنده دست:", "Winner:")} ${esc(state.winnerBanner.winnerName)}</div>
        <div class="lg-pk-win-sub">${esc(state.winnerBanner.handName)} • <strong>+${fmtChips(state.winnerBanner.amount)}</strong></div>
        ${amHost() ? `<button type="button" class="lg-pk-btn raise" onclick="LostSoundPoker.dealNextHand()">${tr("دست بعدی", "Next Hand")}</button>` : `<small>${tr("منتظر میزبان...", "Waiting for host...")}</small>`}
      </div>` : "";

    body.innerHTML = `
      <div class="lg-pk-wrap">
        <div class="lg-pk-topbar">
          <span class="lg-pk-status">${esc(state.lastAction || tr("میز پوکر فعال", "Poker table active"))}</span>
          <span class="lg-pk-timer">⏱ <b id="lgPkTimerVal">${remSec}s</b></span>
        </div>

        <div class="lg-pk-felt">
          <div class="lg-pk-dealer">${MALE_DEALER_SVG}<span>DEALER</span></div>
          <div class="lg-pk-pot-pill"><span class="lg-chip-dot"></span>POT: <b>${fmtChips(state.pot)}</b></div>
          <div class="lg-pk-community">${commHTML}</div>
          ${seatsHTML}
          ${winnerOverlayHTML}
        </div>

        <div class="lg-pk-bottom-dock">
          <div class="lg-pk-my-area">
            <div class="lg-pk-my-cards">
              ${pokerCardHTML(myHand[0], false, 0)}
              ${pokerCardHTML(myHand[1], false, 120)}
            </div>
            <div class="lg-pk-my-info">
              <span>${esc(myPlayer?.name || tr("شما", "You"))}</span>
              <b>${fmtChips(myPlayer?.chips || 0)}</b>
            </div>
          </div>

          <div class="lg-pk-action-stack">
            <div class="lg-pk-raise-bar">
              <span class="lg-pk-raise-lbl">${tr("مقدار ریس:", "Raise:")} <b id="lgPkRaiseVal">${fmtChips(localRaiseAmount)}</b></span>
              <input id="lgPkRaiseSlider" type="range" min="100" max="${maxRaise}" step="100" value="${Math.min(localRaiseAmount, maxRaise)}" oninput="LostSoundPoker.setRaiseAmount(this.value)">
              <div class="lg-pk-quick-bets">
                <button type="button" onclick="LostSoundPoker.setRaisePreset(0.5, ${state.pot || 400})">1/2 POT</button>
                <button type="button" onclick="LostSoundPoker.setRaisePreset(1, ${state.pot || 400})">POT</button>
              </div>
            </div>

            <div class="lg-pk-controls">
              <button type="button" class="lg-pk-btn fold" ${!isMyTurn ? "disabled" : ""} onclick="LostSoundPoker.act('fold')">FOLD</button>
              ${toCall === 0
                ? `<button type="button" class="lg-pk-btn call" ${!isMyTurn ? "disabled" : ""} onclick="LostSoundPoker.act('check')">CHECK</button>`
                : `<button type="button" class="lg-pk-btn call" ${!isMyTurn ? "disabled" : ""} onclick="LostSoundPoker.act('call')">CALL ${fmtChips(toCall)}</button>`
              }
              <button type="button" class="lg-pk-btn raise" ${!isMyTurn ? "disabled" : ""} onclick="LostSoundPoker.act('raise')">RAISE</button>
              <button type="button" class="lg-pk-btn allin" ${!isMyTurn ? "disabled" : ""} onclick="LostSoundPoker.act('allin')">ALL-IN</button>
              <button type="button" class="lg-pk-btn mic ${pokerLocalMuted ? "muted" : ""}" onclick="LostSoundPoker.toggleMic()">${pokerLocalMuted ? "MIC OFF" : "MIC ON"}</button>
              ${amHost() ? `<button type="button" class="lg-btn danger" onclick="LostSoundGames.endGame()">${tr("پایان", "End")}</button>` : `<button type="button" class="lg-btn" onclick="LostSoundGames.closeOverlay()">${tr("بستن", "Hide")}</button>`}
            </div>
          </div>
        </div>
      </div>`;

    schedulePokerAutomation(state);
  }

  function createPokerHand(stagePlayers, includeBots, existingChipsMap) {
    const deck = shuffleDeckCrypto();
    const players = stagePlayers.map((p, i) => {
      const uid = String(p.user_id || p.userId || `p-${i}`);
      const chips = existingChipsMap?.[uid] ?? 2000;
      return {
        userId: uid,
        name: p.display_name || p.name || `Player ${i + 1}`,
        avatar: p.avatar_url || p.avatar || "",
        isBot: false,
        chips: chips > 0 ? chips : 2000,
        roundBet: 0,
        folded: false,
        allIn: false,
        acted: false,
        badgeText: "DEAL"
      };
    });

    const targetSeats = includeBots
      ? Math.max(4, Math.min(6, players.length < 2 ? 4 : players.length))
      : Math.max(2, Math.min(6, players.length));

    let bIdx = 0;
    while (players.length < targetSeats) {
      players.push({
        userId: `pk-bot-${bIdx + 1}-${cryptoRandInt(9000)}`,
        name: `Bot ${bIdx + 1}`,
        avatar: "",
        isBot: true,
        botIdx: bIdx++,
        chips: 2000,
        roundBet: 0,
        folded: false,
        allIn: false,
        acted: false,
        badgeText: "BOT"
      });
    }

    const hands = {};
    players.forEach(p => { hands[p.userId] = [deck.pop(), deck.pop()]; });
    const community = [deck.pop(), deck.pop(), deck.pop(), deck.pop(), deck.pop()];

    const ante = 100;
    let pot = 0;
    players.forEach(p => {
      const pay = Math.min(p.chips, ante);
      p.chips -= pay;
      p.roundBet = pay;
      pot += pay;
    });

    return {
      game: "poker_v7",
      label: tr("پوکر", "Poker"),
      phase: "betting",
      players,
      hands,
      community,
      revealedCount: 3,
      currentBet: ante,
      pot,
      turnIdx: 0,
      turnDeadline: Date.now() + 20000,
      lastAction: tr("دست جدید پخش شد • ۲۰ ثانیه مهلت", "New hand dealt • 20s turn timer"),
      winnerBanner: null
    };
  }

  window.addEventListener("resize", () => {
    if (lastPokerStateRef && document.getElementById("lgOverlay")?.classList.contains("open")) {
      applyResponsiveOrientation();
    }
  });

  window.LostSoundPoker = {
    startFromStage(stagePlayers, includeBots, broadcastFn) {
      window.__lsPokerBroadcastFn = broadcastFn || null;
      const st = createPokerHand(stagePlayers, includeBots, null);
      pushPokerState(st);
      // Defer non-critical device calls so table renders immediately
      setTimeout(() => {
        try { applyResponsiveOrientation(); } catch (e) {}
        try { startPokerVoiceMeter(); } catch (e) {}
      }, 60);
    },
    receiveRemoteState(st) {
      if (!st || st.game !== "poker_v7") return;
      renderPokerTable(st);
      setTimeout(() => {
        try { applyResponsiveOrientation(); } catch (e) {}
        try { startPokerVoiceMeter(); } catch (e) {}
      }, 60);
    },
    setRaiseAmount(val) {
      localRaiseAmount = Math.max(100, Number(val) || 100);
      const el = document.getElementById("lgPkRaiseVal");
      if (el) el.textContent = fmtChips(localRaiseAmount);
    },
    setRaisePreset(factor, pot) {
      const target = Math.max(100, Math.round((Number(pot) || 400) * factor / 100) * 100);
      const slider = document.getElementById("lgPkRaiseSlider");
      const maxVal = slider ? Number(slider.max) : target;
      localRaiseAmount = Math.min(maxVal, target);
      if (slider) slider.value = String(localRaiseAmount);
      const el = document.getElementById("lgPkRaiseVal");
      if (el) el.textContent = fmtChips(localRaiseAmount);
    },
    toggleMic: togglePokerMic,
    setRemoteSpeaking: setSpeakingIndicator,
    act(action) {
      if (!lastPokerStateRef) return;
      pushPokerState(applyPokerActionToState(lastPokerStateRef, lastPokerStateRef.turnIdx, action, localRaiseAmount));
    },
    dealNextHand() {
      if (!lastPokerStateRef || !amHost()) return;
      const chipsMap = {};
      lastPokerStateRef.players.forEach(p => { chipsMap[p.userId] = p.chips; });
      const rawStage = lastPokerStateRef.players.filter(p => !p.isBot).map(p => ({ user_id: p.userId, display_name: p.name, avatar_url: p.avatar }));
      pushPokerState(createPokerHand(rawStage, lastPokerStateRef.players.some(p => p.isBot), chipsMap));
    },
    cleanup() {
      clearPokerTimers();
      stopPokerVoiceMeter();
      unlockPokerLandscape();
    },
    clearTimers: clearPokerTimers
  };

  window.addEventListener("ls-poker-broadcast", (ev) => {
    if (typeof window.__lsPokerBroadcastFn === "function") {
      window.__lsPokerBroadcastFn(ev.detail);
    }
  });
})();
