/* Multijoueur en ligne WebRTC P2P (Salon privé, Code court, Tour lancé Qualif + Vraie Grille + Course 20 Hz) */
(function (global) {
  'use strict';

  const PEER_PREFIX = 'prgtv3-';
  const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const MAX_PLAYERS = 6;
  const SEND_INTERVAL_MS = 50; // 20 Hz
  const QUALIF_GRACE_MS = 25000;
  const PLAYER_COLORS = ['#38bdf8', '#fb923c', '#a78bfa', '#4ade80', '#f472b6', '#facc15'];
  const PSEUDO_KEY = 'gt-online-pseudo-v3';

  let peerJsPromise = null;
  function loadPeerJS() {
    if (global.Peer) return Promise.resolve(global.Peer);
    if (peerJsPromise) return peerJsPromise;
    const sources = [
      'vendor/peerjs/peerjs.min.js',
      'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js',
      'https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js'
    ];
    peerJsPromise = new Promise((resolve, reject) => {
      let idx = 0;
      const tryNext = () => {
        if (global.Peer) { resolve(global.Peer); return; }
        if (idx >= sources.length) {
          peerJsPromise = null;
          reject(new Error('Impossible de charger le module réseau WebRTC (PeerJS). Vérifie ta connexion Internet.'));
          return;
        }
        const s = document.createElement('script');
        s.src = sources[idx++];
        s.async = true;
        s.onload = () => { if (global.Peer) resolve(global.Peer); else tryNext(); };
        s.onerror = () => { s.remove(); tryNext(); };
        document.head.appendChild(s);
      };
      tryNext();
    });
    return peerJsPromise;
  }

  function escHtml(str) {
    return String(str || '').replace(/[&<>\x22\x27]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function makeRoomCode() {
    let out = 'GT';
    for (let i = 0; i < 4; i++) out += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    return out;
  }

  function getSavedPseudo() {
    try {
      const v = (localStorage.getItem(PSEUDO_KEY) || '').trim();
      if (v) return v.slice(0, 16);
    } catch (_) {}
    return 'Pilote' + Math.floor(10 + Math.random() * 89);
  }

  function savePseudo(name) {
    try { localStorage.setItem(PSEUDO_KEY, name); } catch (_) {}
  }

  function buildMyProfile(peerId) {
    const api = global.GTGameAPI;
    const car = api.currentCar;
    const paint = api.getCarPaintSpec(car);
    const trim = api.getCarTrimSpec(car, true);
    const eff = api.activePlayerCar || car;
    const inputEl = document.getElementById('onlinePseudoInput');
    let pseudo = (inputEl && inputEl.value.trim()) || getSavedPseudo();
    pseudo = pseudo.replace(/\s+/g, ' ').slice(0, 16) || 'Pilote';
    savePseudo(pseudo);
    return {
      peerId: peerId || 'local',
      name: pseudo,
      carId: car.id,
      carLabel: `${car.brand} ${car.name}` + (eff.totalUpgradeLevel > 0 ? ` N.${eff.totalUpgradeLevel}` : ''),
      paint: {
        hex: paint.hex & 0xffffff,
        metalness: paint.metalness,
        roughness: paint.roughness,
        clearcoat: paint.clearcoat,
        finish: paint.finish || 'metallic',
        isCustom: !!paint.isCustom
      },
      trim: {
        wheelHex: trim.wheelHex & 0xffffff,
        caliperHex: trim.caliperHex & 0xffffff,
        accentHex: trim.accentHex & 0xffffff,
        hasCustomWheel: !!trim.hasCustomWheel,
        hasCustomCaliper: !!trim.hasCustomCaliper,
        hasCustomAccent: !!trim.hasCustomAccent
      },
      ready: false,
      ping: 0,
      qualifTime: null,
      qualifDone: false,
      qualifReset: false,
      gridSlot: 0,
      finishTime: null
    };
  }

  function makeNameplateSprite(name, colorHex) {
    const c = document.createElement('canvas');
    c.width = 256; c.height = 64;
    const ctx = c.getContext('2d');
    ctx.fillStyle = 'rgba(8, 12, 22, 0.82)';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(8, 10, 240, 44, 12);
    else ctx.rect(8, 10, 240, 44);
    ctx.fill();
    ctx.strokeStyle = colorHex || '#38bdf8';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 26px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(name || 'Pilote').slice(0, 14), 128, 33);
    const THREE = global.GTGameAPI.THREE;
    const tex = new THREE.CanvasTexture(c);
    tex.encoding = THREE.sRGBEncoding;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
    const sp = new THREE.Sprite(mat);
    sp.scale.set(2.8, 0.70, 1);
    sp.position.set(0, 2.05, 0);
    sp.renderOrder = 20;
    return sp;
  }

  const stateNet = {
    peer: null,
    isHost: false,
    roomCode: '',
    myPeerId: '',
    connected: false,
    phase: 'idle', // idle | lobby | qualif | grid | race | finished
    hostConn: null,
    guestConns: new Map(), // peerId -> DataConnection
    roster: new Map(),     // peerId -> profile
    remoteCars: new Map(), // peerId -> { visual, nameplate, pose, target, lastRxAt, ghosted }
    config: { circuit: 'magnycours', weather: 0, laps: 3, format: 'qualif', collisions: 'ghost' },
    gridEntries: [],
    qualifGraceTimer: null,
    qualifGraceEndsAt: 0,
    gridLaunchTimer: null,
    lastSendAt: 0,
    lastHudAt: 0,
    pingInterval: null,
    racePrizeAwarded: false
  };

  function setStatus(msg, tone) {
    const el = document.getElementById('onlineStatusBanner');
    if (!el) return;
    el.textContent = msg;
    el.dataset.tone = tone || 'info';
  }

  function appendChat(author, text, isSystem) {
    const log = document.getElementById('onlineChatLog');
    if (!log) return;
    const row = document.createElement('div');
    row.className = 'online-chat-msg' + (isSystem ? ' system' : '');
    row.innerHTML = isSystem
      ? `<span>${escHtml(text)}</span>`
      : `<b>${escHtml(author)} :</b> <span>${escHtml(text)}</span>`;
    log.appendChild(row);
    log.scrollTop = log.scrollHeight;
  }

  function updateReturnBanner() {
    let pill = document.getElementById('onlineReturnRoomPill');
    const show = stateNet.connected && stateNet.phase === 'lobby' && !global.GTGameAPI.isPlaying && document.getElementById('onlineLobbyOverlay').style.display !== 'flex';
    if (show) {
      if (!pill) {
        pill = document.createElement('button');
        pill.id = 'onlineReturnRoomPill';
        pill.type = 'button';
        pill.className = 'online-return-pill';
        pill.onclick = () => openOnlineLobbyModal();
        document.body.appendChild(pill);
      }
      pill.textContent = `🟢 SALON ${stateNet.roomCode} (${stateNet.roster.size}/${MAX_PLAYERS}) · OUVRIR`;
      pill.style.display = 'flex';
    } else if (pill) {
      pill.style.display = 'none';
    }
  }

  function syncMyCarSummary() {
    const api = global.GTGameAPI;
    const el = document.getElementById('onlineMyCarSummary');
    if (!el || !api) return;
    const c = api.activePlayerCar || api.currentCar;
    const p = api.getCarPaintSpec(api.currentCar);
    const hex = '#' + ((p.hex & 0xffffff).toString(16).padStart(6, '0'));
    el.innerHTML = `<i class="online-car-dot" style="background:${hex}"></i><span><b>${escHtml(c.brand + ' ' + c.name)}</b> · ${c.power} ch</span>`;
  }

  function renderLobbyUI() {
    const entryView = document.getElementById('onlineEntryView');
    const roomView = document.getElementById('onlineRoomView');
    if (!entryView || !roomView) return;
    if (!stateNet.connected) {
      entryView.style.display = 'block';
      roomView.style.display = 'none';
      syncMyCarSummary();
      updateReturnBanner();
      return;
    }
    entryView.style.display = 'none';
    roomView.style.display = 'block';
    document.getElementById('onlineRoomCodeVal').textContent = stateNet.roomCode;
    const rolePill = document.getElementById('onlineRolePill');
    rolePill.textContent = stateNet.isHost ? '👑 HÔTE' : '🏁 INVITÉ';
    rolePill.className = 'online-role-pill ' + (stateNet.isHost ? 'host' : 'guest');

    // Synchroniser les sélecteurs de paramètres
    const fields = [
      ['onlineCircuitSel', stateNet.config.circuit],
      ['onlineWeatherSel', String(stateNet.config.weather)],
      ['onlineLapsSel', String(stateNet.config.laps)],
      ['onlineFormatSel', stateNet.config.format],
      ['onlineCollisionSel', stateNet.config.collisions]
    ];
    fields.forEach(([id, val]) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.value = val;
      el.disabled = !stateNet.isHost;
    });

    // Liste des pilotes
    const list = document.getElementById('onlinePlayerList');
    const players = Array.from(stateNet.roster.values());
    document.getElementById('onlinePlayerCount').textContent = String(players.length);
    list.innerHTML = players.map((p, idx) => {
      const hex = '#' + (((p.paint && p.paint.hex) || 0xe54c38) & 0xffffff).toString(16).padStart(6, '0');
      const isMe = p.peerId === stateNet.myPeerId;
      const isHostRow = p.peerId === (PEER_PREFIX + stateNet.roomCode);
      const badge = isHostRow
        ? '<span class="op-ready host-tag">HÔTE</span>'
        : p.ready
        ? '<span class="op-ready ok">✓ PRÊT</span>'
        : '<span class="op-ready wait">EN ATTENTE</span>';
      const pingTxt = isMe ? 'LOCAL' : (p.ping > 0 ? `${p.ping} ms` : 'P2P');
      return `
        <div class="online-player-row ${isMe ? 'me' : ''}">
          <span class="op-idx" style="color:${PLAYER_COLORS[idx % PLAYER_COLORS.length]}">P${idx + 1}</span>
          <i class="online-car-dot" style="background:${hex}"></i>
          <div class="op-info">
            <strong>${escHtml(p.name)}${isMe ? ' (Toi)' : ''}</strong>
            <small>${escHtml(p.carLabel || p.carId)}</small>
          </div>
          <span class="op-ping">${pingTxt}</span>
          ${badge}
        </div>
      `;
    }).join('');

    const me = stateNet.roster.get(stateNet.myPeerId);
    const readyBtn = document.getElementById('onlineReadyBtn');
    const startBtn = document.getElementById('onlineStartSessionBtn');
    if (stateNet.isHost) {
      readyBtn.style.display = 'none';
      startBtn.style.display = 'inline-flex';
      startBtn.textContent = stateNet.config.format === 'qualif'
        ? 'LANCER LES QUALIFICATIONS (1 TOUR LANCÉ)'
        : `LANCER LA COURSE (${stateNet.config.laps} TOURS)`;
    } else {
      startBtn.style.display = 'none';
      readyBtn.style.display = 'inline-flex';
      readyBtn.classList.toggle('is-ready', !!(me && me.ready));
      readyBtn.textContent = (me && me.ready) ? '✓ PRÊT (ANNULER)' : 'JE SUIS PRÊT';
    }
    updateReturnBanner();
  }

  function clearRemoteCars() {
    const api = global.GTGameAPI;
    stateNet.remoteCars.forEach(rc => {
      if (rc.visual && rc.visual.root) {
        api.scene.remove(rc.visual.root);
        api.disposeVehicle(rc.visual.root);
      }
      if (rc.nameplate && rc.nameplate.material) {
        if (rc.nameplate.material.map) rc.nameplate.material.map.dispose();
        rc.nameplate.material.dispose();
      }
    });
    stateNet.remoteCars.clear();
  }

  function setRemoteCarGhostMode(rc, ghosted) {
    if (!rc || !rc.visual || rc.ghosted === ghosted) return;
    rc.ghosted = ghosted;
    rc.visual.root.traverse(o => {
      if (!o.isMesh || !o.material || (o.userData && o.userData.isContactShadow)) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach(m => {
        if (ghosted) {
          if (m.userData._origOpacity === undefined) {
            m.userData._origTransparent = !!m.transparent;
            m.userData._origOpacity = m.opacity;
          }
          m.transparent = true;
          m.opacity = 0.30;
          m.depthWrite = false;
        } else if (m.userData._origOpacity !== undefined) {
          m.transparent = m.userData._origTransparent;
          m.opacity = m.userData._origOpacity;
          m.depthWrite = !m.transparent;
        }
        m.needsUpdate = true;
      });
    });
  }

  function spawnRemoteCars(entries, ghosted) {
    clearRemoteCars();
    const api = global.GTGameAPI;
    entries.forEach((p, idx) => {
      if (p.peerId === stateNet.myPeerId) return;
      const paint = p.paint || { hex: 0xe54c38, metalness: 0.45, roughness: 0.22, clearcoat: 0.9, finish: 'metallic' };
      const trim = p.trim || { wheelHex: 0x222222, caliperHex: 0xef4444, accentHex: 0xdc2626 };
      const visual = api.createRemoteCarVisual(p.carId || 'gt3rs', paint, trim);
      const colHex = PLAYER_COLORS[idx % PLAYER_COLORS.length];
      const nameplate = makeNameplateSprite(p.name, colHex);
      visual.root.add(nameplate);

      const slotPose = ghosted
        ? { sample: api.getTrackSampleAtT(0.905), lane: (idx % 2 === 0 ? -2.2 : 2.2), heading: api.getTrackSampleAtT(0.905).heading, t: 0.905 }
        : api.getGridSlotPose(Number.isFinite(p.gridSlot) ? p.gridSlot : idx);
      const pos = slotPose.sample.pos.clone().addScaledVector(slotPose.sample.right, slotPose.lane);
      visual.root.position.set(pos.x, 0.02, pos.z);
      visual.root.rotation.y = slotPose.heading;
      api.scene.add(visual.root);

      const rc = {
        peerId: p.peerId,
        name: p.name,
        color: colHex,
        visual,
        nameplate,
        ghosted: false,
        pose: { x: pos.x, z: pos.z, yw: slotPose.heading, u: 0, v: 0, st: 0, br: 0, t: slotPose.t, lp: 1, pr: !ghosted, d: slotPose.lane, fn: false, ft: null },
        target: { x: pos.x, z: pos.z, yw: slotPose.heading, u: 0, v: 0, st: 0, br: 0, t: slotPose.t, lp: 1, pr: !ghosted, d: slotPose.lane, fn: false, ft: null },
        lastRxAt: performance.now()
      };
      if (ghosted) setRemoteCarGhostMode(rc, true);
      stateNet.remoteCars.set(p.peerId, rc);
    });
  }

  function sendToHost(msg) {
    if (stateNet.isHost) {
      handleHostMessage(stateNet.myPeerId, msg);
    } else if (stateNet.hostConn && stateNet.hostConn.open) {
      try { stateNet.hostConn.send(msg); } catch (_) {}
    }
  }

  function broadcastFromHost(msg, excludePeerId) {
    if (!stateNet.isHost) return;
    stateNet.guestConns.forEach((conn, pid) => {
      if (pid === excludePeerId) return;
      if (conn && conn.open) {
        try { conn.send(msg); } catch (_) {}
      }
    });
  }

  function broadcastLobbySnapshot() {
    if (!stateNet.isHost) return;
    const players = Array.from(stateNet.roster.values());
    const payload = { type: 'LOBBY_STATE', config: stateNet.config, players, phase: stateNet.phase };
    broadcastFromHost(payload);
    renderLobbyUI();
  }

  function renderOnlineQualifWaitOverlay() {
    const api = global.GTGameAPI;
    const overlay = document.getElementById('sessionOverlay');
    const title = document.getElementById('sessionTitle');
    const copy = document.getElementById('sessionMessage');
    const results = document.getElementById('sessionResults');
    const actions = document.getElementById('sessionActions');
    const players = Array.from(stateNet.roster.values()).slice().sort((a, b) => {
      if (!a.qualifDone && !b.qualifDone) return 0;
      if (!a.qualifDone) return 1;
      if (!b.qualifDone) return -1;
      if (a.qualifTime === null && b.qualifTime === null) return 0;
      if (a.qualifTime === null) return 1;
      if (b.qualifTime === null) return -1;
      return a.qualifTime - b.qualifTime;
    });
    const me = stateNet.roster.get(stateNet.myPeerId);
    const graceSec = stateNet.qualifGraceEndsAt > 0 ? Math.max(0, Math.ceil((stateNet.qualifGraceEndsAt - Date.now()) / 1000)) : null;
    title.textContent = 'QUALIFICATIONS EN LIGNE';
    copy.textContent = (me && me.qualifReset)
      ? `Chrono annulé (replacement R utilisé) · En attente des autres pilotes${graceSec !== null ? ` (${graceSec} s)` : ''}...`
      : `Ton chrono : ${me && me.qualifTime !== null ? api.formatTime(me.qualifTime) : '—'} · En attente des autres pilotes${graceSec !== null ? ` (${graceSec} s)` : ''}...`;
    results.innerHTML = `<table class="result-grid"><thead><tr><th>POS.</th><th>PILOTE</th><th>CHRONO QUALIF</th></tr></thead><tbody>` +
      players.map((p, i) => {
        const statusTxt = !p.qualifDone
          ? '<span style="color:#94a3b8">En piste...</span>'
          : p.qualifReset || p.qualifTime === null
          ? '<span style="color:#f87171">NON VALIDÉ (R)</span>'
          : `<b>${api.formatTime(p.qualifTime)}</b>`;
        return `<tr class="${p.peerId === stateNet.myPeerId ? 'player' : ''}"><td>P${i + 1}</td><td>${escHtml(p.name)}</td><td>${statusTxt}</td></tr>`;
      }).join('') + `</tbody></table>`;
    actions.innerHTML = stateNet.isHost
      ? `<button class="primary" type="button" onclick="OnlineMultiplayer.hostFinalizeQualifNow()">PASSER À LA GRILLE MAINTENANT</button><button type="button" onclick="OnlineMultiplayer.leaveToMenu()">QUITTER</button>`
      : `<button type="button" onclick="OnlineMultiplayer.leaveToMenu()">QUITTER LE SALON</button>`;
    overlay.style.display = 'flex';
  }

  function hostCheckAllQualifDone() {
    if (!stateNet.isHost || stateNet.phase !== 'qualif') return;
    const players = Array.from(stateNet.roster.values());
    const allDone = players.every(p => p.qualifDone);
    if (allDone) {
      hostFinalizeQualifNow();
    } else if (!stateNet.qualifGraceTimer) {
      stateNet.qualifGraceEndsAt = Date.now() + QUALIF_GRACE_MS;
      broadcastFromHost({ type: 'QUALIF_PROGRESS', players, graceEndsAt: stateNet.qualifGraceEndsAt });
      stateNet.qualifGraceTimer = setTimeout(() => {
        stateNet.qualifGraceTimer = null;
        if (stateNet.phase === 'qualif') hostFinalizeQualifNow();
      }, QUALIF_GRACE_MS);
    } else {
      broadcastFromHost({ type: 'QUALIF_PROGRESS', players, graceEndsAt: stateNet.qualifGraceEndsAt });
    }
    const me = stateNet.roster.get(stateNet.myPeerId);
    if (me && me.qualifDone) renderOnlineQualifWaitOverlay();
  }

  function hostFinalizeQualifNow() {
    if (!stateNet.isHost) return;
    if (stateNet.qualifGraceTimer) { clearTimeout(stateNet.qualifGraceTimer); stateNet.qualifGraceTimer = null; }
    stateNet.qualifGraceEndsAt = 0;
    const sorted = Array.from(stateNet.roster.values()).slice().sort((a, b) => {
      const aValid = a.qualifDone && !a.qualifReset && Number.isFinite(a.qualifTime);
      const bValid = b.qualifDone && !b.qualifReset && Number.isFinite(b.qualifTime);
      if (aValid && bValid) return a.qualifTime - b.qualifTime;
      if (aValid) return -1;
      if (bValid) return 1;
      return a.name.localeCompare(b.name);
    });
    const grid = sorted.map((p, idx) => {
      p.gridSlot = idx;
      p.finishTime = null;
      return Object.assign({}, p, { gridSlot: idx });
    });
    stateNet.phase = 'grid';
    stateNet.gridEntries = grid;
    const msg = { type: 'PHASE_GRID', config: stateNet.config, grid };
    broadcastFromHost(msg);
    enterGridAndStartRace(grid, stateNet.config);
  }

  function enterGridAndStartRace(grid, cfg) {
    const api = global.GTGameAPI;
    if (stateNet.gridLaunchTimer) { clearTimeout(stateNet.gridLaunchTimer); stateNet.gridLaunchTimer = null; }
    stateNet.phase = 'grid';
    stateNet.config = Object.assign({}, stateNet.config, cfg);
    stateNet.gridEntries = grid;
    stateNet.racePrizeAwarded = false;
    grid.forEach(g => {
      const cur = stateNet.roster.get(g.peerId);
      if (cur) { cur.gridSlot = g.gridSlot; cur.finishTime = null; }
    });

    const overlay = document.getElementById('sessionOverlay');
    const title = document.getElementById('sessionTitle');
    const copy = document.getElementById('sessionMessage');
    const results = document.getElementById('sessionResults');
    const actions = document.getElementById('sessionActions');
    const myEntry = grid.find(g => g.peerId === stateNet.myPeerId) || { gridSlot: 0 };

    document.getElementById('onlineLobbyOverlay').style.display = 'none';
    updateReturnBanner();
    title.textContent = 'GRILLE DE DÉPART OFFICIELLE (EN LIGNE)';
    copy.textContent = `Tu pars P${myEntry.gridSlot + 1} · Mise en grille dans 3 secondes...`;
    results.innerHTML = `<table class="result-grid"><thead><tr><th>GRILLE</th><th>PILOTE</th><th>VOITURE</th><th>QUALIF</th></tr></thead><tbody>` +
      grid.map((g, i) => `
        <tr class="${g.peerId === stateNet.myPeerId ? 'player' : ''}">
          <td><b>P${i + 1}</b></td>
          <td>${escHtml(g.name)}</td>
          <td>${escHtml(g.carLabel || g.carId)}</td>
          <td>${(g.qualifDone && !g.qualifReset && Number.isFinite(g.qualifTime)) ? api.formatTime(g.qualifTime) : (g.qualifReset ? '<span style="color:#f87171">NON VALIDÉ (R)</span>' : '—')}</td>
        </tr>
      `).join('') + `</tbody></table>`;
    actions.innerHTML = '';
    overlay.style.display = 'flex';

    stateNet.gridLaunchTimer = setTimeout(() => {
      stateNet.gridLaunchTimer = null;
      if (!stateNet.connected) return;
      stateNet.phase = 'race';
      api.setGameMode('online', true);
      api.selectCircuit(stateNet.config.circuit, true);
      api.applyWeatherMode(Number(stateNet.config.weather) || 0);
      api.initAudio();
      api.startGame({ isQualif: false, isOnline: true, gridSlot: myEntry.gridSlot, raceLaps: Number(stateNet.config.laps) || 3 });
      spawnRemoteCars(grid, stateNet.config.collisions === 'ghost');
      const posHud = document.getElementById('racePositionHud');
      if (posHud) posHud.style.display = 'block';
    }, 3200);
  }

  function enterOnlineQualif(cfg, players) {
    const api = global.GTGameAPI;
    stateNet.phase = 'qualif';
    stateNet.config = Object.assign({}, stateNet.config, cfg);
    stateNet.qualifGraceEndsAt = 0;
    if (Array.isArray(players)) {
      players.forEach(p => {
        p.qualifDone = false; p.qualifTime = null; p.qualifReset = false;
        stateNet.roster.set(p.peerId, p);
      });
    }
    document.getElementById('onlineLobbyOverlay').style.display = 'none';
    updateReturnBanner();
    api.setGameMode('online', true);
    api.selectCircuit(stateNet.config.circuit, true);
    api.applyWeatherMode(Number(stateNet.config.weather) || 0);
    api.initAudio();
    api.startGame({ isQualif: true, isOnline: true, raceLaps: Number(stateNet.config.laps) || 3 });
    spawnRemoteCars(Array.from(stateNet.roster.values()), true);
    const posHud = document.getElementById('racePositionHud');
    if (posHud) posHud.style.display = 'block';
  }

  function renderOnlineFinishOverlay() {
    const api = global.GTGameAPI;
    const all = Array.from(stateNet.roster.values()).map(p => {
      const isMe = p.peerId === stateNet.myPeerId;
      const rc = stateNet.remoteCars.get(p.peerId);
      const prog = isMe
        ? (api.state.preLine ? 0 : api.state.lap) + api.state.trackT
        : (rc ? ((rc.pose.pr ? 0 : rc.pose.lp) + rc.pose.t) : 0);
      return { peerId: p.peerId, name: p.name, carLabel: p.carLabel, finishTime: p.finishTime, progress: prog, isMe };
    }).sort((a, b) => {
      if (a.finishTime !== null && b.finishTime !== null) return a.finishTime - b.finishTime;
      if (a.finishTime !== null) return -1;
      if (b.finishTime !== null) return 1;
      return b.progress - a.progress;
    });

    const place = all.findIndex(x => x.isMe) + 1;
    let earnedHtml = '';
    if (!stateNet.racePrizeAwarded && place > 0) {
      stateNet.racePrizeAwarded = true;
      const basePrize = api.RACE_BASE_PRIZES[Math.min(api.RACE_BASE_PRIZES.length - 1, Math.max(0, place - 1))];
      const lapMult = stateNet.config.laps >= 10 ? 2.4 : stateNet.config.laps >= 5 ? 1.45 : 1.0;
      const prize = Math.round((basePrize * lapMult) / 100) * 100;
      api.awardMoney(prize, `Course En Ligne (${place === 1 ? '1er' : place + 'e'})`, true);
      earnedHtml = `
        <div class="payout-card">
          <div class="payout-row"><span>Prime Course En Ligne (${place === 1 ? '1er' : place + 'e'})</span><b>+${api.formatMoney(prize)}</b></div>
          <div class="payout-row"><span>Bonus tours perçus</span><b>+${api.formatMoney(api.state.raceLapEarnings || 0)}</b></div>
          <div class="payout-total"><span>TOTAL GAGNÉ</span><strong>+${api.formatMoney(prize + (api.state.raceLapEarnings || 0))}</strong></div>
        </div>
      `;
    }
    const overlay = document.getElementById('sessionOverlay');
    document.getElementById('sessionTitle').textContent = 'COURSE EN LIGNE TERMINÉE';
    document.getElementById('sessionMessage').textContent = `${place === 1 ? '🏆 Victoire en ligne !' : `Position P${place} / ${all.length}`} · Salon ${stateNet.roomCode}`;
    document.getElementById('sessionResults').innerHTML = earnedHtml +
      `<table class="result-grid"><thead><tr><th>POS.</th><th>PILOTE</th><th>VOITURE</th><th>ARRIVÉE</th></tr></thead><tbody>` +
      all.map((r, i) => `<tr class="${r.isMe ? 'player' : ''}"><td><b>P${i + 1}</b></td><td>${escHtml(r.name)}</td><td>${escHtml(r.carLabel || '')}</td><td>${r.finishTime !== null ? api.formatTime(r.finishTime) : 'En piste...'}</td></tr>`).join('') +
      `</tbody></table>`;
    document.getElementById('sessionActions').innerHTML = stateNet.isHost
      ? `<button class="primary" type="button" onclick="OnlineMultiplayer.hostReturnToLobby()">RETOUR AU SALON (${stateNet.roomCode})</button><button type="button" onclick="enterPhotoMode()">📷 MODE PHOTO</button><button type="button" onclick="OnlineMultiplayer.leaveToMenu()">QUITTER</button>`
      : `<button type="button" onclick="enterPhotoMode()">📷 MODE PHOTO</button><button type="button" onclick="OnlineMultiplayer.leaveToMenu()">QUITTER LE SALON</button>`;
    overlay.style.display = 'flex';
  }

  function returnEveryoneToLobby() {
    const api = global.GTGameAPI;
    clearRemoteCars();
    stateNet.phase = 'lobby';
    stateNet.roster.forEach(p => {
      p.ready = false; p.qualifDone = false; p.qualifTime = null; p.qualifReset = false; p.finishTime = null;
    });
    if (api.returnToGarageKeepingRoom) api.returnToGarageKeepingRoom();
    const posHud = document.getElementById('racePositionHud');
    if (posHud) posHud.style.display = 'none';
    openOnlineLobbyModal();
    renderLobbyUI();
  }

  function applyRemoteStateMap(statesObj) {
    const now = performance.now();
    Object.keys(statesObj).forEach(pid => {
      if (pid === stateNet.myPeerId) return;
      const s = statesObj[pid];
      const rc = stateNet.remoteCars.get(pid);
      if (rc && s) {
        rc.target = s;
        rc.lastRxAt = now;
        if (s.fn && Number.isFinite(s.ft)) {
          const rp = stateNet.roster.get(pid);
          if (rp && rp.finishTime === null) {
            rp.finishTime = s.ft;
            if (global.GTGameAPI.isFinished && stateNet.phase === 'race') renderOnlineFinishOverlay();
          }
        }
      }
    });
  }

  function handleHostMessage(fromPeerId, msg) {
    if (!msg || !msg.type) return;
    if (msg.type === 'HELLO') {
      if (stateNet.phase !== 'lobby' && !stateNet.roster.has(fromPeerId)) {
        const c = stateNet.guestConns.get(fromPeerId);
        if (c && c.open) c.send({ type: 'REJECT', reason: 'Une session est déjà en cours dans ce salon.' });
        return;
      }
      if (stateNet.roster.size >= MAX_PLAYERS && !stateNet.roster.has(fromPeerId)) {
        const c = stateNet.guestConns.get(fromPeerId);
        if (c && c.open) c.send({ type: 'REJECT', reason: 'Le salon est complet (6/6).' });
        return;
      }
      const prof = Object.assign({}, msg.profile, { peerId: fromPeerId, ready: false, ping: 0 });
      stateNet.roster.set(fromPeerId, prof);
      appendChat('', `${prof.name} a rejoint le salon.`, true);
      broadcastFromHost({ type: 'CHAT', system: true, text: `${prof.name} a rejoint le salon.` });
      broadcastLobbySnapshot();
    } else if (msg.type === 'UPDATE_PROFILE') {
      const cur = stateNet.roster.get(fromPeerId);
      if (cur) {
        Object.assign(cur, msg.profile, { peerId: fromPeerId, ready: cur.ready });
        broadcastLobbySnapshot();
      }
    } else if (msg.type === 'READY') {
      const cur = stateNet.roster.get(fromPeerId);
      if (cur) {
        cur.ready = !!msg.ready;
        broadcastLobbySnapshot();
      }
    } else if (msg.type === 'CHAT') {
      const cur = stateNet.roster.get(fromPeerId);
      const author = cur ? cur.name : 'Pilote';
      const txt = String(msg.text || '').trim().slice(0, 90);
      if (!txt) return;
      appendChat(author, txt, false);
      broadcastFromHost({ type: 'CHAT', author, text: txt, system: false }, fromPeerId);
    } else if (msg.type === 'PING') {
      const c = stateNet.guestConns.get(fromPeerId);
      if (c && c.open) c.send({ type: 'PONG', ts: msg.ts });
    } else if (msg.type === 'PING_REPORT') {
      const cur = stateNet.roster.get(fromPeerId);
      if (cur) { cur.ping = Math.round(msg.ping || 0); renderLobbyUI(); }
    } else if (msg.type === 'QUALIF_RESULT') {
      const cur = stateNet.roster.get(fromPeerId);
      if (cur) {
        cur.qualifDone = true;
        cur.qualifReset = !!msg.resetInvalid;
        cur.qualifTime = (!msg.resetInvalid && Number.isFinite(msg.time)) ? msg.time : null;
        hostCheckAllQualifDone();
      }
    } else if (msg.type === 'RACE_FINISH') {
      const cur = stateNet.roster.get(fromPeerId);
      if (cur && cur.finishTime === null) {
        cur.finishTime = Number.isFinite(msg.time) ? msg.time : 0;
        broadcastFromHost({ type: 'PEER_FINISHED', peerId: fromPeerId, time: cur.finishTime });
        if (global.GTGameAPI.isFinished && stateNet.phase === 'race') renderOnlineFinishOverlay();
      }
    } else if (msg.type === 'STATE') {
      const rc = stateNet.remoteCars.get(fromPeerId);
      if (rc && msg.s) {
        rc.target = msg.s;
        rc.lastRxAt = performance.now();
      }
    }
  }

  function handleGuestMessage(msg) {
    if (!msg || !msg.type) return;
    if (msg.type === 'REJECT') {
      setStatus(msg.reason || 'Connexion refusée.', 'error');
      leaveRoom();
    } else if (msg.type === 'LOBBY_STATE') {
      stateNet.config = Object.assign({}, stateNet.config, msg.config);
      stateNet.roster.clear();
      (msg.players || []).forEach(p => stateNet.roster.set(p.peerId, p));
      if (msg.phase === 'lobby') stateNet.phase = 'lobby';
      renderLobbyUI();
    } else if (msg.type === 'CHAT') {
      appendChat(msg.author || '', msg.text || '', !!msg.system);
    } else if (msg.type === 'PONG') {
      const rtt = Math.max(1, Math.round(performance.now() - (msg.ts || 0)));
      const me = stateNet.roster.get(stateNet.myPeerId);
      if (me) me.ping = rtt;
      sendToHost({ type: 'PING_REPORT', ping: rtt });
    } else if (msg.type === 'PHASE_QUALIF') {
      enterOnlineQualif(msg.config, msg.players);
    } else if (msg.type === 'QUALIF_PROGRESS') {
      stateNet.qualifGraceEndsAt = msg.graceEndsAt || 0;
      (msg.players || []).forEach(p => stateNet.roster.set(p.peerId, p));
      const me = stateNet.roster.get(stateNet.myPeerId);
      if (me && me.qualifDone) renderOnlineQualifWaitOverlay();
    } else if (msg.type === 'PHASE_GRID') {
      enterGridAndStartRace(msg.grid || [], msg.config || stateNet.config);
    } else if (msg.type === 'WORLD_STATE') {
      if (msg.states) applyRemoteStateMap(msg.states);
    } else if (msg.type === 'PEER_FINISHED') {
      const p = stateNet.roster.get(msg.peerId);
      if (p) p.finishTime = msg.time;
      if (global.GTGameAPI.isFinished && stateNet.phase === 'race') renderOnlineFinishOverlay();
    } else if (msg.type === 'RETURN_LOBBY') {
      returnEveryoneToLobby();
    }
  }

  function startPingLoop() {
    if (stateNet.pingInterval) clearInterval(stateNet.pingInterval);
    stateNet.pingInterval = setInterval(() => {
      if (!stateNet.connected || stateNet.isHost) return;
      if (stateNet.hostConn && stateNet.hostConn.open) {
        try { stateNet.hostConn.send({ type: 'PING', ts: performance.now() }); } catch (_) {}
      }
    }, 2500);
  }

  const peerOptions = {
    debug: 0,
    pingInterval: 5000,
    config: {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun.cloudflare.com:3478' },
        { urls: 'stun:openrelay.metered.ca:80' },
        { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
        { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
        { urls: 'turn:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' },
        { urls: 'turns:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' }
      ],
      iceCandidatePoolSize: 4
    }
  };

  function bindAutoReconnect(peer) {
    peer.on('disconnected', () => {
      if (stateNet.peer === peer && !peer.destroyed) {
        setTimeout(() => {
          if (stateNet.peer === peer && !peer.destroyed && peer.disconnected) {
            try { peer.reconnect(); } catch (_) {}
          }
        }, 1200);
      }
    });
  }

  async function createRoom(retryCount) {
    const attempt = retryCount || 0;
    try {
      setStatus('Connexion au service WebRTC (P2P + Relais 443)...', 'info');
      const PeerCtor = await loadPeerJS();
      disconnectSilent();
      const code = makeRoomCode();
      const peerId = PEER_PREFIX + code;
      const peer = new PeerCtor(peerId, peerOptions);
      stateNet.peer = peer;
      stateNet.isHost = true;
      stateNet.roomCode = code;
      stateNet.myPeerId = peerId;
      stateNet.config = {
        circuit: global.GTGameAPI.activeCircuitId || 'magnycours',
        weather: global.GTGameAPI.weatherMode || 0,
        laps: global.GTGameAPI.selectedRaceLaps || 3,
        format: 'qualif',
        collisions: 'ghost'
      };
      bindAutoReconnect(peer);

      peer.on('open', () => {
        if (stateNet.peer !== peer) return;
        stateNet.connected = true;
        stateNet.phase = 'lobby';
        const myProf = buildMyProfile(peerId);
        myProf.ready = true;
        stateNet.roster.set(peerId, myProf);
        setStatus(`Salon ${code} ouvert ! Partage le code ou le lien à tes potes.`, 'ok');
        const log = document.getElementById('onlineChatLog'); if (log) log.innerHTML = '';
        appendChat('', `Salon privé ${code} créé (P2P + Relais 443 actif). En attente de tes amis...`, true);
        renderLobbyUI();
      });

      peer.on('connection', conn => {
        stateNet.guestConns.set(conn.peer, conn);
        conn.on('open', () => {
          stateNet.guestConns.set(conn.peer, conn);
        });
        conn.on('data', data => handleHostMessage(conn.peer, data));
        conn.on('error', () => {
          stateNet.guestConns.delete(conn.peer);
        });
        conn.on('close', () => {
          const left = stateNet.roster.get(conn.peer);
          stateNet.guestConns.delete(conn.peer);
          stateNet.roster.delete(conn.peer);
          const rc = stateNet.remoteCars.get(conn.peer);
          if (rc) {
            if (rc.visual && rc.visual.root) {
              global.GTGameAPI.scene.remove(rc.visual.root);
              global.GTGameAPI.disposeVehicle(rc.visual.root);
            }
            stateNet.remoteCars.delete(conn.peer);
          }
          if (left) {
            appendChat('', `${left.name} a quitté le salon.`, true);
            broadcastFromHost({ type: 'CHAT', system: true, text: `${left.name} a quitté le salon.` });
          }
          broadcastLobbySnapshot();
          if (stateNet.phase === 'qualif') hostCheckAllQualifDone();
        });
      });

      peer.on('error', err => {
        if (stateNet.peer !== peer) return;
        const t = err && err.type ? err.type : '';
        if (t === 'unavailable-id' && !stateNet.connected && attempt < 2) {
          createRoom(attempt + 1);
          return;
        }
        if (t === 'peer-unavailable' && stateNet.connected) {
          appendChat('', "Un invité n'a pas réussi à finaliser la connexion (délai ou pare-feu). Le salon reste ouvert : il peut réessayer.", true);
          return;
        }
        if (t === 'network' || t === 'disconnected' || t === 'server-error') {
          setStatus('Signal WebRTC momentanément coupé · reconnexion automatique...', 'info');
          if (!peer.destroyed && peer.disconnected) { try { peer.reconnect(); } catch (_) {} }
          return;
        }
        setStatus(`Erreur réseau : ${t || 'connexion impossible'}. Réessaie.`, 'error');
      });
    } catch (err) {
      setStatus(err.message || 'Impossible de créer le salon.', 'error');
    }
  }

  async function joinRoom(forcedCode) {
    try {
      const codeInput = document.getElementById('onlineJoinCodeInput');
      const raw = (forcedCode || (codeInput && codeInput.value) || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (raw.length < 4) {
        setStatus('Entre un code de salon valide (ex. GT4829).', 'error');
        return;
      }
      setStatus(`Recherche du salon ${raw}...`, 'info');
      const PeerCtor = await loadPeerJS();
      disconnectSilent();
      const guestId = 'prgtv3-g-' + Math.random().toString(36).slice(2, 9);
      const peer = new PeerCtor(guestId, peerOptions);
      stateNet.peer = peer;
      stateNet.isHost = false;
      stateNet.roomCode = raw;
      stateNet.myPeerId = guestId;
      bindAutoReconnect(peer);

      let timeoutId = null;
      let slowNoticeId = null;
      const clearJoinTimers = () => {
        if (timeoutId) { clearTimeout(timeoutId); timeoutId = null; }
        if (slowNoticeId) { clearTimeout(slowNoticeId); slowNoticeId = null; }
      };

      peer.on('open', () => {
        if (stateNet.peer !== peer) return;
        setStatus(`Négociation WebRTC avec le salon ${raw}...`, 'info');
        const conn = peer.connect(PEER_PREFIX + raw, { reliable: true, serialization: 'json' });
        stateNet.hostConn = conn;
        slowNoticeId = setTimeout(() => {
          if (stateNet.peer === peer && !stateNet.connected) {
            setStatus(`Passage via le relais sécurisé 443 vers ${raw}...`, 'info');
          }
        }, 5500);
        timeoutId = setTimeout(() => {
          if (stateNet.peer === peer && !stateNet.connected) {
            clearJoinTimers();
            setStatus(`Impossible de joindre ${raw} (hôte déconnecté ou pare-feu strict). Réessaie ou passe en 4G.`, 'error');
            disconnectSilent();
            renderLobbyUI();
          }
        }, 20000);
        conn.on('open', () => {
          clearJoinTimers();
          if (stateNet.peer !== peer) return;
          stateNet.connected = true;
          stateNet.phase = 'lobby';
          const myProf = buildMyProfile(guestId);
          stateNet.roster.set(guestId, myProf);
          conn.send({ type: 'HELLO', profile: myProf });
          setStatus(`Connecté au salon ${raw} !`, 'ok');
          const log = document.getElementById('onlineChatLog'); if (log) log.innerHTML = '';
          appendChat('', `Connecté au salon ${raw}.`, true);
          startPingLoop();
          renderLobbyUI();
        });
        conn.on('data', handleGuestMessage);
        conn.on('error', () => {
          if (stateNet.peer === peer && !stateNet.connected) {
            clearJoinTimers();
            setStatus(`Connexion refusée par le salon ${raw}. Réessaie.`, 'error');
            disconnectSilent();
            renderLobbyUI();
          }
        });
        conn.on('close', () => {
          clearJoinTimers();
          if (stateNet.peer !== peer) return;
          const wasConnected = stateNet.connected;
          const wasPlaying = global.GTGameAPI.isPlaying;
          disconnectSilent();
          setStatus(wasConnected ? "L'hôte a fermé le salon." : `La connexion au salon ${raw} a été interrompue.`, 'error');
          if (wasPlaying) global.GTGameAPI.openGarage();
          openOnlineLobbyModal();
        });
      });

      peer.on('error', err => {
        if (stateNet.peer !== peer) return;
        const t = err && err.type ? err.type : '';
        if (t === 'peer-unavailable') {
          clearJoinTimers();
          disconnectSilent();
          setStatus(`Aucun salon actif trouvé pour le code ${raw}. Vérifie le code (l'hôte doit laisser son salon ouvert).`, 'error');
          renderLobbyUI();
          return;
        }
        if ((t === 'network' || t === 'disconnected') && stateNet.connected) {
          setStatus('Reconnexion au serveur de signalisation...', 'info');
          if (!peer.destroyed && peer.disconnected) { try { peer.reconnect(); } catch (_) {} }
          return;
        }
        clearJoinTimers();
        setStatus(`Erreur WebRTC (${t || 'réseau'}). Réessaie.`, 'error');
      });
    } catch (err) {
      setStatus(err.message || 'Connexion impossible.', 'error');
    }
  }

  function disconnectSilent() {
    if (stateNet.qualifGraceTimer) { clearTimeout(stateNet.qualifGraceTimer); stateNet.qualifGraceTimer = null; }
    if (stateNet.gridLaunchTimer) { clearTimeout(stateNet.gridLaunchTimer); stateNet.gridLaunchTimer = null; }
    if (stateNet.pingInterval) { clearInterval(stateNet.pingInterval); stateNet.pingInterval = null; }
    clearRemoteCars();
    stateNet.guestConns.forEach(c => { try { c.close(); } catch (_) {} });
    stateNet.guestConns.clear();
    if (stateNet.hostConn) { try { stateNet.hostConn.close(); } catch (_) {} stateNet.hostConn = null; }
    if (stateNet.peer) { try { stateNet.peer.destroy(); } catch (_) {} stateNet.peer = null; }
    stateNet.connected = false;
    stateNet.isHost = false;
    stateNet.roomCode = '';
    stateNet.phase = 'idle';
    stateNet.roster.clear();
    updateReturnBanner();
  }

  function leaveRoom() {
    disconnectSilent();
    setStatus('Salon quitté.', 'info');
    renderLobbyUI();
  }

  function leaveToMenu() {
    disconnectSilent();
    document.getElementById('onlineLobbyOverlay').style.display = 'none';
    global.GTGameAPI.openGarage();
  }

  function openGarageKeepingRoom() {
    document.getElementById('onlineLobbyOverlay').style.display = 'none';
    if (typeof global.openShowroomView === 'function') global.openShowroomView();
    updateReturnBanner();
  }

  function syncMyCarFromGarage() {
    if (!stateNet.connected) { syncMyCarSummary(); return; }
    const prof = buildMyProfile(stateNet.myPeerId);
    const cur = stateNet.roster.get(stateNet.myPeerId);
    if (cur) prof.ready = cur.ready;
    stateNet.roster.set(stateNet.myPeerId, prof);
    if (stateNet.isHost) broadcastLobbySnapshot();
    else sendToHost({ type: 'UPDATE_PROFILE', profile: prof });
    setStatus('Voiture et couleurs synchronisées avec le salon !', 'ok');
  }

  function onHostConfigChange() {
    if (!stateNet.isHost) return;
    stateNet.config = {
      circuit: document.getElementById('onlineCircuitSel').value,
      weather: Number(document.getElementById('onlineWeatherSel').value) || 0,
      laps: Number(document.getElementById('onlineLapsSel').value) || 3,
      format: document.getElementById('onlineFormatSel').value === 'direct' ? 'direct' : 'qualif',
      collisions: document.getElementById('onlineCollisionSel').value === 'soft' ? 'soft' : 'ghost'
    };
    broadcastLobbySnapshot();
  }

  function toggleReady() {
    if (!stateNet.connected || stateNet.isHost) return;
    const me = stateNet.roster.get(stateNet.myPeerId);
    if (!me) return;
    me.ready = !me.ready;
    sendToHost({ type: 'READY', ready: me.ready });
    renderLobbyUI();
  }

  function hostStartSession() {
    if (!stateNet.isHost || !stateNet.connected) return;
    syncMyCarFromGarage();
    const players = Array.from(stateNet.roster.values());
    if (stateNet.config.format === 'qualif') {
      players.forEach(p => { p.qualifDone = false; p.qualifTime = null; p.qualifReset = false; p.finishTime = null; });
      broadcastFromHost({ type: 'PHASE_QUALIF', config: stateNet.config, players });
      enterOnlineQualif(stateNet.config, players);
    } else {
      const grid = players.map((p, idx) => Object.assign({}, p, { gridSlot: idx, qualifDone: false, qualifTime: null, qualifReset: false, finishTime: null }));
      broadcastFromHost({ type: 'PHASE_GRID', config: stateNet.config, grid });
      enterGridAndStartRace(grid, stateNet.config);
    }
  }

  function hostReturnToLobby() {
    if (!stateNet.isHost) return;
    broadcastFromHost({ type: 'RETURN_LOBBY' });
    returnEveryoneToLobby();
  }

  function submitQualifResult(timeSec, resetInvalid) {
    const api = global.GTGameAPI;
    api.setIsFinished(true);
    api.silenceAllDrivingAudio();
    const me = stateNet.roster.get(stateNet.myPeerId);
    if (me) {
      me.qualifDone = true;
      me.qualifReset = !!resetInvalid;
      me.qualifTime = (!resetInvalid && Number.isFinite(timeSec)) ? timeSec : null;
    }
    sendToHost({ type: 'QUALIF_RESULT', time: timeSec, resetInvalid: !!resetInvalid });
    renderOnlineQualifWaitOverlay();
  }

  function onLocalRaceFinished(totalSec) {
    const me = stateNet.roster.get(stateNet.myPeerId);
    if (me && me.finishTime === null) me.finishTime = totalSec;
    sendToHost({ type: 'RACE_FINISH', time: totalSec });
    renderOnlineFinishOverlay();
  }

  function copyRoomCode() {
    if (!stateNet.roomCode) return;
    try { navigator.clipboard.writeText(stateNet.roomCode); setStatus(`Code ${stateNet.roomCode} copié !`, 'ok'); } catch (_) {}
  }

  function copyInviteLink() {
    if (!stateNet.roomCode) return;
    const url = `${location.origin}${location.pathname}?room=${encodeURIComponent(stateNet.roomCode)}`;
    try { navigator.clipboard.writeText(url); setStatus('Lien d\'invitation copié ! Envoie-le à tes potes.', 'ok'); } catch (_) {}
  }

  function sendChat() {
    const inp = document.getElementById('onlineChatInput');
    if (!inp || !stateNet.connected) return;
    const text = inp.value.trim().slice(0, 90);
    if (!text) return;
    inp.value = '';
    const me = stateNet.roster.get(stateNet.myPeerId);
    if (stateNet.isHost) {
      appendChat(me ? me.name : 'Hôte', text, false);
      broadcastFromHost({ type: 'CHAT', author: me ? me.name : 'Hôte', text, system: false });
    } else {
      appendChat(me ? me.name : 'Moi', text, false);
      sendToHost({ type: 'CHAT', text });
    }
  }

  function shortestAngleDiff(a, b) {
    return Math.atan2(Math.sin(b - a), Math.cos(b - a));
  }

  function interpolateRemoteCars(dt, now) {
    const api = global.GTGameAPI;
    const isWet = api.weatherMode === 3;
    const lightPwr = api.weatherMode === 2 ? 0.95 : api.weatherMode === 3 ? 0.55 : api.weatherMode === 1 ? 0.36 : 0;
    const smoothPos = 1 - Math.exp(-12 * dt);
    const smoothYaw = 1 - Math.exp(-14 * dt);
    stateNet.remoteCars.forEach(rc => {
      const p = rc.pose, t = rc.target;
      const lead = Math.min(0.11, Math.max(0, (now - rc.lastRxAt) * 0.001));
      const predX = t.x - Math.sin(t.yw) * t.u * lead;
      const predZ = t.z - Math.cos(t.yw) * t.u * lead;
      const jumpSq = (predX - p.x) * (predX - p.x) + (predZ - p.z) * (predZ - p.z);
      if (jumpSq > 144) {
        p.x = predX; p.z = predZ; p.yw = t.yw;
      } else {
        p.x += (predX - p.x) * smoothPos;
        p.z += (predZ - p.z) * smoothPos;
        p.yw += shortestAngleDiff(p.yw, t.yw) * smoothYaw;
      }
      p.u += (t.u - p.u) * smoothPos;
      p.st += (t.st - p.st) * smoothPos;
      p.br = t.br; p.t = t.t; p.lp = t.lp; p.pr = t.pr; p.d = t.d;
      rc.visual.root.position.set(p.x, 0.02, p.z);
      rc.visual.root.rotation.y = p.yw;
      rc.visual.wheels.forEach((w, idx) => {
        if (w.userData.spinGroup) w.userData.spinGroup.rotation.x -= p.u * dt / 0.34;
        if (idx < 2) w.rotation.y = Math.max(-0.5, Math.min(0.5, p.st * 2.4));
      });
      if (rc.visual.lightRig) rc.visual.lightRig.update(lightPwr, p.br ? 1 : 0, true, isWet ? 1 : 0);
    });
  }

  function updateOnlineHud(now) {
    if (now - stateNet.lastHudAt < 220) return;
    stateNet.lastHudAt = now;
    const hud = document.getElementById('racePositionHud');
    if (!hud) return;
    const api = global.GTGameAPI;
    if (stateNet.phase === 'qualif') {
      const players = Array.from(stateNet.roster.values()).slice().sort((a, b) => {
        const av = a.qualifDone && !a.qualifReset && Number.isFinite(a.qualifTime);
        const bv = b.qualifDone && !b.qualifReset && Number.isFinite(b.qualifTime);
        if (av && bv) return a.qualifTime - b.qualifTime;
        if (av) return -1; if (bv) return 1; return 0;
      });
      hud.style.display = 'block';
      hud.innerHTML = `<div class="race-title">⚡ QUALIF EN LIGNE · SALON ${stateNet.roomCode}</div>` +
        players.map((p, i) => {
          const val = p.qualifDone
            ? (p.qualifReset || p.qualifTime === null ? '✖ (R)' : api.formatTime(p.qualifTime))
            : 'En piste';
          return `<div class="race-row ${p.peerId === stateNet.myPeerId ? 'player' : ''}"><span>${i + 1} · ${escHtml(p.name)}</span><span>${val}</span></div>`;
        }).join('');
      return;
    }
    if (stateNet.phase === 'race') {
      const rows = Array.from(stateNet.roster.values()).map(p => {
        const isMe = p.peerId === stateNet.myPeerId;
        const rc = stateNet.remoteCars.get(p.peerId);
        const prog = isMe
          ? (api.state.preLine ? 0 : api.state.lap) + api.state.trackT
          : (rc ? ((rc.pose.pr ? 0 : rc.pose.lp) + rc.pose.t) : 0);
        return { name: p.name, isMe, prog, fin: p.finishTime !== null };
      }).sort((a, b) => b.prog - a.prog);
      const rank = rows.findIndex(r => r.isMe) + 1;
      hud.style.display = 'block';
      hud.innerHTML = `<div class="race-title">🌐 ${rank === 1 ? '1er' : rank + 'e'} / ${rows.length} · TOUR ${Math.min(api.state.lap, stateNet.config.laps)} / ${stateNet.config.laps}</div>` +
        rows.map((r, i) => `<div class="race-row ${r.isMe ? 'player' : ''}"><span>${i + 1} · ${escHtml(r.name)}</span><span>${r.fin ? 'ARR.' : ''}</span></div>`).join('');
    }
  }

  function tick(dt, now, RP, SP, isBraking, hasFlame) {
    if (!stateNet.connected) return;
    interpolateRemoteCars(dt, now);
    const api = global.GTGameAPI;

    // Contacts doux optionnels (jamais en qualification)
    if (stateNet.phase === 'race' && stateNet.config.collisions === 'soft') {
      stateNet.remoteCars.forEach(rc => {
        const dx = RP.x - rc.pose.x, dz = RP.z - rc.pose.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > 0.01 && d2 < 5.2) {
          const dist = Math.sqrt(d2);
          const push = (2.28 - dist) * 0.45;
          if (push > 0) {
            SP.x += (dx / dist) * push;
            SP.z += (dz / dist) * push;
            SP.px = SP.x; SP.pz = SP.z;
            SP.hit = Math.max(SP.hit, 0.25);
          }
        }
      });
    }

    // Envoi réseau à 20 Hz
    if (now - stateNet.lastSendAt >= SEND_INTERVAL_MS) {
      stateNet.lastSendAt = now;
      const myState = {
        x: Math.round(RP.x * 100) / 100,
        z: Math.round(RP.z * 100) / 100,
        yw: Math.round(RP.yaw * 1000) / 1000,
        u: Math.round(Math.max(0, SP.u) * 100) / 100,
        v: Math.round(SP.v * 100) / 100,
        st: Math.round(SP.delta * 1000) / 1000,
        br: isBraking ? 1 : 0,
        t: Math.round(SP.t * 10000) / 10000,
        lp: api.state.lap,
        pr: !!api.state.preLine,
        d: Math.round(SP.d * 100) / 100,
        fl: hasFlame ? 1 : 0,
        fn: api.isFinished ? 1 : 0,
        ft: api.isFinished ? api.state.sessionTime : null
      };
      if (stateNet.isHost) {
        const bundle = {};
        bundle[stateNet.myPeerId] = myState;
        stateNet.remoteCars.forEach((rc, pid) => { bundle[pid] = rc.target; });
        broadcastFromHost({ type: 'WORLD_STATE', states: bundle });
      } else {
        sendToHost({ type: 'STATE', s: myState });
      }
    }
    updateOnlineHud(now);
  }

  function tickRemoteOnly(dt, now) {
    if (!stateNet.connected) return;
    interpolateRemoteCars(dt, now);
    updateOnlineHud(now);
  }

  function getDraftBoost(playerT, playerLat, speedKmh) {
    if (!stateNet.connected || stateNet.phase !== 'race' || speedKmh <= 120) return 0;
    const api = global.GTGameAPI;
    let best = 0;
    stateNet.remoteCars.forEach(rc => {
      const distAhead = global.GTRaceLogic.deltaT(playerT, rc.pose.t) * api.CIRCUIT_TOTAL_METERS;
      if (distAhead > 3.5 && distAhead < 38) {
        const latGap = Math.abs(playerLat - rc.pose.d);
        if (latGap < 2.35) {
          const lonF = distAhead < 10 ? (distAhead - 3.5) / 6.5 : 1 - (distAhead - 10) / 28;
          const latF = 1 - latGap / 2.35;
          const spdF = Math.min(1, (speedKmh - 120) / 80);
          best = Math.max(best, lonF * latF * spdF);
        }
      }
    });
    return best;
  }

  function drawMinimapDots(ctx, worldToMinimap) {
    if (!stateNet.connected) return;
    stateNet.remoteCars.forEach(rc => {
      const pt = worldToMinimap(rc.pose.x, rc.pose.z);
      ctx.beginPath();
      ctx.fillStyle = rc.color || '#38bdf8';
      ctx.arc(pt.x, pt.y, 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#07111f';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    });
  }

  function openOnlineLobbyModal() {
    const overlay = document.getElementById('onlineLobbyOverlay');
    if (!overlay) return;
    const pInp = document.getElementById('onlinePseudoInput');
    if (pInp && !pInp.value.trim()) pInp.value = getSavedPseudo();
    if (stateNet.connected) syncMyCarFromGarage();
    else syncMyCarSummary();
    overlay.style.display = 'flex';
    renderLobbyUI();
    updateReturnBanner();
  }

  function closeOnlineLobbyModal() {
    const overlay = document.getElementById('onlineLobbyOverlay');
    if (overlay) overlay.style.display = 'none';
    updateReturnBanner();
  }

  // Raccourcis clavier du salon (Entrée dans le chat / code, Échap pour fermer)
  document.addEventListener('keydown', e => {
    const overlay = document.getElementById('onlineLobbyOverlay');
    if (!overlay || overlay.style.display !== 'flex') return;
    if (e.key === 'Escape') { e.preventDefault(); closeOnlineLobbyModal(); return; }
    if (e.key === 'Enter' && document.activeElement && document.activeElement.id === 'onlineChatInput') {
      e.preventDefault(); sendChat();
    } else if (e.key === 'Enter' && document.activeElement && document.activeElement.id === 'onlineJoinCodeInput') {
      e.preventDefault(); joinRoom();
    }
  });

  // Lien d'invitation direct : ?room=GT4829
  try {
    const params = new URLSearchParams(location.search);
    const inviteCode = (params.get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (inviteCode.length >= 4) {
      setTimeout(() => {
        const inp = document.getElementById('onlineJoinCodeInput');
        if (inp) inp.value = inviteCode;
        openOnlineLobbyModal();
        setStatus(`Invitation reçue pour le salon ${inviteCode} · Clique sur REJOINDRE !`, 'ok');
      }, 450);
    }
  } catch (_) {}

  global.openOnlineLobbyModal = openOnlineLobbyModal;
  global.closeOnlineLobbyModal = closeOnlineLobbyModal;
  global.OnlineMultiplayer = {
    isActive: () => stateNet.connected,
    createRoom,
    joinRoom,
    leaveRoom,
    leaveToMenu,
    disconnectSilent,
    openGarageKeepingRoom,
    syncMyCarFromGarage,
    onHostConfigChange,
    toggleReady,
    hostStartSession,
    hostFinalizeQualifNow,
    hostReturnToLobby,
    submitQualifResult,
    onLocalRaceFinished,
    copyRoomCode,
    copyInviteLink,
    sendChat,
    tick,
    tickRemoteOnly,
    getDraftBoost,
    drawMinimapDots
  };
})(window);
