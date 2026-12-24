/* ==========================================================================
   LOST SOUND — LIVE GAMES MODULE (JS) — PRODUCTION v20 (DOM-FIRST STRICT STAGE + LEXICAL GLOBALS + RECONNECT + LISTENER LOCK + 1-TAP DIAG COPY)
   - Team/Side Waiting Lobby (Hokm 2v2, Mensch 2v2/Solo, Chess, Backgammon, Poker)
   - Supabase Presence + Queued Broadcast + Auto-Retry Invites + Diagnostics
   - Distinct Per-Game Modern Themes (no brown walnut override)
   - Fixed Backgammon checker alignment, exact Bear Off & Bot AI
   - Fixed Hokm staged deal (1-by-1 Ace -> 5 cards -> 4+4 waves) & cleanup
   - Fixed Mensch 2v2 team win (8/8, no teammate capture) & step hop tracking
   - Persian Loader: "ساخته شده توسط استودیو تالس"
   - Independent <audio> music reward (+500 tokens / 60s or finished track)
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
  let activeLobby = null;
  let myTokens = INITIAL_TOKENS;
  let soloBotMode = false;
  let micTurnMode = true;
  let mafiaScenarioKey = "godfather";
  let rngRoundCounter = 0;
  let injectRetryTimer = null;
  let musicWatchHooked = false;
  let lastBadgeLabel = null;
  let hostStateSeq = 0;
  let lastReceivedSeq = -1;
  let lastReceivedMatchId = null;
  let currentMatchId = null;
  let spectateOnly = false;
  let loaderTimer = null;
  let lobbyResendTimer = null;
  let declinedMatchIds = new Set();
  let pendingOutgoingEvents = [];
  let channelStatus = "idle"; // idle | connecting | subscribed | error
  let channelErrorText = "";
  let lastSendResult = "—";
  let lastInviteRecvAt = 0;
  let lastLobbyRecvAt = 0;
  let lastReconnectAttemptMs = 0;
  let lobbyResendCount = 0;
  let cachedAuthUser = null;
  let joinRetryTimer = null;

  function readLiveRoom() {
    if (window.currentLiveRoom) return window.currentLiveRoom;
    try { if (typeof currentLiveRoom !== "undefined" && currentLiveRoom) return currentLiveRoom; } catch (e) {}
    return null;
  }

  function readLiveRoomIdVar() {
    if (window.currentLiveRoomId) return window.currentLiveRoomId;
    try { if (typeof currentLiveRoomId !== "undefined" && currentLiveRoomId) return currentLiveRoomId; } catch (e) {}
    return "";
  }

  function readParticipants() {
    if (Array.isArray(window.liveRoomParticipants)) return window.liveRoomParticipants;
    try { if (typeof liveRoomParticipants !== "undefined" && Array.isArray(liveRoomParticipants)) return liveRoomParticipants; } catch (e) {}
    return [];
  }

  function readCurrentUser() {
    if (window.currentUser?.id) return window.currentUser;
    try { if (typeof currentUser !== "undefined" && currentUser?.id) return currentUser; } catch (e) {}
    return cachedAuthUser || null;
  }

  function readCurrentProfile() {
    if (window.currentProfile) return window.currentProfile;
    try { if (typeof currentProfile !== "undefined" && currentProfile) return currentProfile; } catch (e) {}
    return null;
  }

  function getSupabase() {
    const candidates = [window.supabaseClient, window.sb, window.supabase];
    try { if (typeof supabaseClient !== "undefined") candidates.push(supabaseClient); } catch (e) {}
    try { if (typeof sb !== "undefined") candidates.push(sb); } catch (e) {}
    try { if (typeof supabase !== "undefined") candidates.push(supabase); } catch (e) {}
    for (const c of candidates) {
      if (c && typeof c.channel === "function") return c;
    }
    return null;
  }

  function readSessionFromLocalStorage() {
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i) || "";
        if (!/^sb-.*-auth-token$/i.test(k) && !k.includes("supabase.auth.token")) continue;
        const raw = localStorage.getItem(k);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        const user = parsed?.user || parsed?.currentSession?.user || parsed?.session?.user;
        if (user?.id) return user;
      }
    } catch (e) {}
    return null;
  }

  async function refreshAuthUser() {
    const cu = readCurrentUser();
    if (cu?.id) {
      cachedAuthUser = cu;
      return cachedAuthUser;
    }
    const sb = getSupabase();
    if (sb?.auth?.getSession) {
      try {
        const { data } = await sb.auth.getSession();
        if (data?.session?.user?.id) {
          cachedAuthUser = data.session.user;
          return cachedAuthUser;
        }
      } catch (e) {}
    }
    const lsUser = readSessionFromLocalStorage();
    if (lsUser?.id) cachedAuthUser = lsUser;
    return cachedAuthUser;
  }

  function getRoomHostId() {
    const r = readLiveRoom() || {};
    const direct = String(r.host_user_id || r.host_id || r.created_by || r.owner_id || r.user_id || "");
    if (direct) return direct;
    const list = readParticipants();
    const hostRow = list.find(p => {
      if (!p) return false;
      const role = String(p.role || "").toLowerCase().trim();
      return role === "host" || role === "owner" || role === "creator" || p.is_host === true;
    });
    return hostRow ? String(hostRow.user_id || hostRow.userId || hostRow.profile_id || hostRow.member_id || hostRow.id || "") : "";
  }

  function getRoomId() {
    const r = readLiveRoom() || {};
    const ov = document.getElementById("liveVoiceRoomOverlay");
    const domRid = ov?.getAttribute("data-room-id") || ov?.getAttribute("data-live-room-id") || ov?.getAttribute("data-room") || "";
    const urlRid = (() => {
      try {
        const p = new URLSearchParams(window.location.search);
        return p.get("room") || p.get("room_id") || p.get("live_room_id") || "";
      } catch (e) { return ""; }
    })();
    return String(r.id || r.room_id || r.live_room_id || readLiveRoomIdVar() || domRid || urlRid || "");
  }

  function getMyUserId() {
    const cu = readCurrentUser();
    if (cu?.id) return String(cu.id);
    const cp = readCurrentProfile();
    if (cp?.id) return String(cp.id);
    if (cp?.user_id) return String(cp.user_id);
    if (!cachedAuthUser?.id) {
      const ls = readSessionFromLocalStorage();
      if (ls?.id) cachedAuthUser = ls;
    }
    return cachedAuthUser?.id ? String(cachedAuthUser.id) : "";
  }

  function getMyDisplayName() {
    const uid = getMyUserId();
    const list = readParticipants();
    const me = uid ? list.find(p => String(p.user_id || p.userId || p.profile_id || p.member_id || p.id || "") === uid) : null;
    const u = readCurrentUser();
    const cp = readCurrentProfile();
    return cp?.display_name
      || cp?.username
      || me?.display_name
      || me?.username
      || u?.user_metadata?.display_name
      || u?.user_metadata?.full_name
      || u?.user_metadata?.name
      || u?.user_metadata?.username
      || u?.email?.split("@")[0]
      || tr("بازیکن", "Player");
  }

  function getLang() {
    const candidates = [
      window.currentLang,
      window.appLang,
      window.lsLang,
      document.documentElement.getAttribute("lang"),
      document.body?.getAttribute("data-lang"),
      localStorage.getItem("ls_lang"),
      localStorage.getItem("lang"),
      localStorage.getItem("app_lang"),
      localStorage.getItem("language"),
      localStorage.getItem("i18nextLng")
    ];
    for (const c of candidates) {
      if (!c) continue;
      const s = String(c).toLowerCase().trim();
      if (s.startsWith("fa") || s.startsWith("per") || s.includes("farsi")) return "fa";
      if (s.startsWith("en") || s.includes("eng")) return "en";
    }
    const dir = (document.documentElement.getAttribute("dir") || "").toLowerCase();
    return dir === "ltr" ? "en" : "fa";
  }

  function tr(fa, en) {
    return getLang() === "en" ? en : fa;
  }

  function setOverlayTheme(theme) {
    const ov = document.getElementById("lgOverlay");
    if (!ov) return;
    const t = theme === "poker_v7" ? "poker" : (theme || "menu");
    ov.setAttribute("data-theme", t);
  }

  function refreshHeaderI18n() {
    const overlay = document.getElementById("lgOverlay");
    if (overlay) {
      overlay.style.direction = getLang() === "en" ? "ltr" : "rtl";
    }
    const closeBtn = overlay?.querySelector(".lg-icon-btn span");
    if (closeBtn) closeBtn.textContent = tr("بستن", "Close");
    const hdr = document.getElementById("lgHeaderTitle");
    if (hdr) {
      const label = activeGameState
        ? getGameTitle(activeGameState.game)
        : (activeLobby ? getGameTitle(activeLobby.game) : tr("لایو گیم", "Live Games"));
      hdr.innerHTML = `${ICONS.gamepad}<span>${safeEsc(label)}</span>`;
    }
  }

  function getGameTitle(type) {
    const map = {
      poker: tr("پوکر", "Poker"),
      poker_v7: tr("پوکر", "Poker"),
      hokm: tr("حکم", "Hokm"),
      mensch: tr("منچ", "Mensch (Ludo)"),
      chess: tr("شطرنج", "Chess"),
      backgammon: tr("تخته نرد", "Backgammon"),
      mafia: tr("مافیا", "Mafia")
    };
    return map[type] || tr("لایو گیم", "Live Games");
  }

  const ICONS = {
    gamepad: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="12" x2="10" y2="12"/><line x1="8" y1="10" x2="8" y2="14"/><line x1="15" y1="13" x2="15.01" y2="13"/><line x1="18" y1="11" x2="18.01" y2="11"/><rect x="2" y="6" width="20" height="12" rx="4"/></svg>`,
    coin: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fbbf24" stroke-width="2.2"><circle cx="12" cy="12" r="9" fill="rgba(251,191,36,0.18)"/><path d="M12 7v10M9.5 9.5h5a1.5 1.5 0 0 1 0 3h-5a1.5 1.5 0 0 0 0 3h5"/></svg>`,
    poker: `<svg width="28" height="28" viewBox="0 0 24 24" fill="none"><rect x="3" y="3" width="13" height="18" rx="2.5" fill="rgba(16,185,129,0.18)" stroke="#34d399" stroke-width="1.8"/><rect x="8" y="3" width="13" height="18" rx="2.5" fill="#0f172a" stroke="#e2e8f0" stroke-width="1.8"/><path d="M14.5 9c-1.2 0-2 .9-2 2 0 2 2 3.2 2 3.2s2-1.2 2-3.2c0-1.1-.8-2-2-2z" fill="#ef4444"/></svg>`,
    hokm: `<svg width="28" height="28" viewBox="0 0 24 24" fill="none"><path d="M3 18h18l-1.5-10-4.5 4L12 5l-3 7-4.5-4L3 18z" fill="rgba(16,185,129,0.22)" stroke="#fbbf24" stroke-width="1.9" stroke-linejoin="round"/><line x1="4" y1="21" x2="20" y2="21" stroke="#fbbf24" stroke-width="1.9" stroke-linecap="round"/></svg>`,
    mensch: `<svg width="28" height="28" viewBox="0 0 24 24" fill="none"><rect x="3.5" y="3.5" width="17" height="17" rx="4" fill="rgba(59,130,246,0.2)" stroke="#60a5fa" stroke-width="1.9"/><circle cx="8.5" cy="8.5" r="1.4" fill="#e2e8f0"/><circle cx="15.5" cy="8.5" r="1.4" fill="#e2e8f0"/><circle cx="12" cy="12" r="1.4" fill="#60a5fa"/><circle cx="8.5" cy="15.5" r="1.4" fill="#e2e8f0"/><circle cx="15.5" cy="15.5" r="1.4" fill="#e2e8f0"/></svg>`,
    chess: `<svg width="28" height="28" viewBox="0 0 24 24" fill="none"><path d="M9 20h6M8 17h8l-1-5 2-2-2-3-3 1-2-3-2 3-1 3 2 1-1 5z" fill="rgba(148,163,184,0.22)" stroke="#e2e8f0" stroke-width="1.7" stroke-linejoin="round"/></svg>`,
    backgammon: `<svg width="28" height="28" viewBox="0 0 24 24" fill="none"><rect x="3" y="4" width="18" height="16" rx="2.5" fill="rgba(20,184,166,0.18)" stroke="#2dd4bf" stroke-width="1.7"/><line x1="12" y1="4" x2="12" y2="20" stroke="#99f6e4" stroke-width="1.5"/><path d="M6 4l1.5 6L9 4M15 4l1.5 6L18 4M6 20l1.5-6L9 20M15 20l1.5-6L18 20" fill="#fb7185"/></svg>`,
    mafia: `<svg width="28" height="28" viewBox="0 0 24 24" fill="none"><path d="M4 11h16l-2-5H6l-2 5z" fill="rgba(168,85,247,0.22)" stroke="#c084fc" stroke-width="1.8" stroke-linejoin="round"/><path d="M2 11h20" stroke="#c084fc" stroke-width="1.8" stroke-linecap="round"/><circle cx="9" cy="16" r="2.2" stroke="#e4e4e7" stroke-width="1.6"/><circle cx="15" cy="16" r="2.2" stroke="#e4e4e7" stroke-width="1.6"/><line x1="11.2" y1="16" x2="12.8" y2="16" stroke="#e4e4e7" stroke-width="1.6"/></svg>`,
    mic: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/></svg>`,
    bot: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><rect x="4" y="8" width="16" height="12" rx="3"/><line x1="12" y1="4" x2="12" y2="8"/><circle cx="9" cy="13" r="1.2" fill="currentColor"/><circle cx="15" cy="13" r="1.2" fill="currentColor"/><line x1="9" y1="17" x2="15" y2="17"/></svg>`,
    close: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`
  };

  function safeEsc(v) {
    return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function notify(msg) {
    if (typeof window.toast === "function") window.toast(msg);
    else console.log("[LiveGames]", msg);
  }

  function isRoomHost() {
    const uid = getMyUserId();
    const room = readLiveRoom() || {};
    const hostId = getRoomHostId();

    if (uid && hostId) return uid === hostId;

    const list = readParticipants();
    if (uid && list.length) {
      const me = list.find(p => String(p.user_id || p.userId || p.profile_id || p.member_id || p.id || "") === uid);
      if (me) {
        const r = String(me.role || "").toLowerCase().trim();
        return r === "host" || r === "owner" || r === "creator" || me.is_host === true;
      }
    }

    return !getRoomId() && !room.id && !hostId;
  }

  function showConfirmLeaveModal(onConfirm, customMsg) {
    document.getElementById("lgConfirmLeave")?.remove();
    const m = document.createElement("div");
    m.id = "lgConfirmLeave";
    m.className = "lg-confirm-overlay";
    m.innerHTML = `
      <div class="lg-confirm-card" style="direction:${getLang() === "en" ? "ltr" : "rtl"};">
        <div class="lg-confirm-icon">⚠️</div>
        <h3>${tr("خروج از بازی", "Leave Game")}</h3>
        <p>${safeEsc(customMsg || tr("آیا مطمئن هستید بازی را ترک می‌کنید؟", "Are you sure you want to leave the game?"))}</p>
        <div class="lg-confirm-btns">
          <button type="button" class="lg-btn danger" id="lgConfirmYes">${tr("بله", "Yes")}</button>
          <button type="button" class="lg-btn primary" id="lgConfirmNo">${tr("خیر", "No")}</button>
        </div>
      </div>
    `;
    document.body.appendChild(m);
    m.querySelector("#lgConfirmNo").onclick = () => m.remove();
    m.querySelector("#lgConfirmYes").onclick = () => {
      m.remove();
      if (typeof onConfirm === "function") onConfirm();
    };
  }

  function openRoomTextChat() {
    const ov = document.getElementById("lgOverlay");
    if (ov) ov.classList.remove("open");
    const chatInput = document.querySelector("#liveRoomChatInput, .live-chat-input, [data-live-chat-input]");
    if (chatInput) {
      try { chatInput.focus(); chatInput.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (e) {}
    } else {
      notify(tr("چت متنی روم لایو فعال است.", "Live room text chat is active."));
    }
  }

  function toggleRoomVoiceChat() {
    const micBtn = document.getElementById("liveMicToggleBtn");
    if (micBtn) {
      micBtn.click();
      return;
    }
    window.LostSoundPoker?.toggleMic?.();
  }

  function findRealAvatar(userId) {
    const idStr = String(userId || "");
    if (!idStr) return "";
    const list = readParticipants();
    const p = list.find(x => String(x.user_id || x.userId || x.profile_id || x.member_id || x.id || "") === idStr);
    if (p?.avatar_url) return p.avatar_url;
    if (p?.avatar_square_url) return p.avatar_square_url;
    if (p?.profiles?.avatar_url) return p.profiles.avatar_url;
    if (getMyUserId() && getMyUserId() === idStr) {
      const cp = readCurrentProfile() || {};
      const cu = readCurrentUser();
      if (cp.avatar_square_url) return cp.avatar_square_url;
      if (cp.avatar_url) return cp.avatar_url;
      if (cu?.user_metadata?.avatar_url) return cu.user_metadata.avatar_url;
      if (cu?.user_metadata?.picture) return cu.user_metadata.picture;
    }
    const card = document.querySelector(`[data-live-speaker-card="${idStr}"], [data-live-user-cell="${idStr}"], [data-user-id="${idStr}"], [data-uid="${idStr}"]`);
    return card?.querySelector("img")?.getAttribute("src") || "";
  }

  function isUserMuted(userId) {
    const idStr = String(userId || "");
    const list = readParticipants();
    const p = list.find(x => String(x.user_id || x.userId || x.profile_id || x.member_id || x.id || "") === idStr);
    return Boolean(p?.is_muted);
  }

  function showTallesLoader(gameType, onDone) {
    ensureGameOverlay();
    setOverlayTheme(gameType);
    document.getElementById("lgOverlay")?.classList.add("open");
    if (loaderTimer) { clearInterval(loaderTimer); loaderTimer = null; }
    document.getElementById("lgTallesLoader")?.remove();

    const loader = document.createElement("div");
    loader.id = "lgTallesLoader";
    loader.className = "lg-loader-overlay";
    loader.setAttribute("data-theme", gameType === "poker_v7" ? "poker" : gameType);
    loader.innerHTML = `
      <div class="lg-loader-card">
        <div class="lg-loader-studio">ساخته شده توسط استودیو تالس</div>
        <div class="lg-loader-game">${safeEsc(getGameTitle(gameType))}</div>
        <div class="lg-loader-bar"><div id="lgLoaderFill" class="lg-loader-fill"></div></div>
        <div id="lgLoaderPct" class="lg-loader-pct">0%</div>
      </div>
    `;
    document.body.appendChild(loader);
    let pct = 0;
    loaderTimer = setInterval(() => {
      pct = Math.min(100, pct + 12);
      const fill = document.getElementById("lgLoaderFill");
      const txt = document.getElementById("lgLoaderPct");
      if (fill) fill.style.width = `${pct}%`;
      if (txt) txt.textContent = `${pct}%`;
      if (pct >= 100) {
        clearInterval(loaderTimer);
        loaderTimer = null;
        setTimeout(() => {
          loader.remove();
          if (typeof onDone === "function") onDone();
        }, 120);
      }
    }, 90);
  }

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

  // ---------- TOKENS ----------
  function getMyTokenBalance() {
    const raw = localStorage.getItem(LOCAL_TOKEN_KEY);
    if (raw === null || raw === "") {
      myTokens = INITIAL_TOKENS;
      localStorage.setItem(LOCAL_TOKEN_KEY, String(INITIAL_TOKENS));
      return myTokens;
    }
    const saved = Number(raw);
    if (Number.isFinite(saved) && saved >= 0) myTokens = saved;
    else { myTokens = INITIAL_TOKENS; localStorage.setItem(LOCAL_TOKEN_KEY, String(INITIAL_TOKENS)); }
    return myTokens;
  }

  async function syncTokensFromServer() {
    const sb = getSupabase();
    const uid = getMyUserId();
    if (!uid || !sb) return getMyTokenBalance();
    try {
      const { data } = await sb
        .from("user_game_tokens").select("tokens").eq("user_id", uid).maybeSingle();
      if (data && Number.isFinite(Number(data.tokens))) {
        myTokens = Number(data.tokens);
        localStorage.setItem(LOCAL_TOKEN_KEY, String(myTokens));
      } else {
        await sb.from("user_game_tokens").upsert({
          user_id: uid, tokens: INITIAL_TOKENS, games_played: 0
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
    if (add === 0) return;
    myTokens = Math.max(0, getMyTokenBalance() + add);
    localStorage.setItem(LOCAL_TOKEN_KEY, String(myTokens));
    updateTokenPillUI();
    const sb = getSupabase();
    if (getMyUserId() && sb) {
      try {
        await sb.rpc("apply_game_token_delta", {
          p_delta: add, p_reason: reason || "live_game"
        });
      } catch (e) {}
    }
  }

  async function setMyTokenBalance(nextVal, reason) {
    const target = Math.max(0, Math.round(Number(nextVal) || 0));
    const current = getMyTokenBalance();
    const delta = target - current;
    myTokens = target;
    localStorage.setItem(LOCAL_TOKEN_KEY, String(myTokens));
    updateTokenPillUI();
    const sb = getSupabase();
    if (delta !== 0 && getMyUserId() && sb) {
      try {
        await sb.rpc("apply_game_token_delta", {
          p_delta: delta, p_reason: reason || "live_game_sync"
        });
      } catch (e) {}
    }
  }

  function updateTokenPillUI() {
    const el = document.getElementById("lgTokenCountVal");
    if (el) el.textContent = getMyTokenBalance().toLocaleString();
  }

  // ---------- INDEPENDENT <audio> MUSIC REWARD (+500 / 60s) ----------
  const AUDIO_TRACKER_MAP = new WeakMap();
  let lastAudioListenCountMs = 0;

  function addMusicListenSeconds(secDelta) {
    if (!Number.isFinite(secDelta) || secDelta <= 0) return;
    let accum = Number(localStorage.getItem(MUSIC_ACCUM_KEY) || "0");
    if (!Number.isFinite(accum) || accum < 0) accum = 0;
    accum += Number(secDelta);
    if (accum >= MUSIC_REWARD_SECONDS) {
      const earnedTracks = Math.floor(accum / MUSIC_REWARD_SECONDS);
      accum = accum % MUSIC_REWARD_SECONDS;
      const totalBonus = earnedTracks * MUSIC_REWARD_TOKENS;
      awardTokensForPlay(totalBonus, "music_listen_reward");
      notify(tr(
        `+${totalBonus.toLocaleString()} توکن رایگان برای گوش دادن به موزیک گرفتید!`,
        `+${totalBonus.toLocaleString()} free tokens earned for listening to music!`
      ));
    }
    localStorage.setItem(MUSIC_ACCUM_KEY, String(Number(accum.toFixed(1))));
  }

  function attachAudioListeners() {
    document.querySelectorAll("audio").forEach(audio => {
      if (AUDIO_TRACKER_MAP.has(audio)) return;
      const state = { lastTime: 0, trackPlayed: 0, lastSrc: "" };
      AUDIO_TRACKER_MAP.set(audio, state);

      audio.addEventListener("timeupdate", () => {
        if (audio.paused) return;
        const src = audio.currentSrc || audio.src || "";
        if (src && src !== state.lastSrc) {
          state.lastSrc = src;
          state.lastTime = audio.currentTime || 0;
          state.trackPlayed = 0;
          return;
        }
        const cur = Number(audio.currentTime) || 0;
        const delta = cur - state.lastTime;
        state.lastTime = cur;
        if (delta > 0 && delta <= 4) {
          lastAudioListenCountMs = Date.now();
          state.trackPlayed += delta;
          addMusicListenSeconds(delta);
        }
      });

      audio.addEventListener("ended", () => {
        if (state.trackPlayed >= 15) {
          awardTokensForPlay(MUSIC_REWARD_TOKENS, "music_track_ended_reward");
          notify(tr(
            `+${MUSIC_REWARD_TOKENS.toLocaleString()} توکن رایگان برای شنیدن کامل موزیک گرفتید!`,
            `+${MUSIC_REWARD_TOKENS.toLocaleString()} free tokens earned for finishing the track!`
          ));
        }
        state.trackPlayed = 0;
        state.lastTime = 0;
      });

      audio.addEventListener("seeked", () => {
        state.lastTime = Number(audio.currentTime) || 0;
      });
    });
  }

  function showOutOfTokensModal() {
    ensureGameOverlay();
    document.getElementById("lgOverlay")?.classList.add("open");
    document.getElementById("lgOutOfTokensModal")?.remove();
    const modal = document.createElement("div");
    modal.id = "lgOutOfTokensModal";
    modal.className = "lg-confirm-overlay";
    modal.innerHTML = `
      <div class="lg-confirm-card" style="direction:${getLang() === "en" ? "ltr" : "rtl"};">
        <div class="lg-confirm-icon">🎵</div>
        <h3>${tr("توکن شما تمام شد!", "Out of Tokens!")}</h3>
        <p>${tr("برای ادامه بازی، موزیک گوش بده و به‌ازای هر ۶۰ ثانیه یا پایان هر ترک +۵۰۰ توکن رایگان بگیر. بدون خروج از روم لایو هم می‌توانی داخل روم بمانی و صحبت کنی.", "Listen to music to earn +500 free tokens per 60s or finished track. You can also stay inside the live room and talk.")}</p>
        <div style="display:flex;flex-direction:column;gap:8px;width:100%;">
          <button type="button" id="lgGoMusicBtn" class="lg-btn primary">${tr("گوش دادن به موزیک (+۵۰۰ توکن)", "Listen to Music (+500 Tokens)")}</button>
          <button type="button" id="lgStayRoomBtn" class="lg-btn">${tr("بستن میز و ماندن در روم لایو", "Close Table & Stay in Room")}</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    modal.querySelector("#lgGoMusicBtn").onclick = () => {
      modal.remove();
      forceCloseOverlay();
      const playerBar = document.querySelector(".audio-player, #audioPlayer, [data-view='music'], .mini-player");
      if (playerBar && typeof playerBar.scrollIntoView === "function") {
        playerBar.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      notify(tr("یک موزیک پخش کن تا +۵۰۰ توکن رایگان بگیری!", "Play a track to earn +500 free tokens!"));
    };
    modal.querySelector("#lgStayRoomBtn").onclick = () => {
      modal.remove();
      forceCloseOverlay();
    };
  }

  function hookMusicListenReward() {
    attachAudioListeners();
    if (musicWatchHooked) return;
    if (typeof window.recordWatchActivity !== "function") return;
    musicWatchHooked = true;
    const origRecordWatch = window.recordWatchActivity;
    window.recordWatchActivity = function (secDelta, kind = "listen") {
      try {
        if (kind === "listen" && secDelta && secDelta > 0) {
          if (Date.now() - lastAudioListenCountMs > 3000) {
            addMusicListenSeconds(Number(secDelta));
          }
        }
      } catch (e) {}
      return origRecordWatch.apply(this, arguments);
    };
  }

  async function applyLocalMicState(shouldEnable) {
    const myId = getMyUserId();
    const pList = readParticipants();
    if (pList.length && myId) {
      const me = pList.find(p => String(p.user_id || p.userId || p.profile_id || p.member_id || p.id || "") === myId);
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
    const myId = getMyUserId();
    if (!myId) return;
    const mode = state.micMode || "turn";
    if (mode === "open") return applyLocalMicState(true);
    if (mode === "god") return applyLocalMicState(String(state.godId || "") === myId);
    const cur = state.players?.[state.turnIdx];
    applyLocalMicState(Boolean((cur && String(cur.userId) === myId) || String(state.godId || "") === myId));
  }

  const LISTENER_ROLES = new Set(["listener", "audience", "viewer", "member", "guest", "user", "subscriber", "follower", "spectator"]);
  const STAGE_ROLES = new Set(["host", "owner", "creator", "speaker", "cohost", "co-host", "co_host", "stage", "moderator"]);

  function isExplicitListenerRecord(p, hostId) {
    if (!p) return false;
    const pid = String(p.user_id || p.userId || p.id || "");
    if (hostId && pid && pid === hostId) return false;
    const role = String(p.role || "").toLowerCase().trim();
    if (p.is_host === true || STAGE_ROLES.has(role)) return false;
    if (LISTENER_ROLES.has(role)) return true;
    if (p.is_speaker === false || p.on_stage === false) return true;
    return false;
  }

  function isParticipantOnStage(p, hostId) {
    if (!p) return false;
    const pid = String(p.user_id || p.userId || p.id || "");
    if (hostId && pid && pid === hostId) return true;
    if (isExplicitListenerRecord(p, hostId)) return false;
    const role = String(p.role || "").toLowerCase().trim();
    if (STAGE_ROLES.has(role)) return true;
    if (p.is_host === true || p.is_speaker === true || p.on_stage === true) return true;
    // Intentionally excludes p.can_speak because some schemas set it for audience members
    return false;
  }

  function cleanCardLabel(text) {
    return String(text || "").replace(/[✦★👑🎙🔇•]/g, "").replace(/\s+/g, " ").trim();
  }

  function extractCardInfo(card, list) {
    if (!card) return null;
    const attrs = [
      "data-live-speaker-card",
      "data-live-user-cell",
      "data-user-id",
      "data-uid",
      "data-id",
      "data-speaker-id",
      "data-profile-id"
    ];
    let uid = "";
    for (const a of attrs) {
      const v = card.getAttribute(a);
      if (v && v.trim()) { uid = v.trim(); break; }
    }
    if (!uid) {
      const inner = card.querySelector("[data-live-speaker-card], [data-live-user-cell], [data-user-id], [data-uid]");
      if (inner) {
        for (const a of attrs) {
          const v = inner.getAttribute(a);
          if (v && v.trim()) { uid = v.trim(); break; }
        }
      }
    }
    const footerEl = card.querySelector(".live-speaker-footer, .speaker-name, .name");
    const label = cleanCardLabel(footerEl ? footerEl.textContent : "");
    const domImg = card.querySelector("img")?.getAttribute("src") || "";

    // Match by user id OR exact display_name/username in participants if DOM lacks uid attr
    let matchedRow = null;
    if (uid) {
      matchedRow = list.find(p => String(p.user_id || p.userId || p.profile_id || p.member_id || p.id || "") === uid) || null;
    } else if (label) {
      const low = label.toLowerCase();
      matchedRow = list.find(p => {
        const names = [p.display_name, p.username, p.name, p.profiles?.display_name, p.profiles?.username]
          .filter(Boolean)
          .map(x => cleanCardLabel(x).toLowerCase());
        return names.includes(low);
      }) || null;
      if (matchedRow) {
        uid = String(matchedRow.user_id || matchedRow.userId || matchedRow.profile_id || matchedRow.member_id || matchedRow.id || "");
      }
    }
    return {
      uid: uid || "",
      label: label || matchedRow?.display_name || matchedRow?.username || "Speaker",
      img: domImg || matchedRow?.avatar_url || matchedRow?.avatar_square_url || matchedRow?.profiles?.avatar_url || "",
      row: matchedRow
    };
  }

  function getSpeakersGridCards() {
    const grid = document.getElementById("liveRoomSpeakersGrid");
    if (!grid) return [];
    const cards = grid.querySelectorAll(".live-speaker-card");
    return cards.length ? Array.from(cards) : [];
  }

  function getStagePlayers() {
    const list = readParticipants();
    const hostId = getRoomHostId();
    const seen = new Set();
    const out = [];

    // 1. PRIMARY TRUTH: Visual speakers grid upstairs (#liveRoomSpeakersGrid .live-speaker-card)
    //    This prevents counting audience/listeners downstairs even if participants DB marks everyone as "speaker"!
    const gridCards = getSpeakersGridCards();
    if (gridCards.length > 0) {
      for (const card of gridCards) {
        const info = extractCardInfo(card, list);
        if (!info || !info.uid) continue;
        if (seen.has(info.uid)) continue;
        seen.add(info.uid);
        out.push({
          user_id: info.uid,
          display_name: info.label,
          avatar_url: info.img
        });
      }
      // Ensure host is always included if known
      if (hostId && !seen.has(hostId)) {
        const hr = list.find(p => String(p.user_id || p.userId || p.profile_id || p.member_id || p.id || "") === hostId);
        out.unshift({
          user_id: hostId,
          display_name: hr?.display_name || hr?.username || "Host",
          avatar_url: hr?.avatar_url || hr?.avatar_square_url || findRealAvatar(hostId)
        });
        seen.add(hostId);
      }
      return out;
    }

    // 2. Fallback when speakers grid DOM is absent/empty: strict participants filter
    for (const p of list) {
      if (!isParticipantOnStage(p, hostId)) continue;
      const uid = String(p.user_id || p.userId || p.profile_id || p.member_id || p.id || "");
      if (!uid || seen.has(uid)) continue;
      seen.add(uid);
      out.push({
        user_id: uid,
        display_name: p.display_name || p.username || "Player",
        avatar_url: p.avatar_url || p.avatar_square_url || ""
      });
    }

    return out;
  }

  function amOnStageStrict() {
    if (isRoomHost()) return true;
    const uid = getMyUserId();
    const list = readParticipants();
    const hostId = getRoomHostId();

    // 1. PRIMARY TRUTH: if #liveRoomSpeakersGrid is rendered with cards upstairs, check membership directly
    const gridCards = getSpeakersGridCards();
    if (gridCards.length > 0) {
      const myNameLow = cleanCardLabel(getMyDisplayName()).toLowerCase();
      const generic = new Set(["", "player", "بازیکن", "user", "کاربر", "speaker"]);
      for (const card of gridCards) {
        const info = extractCardInfo(card, list);
        if (!info) continue;
        if (uid && info.uid && info.uid === uid) return true;
        if (!info.uid && myNameLow && !generic.has(myNameLow) && info.label.toLowerCase() === myNameLow) return true;
      }
      return false;
    }

    // 2. Fallback when grid DOM isn't rendered yet: strict participant record check
    if (!uid) return false;
    const me = list.find(p => String(p.user_id || p.userId || p.profile_id || p.member_id || p.id || "") === uid);
    if (me) return isParticipantOnStage(me, hostId);
    return false;
  }

  function amIOnStage() {
    const overlayOpen = Boolean(document.getElementById("liveVoiceRoomOverlay")?.classList.contains("open"));
    if (!overlayOpen) return false;
    return amOnStageStrict();
  }

  // ---------- REALTIME CHANNEL WITH QUEUE & PRESENCE ----------
  function buildDiagPayload() {
    const list = readParticipants();
    const gridCards = getSpeakersGridCards().map(c => extractCardInfo(c, list)).filter(Boolean);
    const room = readLiveRoom() || {};
    return {
      summary: buildDiagSummary(),
      sbFound: Boolean(getSupabase()),
      channelStatus,
      lastSendResult,
      channelErrorText,
      roomId: getRoomId(),
      roomKeys: Object.keys(room),
      hostId: getRoomHostId(),
      myId: getMyUserId(),
      myName: getMyDisplayName(),
      isHost: isRoomHost(),
      onStage: amOnStageStrict(),
      gridCardCount: gridCards.length,
      gridCards: gridCards.map(c => ({ uid: c.uid, label: c.label })),
      participantsCount: list.length,
      participantsSample: list.slice(0, 6).map(p => ({
        user_id: p.user_id || p.userId || p.profile_id || p.id || "",
        role: p.role,
        is_host: p.is_host,
        is_speaker: p.is_speaker,
        on_stage: p.on_stage,
        can_speak: p.can_speak,
        display_name: p.display_name || p.username || p.name || ""
      })),
      hasLobby: Boolean(activeLobby),
      hasGame: Boolean(activeGameState),
      lastInviteRecvAgoSec: lastInviteRecvAt ? Math.round((Date.now() - lastInviteRecvAt) / 1000) : null,
      lastLobbyRecvAgoSec: lastLobbyRecvAt ? Math.round((Date.now() - lastLobbyRecvAt) / 1000) : null
    };
  }

  function copyDiagReport() {
    const txt = JSON.stringify(buildDiagPayload(), null, 2);
    const fallbackPrompt = () => {
      try {
        const ta = document.createElement("textarea");
        ta.value = txt;
        ta.style.cssText = "position:fixed;top:10%;left:5%;width:90%;height:50%;z-index:100999;background:#0f172a;color:#e2e8f0;padding:12px;border-radius:12px;border:2px solid #818cf8;font-size:11px;direction:ltr;";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.textContent = tr("بستن", "Close");
        closeBtn.className = "lg-btn danger";
        closeBtn.style.cssText = "position:fixed;top:calc(60% + 12px);left:50%;transform:translateX(-50%);z-index:101000;";
        closeBtn.onclick = () => { ta.remove(); closeBtn.remove(); };
        document.body.appendChild(closeBtn);
        try { document.execCommand("copy"); notify(tr("گزارش کپی شد!", "Diagnostics copied!")); } catch (e) {}
      } catch (e) {}
    };
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(txt)
        .then(() => notify(tr("گزارش اتصال کپی شد — اینجا بفرستید!", "Diagnostics copied!")))
        .catch(fallbackPrompt);
    } else {
      fallbackPrompt();
    }
  }

  function buildDiagSummary() {
    const uid = getMyUserId() || "EMPTY";
    const hid = getRoomHostId() || "EMPTY";
    const rid = getRoomId() || "EMPTY";
    const roleTxt = isRoomHost()
      ? tr("میزبان", "Host")
      : (amOnStageStrict() ? tr("روی استیج", "On Stage") : tr("شنونده", "Listener"));
    const stageCnt = getStagePlayers().length;
    const gridCnt = getSpeakersGridCards().length;
    const pCnt = readParticipants().length;
    const sbOk = Boolean(getSupabase());
    const rx = lastInviteRecvAt ? `${Math.round((Date.now() - lastInviteRecvAt) / 1000)}s` : (lastLobbyRecvAt ? `lb:${Math.round((Date.now() - lastLobbyRecvAt) / 1000)}s` : "—");
    return `SB:${sbOk ? "OK" : "NO"} | CH:${channelStatus} | TX:${lastSendResult} | RX:${rx} | room:${rid.slice(0, 8)} | me:${uid.slice(0, 6)} | host:${hid.slice(0, 6)} | role:${roleTxt} | stage:${stageCnt}/grid:${gridCnt}/all:${pCnt}`;
  }

  function updateConnPillUI() {
    const el = document.getElementById("lgLobbyConnPill");
    if (el) {
      const cls = channelStatus === "subscribed" ? "ok" : (channelStatus === "connecting" ? "wait" : "err");
      const txt = channelStatus === "subscribed"
        ? tr("متصل آنلاین", "Online")
        : (channelStatus === "connecting"
          ? tr("در حال اتصال...", "Connecting...")
          : tr("خطای اتصال آنلاین", "Realtime Error"));
      el.className = `lg-conn-pill ${cls}`;
      el.textContent = txt;
    }
    const diagEl = document.getElementById("lgDiagStatusBar");
    if (diagEl) {
      diagEl.textContent = buildDiagSummary() + (channelErrorText ? ` | ${channelErrorText}` : "");
    }
  }

  function flushPendingEvents() {
    if (!gameChannel || channelStatus !== "subscribed") return;
    const queued = pendingOutgoingEvents.splice(0, pendingOutgoingEvents.length);
    queued.forEach(({ event, payload }) => sendChannelEvent(event, payload));
  }

  function sendChannelEvent(event, payload) {
    if (!gameChannel) {
      const rid = getRoomId();
      if (rid) setupGameChannel(rid);
    }
    if (!gameChannel || channelStatus !== "subscribed") {
      lastSendResult = "queued";
      if (pendingOutgoingEvents.length < 30) {
        pendingOutgoingEvents.push({ event, payload });
      }
      updateConnPillUI();
      return;
    }
    gameChannel.send({ type: "broadcast", event, payload }).then((res) => {
      lastSendResult = typeof res === "string" ? res : (res?.status || "sent");
      if (lastSendResult && lastSendResult !== "ok" && lastSendResult !== "sent") {
        console.warn("[LiveGames] broadcast result:", event, res);
        channelErrorText = `send(${event}): ${lastSendResult}`;
      }
      updateConnPillUI();
    }).catch((err) => {
      lastSendResult = "err";
      channelErrorText = err?.message || String(err);
      console.warn("[LiveGames] send error:", event, err);
      updateConnPillUI();
    });
  }

  function trackPresenceState() {
    if (!gameChannel || channelStatus !== "subscribed") return;
    try {
      gameChannel.track({
        user_id: getMyUserId() || "anon",
        name: getMyDisplayName(),
        is_host: isRoomHost(),
        lobby: isRoomHost() ? activeLobby : null,
        active_match_id: isRoomHost() && activeGameState ? activeGameState.matchId : null,
        active_game: isRoomHost() && activeGameState ? activeGameState.game : null,
        ts: Date.now()
      }).catch(() => {});
    } catch (e) {}
  }

  function handlePresenceSync() {
    if (!gameChannel || isRoomHost()) return;
    try {
      const pres = gameChannel.presenceState ? gameChannel.presenceState() : {};
      let hostEntry = null;
      Object.values(pres).forEach(arr => {
        (arr || []).forEach(item => {
          if (item && item.is_host) hostEntry = item;
        });
      });
      if (!hostEntry) return;
      if (hostEntry.lobby && hostEntry.lobby.matchId) {
        const incoming = hostEntry.lobby;
        if (!activeGameState && (!activeLobby || incoming.matchId !== activeLobby.matchId || (incoming.seq || 0) >= (activeLobby.seq || 0))) {
          const myUid = getMyUserId();
          const alreadyIn = myUid && (incoming.members || []).some(m => String(m.userId) === myUid);
          const inTargets = Array.isArray(incoming.targetIds) && myUid && incoming.targetIds.includes(myUid);
          const eligible = Boolean(alreadyIn || inTargets || amOnStageStrict());
          if (!eligible) return;
          activeLobby = incoming;
          if (alreadyIn && document.getElementById("lgOverlay")?.classList.contains("open")) {
            renderLobby();
          } else if (!alreadyIn && (!incoming.hostId || myUid !== String(incoming.hostId)) && !declinedMatchIds.has(incoming.matchId)) {
            showStageInvitePopup({
              game: incoming.game,
              hostName: incoming.hostName,
              hostId: incoming.hostId,
              matchId: incoming.matchId
            });
          }
        }
      } else if (hostEntry.active_match_id && (!activeGameState || activeGameState.matchId !== hostEntry.active_match_id)) {
        sendChannelEvent("game_sync_req", { userId: getMyUserId() });
      }
    } catch (e) {}
  }

  function setupGameChannel(roomId) {
    const sb = getSupabase();
    if (!sb) {
      channelStatus = "error";
      channelErrorText = tr("کلاینت Supabase در صفحه پیدا نشد.", "Supabase client not found on page.");
      updateConnPillUI();
      return;
    }
    if (!roomId) {
      channelStatus = "error";
      channelErrorText = tr("آی‌دی روم لایو هنوز دریافت نشده است.", "Live room ID not available yet.");
      updateConnPillUI();
      return;
    }
    if (gameChannel && gameChannel.__lsRoomId === roomId) {
      if (channelStatus !== "error") return;
      if (Date.now() - lastReconnectAttemptMs < 4000) return;
    }
    lastReconnectAttemptMs = Date.now();
    if (gameChannel) {
      try { sb.removeChannel(gameChannel); } catch (e) {}
      gameChannel = null;
      activeGameState = null;
      activeLobby = null;
      lastReceivedSeq = -1;
      lastReceivedMatchId = null;
      currentMatchId = null;
      spectateOnly = false;
      declinedMatchIds.clear();
      pendingOutgoingEvents = [];
      if (lobbyResendTimer) { clearInterval(lobbyResendTimer); lobbyResendTimer = null; }
      if (joinRetryTimer) { clearTimeout(joinRetryTimer); joinRetryTimer = null; }
      document.getElementById("lgInvitePopup")?.remove();
    }

    channelStatus = "connecting";
    channelErrorText = "";
    updateConnPillUI();

    const pKey = getMyUserId() || `anon-${randomInt(999999)}`;
    gameChannel = sb
      .channel(`live-game-${roomId}`, { config: { broadcast: { self: false, ack: true }, presence: { key: pKey } } })
      .on("presence", { event: "sync" }, handlePresenceSync)
      .on("broadcast", { event: "game_lobby" }, ({ payload }) => {
        if (!payload) return;
        const incoming = payload.lobby;
        if (!incoming) {
          activeLobby = null;
          document.getElementById("lgInvitePopup")?.remove();
          if (document.getElementById("lgOverlay")?.classList.contains("open") && !activeGameState) {
            renderMenu();
          }
          return;
        }
        if (activeLobby && incoming.matchId === activeLobby.matchId && (incoming.seq || 0) < (activeLobby.seq || 0)) {
          return;
        }
        lastLobbyRecvAt = Date.now();
        const myId = getMyUserId();
        const amMember = Boolean(myId && (incoming.members || []).some(m => String(m.userId) === myId));
        const inTargets = Boolean(Array.isArray(incoming.targetIds) && myId && incoming.targetIds.includes(myId));
        const isSelfHost = Boolean(incoming.hostId && myId && String(incoming.hostId) === myId);
        const eligible = Boolean(isRoomHost() || isSelfHost || amMember || inTargets || amOnStageStrict());
        if (!eligible) {
          updateConnPillUI();
          return;
        }
        activeLobby = incoming;
        if (amMember && document.getElementById("lgOverlay")?.classList.contains("open") && !activeGameState) {
          renderLobby();
        } else if (!amMember && !isRoomHost() && !isSelfHost && !declinedMatchIds.has(incoming.matchId) && !activeGameState) {
          showStageInvitePopup({
            game: incoming.game,
            hostName: incoming.hostName,
            hostId: incoming.hostId,
            matchId: incoming.matchId
          });
        }
        updateConnPillUI();
      })
      .on("broadcast", { event: "lobby_join" }, ({ payload }) => {
        if (!isRoomHost() || !activeLobby || !payload || !payload.userId) return;
        if (payload.matchId && payload.matchId !== activeLobby.matchId) return;
        const uid = String(payload.userId);
        const existing = activeLobby.members.find(m => String(m.userId) === uid);
        if (!existing) {
          const cap = activeLobby.game === "hokm" || (activeLobby.game === "mensch" && activeLobby.teamMode) ? 2
            : (activeLobby.game === "chess" || activeLobby.game === "backgammon" ? 1 : 6);
          const countA = activeLobby.members.filter(m => m.side === "A").length;
          const countB = activeLobby.members.filter(m => m.side === "B").length;
          let autoSide = "A";
          if (activeLobby.game !== "poker") {
            autoSide = countB < countA && countB < cap ? "B" : (countA < cap ? "A" : "B");
          }
          activeLobby.members.push({
            userId: uid,
            name: payload.name || tr("بازیکن", "Player"),
            avatar: payload.avatar || findRealAvatar(uid),
            tokens: Number.isFinite(Number(payload.tokens)) ? Number(payload.tokens) : INITIAL_TOKENS,
            side: payload.side || autoSide,
            isHost: false
          });
        } else if (payload.side) {
          existing.side = payload.side;
        }
        broadcastLobby();
        if (document.getElementById("lgOverlay")?.classList.contains("open")) renderLobby();
      })
      .on("broadcast", { event: "lobby_pick_side" }, ({ payload }) => {
        if (!isRoomHost() || !activeLobby || !payload || !payload.userId) return;
        if (payload.matchId && payload.matchId !== activeLobby.matchId) return;
        const m = activeLobby.members.find(x => String(x.userId) === String(payload.userId));
        if (!m) return;
        const cap = (activeLobby.game === "hokm" || (activeLobby.game === "mensch" && activeLobby.teamMode)) ? 2
          : (activeLobby.game === "chess" || activeLobby.game === "backgammon" ? 1 : 6);
        const targetCount = activeLobby.members.filter(x => x.side === payload.side && x.userId !== m.userId).length;
        if (targetCount >= cap) return;
        m.side = payload.side;
        broadcastLobby();
        if (document.getElementById("lgOverlay")?.classList.contains("open")) renderLobby();
      })
      .on("broadcast", { event: "lobby_leave" }, ({ payload }) => {
        if (!isRoomHost() || !activeLobby || !payload || !payload.userId) return;
        activeLobby.members = activeLobby.members.filter(x => String(x.userId) !== String(payload.userId));
        broadcastLobby();
        if (document.getElementById("lgOverlay")?.classList.contains("open")) renderLobby();
      })
      .on("broadcast", { event: "game_launch" }, ({ payload }) => {
        if (!payload || !payload.game) return;
        document.getElementById("lgInvitePopup")?.remove();
        const myId = getMyUserId();
        const isParticipant = Array.isArray(payload.playerIds) && myId && payload.playerIds.includes(myId);
        if (isParticipant) {
          spectateOnly = false;
          activeLobby = null;
          showTallesLoader(payload.game, () => {
            sendChannelEvent("game_sync_req", { userId: myId });
            if (activeGameState) {
              ensureGameOverlay();
              document.getElementById("lgOverlay")?.classList.add("open");
              renderActiveGame();
            }
          });
        }
      })
      .on("broadcast", { event: "game_state" }, ({ payload }) => {
        if (!payload) return;
        const incoming = payload.state;
        if (!incoming) {
          activeGameState = null;
          lastReceivedSeq = -1;
          lastReceivedMatchId = null;
          setLiveGameBadgeVisible(null);
          if (document.getElementById("lgOverlay")?.classList.contains("open")) {
            cleanupAllGames();
            renderMenu();
          }
          return;
        }
        if (incoming.matchId && incoming.matchId === lastReceivedMatchId && typeof incoming.seq === "number" && incoming.seq <= lastReceivedSeq) {
          return;
        }
        lastReceivedMatchId = incoming.matchId || null;
        lastReceivedSeq = typeof incoming.seq === "number" ? incoming.seq : lastReceivedSeq;
        activeGameState = incoming;
        activeLobby = null;
        setLiveGameBadgeVisible(getGameTitle(activeGameState.game));
        syncMicForGameState(activeGameState);

        if (document.getElementById("lgOverlay")?.classList.contains("open")) {
          renderActiveGame();
        }
      })
      .on("broadcast", { event: "game_invite" }, ({ payload }) => {
        if (!payload) return;
        lastInviteRecvAt = Date.now();
        const myId = getMyUserId();
        if (payload.hostId && myId && String(payload.hostId) === myId) return;
        if (payload.matchId && declinedMatchIds.has(payload.matchId)) return;
        if (activeLobby && activeLobby.matchId === payload.matchId && myId && (activeLobby.members || []).some(m => String(m.userId) === myId)) return;
        if (activeGameState && activeGameState.matchId === payload.matchId) return;
        const inTargets = Array.isArray(payload.targetIds) && myId && payload.targetIds.includes(myId);
        if (inTargets || amOnStageStrict()) {
          showStageInvitePopup(payload);
        }
        updateConnPillUI();
      })
      .on("broadcast", { event: "game_sync_req" }, () => {
        if (!isRoomHost()) return;
        if (activeGameState) sendChannelEvent("game_state", { state: activeGameState });
        else if (activeLobby) sendChannelEvent("game_lobby", { lobby: activeLobby });
      })
      .on("broadcast", { event: "game_suggest" }, ({ payload }) => {
        if (payload) injectSuggestionIntoRoomChat(payload);
      })
      .on("broadcast", { event: "hokm_action_req" }, ({ payload }) => {
        if (payload && isRoomHost() && window.LostSoundHokm?.handleRemoteAction) {
          window.LostSoundHokm.handleRemoteAction(payload);
        }
      })
      .on("broadcast", { event: "mensch_action_req" }, ({ payload }) => {
        if (payload && isRoomHost() && window.LostSoundMensch?.handleRemoteAction) {
          window.LostSoundMensch.handleRemoteAction(payload);
        }
      })
      .on("broadcast", { event: "poker_speaking" }, ({ payload }) => {
        if (payload && window.LostSoundPoker?.setRemoteSpeaking) {
          window.LostSoundPoker.setRemoteSpeaking(payload.userId, payload.speaking);
        }
      })
      .on("broadcast", { event: "poker_action_req" }, ({ payload }) => {
        if (payload && isRoomHost() && window.LostSoundPoker?.handleRemoteAction) {
          window.LostSoundPoker.handleRemoteAction(payload);
        }
      })
      .on("broadcast", { event: "poker_ready_req" }, ({ payload }) => {
        if (payload && isRoomHost() && window.LostSoundPoker?.handleRemoteReady) {
          window.LostSoundPoker.handleRemoteReady(payload.userId);
        }
      })
      .on("broadcast", { event: "poker_join_request" }, ({ payload }) => {
        if (payload && isRoomHost() && window.LostSoundPoker?.handleJoinRequest) {
          window.LostSoundPoker.handleJoinRequest(payload);
        }
      })
      .on("broadcast", { event: "poker_join_response" }, ({ payload }) => {
        if (!payload) return;
        const myId = getMyUserId();
        if (myId && String(payload.userId) === myId) {
          notify(payload.approved
            ? tr("درخواست شما تایید شد! در دست بعدی وارد میز می‌شوید.", "Request approved! You'll join on the next hand.")
            : tr("درخواست ورود شما رد شد.", "Your join request was declined."));
        }
      })
      .on("broadcast", { event: "chess_action_req" }, ({ payload }) => {
        if (payload && isRoomHost() && window.LostSoundChess?.handleRemoteAction) {
          window.LostSoundChess.handleRemoteAction(payload);
        }
      })
      .on("broadcast", { event: "backgammon_action_req" }, ({ payload }) => {
        if (payload && isRoomHost() && window.LostSoundBackgammon?.handleRemoteAction) {
          window.LostSoundBackgammon.handleRemoteAction(payload);
        }
      })
      .subscribe((status, err) => {
        if (status === "SUBSCRIBED") {
          channelStatus = "subscribed";
          channelErrorText = "";
          flushPendingEvents();
          trackPresenceState();
          if (!isRoomHost()) {
            setTimeout(() => sendChannelEvent("game_sync_req", { userId: getMyUserId() }), 250);
          }
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          channelStatus = "error";
          channelErrorText = err?.message || String(status);
        }
        updateConnPillUI();
      });
    gameChannel.__lsRoomId = roomId;
  }

  function showStageInvitePopup(payload) {
    if (!payload) return;
    const myId = getMyUserId();
    if (payload.hostId && myId && String(payload.hostId) === myId) return;
    if (payload.matchId && declinedMatchIds.has(payload.matchId)) return;
    if (document.getElementById("lgInvitePopup")?.getAttribute("data-match") === String(payload.matchId || "")) return;
    document.getElementById("lgInvitePopup")?.remove();

    const popup = document.createElement("div");
    popup.id = "lgInvitePopup";
    popup.className = "lg-invite-popup";
    popup.setAttribute("data-match", String(payload.matchId || ""));
    popup.innerHTML = `
      <div class="lg-invite-card" style="direction:${getLang() === "en" ? "ltr" : "rtl"};">
        <div class="lg-invite-icon">${ICONS.gamepad}</div>
        <div class="lg-invite-text">
          <strong>${safeEsc(payload.hostName || tr("میزبان", "Host"))}</strong>
          <span>${tr("دعوت به لابی بازی", "invited you to join")} <b>${safeEsc(getGameTitle(payload.game))}</b></span>
        </div>
        <div class="lg-invite-actions">
          <button type="button" class="lg-btn primary" id="lgInviteJoinBtn">${tr("ورود", "Join")}</button>
          <button type="button" class="lg-btn danger" id="lgInviteCloseBtn">✕</button>
        </div>
      </div>
    `;
    document.body.appendChild(popup);
    popup.querySelector("#lgInviteCloseBtn").onclick = () => {
      if (payload.matchId) declinedMatchIds.add(payload.matchId);
      popup.remove();
    };
    popup.querySelector("#lgInviteJoinBtn").onclick = () => {
      popup.remove();
      spectateOnly = false;
      ensureGameOverlay();
      document.getElementById("lgOverlay")?.classList.add("open");
      const uid = getMyUserId() || `guest-${randomInt(99999)}`;
      const joinData = {
        matchId: payload.matchId,
        userId: uid,
        name: getMyDisplayName(),
        avatar: findRealAvatar(uid),
        tokens: getMyTokenBalance()
      };
      sendChannelEvent("lobby_join", joinData);
      if (joinRetryTimer) clearTimeout(joinRetryTimer);
      joinRetryTimer = setTimeout(() => {
        if (activeGameState) return;
        const confirmed = Boolean(activeLobby && activeLobby.matchId === payload.matchId && (activeLobby.members || []).some(m => String(m.userId) === uid));
        if (!confirmed) {
          sendChannelEvent("lobby_join", joinData);
          sendChannelEvent("game_sync_req", { userId: uid });
        }
      }, 1000);
      if (activeLobby && activeLobby.matchId === payload.matchId) {
        if (!activeLobby.members.some(m => String(m.userId) === uid)) {
          activeLobby.members.push({
            userId: uid,
            name: getMyDisplayName(),
            avatar: findRealAvatar(uid),
            tokens: getMyTokenBalance(),
            side: "B",
            isHost: false
          });
        }
        renderLobby();
      } else {
        setOverlayTheme(payload.game);
        const body = document.getElementById("lgBody");
        if (body) {
          body.innerHTML = `<div class="lg-spectate-only"><h3>${tr("در حال اتصال به لابی...", "Joining lobby...")}</h3><p>${tr("لطفاً چند لحظه صبر کنید", "Please wait a moment")}</p></div>`;
        }
      }
      sendChannelEvent("game_sync_req", { userId: uid });
    };
  }

  function injectSuggestionIntoRoomChat(payload) {
    if (!payload) return;
    const chatBox = document.querySelector("#liveRoomChatList, .live-chat-messages, .live-room-chat-list, [data-live-chat]");
    const host = isRoomHost();
    const wrap = document.createElement("div");
    wrap.className = "lg-chat-suggest-item";
    wrap.innerHTML = `
      <span>🎮 <b>${safeEsc(payload.fromName || tr("کاربر", "User"))}</b> ${tr("پیشنهاد بازی", "suggested")} <b>${safeEsc(getGameTitle(payload.game))}</b></span>
      ${host ? `<button type="button" class="lg-btn primary lg-chat-start-btn" onclick="LostSoundGames.startGame('${safeEsc(payload.game)}')">${tr("شروع بازی", "Start")}</button>` : ""}
    `;
    if (chatBox) {
      chatBox.appendChild(wrap);
      chatBox.scrollTop = chatBox.scrollHeight;
    } else {
      const ov = document.getElementById("liveVoiceRoomOverlay") || document.body;
      let stack = document.getElementById("lgSuggestFloatStack");
      if (!stack) {
        stack = document.createElement("div");
        stack.id = "lgSuggestFloatStack";
        stack.className = "lg-suggest-float-stack";
        ov.appendChild(stack);
      }
      stack.appendChild(wrap);
      setTimeout(() => wrap.remove(), 18000);
    }
  }

  // ---------- TEAM / SIDE LOBBY ----------
  function openLobby(type) {
    const rid = getRoomId();
    if (rid) setupGameChannel(rid);
    const hostId = getMyUserId() || `host-${randomInt(99999)}`;
    const matchId = `m-${Date.now()}-${randomInt(99999)}`;
    activeLobby = {
      matchId,
      game: type,
      hostId,
      hostName: getMyDisplayName(),
      teamMode: type === "hokm" || type === "mensch",
      fillBots: true,
      seq: 1,
      members: [{
        userId: hostId,
        name: getMyDisplayName(),
        avatar: findRealAvatar(hostId),
        tokens: getMyTokenBalance(),
        side: "A",
        isHost: true
      }]
    };
    broadcastLobby();
    lobbyResendCount = 0;
    if (lobbyResendTimer) clearInterval(lobbyResendTimer);
    lobbyResendTimer = setInterval(() => {
      if (!activeLobby || !isRoomHost() || ++lobbyResendCount > 30) {
        clearInterval(lobbyResendTimer);
        lobbyResendTimer = null;
        return;
      }
      const realHostUid = getMyUserId();
      if (realHostUid && String(activeLobby.hostId || "").startsWith("host-")) {
        activeLobby.hostId = realHostUid;
        if (activeLobby.members?.[0]?.isHost) activeLobby.members[0].userId = realHostUid;
      }
      activeLobby.targetIds = getStagePlayers().map(p => String(p.user_id)).filter(id => id && id !== activeLobby.hostId);
      sendChannelEvent("game_lobby", { lobby: activeLobby });
      sendChannelEvent("game_invite", {
        game: activeLobby.game,
        matchId: activeLobby.matchId,
        hostId: activeLobby.hostId,
        hostName: activeLobby.hostName,
        stageOnly: true,
        targetIds: activeLobby.targetIds
      });
    }, 4000);
    renderLobby();
  }

  function broadcastLobby() {
    if (!activeLobby) return;
    activeLobby.seq = (activeLobby.seq || 0) + 1;
    activeLobby.targetIds = getStagePlayers().map(p => String(p.user_id)).filter(id => id && id !== activeLobby.hostId);
    sendChannelEvent("game_lobby", { lobby: activeLobby });
    sendChannelEvent("game_invite", {
      game: activeLobby.game,
      matchId: activeLobby.matchId,
      hostId: activeLobby.hostId,
      hostName: activeLobby.hostName,
      stageOnly: true,
      targetIds: activeLobby.targetIds
    });
    trackPresenceState();
  }

  function pickLobbySide(side) {
    if (!activeLobby) return;
    const myId = getMyUserId();
    if (isRoomHost()) {
      const m = activeLobby.members.find(x => String(x.userId) === myId || x.isHost);
      if (!m) return;
      const cap = (activeLobby.game === "hokm" || (activeLobby.game === "mensch" && activeLobby.teamMode)) ? 2
        : (activeLobby.game === "chess" || activeLobby.game === "backgammon" ? 1 : 6);
      if (activeLobby.members.filter(x => x.side === side && x.userId !== m.userId).length >= cap) {
        return notify(tr("این ساید پر است.", "This side is full."));
      }
      m.side = side;
      broadcastLobby();
      renderLobby();
    } else {
      sendChannelEvent("lobby_pick_side", { matchId: activeLobby.matchId, userId: myId, side });
    }
  }

  function kickLobbyMember(uid) {
    if (!isRoomHost() || !activeLobby) return;
    activeLobby.members = activeLobby.members.filter(m => String(m.userId) !== String(uid) || m.isHost);
    broadcastLobby();
    renderLobby();
  }

  function toggleLobbyTeamMode() {
    if (!isRoomHost() || !activeLobby || activeLobby.game !== "mensch") return;
    activeLobby.teamMode = !activeLobby.teamMode;
    broadcastLobby();
    renderLobby();
  }

  function toggleLobbyBots() {
    if (!isRoomHost() || !activeLobby) return;
    activeLobby.fillBots = !activeLobby.fillBots;
    broadcastLobby();
    renderLobby();
  }

  function cancelLobby() {
    if (lobbyResendTimer) { clearInterval(lobbyResendTimer); lobbyResendTimer = null; }
    activeLobby = null;
    sendChannelEvent("game_lobby", { lobby: null });
    trackPresenceState();
    renderMenu();
  }

  function leaveLobby() {
    if (activeLobby) {
      sendChannelEvent("lobby_leave", { matchId: activeLobby.matchId, userId: getMyUserId() });
      declinedMatchIds.add(activeLobby.matchId);
    }
    activeLobby = null;
    renderMenu();
  }

  function buildOrderedPlayersFromLobby(lb) {
    const toPlayer = (m) => ({
      user_id: String(m.userId),
      display_name: m.name,
      avatar_url: m.avatar || findRealAvatar(m.userId),
      tokens: Number.isFinite(Number(m.tokens)) ? Number(m.tokens) : INITIAL_TOKENS,
      isBot: false
    });
    if (lb.game === "hokm" || (lb.game === "mensch" && lb.teamMode)) {
      const teamA = lb.members.filter(m => m.side === "A").slice(0, 2);
      const teamB = lb.members.filter(m => m.side === "B").slice(0, 2);
      // Partners sit opposite: Team A -> [0, 2], Team B -> [1, 3]
      return [
        teamA[0] ? toPlayer(teamA[0]) : { user_id: `bot-a1-${randomInt(999)}`, display_name: "Bot A1", isBot: true },
        teamB[0] ? toPlayer(teamB[0]) : { user_id: `bot-b1-${randomInt(999)}`, display_name: "Bot B1", isBot: true },
        teamA[1] ? toPlayer(teamA[1]) : { user_id: `bot-a2-${randomInt(999)}`, display_name: "Bot A2", isBot: true },
        teamB[1] ? toPlayer(teamB[1]) : { user_id: `bot-b2-${randomInt(999)}`, display_name: "Bot B2", isBot: true }
      ];
    }
    if (lb.game === "chess" || lb.game === "backgammon") {
      const w = lb.members.find(m => m.side === "A");
      const b = lb.members.find(m => m.side === "B");
      return [
        w ? toPlayer(w) : { user_id: `bot-w-${randomInt(999)}`, display_name: "Bot 1", isBot: true },
        b ? toPlayer(b) : { user_id: `bot-b-${randomInt(999)}`, display_name: "Bot 2", isBot: true }
      ];
    }
    return lb.members.map(toPlayer);
  }

  function launchFromLobby() {
    if (!isRoomHost() || !activeLobby) return;
    const lb = activeLobby;
    if (lb.game === "poker" && getMyTokenBalance() < 100) {
      showOutOfTokensModal();
      return;
    }

    if (lobbyResendTimer) { clearInterval(lobbyResendTimer); lobbyResendTimer = null; }
    const orderedPlayers = buildOrderedPlayersFromLobby(lb);
    const useBots = Boolean(lb.fillBots || orderedPlayers.some(p => p.isBot) || orderedPlayers.length < 2);
    const playerIds = lb.members.map(m => String(m.userId));
    const type = lb.game;
    const teamMode = Boolean(lb.teamMode);
    currentMatchId = lb.matchId;
    hostStateSeq = 0;
    activeLobby = null;
    sendChannelEvent("game_lobby", { lobby: null });
    sendChannelEvent("game_launch", { game: type, matchId: currentMatchId, playerIds });

    const pushCb = (st) => {
      const stamped = stampState(st);
      activeGameState = stamped;
      setLiveGameBadgeVisible(getGameTitle(type));
      sendChannelEvent("game_state", { state: stamped });
      trackPresenceState();
      refreshHeaderI18n();
    };

    showTallesLoader(type, () => {
      if (type === "poker") {
        if (!window.LostSoundPoker) return notify(tr("موتور پوکر در دسترس نیست.", "Poker engine unavailable."));
        window.LostSoundPoker.startFromStage(orderedPlayers, useBots, pushCb);
      } else if (type === "hokm") {
        if (!window.LostSoundHokm) return notify(tr("موتور حکم در دسترس نیست.", "Hokm engine unavailable."));
        window.LostSoundHokm.startFromStage(orderedPlayers, useBots, pushCb);
        awardTokensForPlay(25, "hokm_start");
      } else if (type === "mensch") {
        if (!window.LostSoundMensch) return notify(tr("موتور منچ در دسترس نیست.", "Mensch engine unavailable."));
        window.LostSoundMensch.startFromStage(orderedPlayers, useBots, pushCb, { teamMode });
        awardTokensForPlay(25, "mensch_start");
      } else if (type === "chess") {
        if (!window.LostSoundChess) return notify(tr("موتور شطرنج در دسترس نیست.", "Chess engine unavailable."));
        window.LostSoundChess.startFromStage(orderedPlayers, useBots, pushCb);
        awardTokensForPlay(25, "chess_start");
      } else if (type === "backgammon") {
        if (!window.LostSoundBackgammon) return notify(tr("موتور تخته نرد در دسترس نیست.", "Backgammon engine unavailable."));
        window.LostSoundBackgammon.startFromStage(orderedPlayers, useBots, pushCb);
        awardTokensForPlay(25, "backgammon_start");
      }
    });
  }

  function renderLobby() {
    if (!activeLobby) return renderMenu();
    ensureGameOverlay();
    setOverlayTheme(activeLobby.game);
    refreshHeaderI18n();
    const body = document.getElementById("lgBody");
    if (!body) return;

    const lb = activeLobby;
    const host = isRoomHost();
    const isTeam = lb.game === "hokm" || (lb.game === "mensch" && lb.teamMode);
    const isDuel = lb.game === "chess" || lb.game === "backgammon";
    const connCls = channelStatus === "subscribed" ? "ok" : (channelStatus === "connecting" ? "wait" : "err");
    const connTxt = channelStatus === "subscribed"
      ? tr("متصل آنلاین", "Online")
      : (channelStatus === "connecting" ? tr("در حال اتصال...", "Connecting...") : tr("خطای اتصال آنلاین", "Realtime Error"));

    const slotHTML = (m, side, emptyLabel) => {
      if (m) {
        const av = m.avatar || findRealAvatar(m.userId);
        return `
          <div class="lg-lobby-slot">
            <div class="lg-lobby-user">
              <div class="lg-lobby-av">${av ? `<img src="${safeEsc(av)}" alt="" onerror="this.remove();">` : safeEsc((m.name || "P")[0].toUpperCase())}</div>
              <span>${safeEsc(m.name)}${m.isHost ? " ★" : ""}</span>
            </div>
            ${host && !m.isHost ? `<button type="button" class="lg-btn danger lg-xs-btn" onclick="LostSoundGames.kickLobbyMember('${safeEsc(m.userId)}')">✕</button>` : ""}
          </div>`;
      }
      return `<div class="lg-lobby-slot empty" onclick="LostSoundGames.pickLobbySide('${side}')">+ ${safeEsc(emptyLabel)}</div>`;
    };

    let sidesHTML = "";
    if (isTeam || isDuel) {
      const cap = isTeam ? 2 : 1;
      const tA = lb.members.filter(m => m.side === "A").slice(0, cap);
      const tB = lb.members.filter(m => m.side === "B").slice(0, cap);
      const titleA = lb.game === "hokm" ? tr("تیم الف (روبه‌روی هم)", "Team A (Partners)")
        : lb.game === "mensch" ? tr("تیم الف (سبز و آبی)", "Team A (Green & Blue)")
        : tr("ساید سفید", "White Side");
      const titleB = lb.game === "hokm" ? tr("تیم ب (روبه‌روی هم)", "Team B (Partners)")
        : lb.game === "mensch" ? tr("تیم ب (زرد و قرمز)", "Team B (Yellow & Red)")
        : tr("ساید سیاه", "Black Side");

      sidesHTML = `
        <div class="lg-lobby-sides">
          <div class="lg-lobby-side side-a">
            <h5>${titleA}</h5>
            ${Array.from({ length: cap }, (_, i) => slotHTML(tA[i], "A", tr("ورود به این ساید", "Join Side A"))).join("")}
          </div>
          <div class="lg-lobby-side side-b">
            <h5>${titleB}</h5>
            ${Array.from({ length: cap }, (_, i) => slotHTML(tB[i], "B", tr("ورود به این ساید", "Join Side B"))).join("")}
          </div>
        </div>`;
    } else {
      sidesHTML = `<div class="lg-lobby-list">${lb.members.map(m => slotHTML(m, "A", "")).join("")}</div>`;
    }

    const diagBox = (channelStatus !== "subscribed" || !getRoomId() || !getSupabase())
      ? `<div class="lg-diag-box">${safeEsc(channelErrorText || tr("در حال برقراری ارتباط با کانال روم...", "Connecting to room channel..."))} • roomId: <code>${safeEsc(getRoomId() || "empty")}</code></div>`
      : "";

    body.innerHTML = `
      <div class="lg-lobby-wrap">
        <div class="lg-lobby-head">
          <h3>${tr("لابی انتظار:", "Waiting Lobby:")} ${safeEsc(getGameTitle(lb.game))}</h3>
          <span id="lgLobbyConnPill" class="lg-conn-pill ${connCls}">${connTxt}</span>
        </div>
        ${diagBox}
        <p class="lg-lobby-sub">${tr("اعضای روی استیج دعوت شدند. هر کس می‌خواهد بازی کند دکمه ورود را بزند و ساید خودش را انتخاب کند.", "Stage members were invited. Click Join and pick your side.")}</p>
        ${host && lb.game === "mensch" ? `
          <button type="button" class="lg-btn" onclick="LostSoundGames.toggleLobbyTeamMode()">
            ${lb.teamMode ? tr("حالت فعلی: تیمی ۲ به ۲ (تغییر به انفرادی)", "Mode: 2v2 Teams (Switch to Solo)") : tr("حالت فعلی: انفرادی (تغییر به تیمی ۲ به ۲)", "Mode: Solo (Switch to 2v2 Teams)")}
          </button>` : ""}
        ${sidesHTML}
        <div class="lg-lobby-actions">
          ${host
            ? `<button type="button" class="lg-btn ${lb.fillBots ? "primary" : ""}" onclick="LostSoundGames.toggleLobbyBots()">${ICONS.bot}<span>${tr("پر کردن جاهای خالی با بات:", "Fill empty with bots:")} ${lb.fillBots ? tr("بله", "ON") : tr("خیر", "OFF")}</span></button>
               <button type="button" class="lg-btn lg-start-cta" onclick="LostSoundGames.launchFromLobby()">${tr("شروع بازی", "Start Game")}</button>
               <button type="button" class="lg-btn danger" onclick="LostSoundGames.cancelLobby()">${tr("لغو", "Cancel")}</button>`
            : `<span class="lg-muted">${tr("در انتظار شروع بازی توسط میزبان...", "Waiting for host to start...")}</span>
               <button type="button" class="lg-btn" onclick="LostSoundGames.leaveLobby()">${tr("خروج از لابی", "Leave Lobby")}</button>`}
        </div>
        <div class="lg-diag-row"><div id="lgDiagStatusBar" class="lg-mini-diag">${safeEsc(buildDiagSummary())}</div><button type="button" class="lg-btn lg-xs-btn" onclick="LostSoundGames.copyDiagReport()">${tr("کپی گزارش", "Copy Diag")}</button></div>
      </div>`;
  }

  function stampState(state) {
    if (!state) return null;
    if (!state.matchId) state.matchId = currentMatchId || `m-${Date.now()}-${randomInt(99999)}`;
    currentMatchId = state.matchId;
    state.seq = ++hostStateSeq;
    return state;
  }

  function ensureGameOverlay() {
    if (document.getElementById("lgOverlay")) return;
    const div = document.createElement("div");
    div.id = "lgOverlay";
    div.className = "lg-overlay";
    div.setAttribute("data-theme", "menu");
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
    cleanupAllGames();
    setOverlayTheme("menu");
    refreshHeaderI18n();

    const body = document.getElementById("lgBody");
    if (!body) return;
    const host = isRoomHost();
    const onStage = amOnStageStrict();
    const stageCount = getStagePlayers().length;

    if (!host && !onStage) {
      body.innerHTML = activeGameState ? `
        <div class="lg-spectate-only">
          <div class="lg-spectate-icon">${ICONS.gamepad}</div>
          <h3>${tr("بازی در حال اجراست:", "Game in progress:")} ${safeEsc(getGameTitle(activeGameState.game))}</h3>
          <p>${tr("اعضای روی استیج در حال بازی هستند. می‌توانید این بازی را به‌صورت زنده تماشا کنید.", "Stage members are currently playing. You can watch this game live.")}</p>
          <button type="button" class="lg-btn primary lg-spectate-btn" onclick="LostSoundGames.spectateActiveGame()">${tr("دیدن گیم", "Watch Game")}</button>
        </div>
        <div class="lg-diag-row"><div id="lgDiagStatusBar" class="lg-mini-diag">${safeEsc(buildDiagSummary())}</div><button type="button" class="lg-btn lg-xs-btn" onclick="LostSoundGames.copyDiagReport()">${tr("کپی گزارش", "Copy Diag")}</button></div>
      ` : `
        <div class="lg-spectate-only">
          <div class="lg-spectate-icon">${ICONS.gamepad}</div>
          <h3>${tr("فقط افراد روی استیج", "Stage Only")}</h3>
          <p>${tr("شما پایین استیج (شنونده) هستید. برای شرکت در بازی باید روی استیج باشید؛ وقتی بازی شروع شود از همین‌جا می‌توانید تماشا کنید.", "You're downstairs as a listener. Only people on stage can join games; you can watch once a game starts.")}</p>
        </div>
        <div class="lg-diag-row"><div id="lgDiagStatusBar" class="lg-mini-diag">${safeEsc(buildDiagSummary())}</div><button type="button" class="lg-btn lg-xs-btn" onclick="LostSoundGames.copyDiagReport()">${tr("کپی گزارش", "Copy Diag")}</button></div>
      `;
      return;
    }

    body.innerHTML = `
      ${!host ? `<div class="lg-spectator-banner">${onStage
        ? tr("شما روی استیج هستید • با زدن روی بازی، پیشنهاد آن در چت روم برای میزبان ارسال می‌شود.", "You're on stage • Tap a game to suggest it to the host in chat.")
        : tr("شما پایین استیج (شنونده) هستید • فقط افراد روی استیج بازی می‌کنند.", "You're a listener • Only people on stage play games.")}</div>` : ""}
      <div class="lg-toolbar">
        <div class="lg-stage-chip">
          <span class="lg-dot"></span>
          <span>${tr("افراد روی استیج:", "On Stage:")} <strong>${stageCount}</strong></span>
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
          <p>${tr("۴ نفره تیمی • لابی ساید", "4 Players • Team Lobby")}</p>
        </div>
        <div class="lg-mode-card mensch" onclick="LostSoundGames.startGame('mensch')">
          <div class="lg-mode-icon">${ICONS.mensch}</div>
          <h4>${getGameTitle("mensch")}</h4>
          <p>${tr("تیمی ۲×۲ یا انفرادی • لابی", "2v2 Teams or Solo • Lobby")}</p>
        </div>
        <div class="lg-mode-card chess" onclick="LostSoundGames.startGame('chess')">
          <div class="lg-mode-icon">${ICONS.chess}</div>
          <h4>${getGameTitle("chess")}</h4>
          <p>${tr("۲ نفره • قوانین کامل و تایمر", "2 Players • Full Rules")}</p>
        </div>
        <div class="lg-mode-card backgammon" onclick="LostSoundGames.startGame('backgammon')">
          <div class="lg-mode-icon">${ICONS.backgammon}</div>
          <h4>${getGameTitle("backgammon")}</h4>
          <p>${tr("۲ نفره • تاس جفت و دابل ×۲", "2 Players • Doubling Cube")}</p>
        </div>
        <div class="lg-mode-card mafia mafia-soon" onclick="LostSoundGames.showMafiaSoon()">
          <span class="lg-soon-badge">${tr("به زودی", "Coming Soon")}</span>
          <div class="lg-mode-icon">${ICONS.mafia}</div>
          <h4>${getGameTitle("mafia")}</h4>
          <p>${tr("در حال آماده‌سازی", "Coming soon")}</p>
        </div>
      </div>
      ${activeLobby ? `<button type="button" class="lg-btn primary lg-resume-btn" onclick="LostSoundGames.renderLobby()">${tr("بازگشت به لابی فعال:", "Return to lobby:")} ${safeEsc(getGameTitle(activeLobby.game))}</button>` : ""}
      ${activeGameState ? `<button type="button" class="lg-btn primary lg-resume-btn" onclick="LostSoundGames.renderActiveGame()">${tr("ادامه بازی فعال:", "Resume active game:")} ${safeEsc(getGameTitle(activeGameState.game))}</button>` : ""}
      <div class="lg-diag-row"><div id="lgDiagStatusBar" class="lg-mini-diag">${safeEsc(buildDiagSummary())}</div><button type="button" class="lg-btn lg-xs-btn" onclick="LostSoundGames.copyDiagReport()">${tr("کپی گزارش", "Copy Diag")}</button></div>
    `;
  }

  function startGame(type) {
    try {
      ensureGameOverlay();
      document.getElementById("lgOverlay")?.classList.add("open");

      if (type === "mafia") {
        notify(tr("بازی مافیا به زودی فعال می‌شود.", "Mafia game is coming soon!"));
        return;
      }

      if (!isRoomHost() && !amOnStageStrict()) {
        if (activeGameState) {
          spectateOnly = true;
          renderMenu();
          return;
        }
        return notify(tr("فقط افراد روی استیج می‌توانند بازی یا پیشنهاد بازی بدهند.", "Only people on stage can start or suggest a game."));
      }
      if (!isRoomHost()) {
        if (activeGameState) { renderActiveGame(); return; }
        if (activeLobby) { renderLobby(); return; }
        const payload = { game: type, fromName: getMyDisplayName(), fromId: getMyUserId() };
        sendChannelEvent("game_suggest", payload);
        injectSuggestionIntoRoomChat(payload);
        notify(tr("پیشنهاد بازی در چت روم برای میزبان ارسال شد.", "Game suggestion sent to host in room chat."));
        return;
      }

      if (type === "poker" && getMyTokenBalance() < 100) {
        showOutOfTokensModal();
        return;
      }

      openLobby(type);
    } catch (err) {
      console.error("[LiveGames] startGame error:", err);
      notify(tr("خطا در شروع بازی: ", "Error starting game: ") + (err?.message || ""));
    }
  }

  function renderActiveGame() {
    try {
      const body = document.getElementById("lgBody");
      if (!body) return;
      if (!activeGameState) {
        if (activeLobby) return renderLobby();
        return renderMenu();
      }
      const s = activeGameState;
      setOverlayTheme(s.game);
      refreshHeaderI18n();
      if (s.game === "poker_v7" && window.LostSoundPoker) return window.LostSoundPoker.receiveRemoteState(s);
      if (s.game === "hokm" && window.LostSoundHokm) return window.LostSoundHokm.receiveRemoteState(s);
      if (s.game === "mensch" && window.LostSoundMensch) return window.LostSoundMensch.receiveRemoteState(s);
      if (s.game === "chess" && window.LostSoundChess) return window.LostSoundChess.receiveRemoteState(s);
      if (s.game === "backgammon" && window.LostSoundBackgammon) return window.LostSoundBackgammon.receiveRemoteState(s);
    } catch (err) {
      console.error("[LiveGames] renderActiveGame error:", err);
      notify(tr("خطا در نمایش بازی.", "Error rendering game."));
    }
  }

  function cleanupAllGames() {
    window.LostSoundPoker?.cleanup?.();
    window.LostSoundHokm?.cleanup?.();
    window.LostSoundMensch?.cleanup?.();
    window.LostSoundChess?.cleanup?.();
    window.LostSoundBackgammon?.cleanup?.();
  }

  function forceEndGame() {
    if (lobbyResendTimer) { clearInterval(lobbyResendTimer); lobbyResendTimer = null; }
    cleanupAllGames();
    activeGameState = null;
    activeLobby = null;
    setLiveGameBadgeVisible(null);
    sendChannelEvent("game_state", { state: null });
    sendChannelEvent("game_lobby", { lobby: null });
    trackPresenceState();
    renderMenu();
  }

  function endGame() {
    if (activeGameState || activeLobby) showConfirmLeaveModal(forceEndGame);
    else forceEndGame();
  }

  function openMenu() {
    ensureGameOverlay();
    syncTokensFromServer();
    hookMusicListenReward();
    refreshHeaderI18n();
    const rid = getRoomId();
    if (rid) setupGameChannel(rid);
    document.getElementById("lgOverlay")?.classList.add("open");
    const canSeeLobby = Boolean(activeLobby && (isRoomHost() || amOnStageStrict() || (activeLobby.members || []).some(m => String(m.userId) === getMyUserId())));
    if (activeGameState) renderActiveGame();
    else if (canSeeLobby) renderLobby();
    else renderMenu();
    refreshAuthUser().then(() => {
      const rid2 = getRoomId();
      if (rid2) setupGameChannel(rid2);
      updateConnPillUI();
      if (!activeGameState && !activeLobby && document.getElementById("lgOverlay")?.classList.contains("open")) {
        renderMenu();
      }
    });
  }

  function forceCloseOverlay() {
    if (isRoomHost() && activeLobby) {
      cancelLobby();
    }
    cleanupAllGames();
    if (!isRoomHost()) {
      spectateOnly = false;
    } else if (!activeGameState) {
      setLiveGameBadgeVisible(null);
    }
    setOverlayTheme("menu");
    const body = document.getElementById("lgBody");
    if (body) body.innerHTML = "";
    document.getElementById("lgOverlay")?.classList.remove("open");
  }

  function closeOverlay() {
    if (activeGameState) {
      showConfirmLeaveModal(() => {
        if (isRoomHost()) forceEndGame();
        forceCloseOverlay();
      });
    } else if (activeLobby) {
      showConfirmLeaveModal(() => {
        if (isRoomHost()) cancelLobby();
        else leaveLobby();
        forceCloseOverlay();
      });
    } else {
      forceCloseOverlay();
    }
  }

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
      refreshAuthUser().then(() => {
        const rid = getRoomId();
        if (rid) setupGameChannel(rid);
        updateConnPillUI();
      });
      if (activeGameState?.game) setLiveGameBadgeVisible(getGameTitle(activeGameState.game));
      if (!injectRetryTimer) {
        injectRetryTimer = setInterval(() => {
          hookMusicListenReward();
          if (!document.getElementById("lgOpenRoomBtn")) injectGameButtonInLiveRoom();
          const curRid = getRoomId();
          if (curRid) setupGameChannel(curRid);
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
        if (overlayObserver) { clearInterval(waitOv); sync(); }
      }, 1500);
    }
    document.addEventListener("DOMContentLoaded", () => { hookMusicListenReward(); sync(); });
    setInterval(() => { try { attachAudioListeners(); } catch (e) {} }, 3000);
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
      setTimeout(() => { injectGameButtonInLiveRoom(); setupGameChannel(roomId || getRoomId()); }, 250);
    };
  }

  window.addEventListener("ls-poker-speaking", (ev) => {
    if (ev.detail) sendChannelEvent("poker_speaking", ev.detail);
  });

  watchLiveRoomOverlay();

  window.LostSoundGames = {
    openMenu,
    closeOverlay,
    startGame,
    renderLobby,
    renderActiveGame,
    pickLobbySide,
    kickLobbyMember,
    toggleLobbyTeamMode,
    toggleLobbyBots,
    launchFromLobby,
    cancelLobby,
    leaveLobby,
    endGame,
    cleanupAllGames,
    refreshHeaderI18n,
    setOverlayTheme,
    findRealAvatar,
    isUserMuted,
    openRoomTextChat,
    toggleRoomVoiceChat,
    showConfirmLeaveModal,
    isSpectating: () => spectateOnly,
    spectateActiveGame: () => {
      spectateOnly = true;
      if (activeGameState) {
        showTallesLoader(activeGameState.game, () => {
          sendChannelEvent("game_sync_req", { userId: getMyUserId() });
          renderActiveGame();
        });
      }
    },
    showMafiaSoon: () => notify(tr("بازی مافیا به زودی فعال می‌شود.", "Mafia game is coming soon!")),
    isRoomHost,
    getMyUserId,
    getRoomId,
    getRoomHostId,
    amOnStageStrict,
    getStagePlayers,
    getMyDisplayName,
    copyDiagReport,
    getDiag: buildDiagPayload,
    tr,
    getLang,
    getGameTitle,
    getMyTokenBalance,
    setMyTokenBalance,
    showOutOfTokensModal,
    awardTokensForPlay,
    sendChannelEvent,
    toggleSoloBotMode: () => { soloBotMode = !soloBotMode; renderMenu(); },
    toggleMicTurnMode: () => {
      micTurnMode = !micTurnMode;
      if (!micTurnMode) applyLocalMicState(true);
      else if (activeGameState) syncMicForGameState(activeGameState);
      renderMenu();
    },
    setMafiaScenario: (k) => { if (["classic","godfather","bazpors","chaos"].includes(k)) mafiaScenarioKey = k; }
  };
})();



/* ==========================================================================
   MENSCH / LUDO ENGINE v18 (ROYAL BLUE THEME + 2v2 TEAM MODE 8/8 + ROLLING DICE + STEP HOP)
   ========================================================================== */
(function () {
  "use strict";

  const OUTER_PATH = [
    [4,0],[4,1],[4,2],[4,3],[4,4],
    [3,4],[2,4],[1,4],[0,4],[0,5],
    [0,6],[1,6],[2,6],[3,6],[4,6],
    [4,7],[4,8],[4,9],[4,10],[5,10],
    [6,10],[6,9],[6,8],[6,7],[6,6],
    [7,6],[8,6],[9,6],[10,6],[10,5],
    [10,4],[9,4],[8,4],[7,4],[6,4],
    [6,3],[6,2],[6,1],[6,0],[5,0]
  ];

  const HOME_COLUMNS = {
    g: [[5,1],[5,2],[5,3],[5,4]],
    y: [[1,5],[2,5],[3,5],[4,5]],
    b: [[5,9],[5,8],[5,7],[5,6]],
    r: [[9,5],[8,5],[7,5],[6,5]]
  };

  const BASE_COORDS = {
    g: [[1,1],[1,2],[2,1],[2,2]],
    y: [[1,8],[1,9],[2,8],[2,9]],
    r: [[8,1],[8,2],[9,1],[9,2]],
    b: [[8,8],[8,9],[9,8],[9,9]]
  };

  const START_INDEX = { g: 0, y: 10, b: 20, r: 30 };
  const SAFE_OUTER_INDICES = new Set([0, 10, 20, 30, 6, 16, 26, 36]);

  const CROWN_SVG = `<svg viewBox="0 0 24 24" class="lg-mn-crown"><path d="M3 17h18l-1.5-9-4.5 4L12 5l-3 7-4.5-4L3 17z" fill="#fff"/></svg>`;
  const DICE_PIPS = {
    1: [[50,50]],
    2: [[28,28],[72,72]],
    3: [[28,28],[50,50],[72,72]],
    4: [[28,28],[72,28],[28,72],[72,72]],
    5: [[28,28],[72,28],[50,50],[28,72],[72,72]],
    6: [[28,24],[72,24],[28,50],[72,50],[28,76],[72,76]]
  };

  let lastState = null;
  let botTimer = null;
  let rollTimer = null;
  let hopTimer = null;
  let lastMoveAnimTs = 0;
  let broadcastCb = null;

  const tr = (fa, en) => (window.LostSoundGames?.tr ? window.LostSoundGames.tr(fa, en) : fa);
  const amHost = () => (window.LostSoundGames?.isRoomHost ? window.LostSoundGames.isRoomHost() : true);
  const getMyId = () => (window.LostSoundGames?.getMyUserId ? window.LostSoundGames.getMyUserId() : (window.currentUser?.id ? String(window.currentUser.id) : ""));

  function cryptoDie() {
    if (window.crypto?.getRandomValues) {
      const a = new Uint32Array(1);
      window.crypto.getRandomValues(a);
      return (a[0] % 6) + 1;
    }
    return Math.floor(Math.random() * 6) + 1;
  }

  function esc(v) {
    return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function clearTimers() {
    if (botTimer) { clearTimeout(botTimer); botTimer = null; }
    if (rollTimer) { clearTimeout(rollTimer); rollTimer = null; }
    if (hopTimer) { clearTimeout(hopTimer); hopTimer = null; }
  }

  function getCoord(color, pos, pieceIdx) {
    if (pos === -1) return BASE_COORDS[color][pieceIdx];
    if (pos >= 0 && pos <= 39) return OUTER_PATH[(START_INDEX[color] + pos) % 40];
    if (pos >= 40 && pos <= 43) return HOME_COLUMNS[color][pos - 40];
    return [5, 5];
  }

  function canMovePiece(player, pieceIdx, die) {
    if (!die) return false;
    const pos = player.pieces[pieceIdx];
    if (pos === 44) return false;
    if (pos === -1) return die === 6;
    return (pos + die) <= 44;
  }

  function getMovableIndices(player, die) {
    const out = [];
    for (let i = 0; i < 4; i++) if (canMovePiece(player, i, die)) out.push(i);
    return out;
  }

  function pushState(st) {
    lastState = st;
    if (typeof broadcastCb === "function") broadcastCb(st);
    else window.LostSoundGames?.sendChannelEvent?.("game_state", { state: st });
    render(st);
  }

  function applyMove(st, playerIdx, pieceIdx) {
    const p = st.players[playerIdx];
    const die = st.dice;
    if (!p || !die || !canMovePiece(p, pieceIdx, die)) return st;

    const oldPos = p.pieces[pieceIdx];
    const newPos = oldPos === -1 ? 0 : oldPos + die;
    let capturedName = "";

    st.lastMove = { playerIdx, pieceIdx, fromPos: oldPos, toPos: newPos, ts: Date.now() };
    p.pieces[pieceIdx] = newPos;

    if (newPos >= 0 && newPos <= 39) {
      const globalIdx = (START_INDEX[p.color] + newPos) % 40;
      if (!SAFE_OUTER_INDICES.has(globalIdx)) {
        st.players.forEach((op, opSeatIdx) => {
          if (op.userId === p.userId) return;
          if (st.teamMode && (opSeatIdx % 2) === (playerIdx % 2)) return; // never capture teammate
          op.pieces.forEach((opPos, opIdx) => {
            if (opPos >= 0 && opPos <= 39) {
              const opGlobal = (START_INDEX[op.color] + opPos) % 40;
              if (opGlobal === globalIdx) {
                op.pieces[opIdx] = -1;
                capturedName = op.name;
              }
            }
          });
        });
      }
    }

    if (st.teamMode) {
      const teamIdx = playerIdx % 2;
      const teamDone = st.players[teamIdx].pieces.filter(x => x === 44).length
        + st.players[teamIdx + 2].pieces.filter(x => x === 44).length;
      if (teamDone === 8) {
        const teamName = teamIdx === 0
          ? tr("تیم الف (سبز و آبی)", "Team A (Green & Blue)")
          : tr("تیم ب (زرد و قرمز)", "Team B (Yellow & Red)");
        st.winner = { name: teamName, teamIdx };
        st.phase = "ended";
        st.dice = null;
        st.awaitingMove = false;
        st.lastNote = tr(`${teamName} هر ۸ مهره را رساند و برنده شد!`, `${teamName} finished all 8 pieces and won!`);
        return st;
      }
    } else {
      const finishedCount = p.pieces.filter(x => x === 44).length;
      if (finishedCount === 4) {
        st.winner = { userId: p.userId, name: p.name, color: p.color };
        st.phase = "ended";
        st.dice = null;
        st.awaitingMove = false;
        st.lastNote = tr(`${p.name} برنده بازی منچ شد!`, `${p.name} won Mensch!`);
        return st;
      }
    }

    if (newPos === 44) st.lastNote = tr(`${p.name} یک مهره را به خانه پایان رساند!`, `${p.name} got a piece home!`);
    else if (capturedName) st.lastNote = tr(`${p.name} مهره ${capturedName} را زد!`, `${p.name} captured ${capturedName}!`);
    else if (oldPos === -1) st.lastNote = tr(`${p.name} با ۶ وارد زمین شد!`, `${p.name} entered with a 6!`);
    else st.lastNote = tr(`${p.name} مهره را ${die} خانه حرکت داد.`, `${p.name} moved ${die} steps.`);

    st.dice = null;
    st.awaitingMove = false;

    if (die === 6) st.lastNote += " " + tr("• جایزه: دوباره تاس بریز!", "• Bonus roll!");
    else st.turnIdx = (st.turnIdx + 1) % st.players.length;
    return st;
  }

  function chooseBotPiece(st, botIdx) {
    const botPlayer = st.players[botIdx];
    const moves = getMovableIndices(botPlayer, st.dice);
    if (!moves.length) return -1;
    let best = moves[0], bestScore = -999;
    moves.forEach(idx => {
      const pos = botPlayer.pieces[idx];
      const next = pos === -1 ? 0 : pos + st.dice;
      let sc = next;
      if (next === 44) sc += 200;
      if (pos === -1) sc += 80;
      if (next >= 0 && next <= 39) {
        const gIdx = (START_INDEX[botPlayer.color] + next) % 40;
        if (SAFE_OUTER_INDICES.has(gIdx)) sc += 30;
        else {
          st.players.forEach((op, opSeatIdx) => {
            if (op.userId === botPlayer.userId) return;
            if (st.teamMode && (opSeatIdx % 2) === (botIdx % 2)) return;
            op.pieces.forEach(opPos => {
              if (opPos >= 0 && opPos <= 39 && ((START_INDEX[op.color] + opPos) % 40) === gIdx) sc += 140;
            });
          });
        }
      }
      if (sc > bestScore) { bestScore = sc; best = idx; }
    });
    return best;
  }

  function scheduleBot(st) {
    if (botTimer) { clearTimeout(botTimer); botTimer = null; }
    if (!amHost() || !st || st.phase === "ended") return;
    const cur = st.players[st.turnIdx];
    if (!cur || !cur.isBot || st.diceRolling) return;

    if (!st.awaitingMove) {
      botTimer = setTimeout(() => rollDiceInternal(true), 850);
    } else {
      botTimer = setTimeout(() => {
        if (!lastState || lastState.phase === "ended") return;
        const idx = chooseBotPiece(lastState, lastState.turnIdx);
        if (idx >= 0) pushState(applyMove(lastState, lastState.turnIdx, idx));
      }, 950);
    }
  }

  function rollDiceInternal(isBotCall = false) {
    if (!lastState || lastState.phase === "ended" || lastState.awaitingMove || lastState.diceRolling) return;
    const cur = lastState.players[lastState.turnIdx];
    const myId = getMyId();
    if (!isBotCall && !cur.isBot && myId && String(cur.userId) !== myId && !window.LostSoundGames?.isSpectating?.()) {
      return;
    }
    if (!amHost() && !isBotCall) {
      window.LostSoundGames?.sendChannelEvent?.("mensch_action_req", { type: "roll", userId: myId });
      return;
    }

    const die = cryptoDie();
    lastState.diceRolling = true;
    pushState(lastState);
    if (rollTimer) clearTimeout(rollTimer);
    rollTimer = setTimeout(() => {
      rollTimer = null;
      if (!lastState || lastState.phase === "ended") return;
      lastState.diceRolling = false;
      lastState.dice = die;
      const curP = lastState.players[lastState.turnIdx];
      const movesAfter = getMovableIndices(curP, die);
      if (movesAfter.length === 0) {
        lastState.lastNote = tr(`${curP.name} تاس ${die} آورد — حرکتی ندارد!`, `${curP.name} rolled ${die} — no moves!`);
        lastState.awaitingMove = false;
        if (die !== 6) lastState.turnIdx = (lastState.turnIdx + 1) % lastState.players.length;
        else lastState.lastNote += " " + tr("• جایزه ۶!", "• Bonus 6!");
      } else {
        lastState.awaitingMove = true;
        lastState.lastNote = tr(`${curP.name} تاس ${die} آورد! یکی از مهره‌های درخشان را بزن.`, `${curP.name} rolled ${die}! Tap a glowing piece.`);
      }
      pushState(lastState);
    }, 520);
  }

  function renderDiceSVG(val) {
    const pips = DICE_PIPS[val] || [];
    if (!pips.length) return `<span class="lg-mn-die-q">?</span>`;
    return `<svg viewBox="0 0 100 100" class="lg-mn-die-svg">${pips.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="10.5" fill="#1e293b"/>`).join("")}</svg>`;
  }

  function render(st) {
    const body = document.getElementById("lgBody");
    if (!body || !st) return;
    lastState = st;
    const cur = st.players[st.turnIdx];
    const myId = getMyId();
    const isSpec = Boolean(window.LostSoundGames?.isSpectating?.());
    const isMyTurn = !isSpec && st.phase !== "ended" && cur && !cur.isBot && (String(cur.userId) === myId || (!myId && st.turnIdx === 0));
    const canRoll = isMyTurn && !st.awaitingMove && !st.diceRolling;
    const movable = (isMyTurn && st.awaitingMove) ? new Set(getMovableIndices(cur, st.dice)) : new Set();

    const homeColLookup = {};
    Object.entries(HOME_COLUMNS).forEach(([col, arr]) => arr.forEach(([r, c]) => { homeColLookup[`${r},${c}`] = col; }));
    const outerLookup = {};
    OUTER_PATH.forEach(([r, c], idx) => { outerLookup[`${r},${c}`] = idx; });

    let gridHTML = "";
    for (let r = 0; r < 11; r++) {
      for (let c = 0; c < 11; c++) {
        const key = `${r},${c}`;
        let cls = "lg-mn-cell";
        let inner = "";
        if (r < 4 && c < 4) cls += " base-g";
        else if (r < 4 && c > 6) cls += " base-y";
        else if (r > 6 && c < 4) cls += " base-r";
        else if (r > 6 && c > 6) cls += " base-b";
        else if (r === 5 && c === 5) cls += " center-finish";
        else if (homeColLookup[key]) cls += ` col-${homeColLookup[key]}`;
        else if (outerLookup[key] !== undefined) {
          const idx = outerLookup[key];
          cls += " track";
          if (idx === START_INDEX.g) cls += " start-g";
          if (idx === START_INDEX.y) cls += " start-y";
          if (idx === START_INDEX.b) cls += " start-b";
          if (idx === START_INDEX.r) cls += " start-r";
          if (SAFE_OUTER_INDICES.has(idx)) {
            cls += " safe-star";
            inner = `<span class="lg-mn-star">★</span>`;
          }
        }
        gridHTML += `<div class="${cls}" data-mr="${r}" data-mc="${c}">${inner}</div>`;
      }
    }

    const teamAScore = st.players[0].pieces.filter(x => x === 44).length + (st.players[2]?.pieces.filter(x => x === 44).length || 0);
    const teamBScore = (st.players[1]?.pieces.filter(x => x === 44).length || 0) + (st.players[3]?.pieces.filter(x => x === 44).length || 0);

    const playerCard = (idx) => {
      const p = st.players[idx];
      if (!p) return "";
      const active = st.phase !== "ended" && st.turnIdx === idx;
      const done = p.pieces.filter(x => x === 44).length;
      const avUrl = !p.isBot ? (p.avatar || window.LostSoundGames?.findRealAvatar?.(p.userId) || "") : "";
      const muted = !p.isBot && window.LostSoundGames?.isUserMuted?.(p.userId);
      const tTag = st.teamMode ? (idx % 2 === 0 ? tr("تیم الف", "A") : tr("تیم ب", "B")) : `${done}/4 ★`;
      return `
        <div class="lg-mn-pcard c-${p.color} ${active ? "active" : ""}">
          <div class="lg-mn-pav c-${p.color}">
            ${avUrl ? `<img src="${esc(avUrl)}" alt="${esc(p.name)}" onerror="this.remove();">` : `<span>${esc((p.name || "P")[0].toUpperCase())}</span>`}
            ${!p.isBot ? `<i class="lg-mini-mic ${muted ? "muted" : "on"}">${muted ? "🔇" : "🎙"}</i>` : ""}
          </div>
          <div class="lg-mn-pmeta">
            <b>${esc(p.name)}</b>
            <small>${tTag} • ${done}/4</small>
          </div>
        </div>`;
    };

    body.innerHTML = `
      <div class="lg-mn-wrap">
        ${st.teamMode ? `<div class="lg-mn-team-bar"><span>${tr("تیم الف (سبز و آبی):", "Team A:")} <b>${teamAScore}/8</b></span><span>${tr("تیم ب (زرد و قرمز):", "Team B:")} <b>${teamBScore}/8</b></span></div>` : ""}
        <div class="lg-mn-top-row">
          ${playerCard(0)}
          <button type="button" class="lg-mn-dice-box ${canRoll ? "can-roll" : ""} ${st.diceRolling ? "rolling" : ""}" ${!canRoll ? "disabled" : ""} onclick="LostSoundMensch.roll()">
            ${renderDiceSVG(st.dice)}
          </button>
          ${playerCard(1)}
        </div>

        <div class="lg-mn-note">${esc(st.lastNote || "")}</div>

        <div class="lg-mn-board-frame">
          <div id="lgMnGrid" class="lg-mn-grid">${gridHTML}</div>
          ${st.winner ? `
            <div class="lg-mn-win-overlay">
              <div class="lg-mn-win-trophy">👑</div>
              <h3>${esc(st.winner.name)}</h3>
              <p>${tr("برنده بازی منچ شد!", "Won the Mensch match!")}</p>
              ${amHost() ? `<button type="button" class="lg-btn primary" onclick="LostSoundMensch.restart()">${tr("بازی دوباره", "Play Again")}</button>` : ""}
            </div>` : ""}
        </div>

        <div class="lg-mn-bot-row">
          ${playerCard(3)}
          <div class="lg-mn-actions">
            ${canRoll ? `<button type="button" class="lg-btn lg-action-gold" onclick="LostSoundMensch.roll()">🎲 ${tr("تاس بریز", "ROLL DICE")}</button>` : `<span class="lg-mn-turn-pill">${st.phase === "ended" ? tr("پایان", "Ended") : `${tr("نوبت:", "Turn:")} ${esc(cur?.name || "")}`}</span>`}
            <button type="button" class="lg-btn lg-voice-btn" onclick="LostSoundGames.toggleRoomVoiceChat()" title="Voice">🎙</button>
            <button type="button" class="lg-btn lg-chat-btn" onclick="LostSoundGames.openRoomTextChat()" title="Chat">💬</button>
            ${amHost() ? `<button type="button" class="lg-btn danger" onclick="LostSoundGames.endGame()">${tr("پایان", "End")}</button>` : ""}
          </div>
          ${playerCard(2)}
        </div>
      </div>`;

    const gridEl = document.getElementById("lgMnGrid");
    if (!gridEl) return;
    st.players.forEach((p, pIdx) => {
      p.pieces.forEach((pos, idx) => {
        if (pos === 44) return;
        const [rr, cc] = getCoord(p.color, pos, idx);
        const cell = gridEl.querySelector(`[data-mr="${rr}"][data-mc="${cc}"]`);
        if (!cell) return;
        const tok = document.createElement("button");
        tok.type = "button";
        tok.setAttribute("data-pseat", String(pIdx));
        tok.setAttribute("data-pidx", String(idx));
        const isMovable = st.turnIdx === pIdx && movable.has(idx);
        tok.className = `lg-mn-token c-${p.color}${isMovable ? " movable" : ""}`;
        tok.innerHTML = CROWN_SVG;
        if (isMovable) {
          tok.onclick = () => {
            if (amHost()) pushState(applyMove(st, pIdx, idx));
            else window.LostSoundGames?.sendChannelEvent?.("mensch_action_req", { type: "move", userId: myId, playerIdx: pIdx, pieceIdx: idx });
          };
        }
        cell.appendChild(tok);
      });
    });

    if (st.lastMove && st.lastMove.ts && st.lastMove.ts !== lastMoveAnimTs) {
      lastMoveAnimTs = st.lastMove.ts;
      const { playerIdx, pieceIdx, fromPos, toPos } = st.lastMove;
      const mp = st.players[playerIdx];
      if (mp && fromPos >= -1 && toPos > fromPos && (toPos - fromPos) <= 12) {
        const realTok = gridEl.querySelector(`.lg-mn-token[data-pseat="${playerIdx}"][data-pidx="${pieceIdx}"]`);
        if (realTok) realTok.style.visibility = "hidden";
        const ghost = document.createElement("div");
        ghost.className = `lg-mn-token c-${mp.color} lg-mn-hop`;
        ghost.innerHTML = CROWN_SVG;
        const steps = fromPos === -1 ? [-1, 0] : Array.from({ length: toPos - fromPos + 1 }, (_, i) => fromPos + i);
        let stepIdx = 0;
        const hop = () => {
          if (stepIdx >= steps.length) {
            ghost.remove();
            if (realTok) realTok.style.visibility = "visible";
            return;
          }
          const curPos = steps[stepIdx];
          if (curPos === 44) {
            ghost.remove();
            if (realTok) realTok.style.visibility = "visible";
            return;
          }
          const [gr, gc] = getCoord(mp.color, curPos, pieceIdx);
          const gcEl = gridEl.querySelector(`[data-mr="${gr}"][data-mc="${gc}"]`);
          if (gcEl) gcEl.appendChild(ghost);
          stepIdx++;
          hopTimer = setTimeout(hop, 165);
        };
        hop();
      }
    }

    scheduleBot(st);
  }

  function buildInitialState(stagePlayers, includeBots, opts) {
    const colors = ["g", "y", "b", "r"];
    const teamMode = Boolean(opts?.teamMode);
    const players = stagePlayers.slice(0, 4).map((p, i) => ({
      userId: String(p.user_id || `p-${i}`),
      name: p.display_name || p.name || `Player ${i + 1}`,
      avatar: p.avatar_url || p.avatar || window.LostSoundGames?.findRealAvatar?.(p.user_id) || "",
      isBot: Boolean(p.isBot),
      color: colors[i],
      pieces: [-1, -1, -1, -1]
    }));
    let b = 1;
    while (players.length < 4 && (includeBots || teamMode || players.length < 2)) {
      const idx = players.length;
      players.push({
        userId: `mn-bot-${b}`,
        name: `Bot ${b}`,
        isBot: true,
        color: colors[idx],
        pieces: [-1, -1, -1, -1]
      });
      b++;
    }
    return {
      game: "mensch",
      phase: "playing",
      teamMode,
      players,
      turnIdx: 0,
      dice: null,
      diceRolling: false,
      awaitingMove: false,
      winner: null,
      lastNote: teamMode
        ? tr("حالت تیمی ۲ به ۲ • سبز و آبی هم‌تیمی، زرد و قرمز هم‌تیمی!", "2v2 Teams • Green & Blue vs Yellow & Red!")
        : tr("برای ورود مهره به زمین باید ۶ بیاورید!", "Roll a 6 to bring a piece onto the board!")
    };
  }

  window.LostSoundMensch = {
    startFromStage(stagePlayers, includeBots, cb, opts) {
      broadcastCb = cb || null;
      lastMoveAnimTs = 0;
      pushState(buildInitialState(stagePlayers, includeBots, opts));
    },
    receiveRemoteState(st) {
      if (!st || st.game !== "mensch") return;
      render(st);
    },
    roll() { rollDiceInternal(false); },
    handleRemoteAction(payload) {
      if (!amHost() || !lastState || !payload) return;
      const cur = lastState.players[lastState.turnIdx];
      if (!cur || String(cur.userId) !== String(payload.userId)) return;
      if (payload.type === "roll") rollDiceInternal(true);
      else if (payload.type === "move") pushState(applyMove(lastState, lastState.turnIdx, payload.pieceIdx));
    },
    restart() {
      if (!lastState || !amHost()) return;
      const raw = lastState.players.map(p => ({ user_id: p.userId, display_name: p.name, avatar_url: p.avatar, isBot: p.isBot }));
      lastMoveAnimTs = 0;
      pushState(buildInitialState(raw, true, { teamMode: lastState.teamMode }));
    },
    cleanup() {
      clearTimers();
      lastState = null;
    }
  };
})();



/* ==========================================================================
   HOKM ENGINE v18 (ROYAL EMERALD + ACE FIND + 5 THEN 4+4 DEAL + WIDER CARDS)
   ========================================================================== */
(function () {
  "use strict";

  const SUITS = ["♠", "♥", "♦", "♣"];
  const SUIT_NAMES = {
    "♠": { fa: "پیک", en: "Spades" },
    "♥": { fa: "دل", en: "Hearts" },
    "♦": { fa: "خشت", en: "Diamonds" },
    "♣": { fa: "گشنیز", en: "Clubs" }
  };
  const RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
  const RVAL = { "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7, "8": 8, "9": 9, "10": 10, "J": 11, "Q": 12, "K": 13, "A": 14 };

  let lastState = null;
  let botTimer = null;
  let trickPauseTimer = null;
  let aceDealTimer = null;
  let dealWaveTimer = null;
  let broadcastCb = null;

  const tr = (fa, en) => (window.LostSoundGames?.tr ? window.LostSoundGames.tr(fa, en) : fa);
  const amHost = () => (window.LostSoundGames?.isRoomHost ? window.LostSoundGames.isRoomHost() : true);
  const getMyId = () => (window.LostSoundGames?.getMyUserId ? window.LostSoundGames.getMyUserId() : (window.currentUser?.id ? String(window.currentUser.id) : ""));

  function esc(v) {
    return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function clearTimers() {
    if (botTimer) { clearTimeout(botTimer); botTimer = null; }
    if (trickPauseTimer) { clearTimeout(trickPauseTimer); trickPauseTimer = null; }
    if (aceDealTimer) { clearInterval(aceDealTimer); aceDealTimer = null; }
    if (dealWaveTimer) { clearTimeout(dealWaveTimer); dealWaveTimer = null; }
  }

  function shuffledDeck() {
    const d = [];
    for (const s of SUITS) for (const r of RANKS) d.push({ s, r, red: s === "♥" || s === "♦" });
    for (let i = d.length - 1; i > 0; i--) {
      let j = Math.floor(Math.random() * (i + 1));
      if (window.crypto?.getRandomValues) {
        const a = new Uint32Array(1);
        window.crypto.getRandomValues(a);
        j = a[0] % (i + 1);
      }
      [d[i], d[j]] = [d[j], d[i]];
    }
    return d;
  }

  function sortHand(hand, trump) {
    const suitOrder = { "♠": 0, "♥": 1, "♣": 2, "♦": 3 };
    return hand.slice().sort((a, b) => {
      const aT = a.s === trump ? -1 : suitOrder[a.s];
      const bT = b.s === trump ? -1 : suitOrder[b.s];
      if (aT !== bT) return aT - bT;
      return RVAL[b.r] - RVAL[a.r];
    });
  }

  function suitLabel(s) {
    if (!SUIT_NAMES[s]) return s || "";
    return tr(SUIT_NAMES[s].fa, SUIT_NAMES[s].en) + " " + s;
  }

  function isLegalCard(hand, card, trick, leadSuit) {
    if (!trick.length || !leadSuit) return true;
    const hasLead = hand.some(c => c.s === leadSuit);
    return !hasLead || card.s === leadSuit;
  }

  function determineTrickWinner(trick, trump, leadSuit) {
    let best = trick[0];
    for (let i = 1; i < trick.length; i++) {
      const t = trick[i];
      const bT = best.card.s === trump, tT = t.card.s === trump;
      if (tT && !bT) best = t;
      else if (tT && bT && RVAL[t.card.r] > RVAL[best.card.r]) best = t;
      else if (!tT && !bT && t.card.s === leadSuit && best.card.s === leadSuit && RVAL[t.card.r] > RVAL[best.card.r]) best = t;
    }
    return best;
  }

  function pickBotTrump(fiveCards) {
    const scores = { "♠": 0, "♥": 0, "♦": 0, "♣": 0 };
    fiveCards.forEach(c => { scores[c.s] += RVAL[c.r] + 5; });
    return SUITS.reduce((best, s) => (scores[s] > scores[best] ? s : best), "♠");
  }

  function pickBotCard(st, pIdx) {
    const hand = st.hands[st.players[pIdx].userId] || [];
    const legal = hand.map((c, idx) => ({ c, idx })).filter(x => isLegalCard(hand, x.c, st.trick, st.leadSuit));
    if (!legal.length) return 0;
    if (st.trick.length === 0) {
      return legal.slice().sort((a, b) => {
        const aT = a.c.s === st.trump ? 1 : 0, bT = b.c.s === st.trump ? 1 : 0;
        return aT !== bT ? aT - bT : RVAL[b.c.r] - RVAL[a.c.r];
      })[0].idx;
    }
    const curWin = determineTrickWinner(st.trick, st.trump, st.leadSuit);
    if ((curWin.seatIdx % 2) === (pIdx % 2)) {
      return legal.slice().sort((a, b) => {
        const aT = a.c.s === st.trump ? 1 : 0, bT = b.c.s === st.trump ? 1 : 0;
        return aT !== bT ? aT - bT : RVAL[a.c.r] - RVAL[b.c.r];
      })[0].idx;
    }
    const winning = legal.filter(x => determineTrickWinner(st.trick.concat([{ seatIdx: pIdx, card: x.c }]), st.trump, st.leadSuit).seatIdx === pIdx);
    if (winning.length) return winning.sort((a, b) => RVAL[a.c.r] - RVAL[b.c.r])[0].idx;
    return legal.sort((a, b) => RVAL[a.c.r] - RVAL[b.c.r])[0].idx;
  }

  function pushState(st) {
    lastState = st;
    if (typeof broadcastCb === "function") broadcastCb(st);
    else window.LostSoundGames?.sendChannelEvent?.("game_state", { state: st });
    render(st);
  }

  function dealNewRound(players, hakemIdx, matchScores, roundNum) {
    const deck = shuffledDeck();
    const hands = {};
    players.forEach(p => { hands[p.userId] = []; });
    // Deal first 5 cards to every player (Hakem picks trump from their first 5)
    for (let k = 0; k < 5; k++) {
      for (let i = 0; i < 4; i++) {
        const seat = (hakemIdx + i) % 4;
        hands[players[seat].userId].push(deck.pop());
      }
    }
    return {
      game: "hokm",
      phase: "pick_trump",
      roundNum: roundNum || 1,
      players,
      hakemIdx,
      turnIdx: hakemIdx,
      trump: null,
      deck,
      hands,
      leadSuit: null,
      trick: [],
      tricksWon: [0, 0],
      matchScores: matchScores || [0, 0],
      lastNote: tr(`۵ کارت اول پخش شد • حاکم (${players[hakemIdx].name}) در حال انتخاب حکم است`, `First 5 dealt • Hakem (${players[hakemIdx].name}) picks trump`),
      roundWinnerBanner: null,
      matchWinner: null
    };
  }

  function dealFourCardWaves(st, wave) {
    if (!lastState || lastState.phase !== "dealing_rest") return;
    if (wave <= 2) {
      for (let i = 0; i < 4; i++) {
        const seat = (st.hakemIdx + i) % 4;
        const pid = st.players[seat].userId;
        for (let c = 0; c < 4 && st.deck.length > 0; c++) {
          st.hands[pid].push(st.deck.pop());
        }
        st.hands[pid] = sortHand(st.hands[pid], st.trump);
      }
      st.lastNote = wave === 1
        ? tr("پخش دسته اول ۴ تایی...", "Dealing 4 cards (round 1)...")
        : tr("پخش دسته دوم ۴ تایی — همه ۱۳ کارت را دارند!", "Dealing 4 cards (round 2) — all 13 dealt!");
      pushState(st);
      dealWaveTimer = setTimeout(() => dealFourCardWaves(st, wave + 1), 620);
    } else {
      st.deck = [];
      st.phase = "playing";
      st.turnIdx = st.hakemIdx;
      st.leadSuit = null;
      st.trick = [];
      st.lastNote = tr(`حکم: ${suitLabel(st.trump)} • نوبت حاکم (${st.players[st.hakemIdx].name})`, `Trump: ${suitLabel(st.trump)} • Hakem leads`);
      pushState(st);
    }
  }

  function setTrump(suit) {
    if (!lastState || lastState.phase !== "pick_trump" || !SUITS.includes(suit)) return;
    const st = lastState;
    st.trump = suit;
    st.phase = "dealing_rest";
    st.lastNote = tr(`حکم اعلام شد: ${suitLabel(suit)} — پخش ۴ تا ۴ تا...`, `Trump: ${suitLabel(suit)} — dealing 4-by-4...`);
    pushState(st);
    if (amHost()) {
      dealWaveTimer = setTimeout(() => dealFourCardWaves(st, 1), 500);
    }
  }

  function playCard(pIdx, cardIdx) {
    if (!lastState || lastState.phase !== "playing" || lastState.trick.length >= 4) return;
    const st = lastState;
    if (st.turnIdx !== pIdx) return;
    const p = st.players[pIdx];
    const hand = st.hands[p.userId] || [];
    const card = hand[cardIdx];
    if (!card) return;
    if (!isLegalCard(hand, card, st.trick, st.leadSuit)) {
      if (typeof window.toast === "function") window.toast(tr("باید از خال زمینه بازی کنید!", "You must follow the lead suit!"));
      return;
    }

    hand.splice(cardIdx, 1);
    if (st.trick.length === 0) st.leadSuit = card.s;
    st.trick.push({ seatIdx: pIdx, userId: p.userId, name: p.name, card });

    if (st.trick.length < 4) {
      st.turnIdx = (st.turnIdx + 1) % 4;
      pushState(st);
      return;
    }

    const winObj = determineTrickWinner(st.trick, st.trump, st.leadSuit);
    const winTeam = winObj.seatIdx % 2;
    st.tricksWon[winTeam] += 1;
    st.phase = "trick_pause";
    st.lastNote = tr(`${winObj.name} این دست را برد!`, `${winObj.name} won this trick!`);
    pushState(st);

    if (amHost()) {
      if (trickPauseTimer) clearTimeout(trickPauseTimer);
      trickPauseTimer = setTimeout(() => {
        if (!lastState) return;
        const s = lastState;
        s.trick = [];
        s.leadSuit = null;
        if (s.tricksWon[0] >= 7 || s.tricksWon[1] >= 7) {
          const rWinTeam = s.tricksWon[0] >= 7 ? 0 : 1;
          const loserTricks = s.tricksWon[1 - rWinTeam];
          const hakemTeam = s.hakemIdx % 2;
          let pts = 1;
          let reason = tr("برد دور (+۱ امتیاز)", "Round Win (+1 pt)");
          if (loserTricks === 0) {
            if (rWinTeam !== hakemTeam) { pts = 3; reason = tr("حاکم کُتی! (+۳ امتیاز)", "Hakem Koti! (+3 pts)"); }
            else { pts = 2; reason = tr("کُت! (+۲ امتیاز)", "Kot! (+2 pts)"); }
          }
          s.matchScores[rWinTeam] += pts;
          if (rWinTeam !== hakemTeam) s.hakemIdx = (s.hakemIdx + 1) % 4;
          const winLabel = rWinTeam === 0 ? tr("تیم الف", "Team A") : tr("تیم ب", "Team B");
          if (s.matchScores[rWinTeam] >= 7) {
            s.phase = "match_end";
            s.matchWinner = winLabel;
            s.lastNote = tr(`${winLabel} برنده کل بازی حکم شد!`, `${winLabel} won the Hokm match!`);
          } else {
            s.phase = "round_end";
            s.roundWinnerBanner = `${winLabel} • ${reason}`;
            s.lastNote = s.roundWinnerBanner;
          }
          pushState(s);
        } else {
          s.phase = "playing";
          s.turnIdx = winObj.seatIdx;
          pushState(s);
        }
      }, 1250);
    }
  }

  function scheduleBot(st) {
    if (botTimer) { clearTimeout(botTimer); botTimer = null; }
    if (!amHost() || !st) return;
    if (st.phase === "pick_trump") {
      const hakem = st.players[st.hakemIdx];
      if (hakem?.isBot) botTimer = setTimeout(() => setTrump(pickBotTrump(st.hands[hakem.userId] || [])), 1050);
    } else if (st.phase === "playing") {
      const cur = st.players[st.turnIdx];
      if (cur?.isBot) botTimer = setTimeout(() => playCard(st.turnIdx, pickBotCard(st, st.turnIdx)), 900);
    }
  }

  function hokmCardHTML(c, extraCls = "") {
    return `<div class="lg-hk-card ${c.red ? "red" : ""} ${extraCls}"><div class="lg-hk-corner"><b>${c.r}</b><i>${c.s}</i></div><span class="lg-hk-big-suit">${c.s}</span></div>`;
  }

  function render(st) {
    const body = document.getElementById("lgBody");
    if (!body || !st) return;
    lastState = st;

    const myId = getMyId();
    const isSpec = Boolean(window.LostSoundGames?.isSpectating?.());
    const myIdxRaw = st.players.findIndex(p => String(p.userId) === myId);
    const myIdx = myIdxRaw >= 0 ? myIdxRaw : 0;
    const isMyTurn = !isSpec && st.phase === "playing" && st.turnIdx === myIdx && (myIdxRaw >= 0 || !myId);
    const amHakem = !isSpec && st.hakemIdx === myIdx && (myIdxRaw >= 0 || !myId);
    const myHand = st.hands[st.players[myIdx].userId] || [];

    const seatAt = (offset) => {
      const idx = (myIdx + offset) % 4;
      const p = st.players[idx];
      const isH = idx === st.hakemIdx;
      const isPartner = offset === 2;
      const isAct = (st.phase === "playing" || st.phase === "pick_trump") && st.turnIdx === idx;
      const avUrl = !p.isBot ? (p.avatar || window.LostSoundGames?.findRealAvatar?.(p.userId) || "") : "";
      const muted = !p.isBot && window.LostSoundGames?.isUserMuted?.(p.userId);
      return `
        <div class="lg-hk-seat pos-${offset} ${isAct ? "active" : ""}">
          ${isH ? `<span class="lg-hk-hakem-tag">${tr("حاکم", "Hakem")}</span>` : (isPartner ? `<span class="lg-hk-partner-tag">${tr("یار", "Partner")}</span>` : "")}
          <div class="lg-hk-av">
            ${avUrl ? `<img src="${esc(avUrl)}" alt="${esc(p.name)}" onerror="this.remove();">` : `<span>${esc((p.name || "P")[0].toUpperCase())}</span>`}
            ${!p.isBot ? `<i class="lg-mini-mic ${muted ? "muted" : "on"}">${muted ? "🔇" : "🎙"}</i>` : ""}
          </div>
          <span class="lg-hk-name">${esc(p.name)}</span>
        </div>`;
    };

    let trickHTML = "";
    if (st.phase === "ace_deal" && Array.isArray(st.aceCards)) {
      trickHTML = [0, 1, 2, 3].map(sIdx => {
        const arr = st.aceCards[sIdx] || [];
        const top = arr[arr.length - 1];
        if (!top) return "";
        const rel = (sIdx - myIdx + 4) % 4;
        return `<div class="lg-hk-played pos-${rel}">${hokmCardHTML(top, top.r === "A" ? "glow" : "")}</div>`;
      }).join("");
    } else {
      trickHTML = st.trick.map(t => {
        const rel = (t.seatIdx - myIdx + 4) % 4;
        return `<div class="lg-hk-played pos-${rel}">${hokmCardHTML(t.card, "glow")}</div>`;
      }).join("");
    }

    const trumpPickerHTML = (st.phase === "pick_trump" && amHakem) ? `
      <div class="lg-hk-trump-modal">
        <h4>${tr("خال حکم را انتخاب کنید", "Choose the Trump Suit")}</h4>
        <div class="lg-hk-trump-btns">
          ${SUITS.map(s => `<button type="button" class="lg-hk-suit-btn ${s === "♥" || s === "♦" ? "red" : ""}" onclick="LostSoundHokm.pickTrump('${s}')"><span>${s}</span><small>${tr(SUIT_NAMES[s].fa, SUIT_NAMES[s].en)}</small></button>`).join("")}
        </div>
      </div>` : "";

    const roundEndHTML = st.phase === "round_end" ? `
      <div class="lg-hk-modal">
        <h3>${esc(st.roundWinnerBanner || "")}</h3>
        <p>${tr("امتیاز بازی:", "Match Score:")} ${st.matchScores[0]} - ${st.matchScores[1]}</p>
        ${amHost() ? `<button type="button" class="lg-btn primary" onclick="LostSoundHokm.nextRound()">${tr("دور بعدی", "Next Round")}</button>` : `<small>${tr("منتظر میزبان...", "Waiting for host...")}</small>`}
      </div>` : "";

    const matchEndHTML = st.phase === "match_end" ? `
      <div class="lg-hk-modal">
        <h3>🏆 ${esc(st.matchWinner || "")}</h3>
        <p>${tr("برنده نهایی بازی حکم شد!", "Won the Hokm match!")} (${st.matchScores[0]} - ${st.matchScores[1]})</p>
        ${amHost() ? `<button type="button" class="lg-btn primary" onclick="LostSoundHokm.restart()">${tr("بازی جدید", "New Match")}</button>` : ""}
      </div>` : "";

    const fanHTML = myHand.map((c, idx) => {
      const legal = isMyTurn && isLegalCard(myHand, c, st.trick, st.leadSuit);
      const cls = isMyTurn ? (legal ? "playable" : "dimmed") : "";
      return `<button type="button" class="lg-hk-fan-btn ${cls}" ${!isMyTurn ? "disabled" : ""} onclick="LostSoundHokm.play(${myIdx}, ${idx})">${hokmCardHTML(c)}</button>`;
    }).join("");

    const myTeam = myIdx % 2;
    body.innerHTML = `
      <div class="lg-hk-wrap">
        <div class="lg-hk-scoreboard">
          <div class="lg-hk-team"><span>${tr("تیم ما", "Our Team")}</span><b>${st.matchScores[myTeam]}</b><small>${tr("دست:", "Tricks:")} ${st.tricksWon[myTeam]}/7</small></div>
          <div class="lg-hk-mid-score">
            <div class="lg-hk-round">${tr("دور", "Round")} ${st.roundNum} • ${tr("تا ۷ امتیاز", "to 7 pts")}</div>
            <div class="lg-hk-trump-pill">${st.trump ? `${tr("حکم:", "Trump:")} <b>${suitLabel(st.trump)}</b>` : tr("در حال تعیین حکم", "Picking trump...")}</div>
          </div>
          <div class="lg-hk-team"><span>${tr("تیم حریف", "Opponents")}</span><b>${st.matchScores[1 - myTeam]}</b><small>${tr("دست:", "Tricks:")} ${st.tricksWon[1 - myTeam]}/7</small></div>
        </div>

        <div class="lg-hk-table">
          <div class="lg-hk-ornament"></div>
          ${seatAt(2)}
          ${seatAt(1)}
          ${seatAt(3)}
          <div class="lg-hk-center">${trickHTML}</div>
          ${seatAt(0)}
          ${trumpPickerHTML}
          ${roundEndHTML}
          ${matchEndHTML}
        </div>

        <div class="lg-hk-turn-row">
          <span class="lg-hk-turn-pill ${isMyTurn ? "mine" : ""}">
            ${isMyTurn ? tr("نوبت توست — یک کارت بازی کن", "Your turn — play a card") : esc(st.lastNote || "")}
          </span>
          <button type="button" class="lg-btn lg-voice-btn" onclick="LostSoundGames.toggleRoomVoiceChat()">🎙</button>
          <button type="button" class="lg-btn lg-chat-btn" onclick="LostSoundGames.openRoomTextChat()">💬</button>
          ${amHost() ? `<button type="button" class="lg-btn danger" onclick="LostSoundGames.endGame()">${tr("پایان", "End")}</button>` : ""}
        </div>

        <div class="lg-hk-hand">${fanHTML}</div>
      </div>`;

    scheduleBot(st);
  }

  function runAceFindingDeal(players) {
    clearTimers();
    const deck = shuffledDeck();
    const dealt = [[], [], [], []];
    let step = 0;

    const st = {
      game: "hokm",
      phase: "ace_deal",
      roundNum: 1,
      players,
      hakemIdx: -1,
      turnIdx: 0,
      trump: null,
      deck: [],
      hands: {},
      aceCards: dealt,
      leadSuit: null,
      trick: [],
      tricksWon: [0, 0],
      matchScores: [0, 0],
      lastNote: tr("پخش کارت برای تعیین حاکم (اولین تک/آس)...", "Dealing one-by-one to find Hakem (first Ace)..."),
      roundWinnerBanner: null,
      matchWinner: null
    };
    players.forEach(p => { st.hands[p.userId] = []; });
    pushState(st);

    aceDealTimer = setInterval(() => {
      const seat = step % 4;
      const card = deck.pop();
      if (!card) {
        clearInterval(aceDealTimer); aceDealTimer = null;
        pushState(dealNewRound(players, 0, [0, 0], 1));
        return;
      }
      dealt[seat].push(card);
      st.aceCards = dealt;
      st.turnIdx = seat;
      if (card.r === "A") {
        clearInterval(aceDealTimer); aceDealTimer = null;
        st.hakemIdx = seat;
        st.lastNote = tr(`تک افتاد! ${players[seat].name} حاکم شد — در حال پخش ۵ کارت اول...`, `Ace! ${players[seat].name} is Hakem — dealing 5 cards...`);
        pushState(st);
        dealWaveTimer = setTimeout(() => {
          pushState(dealNewRound(players, seat, [0, 0], 1));
        }, 1100);
        return;
      }
      step++;
      pushState(st);
    }, 320);
  }

  function buildPlayers(stagePlayers) {
    const out = stagePlayers.slice(0, 4).map((p, i) => ({
      userId: String(p.user_id || `hk-p-${i}`),
      name: p.display_name || p.name || `Player ${i + 1}`,
      avatar: p.avatar_url || p.avatar || window.LostSoundGames?.findRealAvatar?.(p.user_id) || "",
      isBot: Boolean(p.isBot)
    }));
    let b = 1;
    while (out.length < 4) {
      out.push({ userId: `hk-bot-${b}`, name: `Bot ${b}`, avatar: "", isBot: true });
      b++;
    }
    return out;
  }

  window.LostSoundHokm = {
    startFromStage(stagePlayers, includeBots, cb) {
      broadcastCb = cb || null;
      const players = buildPlayers(stagePlayers);
      if (amHost()) runAceFindingDeal(players);
      else pushState(dealNewRound(players, 0, [0, 0], 1));
    },
    receiveRemoteState(st) {
      if (!st || st.game !== "hokm") return;
      render(st);
    },
    pickTrump(suit) {
      if (amHost()) setTrump(suit);
      else window.LostSoundGames?.sendChannelEvent?.("hokm_action_req", { type: "trump", userId: getMyId(), suit });
    },
    play(pIdx, cardIdx) {
      if (amHost()) playCard(pIdx, cardIdx);
      else window.LostSoundGames?.sendChannelEvent?.("hokm_action_req", { type: "play", userId: getMyId(), cardIdx });
    },
    handleRemoteAction(payload) {
      if (!amHost() || !lastState || !payload) return;
      if (payload.type === "trump") {
        const hk = lastState.players[lastState.hakemIdx];
        if (hk && String(hk.userId) === String(payload.userId)) setTrump(payload.suit);
      } else if (payload.type === "play") {
        const cur = lastState.players[lastState.turnIdx];
        if (cur && String(cur.userId) === String(payload.userId)) playCard(lastState.turnIdx, payload.cardIdx);
      }
    },
    nextRound() {
      if (!lastState || !amHost()) return;
      pushState(dealNewRound(lastState.players, lastState.hakemIdx, lastState.matchScores, lastState.roundNum + 1));
    },
    restart() {
      if (!lastState || !amHost()) return;
      runAceFindingDeal(lastState.players);
    },
    cleanup() {
      clearTimers();
      lastState = null;
    }
  };
})();

/* ==========================================================================
   POKER CASINO ENGINE v18 (UNIFIED WALLET + LOBBY TOKENS + SPECTATOR SAFE)
   ========================================================================== */
(function () {
  "use strict";

  const TURN_SECONDS = 120;
  const READY_SECONDS = 60;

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
  let renderedHandId = null;
  let prevRevealedCount = 0;
  let paidHandIds = new Set();
  let localRaiseAmount = 200;
  let pokerVoiceCtx = null;
  let pokerVoiceStream = null;
  let pokerVoiceTimer = null;
  let pokerSpeakingMap = {};
  let pokerLocalMuted = false;
  let pokerMicUnavailable = false;
  let sfxCtx = null;
  let lastWinPctKey = "";
  let cachedWinPct = 0;
  let pendingJoinRequests = [];
  let approvedNextPlayers = [];
  let animatedShowdownHandId = null;
  let dealStepTimers = [];
  let myJoinRequested = false;

  const tr = (fa, en) => (window.LostSoundGames?.tr ? window.LostSoundGames.tr(fa, en) : fa);
  const amHost = () => (window.LostSoundGames?.isRoomHost ? window.LostSoundGames.isRoomHost() : true);
  const getMyId = () => (window.LostSoundGames?.getMyUserId ? window.LostSoundGames.getMyUserId() : (window.currentUser?.id ? String(window.currentUser.id) : ""));

  // ---------- WEB AUDIO CARD SFX (NO EXTERNAL MP3) ----------
  function ensureSfxCtx() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      if (!sfxCtx) sfxCtx = new AC();
      if (sfxCtx.state === "suspended") sfxCtx.resume().catch(() => {});
      return sfxCtx;
    } catch (e) { return null; }
  }

  function playCardSound(kind = "deal") {
    const ctx = ensureSfxCtx();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const dur = kind === "win" ? 0.28 : 0.085;
      if (kind === "win") {
        [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "triangle";
          osc.frequency.setValueAtTime(freq, now + i * 0.07);
          gain.gain.setValueAtTime(0.08, now + i * 0.07);
          gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.07 + 0.22);
          osc.connect(gain); gain.connect(ctx.destination);
          osc.start(now + i * 0.07); osc.stop(now + i * 0.07 + 0.24);
        });
        return;
      }
      // Crisp paper card flick using filtered noise burst
      const bufSize = Math.floor(ctx.sampleRate * dur);
      const buf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < bufSize; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufSize * 0.35));
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const filter = ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.setValueAtTime(kind === "flip" ? 1900 : 1200, now);
      filter.Q.setValueAtTime(1.6, now);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(kind === "flip" ? 0.16 : 0.12, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
      src.connect(filter); filter.connect(gain); gain.connect(ctx.destination);
      src.start(now); src.stop(now + dur);
    } catch (e) {}
  }

  function isMobilePortrait() {
    return window.innerWidth <= 768 && window.innerHeight > window.innerWidth;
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
    const idStr = String(userId || "");
    if (!idStr) return "";
    if (window.LostSoundGames?.findRealAvatar) return window.LostSoundGames.findRealAvatar(idStr);
    return "";
  }

  function avatarHTML(player) {
    if (player.isBot) return `<div class="lg-pk-avatar">${BOT_AVATARS[(player.botIdx || 0) % BOT_AVATARS.length]}</div>`;
    const url = player.avatar || findParticipantAvatar(player.userId);
    if (url) {
      return `<div class="lg-pk-avatar"><img src="${esc(url)}" alt="${esc(player.name)}" onerror="this.parentElement.classList.add('lg-pk-av-fb'); this.remove();"></div>`;
    }
    const init = (player.name || "P")[0].toUpperCase();
    return `<div class="lg-pk-avatar lg-pk-av-fb">${esc(init)}</div>`;
  }

  function makeCardEl(c, hidden, shouldAnimate) {
    const div = document.createElement("div");
    div.className = `lg-pk-card${hidden || !c ? " back" : (c.red ? " red" : "")}${shouldAnimate ? " deal-anim" : ""}`;
    if (hidden || !c) div.innerHTML = `<span>LS</span>`;
    else div.innerHTML = `<b>${c.r}</b><span>${c.s}</span>`;
    return div;
  }

  // ---------- 5-CARD EVALUATOR & BLIND MONTE CARLO WIN % ----------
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

  function estimateWinPct(hole, visibleComm, oppCount) {
    if (!hole || hole.length < 2) return 0;
    const key = `${hole.map(c => c.r + c.s).join(",")}|${visibleComm.map(c => c.r + c.s).join(",")}|${oppCount}`;
    if (key === lastWinPctKey) return cachedWinPct;

    const known = new Set(hole.concat(visibleComm).map(c => c.r + c.s));
    const remDeck = [];
    for (const s of SUITS) for (const r of RANKS) {
      if (!known.has(r + s)) remDeck.push({ s, r, red: s === "♥" || s === "♦" });
    }

    const trials = 140;
    const numOpps = Math.max(1, Math.min(5, oppCount));
    const needComm = Math.max(0, 5 - visibleComm.length);
    let scoreSum = 0;

    for (let t = 0; t < trials; t++) {
      const d = remDeck.slice();
      for (let i = d.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = d[i]; d[i] = d[j]; d[j] = tmp;
      }
      const board = visibleComm.concat(d.slice(0, needComm));
      let idx = needComm;
      const myScore = evaluateBestHand(hole, board);
      let beat = true, tied = 0;
      for (let o = 0; o < numOpps; o++) {
        const oppHole = [d[idx++], d[idx++]];
        const oppScore = evaluateBestHand(oppHole, board);
        const cmp = compareScore(myScore, oppScore);
        if (cmp < 0) { beat = false; break; }
        if (cmp === 0) tied++;
      }
      if (beat) scoreSum += 1 / (tied + 1);
    }

    const pct = Math.round((scoreSum / trials) * 100);
    lastWinPctKey = key;
    cachedWinPct = pct;
    return pct;
  }

  // ---------- BLIND BOT AI ----------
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

    if (botPlayer.chips <= toCall && toCall > 0) return effective > 0.42 ? { action: "allin" } : { action: "fold" };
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
    dealStepTimers.forEach(t => clearTimeout(t));
    dealStepTimers = [];
  }

  function applyResponsiveOrientation() {
    // Keep upright responsive layout on mobile — never clip the table with rotate(90deg)
    document.getElementById("lgOverlay")?.classList.remove("lg-landscape-mode");
  }

  function unlockPokerLandscape() {
    document.getElementById("lgOverlay")?.classList.remove("lg-landscape-mode");
    try {
      if (screen.orientation && typeof screen.orientation.unlock === "function") screen.orientation.unlock();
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
    const myId = getMyId();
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
    const myId = getMyId();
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
    const btn = document.getElementById("lgPkMicBtn");
    if (btn) {
      btn.classList.toggle("muted", pokerLocalMuted);
      btn.textContent = pokerLocalMuted ? "MIC OFF" : "MIC ON";
    }
  }

  // ---------- SEAT ROTATION: CURRENT USER ALWAYS FRONT-CENTER BOTTOM ----------
  function getRotatedSeatOrder(players, myId) {
    const myIdx = players.findIndex(p => String(p.userId) === String(myId));
    const slotsForCount = {
      2: ["seat-bottom", "seat-top-opp"],
      3: ["seat-bottom", "seat-tl", "seat-tr"],
      4: ["seat-bottom", "seat-ml", "seat-tl", "seat-tr"],
      5: ["seat-bottom", "seat-bl", "seat-tl", "seat-tr", "seat-br"],
      6: ["seat-bottom", "seat-bl", "seat-tl", "seat-tr", "seat-br", "seat-mr"]
    };
    const slots = slotsForCount[players.length] || ["seat-bottom", "seat-tl", "seat-tr", "seat-ml", "seat-mr", "seat-bl"];
    const map = {};
    const start = myIdx >= 0 ? myIdx : 0;
    for (let i = 0; i < players.length; i++) {
      const pIdx = (start + i) % players.length;
      map[players[pIdx].userId] = slots[i] || "seat-mr";
    }
    return map;
  }

  // ---------- CHIP FLY ANIMATION TO WINNER ----------
  function playWinnerChipsAnimation(winnerId) {
    const felt = document.getElementById("lgPkFelt");
    const seat = felt?.querySelector(`.lg-pk-seat[data-uid="${String(winnerId).replace(/"/g, "")}"]`);
    if (!felt || !seat) return;
    const feltRect = felt.getBoundingClientRect();
    const seatRect = seat.getBoundingClientRect();
    const startX = feltRect.width / 2;
    const startY = feltRect.height / 2;
    const endX = (seatRect.left - feltRect.left) + seatRect.width / 2;
    const endY = (seatRect.top - feltRect.top) + seatRect.height / 2;

    for (let i = 0; i < 10; i++) {
      const chip = document.createElement("div");
      chip.className = "lg-pk-fly-chip";
      chip.style.left = `${startX}px`;
      chip.style.top = `${startY}px`;
      chip.style.setProperty("--tx", `${endX - startX}px`);
      chip.style.setProperty("--ty", `${endY - startY}px`);
      chip.style.animationDelay = `${i * 55}ms`;
      felt.appendChild(chip);
      setTimeout(() => chip.remove(), 1100);
    }
  }

  // ---------- STATE TRANSITIONS ----------
  function finalizeWinner(state, winners, handName) {
    const share = Math.floor(state.pot / Math.max(1, winners.length));
    winners.forEach(w => { w.chips += share; });
    state.pot = 0;
    state.phase = "showdown";
    state.readyIds = state.players.filter(p => p.isBot).map(p => p.userId);
    state.readyDeadline = Date.now() + READY_SECONDS * 1000;
    state.winnerBanner = {
      winnerIds: winners.map(w => w.userId),
      winnerName: winners.map(w => w.name).join(" & "),
      handName: handName || tr("برنده", "Winner"),
      amount: share
    };
    state.lastAction = `${state.winnerBanner.winnerName} • ${state.winnerBanner.handName} (+${fmtChips(share)})`;
    return state;
  }

  function advancePokerTurn(state) {
    const alive = state.players.filter(p => !p.folded);
    if (alive.length === 1) {
      return finalizeWinner(state, [alive[0]], tr("انصراف رقبا", "Opponents folded"));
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
        state.turnDeadline = Date.now() + TURN_SECONDS * 1000;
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
      return finalizeWinner(state, winners, bestScore?.name || tr("برنده", "Winner"));
    }

    let next = (state.turnIdx + 1) % state.players.length;
    let guard = 0;
    while ((state.players[next].folded || state.players[next].allIn) && guard++ < state.players.length) {
      next = (next + 1) % state.players.length;
    }
    state.turnIdx = next;
    state.turnDeadline = Date.now() + TURN_SECONDS * 1000;
    return state;
  }

  function applyPokerActionToState(state, actorIdx, action, raiseAdd) {
    const p = state.players[actorIdx];
    if (!p || p.folded) return state;
    const toCall = Math.max(0, state.currentBet - (p.roundBet || 0));
    const now = Date.now();

    if (action === "fold") {
      p.folded = true; p.acted = true; p.badgeText = "FOLD";
      p.bubbleText = "FOLD"; p.bubbleAt = now;
      state.lastAction = `${p.name} FOLD`;
    } else if (action === "check") {
      p.acted = true; p.badgeText = "CHECK";
      p.bubbleText = "CHECK"; p.bubbleAt = now;
      state.lastAction = `${p.name} CHECK`;
    } else if (action === "call") {
      const pay = Math.min(p.chips, toCall);
      p.chips -= pay; p.roundBet = (p.roundBet || 0) + pay; state.pot += pay; p.acted = true;
      if (p.chips === 0) p.allIn = true;
      p.badgeText = p.allIn ? "ALL-IN" : "CALL";
      p.bubbleText = p.allIn ? "ALL-IN" : `CALL ${fmtChips(pay)}`; p.bubbleAt = now;
      state.lastAction = `${p.name} ${p.bubbleText}`;
    } else if (action === "raise") {
      const extra = Math.max(100, Number(raiseAdd) || 200);
      const totalNeeded = Math.min(p.chips, toCall + extra);
      p.chips -= totalNeeded; p.roundBet = (p.roundBet || 0) + totalNeeded; state.pot += totalNeeded;
      state.currentBet = Math.max(state.currentBet, p.roundBet);
      state.players.forEach(pl => { if (!pl.folded && pl.userId !== p.userId) pl.acted = false; });
      p.acted = true;
      if (p.chips === 0) p.allIn = true;
      p.badgeText = p.allIn ? "ALL-IN" : "RAISE";
      p.bubbleText = p.allIn ? "ALL-IN" : `RAISE ${fmtChips(totalNeeded)}`; p.bubbleAt = now;
      state.lastAction = `${p.name} ${p.bubbleText}`;
    } else if (action === "allin") {
      const pay = p.chips;
      p.chips = 0; p.roundBet = (p.roundBet || 0) + pay; state.pot += pay;
      if (p.roundBet > state.currentBet) {
        state.currentBet = p.roundBet;
        state.players.forEach(pl => { if (!pl.folded && pl.userId !== p.userId) pl.acted = false; });
      }
      p.acted = true; p.allIn = true; p.badgeText = "ALL-IN";
      p.bubbleText = "ALL-IN!"; p.bubbleAt = now;
      state.lastAction = `${p.name} ALL-IN!`;
    }

    return advancePokerTurn(state);
  }

  function syncMyChipsToUnifiedWallet(state) {
    if (!state || !Array.isArray(state.players)) return;
    const myId = getMyId();
    const me = myId
      ? state.players.find(p => !p.isBot && String(p.userId) === myId)
      : state.players.find(p => !p.isBot);
    if (me && window.LostSoundGames?.setMyTokenBalance) {
      const curWallet = window.LostSoundGames.getMyTokenBalance();
      if (curWallet !== me.chips) {
        window.LostSoundGames.setMyTokenBalance(me.chips, "poker_sync");
      }
    }
  }

  function pushPokerState(nextState) {
    lastPokerStateRef = nextState;
    syncMyChipsToUnifiedWallet(nextState);
    window.dispatchEvent(new CustomEvent("ls-poker-broadcast", { detail: nextState }));
    syncPokerDOM(nextState);
  }

  function checkReadyStartNextHand(state) {
    if (!amHost() || !state || state.phase !== "showdown") return;
    const realPlayers = state.players.filter(p => !p.isBot);
    const readySet = new Set(state.readyIds || []);
    const allRealReady = realPlayers.length > 0 && realPlayers.every(p => readySet.has(p.userId));
    if (allRealReady) {
      startNextHandFromReady(state);
    }
  }

  function startNextHandFromReady(state) {
    if (!amHost() || !state) return;
    const myBal = window.LostSoundGames?.getMyTokenBalance ? window.LostSoundGames.getMyTokenBalance() : 0;
    if (myBal < 100) {
      window.LostSoundGames?.showOutOfTokensModal?.();
      return;
    }
    const readySet = new Set(state.readyIds || []);
    const chipsMap = {};
    state.players.forEach(p => { chipsMap[p.userId] = p.chips; });

    // Only keep real players who clicked Ready (+ any newly approved spectators)
    const keepingReal = state.players
      .filter(p => !p.isBot && readySet.has(p.userId))
      .map(p => ({ user_id: p.userId, display_name: p.name, avatar_url: p.avatar }));

    approvedNextPlayers.forEach(ap => {
      if (!keepingReal.some(x => x.user_id === ap.user_id)) {
        keepingReal.push(ap);
      }
    });
    approvedNextPlayers = [];

    if (keepingReal.length === 0) {
      // Fallback: if nobody clicked ready by timer end, keep host so table doesn't break
      const host = state.players.find(p => !p.isBot);
      if (host) keepingReal.push({ user_id: host.userId, display_name: host.name, avatar_url: host.avatar });
    }

    const hadBots = state.players.some(p => p.isBot);
    const next = createPokerHand(keepingReal, hadBots || keepingReal.length < 2, chipsMap);
    pushPokerState(next);
  }

  function schedulePokerAutomation(state) {
    if (turnTimerId) { clearInterval(turnTimerId); turnTimerId = null; }
    if (botTimerId) { clearTimeout(botTimerId); botTimerId = null; }
    if (!state || state.game !== "poker_v7") return;

    turnTimerId = setInterval(() => {
      const now = Date.now();
      if (state.phase === "showdown") {
        const rem = Math.max(0, Math.ceil(((state.readyDeadline || now) - now) / 1000));
        const el = document.getElementById("lgPkReadyTimer");
        if (el) el.textContent = `${rem}s`;
        const bar = document.getElementById("lgPkTimerFill");
        if (bar) bar.style.width = `${Math.max(0, Math.min(100, (rem / READY_SECONDS) * 100))}%`;
        const tVal = document.getElementById("lgPkTimerVal");
        if (tVal) tVal.textContent = `${rem}s`;
        if (rem <= 0 && amHost()) {
          clearInterval(turnTimerId);
          startNextHandFromReady(state);
        }
        return;
      }

      const rem = Math.max(0, Math.ceil(((state.turnDeadline || now) - now) / 1000));
      const pct = Math.max(0, Math.min(100, (rem / TURN_SECONDS) * 100));
      const el = document.getElementById("lgPkTimerVal");
      if (el) el.textContent = `${rem}s`;
      const bar = document.getElementById("lgPkTimerFill");
      if (bar) {
        bar.style.width = `${pct}%`;
        bar.classList.toggle("low", rem <= 15);
      }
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
        }, 1250 + cryptoRandInt(950));
      }
    }
  }

  // ---------- STABLE DOM BUILDER & DIFFERENTIAL UPDATER ----------
  function buildPokerSkeleton(body, state) {
    const myId = getMyId() || (window.LostSoundGames?.isSpectating?.() ? "__spec__" : (state.players[0]?.userId || ""));
    const seatMap = getRotatedSeatOrder(state.players, myId);
    const seatsHTML = state.players.map(p => `
      <div data-uid="${esc(p.userId)}" class="lg-pk-seat ${seatMap[p.userId] || "seat-mr"}">
        <div class="lg-pk-bubble"></div>
        <div class="lg-pk-winner-tag">WINNER</div>
        <div class="lg-pk-voice-badge"><span></span><span></span><span></span></div>
        ${avatarHTML(p)}
        <div class="lg-pk-seat-meta">
          <div class="lg-pk-seat-name">${esc(p.name)}</div>
          <div class="lg-pk-seat-chips"></div>
          <div class="lg-pk-seat-badge"></div>
        </div>
        <div class="lg-pk-bet-chip"><span class="lg-chip-dot"></span><b></b></div>
      </div>`).join("");

    body.innerHTML = `
      <div class="lg-pk-wrap">
        <div id="lgPkJoinHostToast"></div>
        <div class="lg-pk-topbar">
          <span id="lgPkStatus" class="lg-pk-status"></span>
          <div class="lg-pk-timer-wrap">
            <div class="lg-pk-timer-track"><div id="lgPkTimerFill" class="lg-pk-timer-fill"></div></div>
            <span class="lg-pk-timer">⏱ <b id="lgPkTimerVal">${TURN_SECONDS}s</b></span>
          </div>
        </div>

        <div id="lgPkFelt" class="lg-pk-felt">
          <div class="lg-pk-dealer">${MALE_DEALER_SVG}<span>DEALER</span></div>
          <div class="lg-pk-pot-pill"><span class="lg-chip-dot"></span>POT: <b id="lgPkPotVal">0</b></div>
          <div id="lgPkCommunity" class="lg-pk-community"></div>
          ${seatsHTML}
          <div id="lgPkShowdownBar" class="lg-pk-showdown-bar" style="display:none;"></div>
        </div>

        <div class="lg-pk-bottom-dock">
          <div class="lg-pk-my-area">
            <div id="lgPkMyCards" class="lg-pk-my-cards"></div>
            <div class="lg-pk-my-info">
              <span id="lgPkMyName"></span>
              <b id="lgPkMyChips"></b>
              <span id="lgPkWinPct" class="lg-pk-win-pct"></span>
            </div>
          </div>

          <div class="lg-pk-action-stack">
            <div class="lg-pk-raise-bar">
              <span class="lg-pk-raise-lbl">${tr("مقدار ریس:", "Raise:")} <b id="lgPkRaiseVal">${fmtChips(localRaiseAmount)}</b></span>
              <input id="lgPkRaiseSlider" type="range" min="100" max="2000" step="100" value="200" oninput="LostSoundPoker.setRaiseAmount(this.value)">
              <div class="lg-pk-quick-bets">
                <button type="button" id="lgPkHalfPotBtn">1/2 POT</button>
                <button type="button" id="lgPkPotBtn">POT</button>
              </div>
            </div>
            <div id="lgPkControls" class="lg-pk-controls"></div>
          </div>
        </div>
      </div>`;

    // Initialize 5 face-down community cards & staggered deal SFX
    const commEl = document.getElementById("lgPkCommunity");
    if (commEl) {
      commEl.innerHTML = "";
      for (let i = 0; i < 5; i++) commEl.appendChild(makeCardEl(null, true, false));
    }
    const myCardsEl = document.getElementById("lgPkMyCards");
    if (myCardsEl) {
      myCardsEl.innerHTML = "";
      myCardsEl.appendChild(makeCardEl(null, true, false));
      myCardsEl.appendChild(makeCardEl(null, true, false));
    }

    // Staggered dealer reveal on brand-new hand
    const myPlayer = state.players.find(p => String(p.userId) === String(myId));
    const myHand = myPlayer ? (state.hands[myPlayer.userId] || []) : [];
    dealStepTimers.forEach(t => clearTimeout(t));
    dealStepTimers = [];
    if (myHand.length === 2 && myCardsEl) {
      dealStepTimers.push(setTimeout(() => {
        playCardSound("deal");
        myCardsEl.children[0]?.replaceWith(makeCardEl(myHand[0], false, true));
      }, 220));
      dealStepTimers.push(setTimeout(() => {
        playCardSound("deal");
        myCardsEl.children[1]?.replaceWith(makeCardEl(myHand[1], false, true));
      }, 520));
    }

    // Staggered initial flop reveal (when hand starts with 3 revealed)
    if (commEl && state.revealedCount > 0) {
      for (let i = 0; i < state.revealedCount; i++) {
        ((idx) => {
          dealStepTimers.push(setTimeout(() => {
            playCardSound("flip");
            commEl.children[idx]?.replaceWith(makeCardEl(state.community[idx], false, true));
          }, 760 + idx * 240));
        })(i);
      }
    }
    prevRevealedCount = state.revealedCount;
    renderJoinRequestsToast();
  }

  function renderJoinRequestsToast() {
    const hostEl = document.getElementById("lgPkJoinHostToast");
    if (!hostEl) return;
    if (!amHost() || pendingJoinRequests.length === 0) {
      hostEl.innerHTML = "";
      return;
    }
    const req = pendingJoinRequests[0];
    hostEl.innerHTML = `
      <div class="lg-pk-join-req">
        <span>${esc(req.name)} ${tr("درخواست ورود به بازی دارد", "wants to join the game")}</span>
        <div class="lg-pk-join-req-btns">
          <button type="button" class="ok" onclick="LostSoundPoker.respondJoin('${esc(req.userId)}', true)">✓</button>
          <button type="button" class="no" onclick="LostSoundPoker.respondJoin('${esc(req.userId)}', false)">✕</button>
        </div>
      </div>`;
  }

  function syncPokerDOM(state) {
    const body = document.getElementById("lgBody");
    if (!body || !state) return;
    lastPokerStateRef = state;

    const isNewHand = renderedHandId !== state.handId || !document.getElementById("lgPkFelt");
    if (isNewHand) {
      renderedHandId = state.handId;
      animatedShowdownHandId = null;
      prevRevealedCount = 0;
      buildPokerSkeleton(body, state);
    } else if (state.revealedCount > prevRevealedCount) {
      // Reveal ONLY newly opened community cards (never touch earlier cards!)
      const commEl = document.getElementById("lgPkCommunity");
      if (commEl) {
        for (let i = prevRevealedCount; i < state.revealedCount; i++) {
          playCardSound("flip");
          commEl.children[i]?.replaceWith(makeCardEl(state.community[i], false, true));
        }
      }
      prevRevealedCount = state.revealedCount;
    }

    const myId = getMyId() || (window.LostSoundGames?.isSpectating?.() ? "__spec__" : (state.players[0]?.userId || ""));
    const myPlayer = state.players.find(p => String(p.userId) === String(myId));
    const amSeated = Boolean(myPlayer);
    const curPlayer = state.players[state.turnIdx];
    const isMyTurn = amSeated && state.phase !== "showdown" && curPlayer && String(curPlayer.userId) === String(myId) && !curPlayer.folded;
    const toCall = curPlayer ? Math.max(0, state.currentBet - (curPlayer.roundBet || 0)) : 0;

    // Update top status & pot
    const statusEl = document.getElementById("lgPkStatus");
    if (statusEl) statusEl.textContent = state.lastAction || "";
    const potEl = document.getElementById("lgPkPotVal");
    if (potEl) potEl.textContent = fmtChips(state.pot);

    // Update seats in-place
    const winnerIds = new Set(state.winnerBanner?.winnerIds || []);
    const now = Date.now();
    state.players.forEach((p, idx) => {
      const seat = document.querySelector(`.lg-pk-seat[data-uid="${String(p.userId).replace(/"/g, "")}"]`);
      if (!seat) return;
      seat.classList.toggle("active-turn", state.phase !== "showdown" && idx === state.turnIdx);
      seat.classList.toggle("folded", Boolean(p.folded));
      seat.classList.toggle("winner-seat", winnerIds.has(p.userId));
      seat.classList.toggle("speaking-live", Boolean(pokerSpeakingMap[String(p.userId)]));

      const chipsEl = seat.querySelector(".lg-pk-seat-chips");
      if (chipsEl) chipsEl.textContent = fmtChips(p.chips);
      const badgeEl = seat.querySelector(".lg-pk-seat-badge");
      if (badgeEl) badgeEl.textContent = p.badgeText || (p.folded ? "FOLD" : "READY");

      const betWrap = seat.querySelector(".lg-pk-bet-chip");
      if (betWrap) {
        if ((p.roundBet || 0) > 0) {
          betWrap.style.display = "inline-flex";
          const b = betWrap.querySelector("b");
          if (b) b.textContent = fmtChips(p.roundBet);
        } else {
          betWrap.style.display = "none";
        }
      }

      // Speech bubble popup above avatar
      const bubble = seat.querySelector(".lg-pk-bubble");
      if (bubble) {
        const fresh = p.bubbleText && p.bubbleAt && (now - p.bubbleAt) < 4200;
        if (fresh) {
          bubble.textContent = p.bubbleText;
          bubble.classList.add("show");
        } else {
          bubble.classList.remove("show");
        }
      }
    });

    // Update player's info & blind Monte Carlo Win %
    const myNameEl = document.getElementById("lgPkMyName");
    if (myNameEl) myNameEl.textContent = amSeated ? myPlayer.name : tr("تماشاگر", "Spectator");
    const myChipsEl = document.getElementById("lgPkMyChips");
    if (myChipsEl) myChipsEl.textContent = amSeated ? fmtChips(myPlayer.chips) : "—";
    const winPctEl = document.getElementById("lgPkWinPct");
    if (winPctEl) {
      if (amSeated && !myPlayer.folded) {
        const oppCount = Math.max(1, state.players.filter(p => !p.folded && p.userId !== myPlayer.userId).length);
        const pct = estimateWinPct(state.hands[myPlayer.userId] || [], state.community.slice(0, state.revealedCount), oppCount);
        winPctEl.textContent = `${tr("شانس برد:", "Win:")} ${pct}%`;
        winPctEl.style.display = "inline-block";
      } else {
        winPctEl.style.display = "none";
      }
    }

    // Update raise slider bounds without resetting user drag unnecessarily
    const maxRaise = Math.max(200, Number(myPlayer?.chips || 2000));
    const slider = document.getElementById("lgPkRaiseSlider");
    if (slider) {
      slider.max = String(maxRaise);
      if (localRaiseAmount > maxRaise) {
        localRaiseAmount = maxRaise;
        slider.value = String(maxRaise);
      }
    }
    const rVal = document.getElementById("lgPkRaiseVal");
    if (rVal) rVal.textContent = fmtChips(localRaiseAmount);
    const halfBtn = document.getElementById("lgPkHalfPotBtn");
    if (halfBtn) halfBtn.onclick = () => window.LostSoundPoker.setRaisePreset(0.5, state.pot || 400);
    const potBtn = document.getElementById("lgPkPotBtn");
    if (potBtn) potBtn.onclick = () => window.LostSoundPoker.setRaisePreset(1, state.pot || 400);

    // Showdown bar + token payout + flying chips
    const sdBar = document.getElementById("lgPkShowdownBar");
    if (state.phase === "showdown" && state.winnerBanner) {
      if (animatedShowdownHandId !== state.handId) {
        animatedShowdownHandId = state.handId;
        playCardSound("win");
        state.winnerBanner.winnerIds.forEach(wid => playWinnerChipsAnimation(wid));

        // Notify user if they won this hand (wallet already synced via syncMyChipsToUnifiedWallet)
        if (myId && state.winnerBanner.winnerIds.includes(myId) && !paidHandIds.has(state.handId)) {
          paidHandIds.add(state.handId);
          syncMyChipsToUnifiedWallet(state);
          if (typeof window.toast === "function") {
            window.toast(tr(`بردید! +${fmtChips(state.winnerBanner.amount)} سکه اضافه شد`, `You won! +${fmtChips(state.winnerBanner.amount)} coins added`));
          }
        }
      }

      if (sdBar) {
        const readyIds = state.readyIds || [];
        const mySeatId = myPlayer ? String(myPlayer.userId) : myId;
        const amReady = mySeatId && readyIds.includes(mySeatId);
        const rem = Math.max(0, Math.ceil(((state.readyDeadline || now) - now) / 1000));
        sdBar.style.display = "flex";
        sdBar.innerHTML = `
          <div class="lg-pk-sd-info">
            <strong>${tr("برنده:", "Winner:")} ${esc(state.winnerBanner.winnerName)}</strong>
            <span>${esc(state.winnerBanner.handName)} • +${fmtChips(state.winnerBanner.amount)}</span>
          </div>
          <div class="lg-pk-sd-actions">
            ${amSeated
              ? (amReady
                ? `<span class="lg-pk-ready-ok">✓ ${tr("آماده‌اید", "Ready")} (<b id="lgPkReadyTimer">${rem}s</b>)</span>`
                : `<button type="button" class="lg-pk-btn raise" onclick="LostSoundPoker.markReady()">${tr("دست بعد / آماده‌ام", "Next Hand / Ready")} (<b id="lgPkReadyTimer">${rem}s</b>)</button>`)
              : `<span class="lg-pk-ready-ok"><b id="lgPkReadyTimer">${rem}s</b></span>`
            }
          </div>`;
      }
    } else if (sdBar) {
      sdBar.style.display = "none";
    }

    // Update controls
    const ctrlEl = document.getElementById("lgPkControls");
    if (ctrlEl) {
      if (amSeated) {
        ctrlEl.innerHTML = `
          <button type="button" class="lg-pk-btn fold" ${!isMyTurn ? "disabled" : ""} onclick="LostSoundPoker.act('fold')">FOLD</button>
          ${toCall === 0
            ? `<button type="button" class="lg-pk-btn call" ${!isMyTurn ? "disabled" : ""} onclick="LostSoundPoker.act('check')">CHECK</button>`
            : `<button type="button" class="lg-pk-btn call" ${!isMyTurn ? "disabled" : ""} onclick="LostSoundPoker.act('call')">CALL ${fmtChips(toCall)}</button>`
          }
          <button type="button" class="lg-pk-btn raise" ${!isMyTurn ? "disabled" : ""} onclick="LostSoundPoker.act('raise')">RAISE</button>
          <button type="button" class="lg-pk-btn allin" ${!isMyTurn ? "disabled" : ""} onclick="LostSoundPoker.act('allin')">ALL-IN</button>
          <button type="button" id="lgPkMicBtn" class="lg-pk-btn mic ${pokerLocalMuted ? "muted" : ""}" onclick="LostSoundPoker.toggleMic()">${pokerLocalMuted ? "🎙 OFF" : "🎙 ON"}</button><button type="button" class="lg-pk-btn chat" onclick="LostSoundGames.openRoomTextChat()">💬</button>
          ${amHost() ? `<button type="button" class="lg-btn danger" onclick="LostSoundGames.endGame()">${tr("پایان", "End")}</button>` : `<button type="button" class="lg-btn" onclick="LostSoundGames.closeOverlay()">${tr("بستن", "Hide")}</button>`}
        `;
      } else {
        ctrlEl.innerHTML = `
          <button type="button" class="lg-pk-btn call" ${myJoinRequested ? "disabled" : ""} onclick="LostSoundPoker.requestJoin()">${myJoinRequested ? tr("درخواست ارسال شد", "Requested") : tr("درخواست بازی", "Request to Join")}</button>
          <button type="button" class="lg-btn" onclick="LostSoundGames.closeOverlay()">${tr("بستن", "Hide")}</button>
        `;
      }
    }

    schedulePokerAutomation(state);
  }

  function createPokerHand(stagePlayers, includeBots, existingChipsMap) {
    const deck = shuffleDeckCrypto();
    const players = stagePlayers.map((p, i) => {
      const uid = String(p.user_id || p.userId || `p-${i}`);
      const realWallet = (window.LostSoundGames?.getMyTokenBalance ? window.LostSoundGames.getMyTokenBalance() : 2000);
      const isMe = (getMyId() && String(getMyId()) === uid) || (!getMyId() && i === 0);
      const passedTokens = Number(p.tokens);
      const chips = isMe ? realWallet : (existingChipsMap?.[uid] ?? (Number.isFinite(passedTokens) && passedTokens >= 0 ? passedTokens : 2000));
      return {
        userId: uid,
        name: p.display_name || p.name || `Player ${i + 1}`,
        avatar: p.avatar_url || p.avatar || findParticipantAvatar(uid),
        isBot: false,
        chips: Math.max(0, chips),
        roundBet: 0,
        folded: false,
        allIn: false,
        acted: false,
        badgeText: "DEAL",
        bubbleText: "",
        bubbleAt: 0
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
        badgeText: "BOT",
        bubbleText: "",
        bubbleAt: 0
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
      handId: `h-${Date.now()}-${cryptoRandInt(99999)}`,
      label: tr("پوکر", "Poker"),
      phase: "betting",
      players,
      hands,
      community,
      revealedCount: 3,
      currentBet: ante,
      pot,
      turnIdx: 0,
      turnDeadline: Date.now() + TURN_SECONDS * 1000,
      readyIds: [],
      readyDeadline: 0,
      lastAction: tr("دست جدید پخش شد • ۲ دقیقه مهلت", "New hand dealt • 2 min timer"),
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
      renderedHandId = null;
      const st = createPokerHand(stagePlayers, includeBots, null);
      pushPokerState(st);
      setTimeout(() => {
        try { applyResponsiveOrientation(); } catch (e) {}
        try { startPokerVoiceMeter(); } catch (e) {}
      }, 60);
    },
    receiveRemoteState(st) {
      if (!st || st.game !== "poker_v7") return;
      syncMyChipsToUnifiedWallet(st);
      syncPokerDOM(st);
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
      ensureSfxCtx();
      if (amHost()) {
        pushPokerState(applyPokerActionToState(lastPokerStateRef, lastPokerStateRef.turnIdx, action, localRaiseAmount));
      } else {
        window.LostSoundGames?.sendChannelEvent?.("poker_action_req", {
          userId: getMyId(), action, raiseAdd: localRaiseAmount
        });
      }
    },
    handleRemoteAction(payload) {
      if (!amHost() || !lastPokerStateRef || lastPokerStateRef.phase === "showdown") return;
      const cur = lastPokerStateRef.players[lastPokerStateRef.turnIdx];
      if (!cur || String(cur.userId) !== String(payload.userId)) return;
      pushPokerState(applyPokerActionToState(lastPokerStateRef, lastPokerStateRef.turnIdx, payload.action, payload.raiseAdd));
    },
    markReady() {
      if (!lastPokerStateRef || lastPokerStateRef.phase !== "showdown") return;
      const curBalance = window.LostSoundGames?.getMyTokenBalance ? window.LostSoundGames.getMyTokenBalance() : 0;
      if (curBalance < 100) {
        window.LostSoundGames?.showOutOfTokensModal?.();
        return;
      }
      const fallbackMe = lastPokerStateRef.players.find(p => !p.isBot);
      const myId = getMyId() || (fallbackMe ? String(fallbackMe.userId) : "");
      if (!myId) return;
      if (amHost()) {
        this.handleRemoteReady(myId);
      } else {
        window.LostSoundGames?.sendChannelEvent?.("poker_ready_req", { userId: myId });
      }
    },
    handleRemoteReady(userId) {
      if (!amHost() || !lastPokerStateRef || lastPokerStateRef.phase !== "showdown") return;
      if (!Array.isArray(lastPokerStateRef.readyIds)) lastPokerStateRef.readyIds = [];
      const uid = String(userId);
      if (!lastPokerStateRef.readyIds.includes(uid)) {
        lastPokerStateRef.readyIds.push(uid);
      }
      const realPlayers = lastPokerStateRef.players.filter(p => !p.isBot);
      if (realPlayers.length <= 1 || realPlayers.every(p => lastPokerStateRef.readyIds.includes(String(p.userId)))) {
        startNextHandFromReady(lastPokerStateRef);
        return;
      }
      pushPokerState(lastPokerStateRef);
      checkReadyStartNextHand(lastPokerStateRef);
    },
    requestJoin() {
      const myId = getMyId();
      if (!myId) return;
      myJoinRequested = true;
      window.LostSoundGames?.sendChannelEvent?.("poker_join_request", {
        user_id: myId,
        display_name: window.LostSoundGames?.getMyDisplayName ? window.LostSoundGames.getMyDisplayName() : (window.currentProfile?.display_name || window.currentUser?.email?.split("@")[0] || "Player"),
        avatar_url: findParticipantAvatar(myId)
      });
      if (lastPokerStateRef) syncPokerDOM(lastPokerStateRef);
    },
    handleJoinRequest(req) {
      if (!amHost() || !req?.user_id) return;
      const uid = String(req.user_id);
      if (pendingJoinRequests.some(x => String(x.userId) === uid)) return;
      pendingJoinRequests.push({ userId: uid, name: req.display_name || "Player", avatar: req.avatar_url || "" });
      renderJoinRequestsToast();
    },
    respondJoin(userId, approved) {
      const idx = pendingJoinRequests.findIndex(x => String(x.userId) === String(userId));
      if (idx === -1) return;
      const req = pendingJoinRequests.splice(idx, 1)[0];
      if (approved) {
        approvedNextPlayers.push({ user_id: req.userId, display_name: req.name, avatar_url: req.avatar });
        if (lastPokerStateRef?.readyIds && !lastPokerStateRef.readyIds.includes(req.userId)) {
          lastPokerStateRef.readyIds.push(req.userId);
        }
      }
      window.LostSoundGames?.sendChannelEvent?.("poker_join_response", { userId: req.userId, approved });
      renderJoinRequestsToast();
    },
    dealNextHand() {
      if (!lastPokerStateRef || !amHost()) return;
      startNextHandFromReady(lastPokerStateRef);
    },
    cleanup() {
      clearPokerTimers();
      stopPokerVoiceMeter();
      unlockPokerLandscape();
      renderedHandId = null;
      animatedShowdownHandId = null;
      myJoinRequested = false;
    },
    clearTimers: clearPokerTimers
  };

  window.addEventListener("ls-poker-broadcast", (ev) => {
    if (typeof window.__lsPokerBroadcastFn === "function") {
      window.__lsPokerBroadcastFn(ev.detail);
    }
  });
})();






/* ==========================================================================
   CHESS ENGINE v18 (TOURNAMENT SLATE-IVORY + ONLINE TURN CHECK + FULL RULES)
   ========================================================================== */
(function () {
  "use strict";

  const PIECE_UNICODE = {
    wK: "♔", wQ: "♕", wR: "♖", wB: "♗", wN: "♘", wP: "♙",
    bK: "♚", bQ: "♛", bR: "♜", bB: "♝", bN: "♞", bP: "♟"
  };

  let lastState = null;
  let selectedSq = null;
  let legalTargets = [];
  let timerId = null;
  let botTimer = null;
  let broadcastCb = null;

  const tr = (fa, en) => (window.LostSoundGames?.tr ? window.LostSoundGames.tr(fa, en) : fa);
  const amHost = () => (window.LostSoundGames?.isRoomHost ? window.LostSoundGames.isRoomHost() : true);
  const getMyId = () => (window.LostSoundGames?.getMyUserId ? window.LostSoundGames.getMyUserId() : (window.currentUser?.id ? String(window.currentUser.id) : ""));

  function esc(v) {
    return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function initialBoard() {
    return [
      ["bR","bN","bB","bQ","bK","bB","bN","bR"],
      ["bP","bP","bP","bP","bP","bP","bP","bP"],
      [null,null,null,null,null,null,null,null],
      [null,null,null,null,null,null,null,null],
      [null,null,null,null,null,null,null,null],
      [null,null,null,null,null,null,null,null],
      ["wP","wP","wP","wP","wP","wP","wP","wP"],
      ["wR","wN","wB","wQ","wK","wB","wN","wR"]
    ];
  }

  function cloneBoard(b) { return b.map(r => r.slice()); }
  function inBounds(r, c) { return r >= 0 && r < 8 && c >= 0 && c < 8; }
  function colorOf(p) { return p ? p[0] : null; }

  function findKing(board, color) {
    for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) if (board[r][c] === color + "K") return [r, c];
    return null;
  }

  function isSquareAttacked(board, trR, trC, byColor) {
    const pDir = byColor === "w" ? 1 : -1;
    for (const dc of [-1, 1]) {
      const r = trR + pDir, c = trC + dc;
      if (inBounds(r, c) && board[r][c] === byColor + "P") return true;
    }
    for (const [dr, dc] of [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]]) {
      const r = trR + dr, c = trC + dc;
      if (inBounds(r, c) && board[r][c] === byColor + "N") return true;
    }
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      if (!dr && !dc) continue;
      const r = trR + dr, c = trC + dc;
      if (inBounds(r, c) && board[r][c] === byColor + "K") return true;
    }
    for (const [dr, dc] of [[-1,0],[1,0],[0,-1],[0,1]]) {
      let r = trR + dr, c = trC + dc;
      while (inBounds(r, c)) {
        const pc = board[r][c];
        if (pc) { if (colorOf(pc) === byColor && (pc[1] === "R" || pc[1] === "Q")) return true; break; }
        r += dr; c += dc;
      }
    }
    for (const [dr, dc] of [[-1,-1],[-1,1],[1,-1],[1,1]]) {
      let r = trR + dr, c = trC + dc;
      while (inBounds(r, c)) {
        const pc = board[r][c];
        if (pc) { if (colorOf(pc) === byColor && (pc[1] === "B" || pc[1] === "Q")) return true; break; }
        r += dr; c += dc;
      }
    }
    return false;
  }

  function isInCheck(board, color) {
    const k = findKing(board, color);
    return k ? isSquareAttacked(board, k[0], k[1], color === "w" ? "b" : "w") : false;
  }

  function pseudoMoves(st, r, c) {
    const board = st.board, p = board[r][c];
    if (!p) return [];
    const col = p[0], type = p[1], opp = col === "w" ? "b" : "w";
    const out = [];
    if (type === "P") {
      const dir = col === "w" ? -1 : 1, startRow = col === "w" ? 6 : 1;
      if (inBounds(r + dir, c) && !board[r + dir][c]) {
        out.push([r + dir, c]);
        if (r === startRow && !board[r + 2 * dir][c]) out.push([r + 2 * dir, c]);
      }
      for (const dc of [-1, 1]) {
        const nr = r + dir, nc = c + dc;
        if (!inBounds(nr, nc)) continue;
        if (board[nr][nc] && colorOf(board[nr][nc]) === opp) out.push([nr, nc]);
        if (st.enPassant && st.enPassant[0] === nr && st.enPassant[1] === nc) out.push([nr, nc, "ep"]);
      }
    } else if (type === "N") {
      for (const [dr, dc] of [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]]) {
        const nr = r + dr, nc = c + dc;
        if (inBounds(nr, nc) && colorOf(board[nr][nc]) !== col) out.push([nr, nc]);
      }
    } else if (type === "B" || type === "R" || type === "Q") {
      const dirs = [];
      if (type === "B" || type === "Q") dirs.push([-1,-1],[-1,1],[1,-1],[1,1]);
      if (type === "R" || type === "Q") dirs.push([-1,0],[1,0],[0,-1],[0,1]);
      for (const [dr, dc] of dirs) {
        let nr = r + dr, nc = c + dc;
        while (inBounds(nr, nc)) {
          if (!board[nr][nc]) out.push([nr, nc]);
          else { if (colorOf(board[nr][nc]) === opp) out.push([nr, nc]); break; }
          nr += dr; nc += dc;
        }
      }
    } else if (type === "K") {
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
        if (!dr && !dc) continue;
        const nr = r + dr, nc = c + dc;
        if (inBounds(nr, nc) && colorOf(board[nr][nc]) !== col) out.push([nr, nc]);
      }
      if (!isInCheck(board, col)) {
        const row = col === "w" ? 7 : 0;
        if (r === row && c === 4) {
          if (st.castle[col + "K"] && !board[row][5] && !board[row][6] && !isSquareAttacked(board, row, 5, opp) && !isSquareAttacked(board, row, 6, opp)) out.push([row, 6, "ck"]);
          if (st.castle[col + "Q"] && !board[row][3] && !board[row][2] && !board[row][1] && !isSquareAttacked(board, row, 3, opp) && !isSquareAttacked(board, row, 2, opp)) out.push([row, 2, "cq"]);
        }
      }
    }
    return out;
  }

  function applyMoveToBoard(st, fr, fc, trR, trC, flag) {
    const b = cloneBoard(st.board), p = b[fr][fc];
    b[fr][fc] = null;
    if (flag === "ep") b[fr][trC] = null;
    if (flag === "ck") { b[trR][5] = b[trR][7]; b[trR][7] = null; }
    if (flag === "cq") { b[trR][3] = b[trR][0]; b[trR][0] = null; }
    b[trR][trC] = (p && p[1] === "P" && (trR === 0 || trR === 7)) ? p[0] + "Q" : p;
    return b;
  }

  function getLegalMoves(st, r, c) {
    const p = st.board[r][c];
    if (!p) return [];
    return pseudoMoves(st, r, c).filter(([nr, nc, flag]) => !isInCheck(applyMoveToBoard(st, r, c, nr, nc, flag), p[0]));
  }

  function hasAnyLegalMove(st, col) {
    for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
      if (colorOf(st.board[r][c]) === col && getLegalMoves(st, r, c).length > 0) return true;
    }
    return false;
  }

  function fmtClock(sec) {
    const s = Math.max(0, Math.floor(sec));
    return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }

  function pushState(st) {
    lastState = st;
    if (typeof broadcastCb === "function") broadcastCb(st);
    else window.LostSoundGames?.sendChannelEvent?.("game_state", { state: st });
    render(st);
  }

  function doMove(fr, fc, trR, trC) {
    if (!lastState || lastState.phase === "ended") return;
    const hit = getLegalMoves(lastState, fr, fc).find(m => m[0] === trR && m[1] === trC);
    if (!hit) return;

    lastState.history = (lastState.history || []).slice(-10);
    lastState.history.push({
      board: cloneBoard(lastState.board),
      turn: lastState.turn,
      castle: { ...lastState.castle },
      enPassant: lastState.enPassant ? lastState.enPassant.slice() : null,
      lastMove: lastState.lastMove
    });

    const movedPiece = lastState.board[fr][fc];
    lastState.board = applyMoveToBoard(lastState, fr, fc, trR, trC, hit[2]);
    lastState.enPassant = (movedPiece[1] === "P" && Math.abs(trR - fr) === 2) ? [(fr + trR) / 2, fc] : null;
    if (movedPiece === "wK") { lastState.castle.wK = false; lastState.castle.wQ = false; }
    if (movedPiece === "bK") { lastState.castle.bK = false; lastState.castle.bQ = false; }
    if (fr === 7 && fc === 0) lastState.castle.wQ = false;
    if (fr === 7 && fc === 7) lastState.castle.wK = false;
    if (fr === 0 && fc === 0) lastState.castle.bQ = false;
    if (fr === 0 && fc === 7) lastState.castle.bK = false;

    lastState.lastMove = [fr, fc, trR, trC];
    const nextCol = lastState.turn === "w" ? "b" : "w";
    lastState.turn = nextCol;
    selectedSq = null; legalTargets = [];

    const check = isInCheck(lastState.board, nextCol);
    if (!hasAnyLegalMove(lastState, nextCol)) {
      lastState.phase = "ended";
      lastState.winnerText = check
        ? tr(`کیش و مات! ${nextCol === "b" ? lastState.players[0].name : lastState.players[1].name} برنده شد`, `Checkmate! ${nextCol === "b" ? lastState.players[0].name : lastState.players[1].name} wins`)
        : tr("پات! بازی مساوی شد.", "Stalemate! Draw.");
      lastState.lastNote = lastState.winnerText;
    } else {
      lastState.lastNote = check ? tr("کیش!", "Check!") : (nextCol === "w" ? tr("نوبت سفید", "White's turn") : tr("نوبت سیاه", "Black's turn"));
    }

    pushState(lastState);
    if (lastState.phase !== "ended" && amHost() && lastState.players[nextCol === "w" ? 0 : 1].isBot) {
      botTimer = setTimeout(runBotMove, 650);
    }
  }

  function runBotMove() {
    if (!lastState || lastState.phase === "ended") return;
    const col = lastState.turn;
    const all = [];
    for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
      if (colorOf(lastState.board[r][c]) === col) {
        getLegalMoves(lastState, r, c).forEach(m => {
          const cap = lastState.board[m[0]][m[1]];
          const val = cap ? ({ P: 1, N: 3, B: 3, R: 5, Q: 9, K: 50 }[cap[1]] || 2) : 0;
          all.push({ fr: r, fc: c, tr: m[0], tc: m[1], score: val + Math.random() * 0.5 });
        });
      }
    }
    if (!all.length) return;
    all.sort((a, b) => b.score - a.score);
    doMove(all[0].fr, all[0].fc, all[0].tr, all[0].tc);
  }

  function startClock() {
    if (timerId) clearInterval(timerId);
    timerId = setInterval(() => {
      if (!lastState || lastState.phase === "ended") return;
      const k = lastState.turn === "w" ? 0 : 1;
      lastState.clocks[k] = Math.max(0, (lastState.clocks[k] || 0) - 1);
      const el = document.getElementById(`lgChClock${k}`);
      if (el) el.textContent = fmtClock(lastState.clocks[k]);
    }, 1000);
  }

  function myChessColor(st) {
    const uid = getMyId();
    if (!uid) return "w";
    if (String(st.players[0].userId) === uid) return "w";
    if (String(st.players[1].userId) === uid) return "b";
    return null;
  }

  function render(st) {
    const body = document.getElementById("lgBody");
    if (!body || !st) return;
    lastState = st;

    const pW = st.players[0], pB = st.players[1];
    const lm = st.lastMove || [];
    const targetSet = new Set(legalTargets.map(m => `${m[0]},${m[1]}`));

    let sqHTML = "";
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const dark = (r + c) % 2 === 1;
        const pc = st.board[r][c];
        const isSel = selectedSq && selectedSq[0] === r && selectedSq[1] === c;
        const isLast = (lm[0] === r && lm[1] === c) || (lm[2] === r && lm[3] === c);
        const isTarget = targetSet.has(`${r},${c}`);
        sqHTML += `<button type="button" class="lg-ch-sq ${dark ? "dark" : "light"} ${isSel ? "sel" : ""} ${isLast ? "last" : ""} ${isTarget ? "target" : ""}" onclick="LostSoundChess.tap(${r},${c})">${pc ? `<span class="lg-ch-pc ${pc[0]}">${PIECE_UNICODE[pc]}</span>` : (isTarget ? `<span class="lg-ch-dot"></span>` : "")}</button>`;
      }
    }

    const pCard = (p, idx, active) => {
      const avUrl = !p.isBot ? (p.avatar || window.LostSoundGames?.findRealAvatar?.(p.userId) || "") : "";
      const muted = !p.isBot && window.LostSoundGames?.isUserMuted?.(p.userId);
      return `
        <div class="lg-kh-pcard ${active ? "active" : ""}">
          <div class="lg-kh-pav">
            ${avUrl ? `<img src="${esc(avUrl)}" onerror="this.remove();">` : esc((p.name || "P")[0].toUpperCase())}
            ${!p.isBot ? `<i class="lg-mini-mic ${muted ? "muted" : "on"}">${muted ? "🔇" : "🎙"}</i>` : ""}
          </div>
          <div class="lg-kh-pinfo"><b>${esc(p.name)}</b><small>${idx === 0 ? "♔" : "♚"} <span id="lgChClock${idx}">${fmtClock(st.clocks[idx])}</span></small></div>
        </div>`;
    };

    body.innerHTML = `
      <div class="lg-kh-shell">
        <div class="lg-kh-top">${pCard(pB, 1, st.turn === "b" && st.phase !== "ended")}</div>
        <div class="lg-kh-note">${esc(st.lastNote || "")}</div>
        <div class="lg-kh-frame">
          <div class="lg-ch-grid">${sqHTML}</div>
          ${st.phase === "ended" ? `<div class="lg-kh-win"><h3>${esc(st.winnerText || "")}</h3>${amHost() ? `<button type="button" class="lg-btn lg-action-gold" onclick="LostSoundChess.restart()">${tr("بازی دوباره", "Play Again")}</button>` : ""}</div>` : ""}
        </div>
        <div class="lg-kh-top">${pCard(pW, 0, st.turn === "w" && st.phase !== "ended")}</div>
        <div class="lg-kh-bottom">
          <button type="button" class="lg-btn danger" onclick="LostSoundChess.resign()">${tr("تسلیم", "Resign")}</button>
          <button type="button" class="lg-btn lg-action-gold" onclick="LostSoundChess.offerDraw()">${tr("مساوی", "Draw")}</button>
          <button type="button" class="lg-btn" onclick="LostSoundChess.undo()">${tr("بازگشت", "Undo")}</button>
          <button type="button" class="lg-btn lg-voice-btn" onclick="LostSoundGames.toggleRoomVoiceChat()">🎙</button>
          <button type="button" class="lg-btn lg-chat-btn" onclick="LostSoundGames.openRoomTextChat()">💬</button>
        </div>
      </div>`;

    startClock();
  }

  function buildInitial(stagePlayers, includeBots) {
    const p0 = stagePlayers[0] || { user_id: "ch-w", display_name: "White" };
    const p1 = stagePlayers[1] || { user_id: "ch-bot-1", display_name: "Bot", isBot: true };
    return {
      game: "chess",
      phase: "playing",
      board: initialBoard(),
      turn: "w",
      castle: { wK: true, wQ: true, bK: true, bQ: true },
      enPassant: null,
      lastMove: null,
      history: [],
      clocks: [300, 300],
      players: [
        { userId: String(p0.user_id), name: p0.display_name || "White", avatar: p0.avatar_url || "", isBot: Boolean(p0.isBot) },
        { userId: String(p1.user_id), name: p1.display_name || "Black", avatar: p1.avatar_url || "", isBot: Boolean(p1.isBot || (!stagePlayers[1] && includeBots)) }
      ],
      lastNote: tr("نوبت سفید", "White's turn"),
      winnerText: ""
    };
  }

  window.LostSoundChess = {
    startFromStage(stagePlayers, includeBots, cb) {
      broadcastCb = cb || null;
      selectedSq = null; legalTargets = [];
      pushState(buildInitial(stagePlayers, includeBots));
    },
    receiveRemoteState(st) {
      if (!st || st.game !== "chess") return;
      render(st);
    },
    tap(r, c) {
      if (!lastState || lastState.phase === "ended") return;
      if (window.LostSoundGames?.isSpectating?.()) return;
      const curCol = lastState.turn;
      const myCol = myChessColor(lastState);
      const curPlayer = lastState.players[curCol === "w" ? 0 : 1];
      if (!curPlayer.isBot && myCol && myCol !== curCol) return;

      const pc = lastState.board[r][c];
      if (selectedSq && legalTargets.some(m => m[0] === r && m[1] === c)) {
        if (amHost()) doMove(selectedSq[0], selectedSq[1], r, c);
        else window.LostSoundGames?.sendChannelEvent?.("chess_action_req", { type: "move", userId: getMyId(), fr: selectedSq[0], fc: selectedSq[1], tr: r, tc: c });
        return;
      }
      if (pc && colorOf(pc) === curCol) {
        selectedSq = [r, c];
        legalTargets = getLegalMoves(lastState, r, c);
        render(lastState);
      } else {
        selectedSq = null; legalTargets = [];
        render(lastState);
      }
    },
    undo() {
      if (!lastState || !lastState.history?.length) return;
      if (!amHost()) return window.LostSoundGames?.sendChannelEvent?.("chess_action_req", { type: "undo", userId: getMyId() });
      const snap = lastState.history.pop();
      lastState.board = snap.board;
      lastState.turn = snap.turn;
      lastState.castle = snap.castle;
      lastState.enPassant = snap.enPassant;
      lastState.lastMove = snap.lastMove;
      lastState.phase = "playing";
      lastState.lastNote = tr("حرکت برگردانده شد", "Move undone");
      pushState(lastState);
    },
    resign() {
      if (!lastState || lastState.phase === "ended") return;
      window.LostSoundGames?.showConfirmLeaveModal?.(() => {
        if (!amHost()) return window.LostSoundGames?.sendChannelEvent?.("chess_action_req", { type: "resign", userId: getMyId() });
        lastState.phase = "ended";
        lastState.winnerText = tr("بازی با تسلیم پایان یافت.", "Game ended by resignation.");
        lastState.lastNote = lastState.winnerText;
        pushState(lastState);
      });
    },
    offerDraw() {
      if (!lastState || lastState.phase === "ended") return;
      if (!amHost()) return window.LostSoundGames?.sendChannelEvent?.("chess_action_req", { type: "draw", userId: getMyId() });
      lastState.phase = "ended";
      lastState.winnerText = tr("بازی با توافق مساوی شد.", "Game ended in a draw.");
      lastState.lastNote = lastState.winnerText;
      pushState(lastState);
    },
    handleRemoteAction(payload) {
      if (!amHost() || !lastState || !payload) return;
      if (payload.type === "move") {
        const curPlayer = lastState.players[lastState.turn === "w" ? 0 : 1];
        if (curPlayer && String(curPlayer.userId) === String(payload.userId)) doMove(payload.fr, payload.fc, payload.tr, payload.tc);
      } else if (payload.type === "undo") this.undo();
      else if (payload.type === "resign") {
        lastState.phase = "ended";
        lastState.winnerText = tr("بازی با تسلیم پایان یافت.", "Game ended by resignation.");
        lastState.lastNote = lastState.winnerText;
        pushState(lastState);
      } else if (payload.type === "draw") this.offerDraw();
    },
    restart() {
      if (!lastState || !amHost()) return;
      const raw = lastState.players.map(p => ({ user_id: p.userId, display_name: p.name, avatar_url: p.avatar, isBot: p.isBot }));
      pushState(buildInitial(raw, true));
    },
    cleanup() {
      if (timerId) { clearInterval(timerId); timerId = null; }
      if (botTimer) { clearTimeout(botTimer); botTimer = null; }
      selectedSq = null; legalTargets = []; lastState = null;
    }
  };
})();



/* ==========================================================================
   BACKGAMMON ENGINE v18 (FIXED CHECKER ALIGNMENT + EXACT BEAR OFF + HIGHLIGHTS + BOT AI)
   ========================================================================== */
(function () {
  "use strict";

  let lastState = null;
  let selectedPt = null;
  let rollTimer = null;
  let botTimer = null;
  let broadcastCb = null;

  const tr = (fa, en) => (window.LostSoundGames?.tr ? window.LostSoundGames.tr(fa, en) : fa);
  const amHost = () => (window.LostSoundGames?.isRoomHost ? window.LostSoundGames.isRoomHost() : true);
  const getMyId = () => (window.LostSoundGames?.getMyUserId ? window.LostSoundGames.getMyUserId() : (window.currentUser?.id ? String(window.currentUser.id) : ""));

  function esc(v) {
    return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function clearTimers() {
    if (rollTimer) { clearTimeout(rollTimer); rollTimer = null; }
    if (botTimer) { clearTimeout(botTimer); botTimer = null; }
  }

  function die() {
    if (window.crypto?.getRandomValues) {
      const a = new Uint32Array(1);
      window.crypto.getRandomValues(a);
      return (a[0] % 6) + 1;
    }
    return Math.floor(Math.random() * 6) + 1;
  }

  // Points 0..23: positive = white (moves 23 -> 0, home 0..5 bottom-right)
  //                negative = black (moves 0 -> 23, home 18..23 top-right)
  function initPoints() {
    const pts = Array(24).fill(0);
    pts[23] = 2; pts[12] = 5; pts[7] = 3; pts[5] = 5;
    pts[0] = -2; pts[11] = -5; pts[16] = -3; pts[18] = -5;
    return pts;
  }

  function calcPip(st, side) {
    let pip = 0;
    if (side === "w") {
      pip += st.bar.w * 25;
      for (let i = 0; i < 24; i++) if (st.points[i] > 0) pip += st.points[i] * (i + 1);
    } else {
      pip += st.bar.b * 25;
      for (let i = 0; i < 24; i++) if (st.points[i] < 0) pip += Math.abs(st.points[i]) * (24 - i);
    }
    return pip;
  }

  function canBearOff(st, side) {
    if (st.bar[side] > 0) return false;
    if (side === "w") {
      for (let i = 6; i < 24; i++) if (st.points[i] > 0) return false;
    } else {
      for (let i = 0; i < 18; i++) if (st.points[i] < 0) return false;
    }
    return true;
  }

  function isTargetOpen(pts, idx, side) {
    if (idx < 0 || idx > 23) return false;
    return side === "w" ? pts[idx] >= -1 : pts[idx] <= 1;
  }

  function getMovesForDie(st, d) {
    const side = st.turn;
    const moves = [];
    if (st.bar[side] > 0) {
      const target = side === "w" ? 24 - d : d - 1;
      if (isTargetOpen(st.points, target, side)) moves.push({ from: "bar", to: target, d });
      return moves;
    }
    const bear = canBearOff(st, side);
    for (let i = 0; i < 24; i++) {
      const mine = side === "w" ? st.points[i] > 0 : st.points[i] < 0;
      if (!mine) continue;
      const target = side === "w" ? i - d : i + d;
      if (target >= 0 && target <= 23) {
        if (isTargetOpen(st.points, target, side)) moves.push({ from: i, to: target, d });
      } else if (bear) {
        const exact = side === "w" ? target === -1 : target === 24;
        let hasHigher = false;
        if (side === "w") {
          for (let j = i + 1; j <= 5; j++) if (st.points[j] > 0) { hasHigher = true; break; }
        } else {
          for (let j = i - 1; j >= 18; j--) if (st.points[j] < 0) { hasHigher = true; break; }
        }
        if (exact || !hasHigher) moves.push({ from: i, to: "off", d });
      }
    }
    return moves;
  }

  function getAllLegalMoves(st) {
    const seen = new Set();
    const out = [];
    (st.movesLeft || []).forEach(d => {
      getMovesForDie(st, d).forEach(m => {
        const k = `${m.from}->${m.to}:${m.d}`;
        if (!seen.has(k)) { seen.add(k); out.push(m); }
      });
    });
    return out;
  }

  function pushState(st) {
    lastState = st;
    if (typeof broadcastCb === "function") broadcastCb(st);
    else window.LostSoundGames?.sendChannelEvent?.("game_state", { state: st });
    render(st);
  }

  function applyBgMove(st, from, to, d) {
    const side = st.turn;
    const opp = side === "w" ? "b" : "w";
    st.history = (st.history || []).slice(-10);
    st.history.push({ points: st.points.slice(), bar: { ...st.bar }, off: { ...st.off }, movesLeft: st.movesLeft.slice(), turn: st.turn });

    if (from === "bar") st.bar[side]--;
    else st.points[from] += (side === "w" ? -1 : 1);

    if (to === "off") {
      st.off[side]++;
    } else {
      if (side === "w" && st.points[to] === -1) { st.points[to] = 1; st.bar[opp]++; }
      else if (side === "b" && st.points[to] === 1) { st.points[to] = -1; st.bar[opp]++; }
      else st.points[to] += (side === "w" ? 1 : -1);
    }

    const dIdx = st.movesLeft.indexOf(d);
    if (dIdx >= 0) st.movesLeft.splice(dIdx, 1);

    if (st.off[side] >= 15) {
      st.phase = "ended";
      st.winnerText = tr(`${st.players[side === "w" ? 0 : 1].name} برنده تخته نرد شد!`, `${st.players[side === "w" ? 0 : 1].name} won Backgammon!`);
      st.lastNote = st.winnerText;
      return st;
    }

    if (st.movesLeft.length === 0 || getAllLegalMoves(st).length === 0) {
      st.turn = opp;
      st.movesLeft = [];
      st.dice = [];
      st.lastNote = tr(`نوبت ${st.players[opp === "w" ? 0 : 1].name} — تاس بریز`, `${st.players[opp === "w" ? 0 : 1].name}'s turn — roll dice`);
    } else {
      st.lastNote = tr(`حرکت‌های باقی‌مانده: ${st.movesLeft.join(" ، ")}`, `Moves left: ${st.movesLeft.join(", ")}`);
    }
    selectedPt = null;
    return st;
  }

  function scheduleBot(st) {
    if (botTimer) { clearTimeout(botTimer); botTimer = null; }
    if (!amHost() || !st || st.phase === "ended" || st.rolling) return;
    const curP = st.players[st.turn === "w" ? 0 : 1];
    if (!curP || !curP.isBot) return;

    if (!st.movesLeft.length) {
      botTimer = setTimeout(() => rollDiceInternal(true), 800);
    } else {
      botTimer = setTimeout(() => {
        if (!lastState || lastState.phase === "ended") return;
        const all = getAllLegalMoves(lastState);
        if (!all.length) return;
        // Prefer hitting blots, bearing off, or advancing from bar
        all.sort((a, b) => {
          const score = (m) => {
            if (m.to === "off") return 100;
            if (m.from === "bar") return 80;
            const oppHit = lastState.turn === "w" ? lastState.points[m.to] === -1 : lastState.points[m.to] === 1;
            return oppHit ? 60 : Math.random() * 20;
          };
          return score(b) - score(a);
        });
        const pick = all[0];
        pushState(applyBgMove(lastState, pick.from, pick.to, pick.d));
      }, 720);
    }
  }

  function myBgSide(st) {
    const uid = getMyId();
    if (!uid) return "w";
    if (String(st.players[0].userId) === uid) return "w";
    if (String(st.players[1].userId) === uid) return "b";
    return null;
  }

  function rollDiceInternal(isBotCall = false) {
    if (!lastState || lastState.phase === "ended" || lastState.movesLeft.length > 0 || lastState.rolling) return;
    if (!isBotCall && window.LostSoundGames?.isSpectating?.()) return;
    const curP = lastState.players[lastState.turn === "w" ? 0 : 1];
    if (!isBotCall && !curP.isBot && myBgSide(lastState) && myBgSide(lastState) !== lastState.turn) return;
    if (!amHost() && !isBotCall) {
      window.LostSoundGames?.sendChannelEvent?.("backgammon_action_req", { type: "roll", userId: getMyId() });
      return;
    }

    lastState.rolling = true;
    pushState(lastState);
    if (rollTimer) clearTimeout(rollTimer);
    rollTimer = setTimeout(() => {
      rollTimer = null;
      if (!lastState || lastState.phase === "ended") return;
      const d1 = die(), d2 = die();
      lastState.rolling = false;
      lastState.dice = [d1, d2];
      lastState.movesLeft = d1 === d2 ? [d1, d1, d1, d1] : [d1, d2];
      if (getAllLegalMoves(lastState).length === 0) {
        const opp = lastState.turn === "w" ? "b" : "w";
        lastState.lastNote = tr(`تاس ${d1}-${d2} آمد — حرکتی ممکن نیست!`, `Rolled ${d1}-${d2} — blocked!`);
        lastState.turn = opp;
        lastState.movesLeft = [];
      } else {
        lastState.lastNote = tr(`تاس: ${d1} و ${d2}${d1 === d2 ? " (جفت! ۴ حرکت)" : ""}`, `Dice: ${d1} & ${d2}${d1 === d2 ? " (Doubles! 4 moves)" : ""}`);
      }
      pushState(lastState);
    }, 520);
  }

  function renderPoint(st, idx, isTop, movableFromSet, validToSet) {
    const val = st.points[idx];
    const abs = Math.abs(val);
    const col = val > 0 ? "w" : "b";
    const isSel = selectedPt === idx;
    const isDark = idx % 2 === 0;
    const crowded = abs >= 5 ? "crowded" : "";
    const canPick = movableFromSet.has(idx) && selectedPt === null;
    const canLand = validToSet.has(idx);
    const checkers = Array.from({ length: Math.min(abs, 5) }, () => `<span class="lg-bg-chk ${col}"></span>`).join("");
    const countTag = abs > 5 ? `<b class="lg-bg-cnt">${abs}</b>` : "";
    return `<button type="button" class="lg-bg-pt ${isTop ? "top" : "bot"} ${isDark ? "dark" : "light"} ${crowded} ${isSel ? "sel" : ""} ${canPick ? "can-pick" : ""} ${canLand ? "can-land" : ""}" onclick="LostSoundBackgammon.tapPt(${idx})">${checkers}${countTag}</button>`;
  }

  function render(st) {
    const body = document.getElementById("lgBody");
    if (!body || !st) return;
    lastState = st;
    const pW = st.players[0], pB = st.players[1];
    const isSpec = Boolean(window.LostSoundGames?.isSpectating?.());
    const curP = st.players[st.turn === "w" ? 0 : 1];
    const mySide = myBgSide(st);
    const isMyTurn = !isSpec && st.phase !== "ended" && !curP.isBot && (!mySide || mySide === st.turn);

    const allMoves = isMyTurn ? getAllLegalMoves(st) : [];
    const movableFromSet = new Set(allMoves.map(m => m.from));
    const validToSet = new Set(selectedPt !== null ? allMoves.filter(m => m.from === selectedPt).map(m => m.to) : []);
    const canBearSelected = selectedPt !== null && validToSet.has("off");

    const topLeft = [12, 13, 14, 15, 16, 17].map(i => renderPoint(st, i, true, movableFromSet, validToSet)).join("");
    const topRight = [18, 19, 20, 21, 22, 23].map(i => renderPoint(st, i, true, movableFromSet, validToSet)).join("");
    const botLeft = [11, 10, 9, 8, 7, 6].map(i => renderPoint(st, i, false, movableFromSet, validToSet)).join("");
    const botRight = [5, 4, 3, 2, 1, 0].map(i => renderPoint(st, i, false, movableFromSet, validToSet)).join("");
    const canRoll = isMyTurn && st.movesLeft.length === 0 && !st.rolling;

    const pCard = (p, sideKey, active) => {
      const avUrl = !p.isBot ? (p.avatar || window.LostSoundGames?.findRealAvatar?.(p.userId) || "") : "";
      const muted = !p.isBot && window.LostSoundGames?.isUserMuted?.(p.userId);
      return `
        <div class="lg-kh-pcard ${active ? "active" : ""}">
          <div class="lg-kh-pav">
            ${avUrl ? `<img src="${esc(avUrl)}" onerror="this.remove();">` : (sideKey === "w" ? "W" : "B")}
            ${!p.isBot ? `<i class="lg-mini-mic ${muted ? "muted" : "on"}">${muted ? "🔇" : "🎙"}</i>` : ""}
          </div>
          <div class="lg-kh-pinfo"><b>${esc(p.name)}</b><small>PIP: ${calcPip(st, sideKey)} • Off: ${st.off[sideKey]}/15</small></div>
        </div>`;
    };

    body.innerHTML = `
      <div class="lg-kh-shell lg-bg-shell">
        <div class="lg-kh-top">
          ${pCard(pB, "b", st.turn === "b" && st.phase !== "ended")}
          <button type="button" class="lg-bg-cube" onclick="LostSoundBackgammon.doubleCube()">×${st.cube || 1}</button>
        </div>

        <div class="lg-kh-note">${esc(st.lastNote || "")}</div>

        <div class="lg-kh-frame lg-bg-frame">
          <div class="lg-bg-board">
            <div class="lg-bg-half">
              <div class="lg-bg-row">${topLeft}</div>
              <div class="lg-bg-row">${botLeft}</div>
            </div>
            <div class="lg-bg-bar ${selectedPt === "bar" ? "sel" : ""}" onclick="LostSoundBackgammon.tapBar()">
              <div class="lg-bg-hinge"></div>
              <div class="lg-bg-bar-chks">
                ${st.bar.b > 0 ? `<span class="lg-bg-chk b">${st.bar.b}</span>` : ""}
                ${st.bar.w > 0 ? `<span class="lg-bg-chk w">${st.bar.w}</span>` : ""}
              </div>
              <div class="lg-bg-hinge"></div>
            </div>
            <div class="lg-bg-half">
              <div class="lg-bg-row">${topRight}</div>
              <div class="lg-bg-row">${botRight}</div>
            </div>
          </div>
          ${st.dice.length || st.rolling ? `<div class="lg-bg-dice-float ${st.rolling ? "rolling" : ""}"><span>${st.dice[0] ?? "•"}</span><span>${st.dice[1] ?? "•"}</span></div>` : ""}
          ${st.phase === "ended" ? `<div class="lg-kh-win"><h3>${esc(st.winnerText || "")}</h3>${amHost() ? `<button type="button" class="lg-btn lg-action-gold" onclick="LostSoundBackgammon.restart()">${tr("بازی دوباره", "Play Again")}</button>` : ""}</div>` : ""}
        </div>

        <div class="lg-kh-top">
          ${pCard(pW, "w", st.turn === "w" && st.phase !== "ended")}
          ${canBearSelected ? `<button type="button" class="lg-btn lg-action-gold" onclick="LostSoundBackgammon.bearOff()">${tr("خروج مهره", "Bear Off")}</button>` : ""}
        </div>

        <div class="lg-kh-bottom">
          <button type="button" class="lg-btn" onclick="LostSoundBackgammon.undo()">${tr("بازگشت", "Undo")}</button>
          <button type="button" class="lg-btn lg-action-gold" ${!canRoll ? "disabled" : ""} onclick="LostSoundBackgammon.roll()">🎲 ${tr("تاس بریز", "ROLL DICE")}</button>
          <button type="button" class="lg-btn lg-voice-btn" onclick="LostSoundGames.toggleRoomVoiceChat()">🎙</button>
          <button type="button" class="lg-btn lg-chat-btn" onclick="LostSoundGames.openRoomTextChat()">💬</button>
        </div>
      </div>`;

    scheduleBot(st);
  }

  function buildInitial(stagePlayers, includeBots) {
    const p0 = stagePlayers[0] || { user_id: "bg-w", display_name: "White" };
    const p1 = stagePlayers[1] || { user_id: "bg-bot-1", display_name: "Bot", isBot: true };
    return {
      game: "backgammon",
      phase: "playing",
      points: initPoints(),
      bar: { w: 0, b: 0 },
      off: { w: 0, b: 0 },
      turn: "w",
      dice: [],
      movesLeft: [],
      rolling: false,
      cube: 1,
      history: [],
      players: [
        { userId: String(p0.user_id), name: p0.display_name || "White", avatar: p0.avatar_url || "", isBot: Boolean(p0.isBot) },
        { userId: String(p1.user_id), name: p1.display_name || "Black", avatar: p1.avatar_url || "", isBot: Boolean(p1.isBot || (!stagePlayers[1] && includeBots)) }
      ],
      lastNote: tr("برای شروع تاس بریز!", "Roll dice to start!"),
      winnerText: ""
    };
  }

  window.LostSoundBackgammon = {
    startFromStage(stagePlayers, includeBots, cb) {
      broadcastCb = cb || null;
      selectedPt = null;
      pushState(buildInitial(stagePlayers, includeBots));
    },
    receiveRemoteState(st) {
      if (!st || st.game !== "backgammon") return;
      render(st);
    },
    roll() { rollDiceInternal(false); },
    tapBar() {
      if (!lastState || lastState.bar[lastState.turn] <= 0) return;
      selectedPt = "bar";
      render(lastState);
    },
    tapPt(idx) {
      if (!lastState || lastState.phase === "ended" || !lastState.movesLeft.length) return;
      if (window.LostSoundGames?.isSpectating?.()) return;
      const side = lastState.turn;
      const curP = lastState.players[side === "w" ? 0 : 1];
      if (!curP.isBot && myBgSide(lastState) && myBgSide(lastState) !== side) return;

      if (selectedPt !== null) {
        const allM = getAllLegalMoves(lastState);
        const valid = allM.find(m => m.from === selectedPt && m.to === idx);
        if (valid) {
          if (amHost()) pushState(applyBgMove(lastState, valid.from, valid.to, valid.d));
          else window.LostSoundGames?.sendChannelEvent?.("backgammon_action_req", { type: "move", userId: getMyId(), from: valid.from, to: valid.to, d: valid.d });
          return;
        }
      }
      const mine = side === "w" ? lastState.points[idx] > 0 : lastState.points[idx] < 0;
      selectedPt = mine ? idx : null;
      render(lastState);
    },
    bearOff() {
      if (!lastState || selectedPt === null || !canBearOff(lastState, lastState.turn)) return;
      const valid = getAllLegalMoves(lastState).find(m => m.from === selectedPt && m.to === "off");
      if (!valid) return;
      if (amHost()) pushState(applyBgMove(lastState, valid.from, "off", valid.d));
      else window.LostSoundGames?.sendChannelEvent?.("backgammon_action_req", { type: "move", userId: getMyId(), from: valid.from, to: "off", d: valid.d });
    },
    doubleCube() {
      if (!lastState || lastState.phase === "ended") return;
      if (!amHost()) return window.LostSoundGames?.sendChannelEvent?.("backgammon_action_req", { type: "double", userId: getMyId() });
      lastState.cube = Math.min(64, (lastState.cube || 1) * 2);
      lastState.lastNote = tr(`مکعب دابل شد: ×${lastState.cube}`, `Doubling cube: ×${lastState.cube}`);
      pushState(lastState);
    },
    undo() {
      if (!lastState || !lastState.history?.length) return;
      if (!amHost()) return window.LostSoundGames?.sendChannelEvent?.("backgammon_action_req", { type: "undo", userId: getMyId() });
      const snap = lastState.history.pop();
      lastState.points = snap.points;
      lastState.bar = snap.bar;
      lastState.off = snap.off;
      lastState.movesLeft = snap.movesLeft;
      lastState.turn = snap.turn;
      selectedPt = null;
      pushState(lastState);
    },
    handleRemoteAction(payload) {
      if (!amHost() || !lastState || !payload) return;
      const curP = lastState.players[lastState.turn === "w" ? 0 : 1];
      if (payload.type === "roll" && curP && String(curP.userId) === String(payload.userId)) rollDiceInternal(true);
      else if (payload.type === "move" && curP && String(curP.userId) === String(payload.userId)) pushState(applyBgMove(lastState, payload.from, payload.to, payload.d));
      else if (payload.type === "double") this.doubleCube();
      else if (payload.type === "undo") this.undo();
    },
    restart() {
      if (!lastState || !amHost()) return;
      const raw = lastState.players.map(p => ({ user_id: p.userId, display_name: p.name, avatar_url: p.avatar, isBot: p.isBot }));
      pushState(buildInitial(raw, true));
    },
    cleanup() {
      clearTimers();
      selectedPt = null; lastState = null;
    }
  };
})();
