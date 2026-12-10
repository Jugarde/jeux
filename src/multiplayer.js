/* Multijoueur en ligne optimisé v3.5 (Salon privé, Code court, Relais WebSocket HTTPS 443 + Fallback MQTT WSS) */
(function (global) {
  'use strict';

  const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const MAX_PLAYERS = 6;
  const QUALIF_GRACE_MS = 25000;
  const PLAYER_COLORS = ['#38bdf8', '#fb923c', '#a78bfa', '#4ade80', '#f472b6', '#facc15'];
  const PSEUDO_KEY = 'gt-online-pseudo-v3';

  // Transports triés par fluidité et compatibilité pare-feu (port 443 HTTPS prioritaire)
  const TRANSPORTS = {
    W: { code: 'W', label: 'Relais HTTPS 443', sendMs: 66, kind: 'itty' },
    M: { code: 'M', label: 'Relais MQTT 443', sendMs: 100, kind: 'mqtt', url: 'wss://mqtt.eclipseprojects.io:443/mqtt' },
    E: { code: 'E', label: 'Relais EMQX WSS', sendMs: 100, kind: 'mqtt', url: 'wss://broker.emqx.io:8084/mqtt' }
  };
  const TRANSPORT_ORDER = ['W', 'M', 'E'];

  let mqttJsPromise = null;
  function loadMqttJS() {
    if (global.mqtt) return Promise.resolve(global.mqtt);
    if (mqttJsPromise) return mqttJsPromise;
    const sources = [
      'https://unpkg.com/mqtt@5.10.1/dist/mqtt.min.js',
      'https://cdn.jsdelivr.net/npm/mqtt@5.10.1/dist/mqtt.min.js'
    ];
    mqttJsPromise = new Promise((resolve, reject) => {
      let idx = 0;
      const tryNext = () => {
        if (global.mqtt) { resolve(global.mqtt); return; }
        if (idx >= sources.length) {
          mqttJsPromise = null;
          reject(new Error('Impossible de charger le module MQTT WSS.'));
          return;
        }
        const s = document.createElement('script');
        s.src = sources[idx++];
        s.async = true;
        s.onload = () => { if (global.mqtt) resolve(global.mqtt); else tryNext(); };
        s.onerror = () => { s.remove(); tryNext(); };
        document.head.appendChild(s);
      };
      tryNext();
    });
    return mqttJsPromise;
  }

  function escHtml(str) {
    return String(str || '').replace(/[&<>\x22\x27]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function makeRoomCode(transportCode) {
    let out = 'G' + (transportCode || 'W');
    for (let i = 0; i < 4; i++) out += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    return out;
  }

  function transportFromCode(code) {
    const ch = String(code || '').toUpperCase().charAt(1);
    return TRANSPORTS[ch] || TRANSPORTS.W;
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
    ctx.fillStyle = 'rgba(8, 12, 22, 0.84)';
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

  function safeInitAudio() {
    try {
      if (global.GTGameAPI && global.GTGameAPI.initAudio) global.GTGameAPI.initAudio();
    } catch (_) {}
  }

  const stateNet = {
    transport: TRANSPORTS.W,
    channel: null,         // { send(obj, isVolatile), close(), isOpen() }
    sessionToken: 0,
    isHost: false,
    roomCode: '',
    hostPeerId: '',
    myPeerId: '',
    connected: false,
    phase: 'idle',         // idle | lobby | qualif | grid | race | finished
    phaseSeq: 0,           // incrémenté par l'hôte à chaque changement de phase
    lastHostPhaseSeq: -1,  // suivi côté invité pour auto-resync
    roster: new Map(),     // peerId -> profile
    lastSeen: new Map(),   // peerId -> Date.now() (côté hôte)
    hostLastSeen: 0,       // côté invité
    remoteCars: new Map(), // peerId -> { peerId, carId, paintKey, name, color, visual, nameplate, pose, target, lastRxAt, ghosted }
    config: { circuit: 'magnycours', weather: 0, laps: 3, format: 'qualif', collisions: 'ghost' },
    gridEntries: [],
    gridStartsAt: 0,
    qualifGraceTimer: null,
    qualifGraceEndsAt: 0,
    gridLaunchTimer: null,
    heartbeatTimer: null,
    joinRetryTimer: null,
    preloadTimer: null,
    lastSendAt: 0,
    lastHudAt: 0,
    lastHudHtml: '',
    lastSyncReqAt: 0,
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
    while (log.children.length > 40) log.removeChild(log.firstChild);
    log.scrollTop = log.scrollHeight;
  }

  function updateReturnBanner() {
    let pill = document.getElementById('onlineReturnRoomPill');
    const overlay = document.getElementById('onlineLobbyOverlay');
    const show = stateNet.connected && stateNet.phase === 'lobby' && !global.GTGameAPI.isPlaying && (!overlay || overlay.style.display !== 'flex');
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

  function renderLobbyUI(force) {
    const overlay = document.getElementById('onlineLobbyOverlay');
    if (!force && (!overlay || overlay.style.display !== 'flex')) {
      updateReturnBanner();
      return;
    }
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
      if (el.value !== val) el.value = val;
      el.disabled = !stateNet.isHost;
    });

    const list = document.getElementById('onlinePlayerList');
    const players = Array.from(stateNet.roster.values());
    document.getElementById('onlinePlayerCount').textContent = String(players.length);
    list.innerHTML = players.map((p, idx) => {
      const hex = '#' + (((p.paint && p.paint.hex) || 0xe54c38) & 0xffffff).toString(16).padStart(6, '0');
      const isMe = p.peerId === stateNet.myPeerId;
      const isHostRow = p.peerId === stateNet.hostPeerId;
      const badge = isHostRow
        ? '<span class="op-ready host-tag">HÔTE</span>'
        : p.ready
        ? '<span class="op-ready ok">✓ PRÊT</span>'
        : '<span class="op-ready wait">EN ATTENTE</span>';
      const pingTxt = isMe ? 'LOCAL' : (p.ping > 0 ? `${p.ping} ms` : '443');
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

  /* ==================== PRÉCHARGEMENT CIRCUIT & MÉTÉO EN ARRIÈRE-PLAN (ZÉRO FREEZE INVITÉ) ==================== */

  function scheduleGuestPreload(cfg) {
    if (!cfg || stateNet.phase !== 'lobby') return;
    if (stateNet.preloadTimer) clearTimeout(stateNet.preloadTimer);
    stateNet.preloadTimer = setTimeout(() => {
      stateNet.preloadTimer = null;
      if (!stateNet.connected || stateNet.phase !== 'lobby') return;
      const api = global.GTGameAPI;
      if (!api || api.isPlaying) return;
      try {
        if (cfg.circuit && api.activeCircuitId !== cfg.circuit) {
          api.selectCircuit(cfg.circuit, true);
        }
        const targetW = Number(cfg.weather) || 0;
        if (api.weatherMode !== targetW) {
          api.applyWeatherMode(targetW);
        }
      } catch (_) {}
    }, 180);
  }

  function ensureTrackAndWeatherNow(cfg) {
    const api = global.GTGameAPI;
    if (!api || !cfg) return;
    if (cfg.circuit && api.activeCircuitId !== cfg.circuit) {
      api.selectCircuit(cfg.circuit, true);
    }
    const targetW = Number(cfg.weather) || 0;
    if (api.weatherMode !== targetW) {
      api.applyWeatherMode(targetW);
    }
  }

  /* ==================== COUCHE TRANSPORT WEBSOCKET HTTPS 443 + FALLBACK MQTT ==================== */

  function openIttyChannel(roomCode, myPeerId, token, onEnvelope, onReconnect) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let closedManually = false;
      let hasOpenedOnce = false;
      let ws = null;
      let reconnectTimer = null;
      let reconnectDelay = 800;
      const url = `wss://itty.ws/c/prgtv3-${encodeURIComponent(roomCode)}?as=${encodeURIComponent(myPeerId)}`;

      const connectTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          closedManually = true;
          try { if (ws) ws.close(); } catch (_) {}
          reject(new Error('Délai dépassé sur le relais HTTPS 443.'));
        }
      }, 4500);

      const attach = () => {
        if (closedManually || stateNet.sessionToken !== token) return;
        try {
          ws = new WebSocket(url);
        } catch (err) {
          if (!settled) { settled = true; clearTimeout(connectTimer); reject(err); }
          return;
        }

        ws.onopen = () => {
          if (closedManually || stateNet.sessionToken !== token) {
            try { ws.close(); } catch (_) {}
            return;
          }
          reconnectDelay = 800;
          if (!settled) {
            settled = true;
            hasOpenedOnce = true;
            clearTimeout(connectTimer);
            resolve(adapter);
          } else if (hasOpenedOnce && onReconnect) {
            onReconnect();
          }
        };

        ws.onmessage = evt => {
          if (closedManually || stateNet.sessionToken !== token) return;
          let env;
          try { env = JSON.parse(evt.data); } catch (_) { return; }
          for (let d = 0; d < 3 && env && env._prgt !== 1; d++) {
            if (typeof env === 'string') {
              try { env = JSON.parse(env); } catch (_) { return; }
            } else if (env.message !== undefined) {
              env = env.message;
            } else if (env.data !== undefined) {
              env = env.data;
            } else {
              break;
            }
          }
          if (typeof env === 'string') {
            try { env = JSON.parse(env); } catch (_) { return; }
          }
          if (!env || env._prgt !== 1) return;
          onEnvelope(env);
        };

        ws.onerror = () => {
          if (!settled) {
            settled = true;
            clearTimeout(connectTimer);
            closedManually = true;
            try { ws.close(); } catch (_) {}
            reject(new Error('Relais HTTPS 443 indisponible.'));
          }
        };

        ws.onclose = () => {
          if (!settled) {
            settled = true;
            clearTimeout(connectTimer);
            reject(new Error('Connexion fermée sur le relais HTTPS 443.'));
            return;
          }
          if (!closedManually && stateNet.sessionToken === token && stateNet.connected) {
            reconnectTimer = setTimeout(attach, reconnectDelay);
            reconnectDelay = Math.min(3000, Math.round(reconnectDelay * 1.4));
          }
        };
      };

      const adapter = {
        send(envelope, isVolatile) {
          if (!ws || ws.readyState !== 1) return false;
          // Anti-bufferbloat : on saute une frame de position si le socket a déjà des paquets en attente
          if (isVolatile && ws.bufferedAmount > 4096) return false;
          try {
            ws.send(JSON.stringify({ message: envelope }));
            return true;
          } catch (_) { return false; }
        },
        isOpen() { return !!(ws && ws.readyState === 1); },
        close() {
          closedManually = true;
          clearTimeout(connectTimer);
          if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
          try { if (ws) ws.close(); } catch (_) {}
          ws = null;
        }
      };

      attach();
    });
  }

  async function openMqttChannel(transport, roomCode, myPeerId, token, onEnvelope, onReconnect) {
    const mqttLib = await loadMqttJS();
    return new Promise((resolve, reject) => {
      let settled = false;
      let closedManually = false;
      let hasOpenedOnce = false;
      const topic = `prgtv3/room/${roomCode}`;
      const client = mqttLib.connect(transport.url, {
        clientId: `prgt_${myPeerId}_${Math.random().toString(36).slice(2, 6)}`,
        clean: true,
        connectTimeout: 5500,
        reconnectPeriod: 1500
      });

      const connectTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          closedManually = true;
          try { client.end(true); } catch (_) {}
          reject(new Error(`Délai dépassé sur ${transport.label}.`));
        }
      }, 6000);

      client.on('connect', () => {
        if (closedManually || stateNet.sessionToken !== token) {
          try { client.end(true); } catch (_) {}
          return;
        }
        client.subscribe(topic, { qos: 0 }, err => {
          if (err) {
            if (!settled) { settled = true; clearTimeout(connectTimer); reject(err); }
            return;
          }
          if (!settled) {
            settled = true;
            hasOpenedOnce = true;
            clearTimeout(connectTimer);
            resolve(adapter);
          } else if (hasOpenedOnce && onReconnect) {
            onReconnect();
          }
        });
      });

      client.on('message', (_t, payload) => {
        if (closedManually || stateNet.sessionToken !== token) return;
        let env;
        try { env = JSON.parse(payload.toString()); } catch (_) { return; }
        if (!env || env._prgt !== 1) return;
        onEnvelope(env);
      });

      client.on('error', () => {
        if (!settled) {
          settled = true;
          clearTimeout(connectTimer);
          closedManually = true;
          try { client.end(true); } catch (_) {}
          reject(new Error(`${transport.label} indisponible.`));
        }
      });

      const adapter = {
        send(envelope) {
          if (!client || !client.connected) return false;
          try {
            client.publish(topic, JSON.stringify(envelope), { qos: 0 });
            return true;
          } catch (_) { return false; }
        },
        isOpen() { return !!(client && client.connected); },
        close() {
          closedManually = true;
          clearTimeout(connectTimer);
          try { client.end(true); } catch (_) {}
        }
      };
    });
  }

  function openRoomChannel(transport, roomCode, myPeerId, token) {
    const onEnvelope = env => {
      if (stateNet.sessionToken !== token) return;
      if (env.from === stateNet.myPeerId) return;
      if (env.to && env.to !== '*' && env.to !== stateNet.myPeerId) return;
      dispatchIncoming(env.from, env.msg);
    };
    const onReconnect = () => {
      if (stateNet.sessionToken !== token || !stateNet.connected) return;
      if (stateNet.isHost) {
        broadcastFromHost({ type: 'HOST_HB', phase: stateNet.phase, seq: stateNet.phaseSeq });
      } else {
        requestPhaseSync();
      }
    };
    if (transport.kind === 'itty') {
      return openIttyChannel(roomCode, myPeerId, token, onEnvelope, onReconnect);
    }
    return openMqttChannel(transport, roomCode, myPeerId, token, onEnvelope, onReconnect);
  }

  function sendPacket(to, msg, isVolatile) {
    if (!stateNet.channel || !stateNet.channel.isOpen()) return false;
    return stateNet.channel.send({ _prgt: 1, from: stateNet.myPeerId, to: to || '*', msg }, !!isVolatile);
  }

  function sendToHost(msg) {
    if (stateNet.isHost) {
      handleHostMessage(stateNet.myPeerId, msg);
    } else {
      sendPacket(stateNet.hostPeerId, msg, false);
    }
  }

  function broadcastFromHost(msg, targetPeerId) {
    if (!stateNet.isHost) return;
    sendPacket(targetPeerId || '*', msg, false);
  }

  function broadcastLobbySnapshot() {
    if (!stateNet.isHost) return;
    const players = Array.from(stateNet.roster.values());
    broadcastFromHost({ type: 'LOBBY_STATE', config: stateNet.config, players, phase: stateNet.phase, seq: stateNet.phaseSeq });
    if (stateNet.phase === 'lobby') renderLobbyUI();
  }

  function requestPhaseSync() {
    if (stateNet.isHost || !stateNet.connected) return;
    const now = Date.now();
    if (now - stateNet.lastSyncReqAt < 1800) return;
    stateNet.lastSyncReqAt = now;
    sendToHost({ type: 'SYNC_REQ', profile: buildMyProfile(stateNet.myPeerId) });
  }

  /* ==================== VOITURES 3D DISTANTES (RÉUTILISÉES & ULTRA-LÉGÈRES) ==================== */

  function disposeRemoteCar(rc) {
    if (!rc) return;
    const api = global.GTGameAPI;
    if (rc.visual && rc.visual.root) {
      api.scene.remove(rc.visual.root);
      api.disposeVehicle(rc.visual.root);
    }
    if (rc.nameplate && rc.nameplate.material) {
      if (rc.nameplate.material.map) rc.nameplate.material.map.dispose();
      rc.nameplate.material.dispose();
    }
  }

  function clearRemoteCars() {
    stateNet.remoteCars.forEach(rc => disposeRemoteCar(rc));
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
          m.opacity = 0.34;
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

  function paintKeyOf(p, ghosted, isTurbo) {
    const pa = p.paint || {};
    const tr = p.trim || {};
    return `${p.carId || 'gt3rs'}_${pa.hex || 0}_${pa.finish || ''}_${tr.wheelHex || 0}_${tr.caliperHex || 0}_${tr.accentHex || 0}_${ghosted ? 'g' : 's'}_${isTurbo ? 't' : 'n'}`;
  }

  function spawnOrReuseRemoteCars(entries, ghosted, keepPose) {
    const api = global.GTGameAPI;
    const isTurbo = !!(api.isTurbo60 && api.isTurbo60());
    const wantedIds = new Set();
    entries.forEach(p => { if (p.peerId !== stateNet.myPeerId) wantedIds.add(p.peerId); });

    stateNet.remoteCars.forEach((rc, pid) => {
      if (!wantedIds.has(pid)) {
        disposeRemoteCar(rc);
        stateNet.remoteCars.delete(pid);
      }
    });

    const now = performance.now();
    entries.forEach((p, idx) => {
      if (p.peerId === stateNet.myPeerId) return;
      const slotPose = ghosted
        ? { sample: api.getTrackSampleAtT(0.905), lane: (idx % 2 === 0 ? -2.2 : 2.2), heading: api.getTrackSampleAtT(0.905).heading, t: 0.905 }
        : api.getGridSlotPose(Number.isFinite(p.gridSlot) ? p.gridSlot : idx);
      const posX = slotPose.sample.pos.x + slotPose.sample.right.x * slotPose.lane;
      const posZ = slotPose.sample.pos.z + slotPose.sample.right.z * slotPose.lane;
      const pKey = paintKeyOf(p, ghosted, isTurbo);
      let rc = stateNet.remoteCars.get(p.peerId);

      if (rc && rc.paintKey === pKey && rc.visual && rc.visual.root) {
        rc.visual.root.visible = true;
        if (!keepPose) {
          rc.visual.root.position.set(posX, 0.02, posZ);
          rc.visual.root.rotation.y = slotPose.heading;
          rc.pose = { x: posX, z: posZ, yw: slotPose.heading, u: 0, st: 0, br: 0, t: slotPose.t, lp: 1, pr: !ghosted, d: slotPose.lane, fn: false, ft: null };
          rc.target = { x: posX, z: posZ, yw: slotPose.heading, u: 0, st: 0, br: 0, t: slotPose.t, lp: 1, pr: !ghosted, d: slotPose.lane, fn: false, ft: null };
          rc.lastRxAt = now;
        }
        rc.lastLightState = -1;
        return;
      }

      const prevPose = (keepPose && rc) ? rc.pose : null;
      const prevTarget = (keepPose && rc) ? rc.target : null;
      if (rc) {
        disposeRemoteCar(rc);
        stateNet.remoteCars.delete(p.peerId);
      }

      const paint = p.paint || { hex: 0xe54c38, metalness: 0.45, roughness: 0.22, clearcoat: 0.9, finish: 'metallic' };
      const trim = p.trim || { wheelHex: 0x222222, caliperHex: 0xef4444, accentHex: 0xdc2626 };
      const visual = api.createRemoteCarVisual(p.carId || 'gt3rs', paint, trim, isTurbo, !!ghosted);
      const colHex = PLAYER_COLORS[idx % PLAYER_COLORS.length];
      const nameplate = makeNameplateSprite(p.name, colHex);
      visual.root.add(nameplate);
      const useX = prevPose ? prevPose.x : posX;
      const useZ = prevPose ? prevPose.z : posZ;
      const useYw = prevPose ? prevPose.yw : slotPose.heading;
      visual.root.position.set(useX, 0.02, useZ);
      visual.root.rotation.y = useYw;
      api.scene.add(visual.root);

      rc = {
        peerId: p.peerId,
        carId: p.carId || 'gt3rs',
        paintKey: pKey,
        name: p.name,
        color: colHex,
        visual,
        nameplate,
        ghosted: !!ghosted,
        lastLightState: -1,
        pose: prevPose || { x: posX, z: posZ, yw: slotPose.heading, u: 0, st: 0, br: 0, t: slotPose.t, lp: 1, pr: !ghosted, d: slotPose.lane, fn: false, ft: null },
        target: prevTarget || { x: posX, z: posZ, yw: slotPose.heading, u: 0, st: 0, br: 0, t: slotPose.t, lp: 1, pr: !ghosted, d: slotPose.lane, fn: false, ft: null },
        lastRxAt: now
      };
      if (ghosted && !visual.isLite) setRemoteCarGhostMode(rc, true);
      stateNet.remoteCars.set(p.peerId, rc);
    });
  }

  function rebuildRemoteCarsForQuality() {
    if (!stateNet.connected || stateNet.remoteCars.size === 0) return;
    const ghosted = stateNet.phase === 'qualif' || stateNet.config.collisions === 'ghost';
    const entries = stateNet.gridEntries && stateNet.gridEntries.length
      ? stateNet.gridEntries
      : Array.from(stateNet.roster.values());
    spawnOrReuseRemoteCars(entries, ghosted, true);
  }

  function removeRemotePeer(peerId) {
    const left = stateNet.roster.get(peerId);
    stateNet.roster.delete(peerId);
    stateNet.lastSeen.delete(peerId);
    const rc = stateNet.remoteCars.get(peerId);
    if (rc) {
      disposeRemoteCar(rc);
      stateNet.remoteCars.delete(peerId);
    }
    if (left && stateNet.isHost) {
      if (stateNet.phase === 'lobby') {
        appendChat('', `${left.name} a quitté le salon.`, true);
        broadcastFromHost({ type: 'CHAT', system: true, text: `${left.name} a quitté le salon.` });
        broadcastLobbySnapshot();
      } else {
        broadcastFromHost({ type: 'PEER_LEFT', peerId, name: left.name });
        if (stateNet.phase === 'qualif') hostCheckAllQualifDone();
      }
    }
  }

  /* ==================== PHASES QUALIF, GRILLE & COURSE ==================== */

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
    stateNet.phaseSeq++;
    stateNet.phase = 'grid';
    stateNet.gridEntries = grid;
    const delayMs = 3200;
    stateNet.gridStartsAt = Date.now() + delayMs;
    broadcastFromHost({ type: 'PHASE_GRID', config: stateNet.config, grid, seq: stateNet.phaseSeq, delayMs });
    enterGridAndStartRace(grid, stateNet.config, delayMs);
  }

  function enterGridAndStartRace(grid, cfg, delayMs) {
    const api = global.GTGameAPI;
    if (stateNet.gridLaunchTimer) { clearTimeout(stateNet.gridLaunchTimer); stateNet.gridLaunchTimer = null; }
    if (stateNet.preloadTimer) { clearTimeout(stateNet.preloadTimer); stateNet.preloadTimer = null; }
    stateNet.phase = 'grid';
    stateNet.config = Object.assign({}, stateNet.config, cfg);
    stateNet.gridEntries = grid;
    stateNet.racePrizeAwarded = false;
    stateNet.lastHudHtml = '';
    grid.forEach(g => {
      const cur = stateNet.roster.get(g.peerId);
      if (cur) { cur.gridSlot = g.gridSlot; cur.finishTime = null; }
      else stateNet.roster.set(g.peerId, Object.assign({}, g));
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
    copy.textContent = `Tu pars P${myEntry.gridSlot + 1} · Préparation de la piste et mise en grille...`;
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

    // Prépare circuit, météo et voitures distantes PENDANT l'écran de grille (et non après !) pour un départ simultané
    const t0 = performance.now();
    api.setGameMode('online', true);
    ensureTrackAndWeatherNow(stateNet.config);
    spawnOrReuseRemoteCars(grid, stateNet.config.collisions === 'ghost');
    const prepElapsed = performance.now() - t0;
    const waitMs = Math.max(400, (Number.isFinite(delayMs) ? delayMs : 3200) - prepElapsed);

    stateNet.gridLaunchTimer = setTimeout(() => {
      stateNet.gridLaunchTimer = null;
      if (!stateNet.connected) return;
      stateNet.phase = 'race';
      safeInitAudio();
      api.startGame({ isQualif: false, isOnline: true, gridSlot: myEntry.gridSlot, raceLaps: Number(stateNet.config.laps) || 3 });
      // Ré-assure la position de grille des voitures déjà prêtes sans les reconstruire
      spawnOrReuseRemoteCars(grid, stateNet.config.collisions === 'ghost');
      const posHud = document.getElementById('racePositionHud');
      if (posHud) posHud.style.display = 'block';
    }, waitMs);
  }

  function enterOnlineQualif(cfg, players) {
    const api = global.GTGameAPI;
    if (stateNet.preloadTimer) { clearTimeout(stateNet.preloadTimer); stateNet.preloadTimer = null; }
    stateNet.phase = 'qualif';
    stateNet.config = Object.assign({}, stateNet.config, cfg);
    stateNet.qualifGraceEndsAt = 0;
    stateNet.lastHudHtml = '';
    if (Array.isArray(players)) {
      players.forEach(p => {
        p.qualifDone = false; p.qualifTime = null; p.qualifReset = false;
        stateNet.roster.set(p.peerId, p);
      });
    }
    document.getElementById('onlineLobbyOverlay').style.display = 'none';
    updateReturnBanner();
    api.setGameMode('online', true);
    ensureTrackAndWeatherNow(stateNet.config);
    safeInitAudio();
    api.startGame({ isQualif: true, isOnline: true, raceLaps: Number(stateNet.config.laps) || 3 });
    spawnOrReuseRemoteCars(Array.from(stateNet.roster.values()), true);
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
    if (stateNet.gridLaunchTimer) { clearTimeout(stateNet.gridLaunchTimer); stateNet.gridLaunchTimer = null; }
    clearRemoteCars();
    stateNet.phase = 'lobby';
    stateNet.lastHudHtml = '';
    stateNet.roster.forEach(p => {
      p.ready = false; p.qualifDone = false; p.qualifTime = null; p.qualifReset = false; p.finishTime = null;
    });
    if (api.returnToGarageKeepingRoom) api.returnToGarageKeepingRoom();
    const posHud = document.getElementById('racePositionHud');
    if (posHud) posHud.style.display = 'none';
    openOnlineLobbyModal();
    renderLobbyUI(true);
  }

  // Décodage paquet STATE compact (tableau 12 nombres = -64% de bande passante) ou objet rétrocompatible
  function decodeCompactState(raw) {
    if (Array.isArray(raw)) {
      return {
        x: raw[0] || 0, z: raw[1] || 0, yw: raw[2] || 0, u: raw[3] || 0,
        st: raw[4] || 0, br: raw[5] || 0, t: raw[6] || 0, lp: raw[7] || 1,
        pr: !!raw[8], d: raw[9] || 0, fn: !!raw[10], ft: raw[11] !== undefined ? raw[11] : null
      };
    }
    return raw;
  }

  function applySingleRemoteState(peerId, rawS) {
    const s = decodeCompactState(rawS);
    if (!s || peerId === stateNet.myPeerId) return;
    const rc = stateNet.remoteCars.get(peerId);
    if (rc) {
      rc.target = s;
      rc.lastRxAt = performance.now();
    }
    if (s.fn && Number.isFinite(s.ft)) {
      const rp = stateNet.roster.get(peerId);
      if (rp && rp.finishTime === null) {
        rp.finishTime = s.ft;
        if (global.GTGameAPI.isFinished && stateNet.phase === 'race') renderOnlineFinishOverlay();
      }
    }
  }

  /* ==================== ROUTAGE DES MESSAGES ==================== */

  function dispatchIncoming(fromPeerId, msg) {
    if (!msg || !msg.type) return;
    if (msg.type === 'S' || msg.type === 'STATE') {
      if (stateNet.isHost) stateNet.lastSeen.set(fromPeerId, Date.now());
      else if (fromPeerId === stateNet.hostPeerId) stateNet.hostLastSeen = Date.now();
      applySingleRemoteState(fromPeerId, msg.s);
      return;
    }
    if (stateNet.isHost) handleHostMessage(fromPeerId, msg);
    else handleGuestMessage(fromPeerId, msg);
  }

  function sendPhaseSyncToGuest(peerId) {
    if (!stateNet.isHost) return;
    const players = Array.from(stateNet.roster.values());
    if (stateNet.phase === 'lobby') {
      broadcastFromHost({ type: 'LOBBY_STATE', config: stateNet.config, players, phase: 'lobby', seq: stateNet.phaseSeq }, peerId);
    } else if (stateNet.phase === 'qualif') {
      broadcastFromHost({ type: 'PHASE_QUALIF', config: stateNet.config, players, seq: stateNet.phaseSeq }, peerId);
    } else if (stateNet.phase === 'grid' || stateNet.phase === 'race') {
      const remDelay = Math.max(400, stateNet.gridStartsAt - Date.now());
      broadcastFromHost({ type: 'PHASE_GRID', config: stateNet.config, grid: stateNet.gridEntries, seq: stateNet.phaseSeq, delayMs: stateNet.phase === 'grid' ? remDelay : 500 }, peerId);
    }
  }

  function handleHostMessage(fromPeerId, msg) {
    if (!msg || !msg.type) return;
    if (fromPeerId !== stateNet.myPeerId) stateNet.lastSeen.set(fromPeerId, Date.now());

    if (msg.type === 'HELLO') {
      if (stateNet.phase !== 'lobby' && !stateNet.roster.has(fromPeerId)) {
        broadcastFromHost({ type: 'REJECT', reason: 'Une session est déjà en cours dans ce salon.' }, fromPeerId);
        return;
      }
      if (stateNet.roster.size >= MAX_PLAYERS && !stateNet.roster.has(fromPeerId)) {
        broadcastFromHost({ type: 'REJECT', reason: 'Le salon est complet (6/6).' }, fromPeerId);
        return;
      }
      const existing = stateNet.roster.get(fromPeerId);
      const prof = Object.assign({}, msg.profile, { peerId: fromPeerId, ready: existing ? existing.ready : false, ping: existing ? existing.ping : 0 });
      stateNet.roster.set(fromPeerId, prof);
      const players = Array.from(stateNet.roster.values());
      broadcastFromHost({ type: 'WELCOME', config: stateNet.config, players, phase: stateNet.phase, seq: stateNet.phaseSeq }, fromPeerId);
      if (!existing) {
        appendChat('', `${prof.name} a rejoint le salon.`, true);
        broadcastFromHost({ type: 'CHAT', system: true, text: `${prof.name} a rejoint le salon.` });
        broadcastLobbySnapshot();
      }
    } else if (msg.type === 'SYNC_REQ') {
      if (stateNet.roster.has(fromPeerId)) {
        sendPhaseSyncToGuest(fromPeerId);
      }
    } else if (msg.type === 'BYE') {
      removeRemotePeer(fromPeerId);
    } else if (msg.type === 'UPDATE_PROFILE') {
      const cur = stateNet.roster.get(fromPeerId);
      if (cur) {
        Object.assign(cur, msg.profile, { peerId: fromPeerId, ready: cur.ready });
        if (stateNet.phase === 'lobby') broadcastLobbySnapshot();
      }
    } else if (msg.type === 'READY') {
      const cur = stateNet.roster.get(fromPeerId);
      if (cur && stateNet.phase === 'lobby') {
        cur.ready = !!msg.ready;
        broadcastLobbySnapshot();
      }
    } else if (msg.type === 'CHAT') {
      const cur = stateNet.roster.get(fromPeerId);
      const author = cur ? cur.name : 'Pilote';
      const txt = String(msg.text || '').trim().slice(0, 90);
      if (!txt) return;
      appendChat(author, txt, false);
      broadcastFromHost({ type: 'CHAT', author, text: txt, system: false, origFrom: fromPeerId });
    } else if (msg.type === 'PING') {
      broadcastFromHost({ type: 'PONG', ts: msg.ts }, fromPeerId);
    } else if (msg.type === 'PING_REPORT') {
      const cur = stateNet.roster.get(fromPeerId);
      if (cur) {
        cur.ping = Math.round(msg.ping || 0);
        if (stateNet.phase === 'lobby') renderLobbyUI();
      }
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
    }
  }

  function handleGuestMessage(fromPeerId, msg) {
    if (!msg || !msg.type) return;
    if (fromPeerId === stateNet.hostPeerId) stateNet.hostLastSeen = Date.now();

    if (msg.type === 'REJECT') {
      const reason = msg.reason || 'Connexion refusée par le salon.';
      disconnectSilent();
      setStatus(reason, 'error');
      renderLobbyUI(true);
      return;
    }
    if (msg.type === 'WELCOME') {
      if (stateNet.joinRetryTimer) { clearInterval(stateNet.joinRetryTimer); stateNet.joinRetryTimer = null; }
      const wasConnected = stateNet.connected;
      stateNet.connected = true;
      stateNet.phase = msg.phase || 'lobby';
      if (Number.isInteger(msg.seq)) stateNet.lastHostPhaseSeq = msg.seq;
      stateNet.config = Object.assign({}, stateNet.config, msg.config);
      stateNet.roster.clear();
      (msg.players || []).forEach(p => stateNet.roster.set(p.peerId, p));
      if (!wasConnected) {
        setStatus(`Connecté au salon ${stateNet.roomCode} (${stateNet.transport.label}) !`, 'ok');
        const log = document.getElementById('onlineChatLog'); if (log) log.innerHTML = '';
        appendChat('', `Connecté au salon ${stateNet.roomCode}.`, true);
        startHeartbeatLoop();
      }
      renderLobbyUI(true);
      scheduleGuestPreload(stateNet.config);
      return;
    }
    if (msg.type === 'HOST_CLOSED') {
      const wasPlaying = global.GTGameAPI.isPlaying;
      disconnectSilent();
      setStatus("L'hôte a fermé le salon.", 'error');
      if (wasPlaying) global.GTGameAPI.openGarage();
      openOnlineLobbyModal();
      return;
    }
    if (!stateNet.connected) return;

    if (msg.type === 'HOST_HB') {
      if (Number.isInteger(msg.seq) && msg.seq !== stateNet.lastHostPhaseSeq) {
        requestPhaseSync();
      }
      return;
    } else if (msg.type === 'PEER_LEFT') {
      removeRemotePeer(msg.peerId);
    } else if (msg.type === 'LOBBY_STATE') {
      if (stateNet.phase !== 'lobby' && msg.phase !== 'lobby') return;
      if (Number.isInteger(msg.seq)) stateNet.lastHostPhaseSeq = msg.seq;
      stateNet.config = Object.assign({}, stateNet.config, msg.config);
      stateNet.roster.clear();
      (msg.players || []).forEach(p => stateNet.roster.set(p.peerId, p));
      if (msg.phase === 'lobby') stateNet.phase = 'lobby';
      renderLobbyUI();
      scheduleGuestPreload(stateNet.config);
    } else if (msg.type === 'CHAT') {
      if (msg.origFrom && msg.origFrom === stateNet.myPeerId) return;
      appendChat(msg.author || '', msg.text || '', !!msg.system);
    } else if (msg.type === 'PONG') {
      const rtt = Math.max(1, Math.round(performance.now() - (msg.ts || 0)));
      const me = stateNet.roster.get(stateNet.myPeerId);
      if (me) me.ping = rtt;
      if (stateNet.phase === 'lobby') sendToHost({ type: 'PING_REPORT', ping: rtt });
    } else if (msg.type === 'PHASE_QUALIF') {
      if (Number.isInteger(msg.seq)) {
        if (msg.seq === stateNet.lastHostPhaseSeq && stateNet.phase === 'qualif') return;
        stateNet.lastHostPhaseSeq = msg.seq;
      }
      enterOnlineQualif(msg.config, msg.players);
    } else if (msg.type === 'QUALIF_PROGRESS') {
      stateNet.qualifGraceEndsAt = msg.graceEndsAt || 0;
      (msg.players || []).forEach(p => stateNet.roster.set(p.peerId, p));
      const me = stateNet.roster.get(stateNet.myPeerId);
      if (me && me.qualifDone) renderOnlineQualifWaitOverlay();
    } else if (msg.type === 'PHASE_GRID') {
      if (Number.isInteger(msg.seq)) {
        if (msg.seq === stateNet.lastHostPhaseSeq && (stateNet.phase === 'grid' || stateNet.phase === 'race')) return;
        stateNet.lastHostPhaseSeq = msg.seq;
      }
      enterGridAndStartRace(msg.grid || [], msg.config || stateNet.config, msg.delayMs);
    } else if (msg.type === 'PEER_FINISHED') {
      const p = stateNet.roster.get(msg.peerId);
      if (p) p.finishTime = msg.time;
      if (global.GTGameAPI.isFinished && stateNet.phase === 'race') renderOnlineFinishOverlay();
    } else if (msg.type === 'RETURN_LOBBY') {
      if (Number.isInteger(msg.seq)) stateNet.lastHostPhaseSeq = msg.seq;
      returnEveryoneToLobby();
    }
  }

  function startHeartbeatLoop() {
    if (stateNet.heartbeatTimer) clearInterval(stateNet.heartbeatTimer);
    stateNet.heartbeatTimer = setInterval(() => {
      if (!stateNet.connected) return;
      const now = Date.now();
      if (stateNet.isHost) {
        broadcastFromHost({ type: 'HOST_HB', phase: stateNet.phase, seq: stateNet.phaseSeq });
        const stale = [];
        stateNet.roster.forEach((_p, pid) => {
          if (pid === stateNet.myPeerId) return;
          const last = stateNet.lastSeen.get(pid) || now;
          if (now - last > 30000) stale.push(pid);
        });
        stale.forEach(pid => removeRemotePeer(pid));
      } else {
        // En salon : mesure de ping ; en course : simple keep-alive léger si nécessaire
        if (stateNet.phase === 'lobby') {
          sendToHost({ type: 'PING', ts: performance.now() });
        } else {
          sendToHost({ type: 'PING', ts: 0 });
        }
        if (stateNet.hostLastSeen > 0 && now - stateNet.hostLastSeen > 35000) {
          const wasPlaying = global.GTGameAPI.isPlaying;
          disconnectSilent();
          setStatus("L'hôte ne répond plus (salon fermé ou réseau coupé).", 'error');
          if (wasPlaying) global.GTGameAPI.openGarage();
          openOnlineLobbyModal();
        }
      }
    }, 3000);
  }

  /* ==================== CRÉER / REJOINDRE / QUITTER ==================== */

  async function createRoom() {
    disconnectSilent();
    const token = ++stateNet.sessionToken;
    let lastErr = null;
    for (let i = 0; i < TRANSPORT_ORDER.length; i++) {
      if (stateNet.sessionToken !== token) return;
      const tr = TRANSPORTS[TRANSPORT_ORDER[i]];
      const code = makeRoomCode(tr.code);
      const hostId = 'h-' + code;
      stateNet.transport = tr;
      stateNet.isHost = true;
      stateNet.roomCode = code;
      stateNet.hostPeerId = hostId;
      stateNet.myPeerId = hostId;
      stateNet.phaseSeq = 0;
      stateNet.config = {
        circuit: global.GTGameAPI.activeCircuitId || 'magnycours',
        weather: global.GTGameAPI.weatherMode || 0,
        laps: global.GTGameAPI.selectedRaceLaps || 3,
        format: 'qualif',
        collisions: 'ghost'
      };
      setStatus(`Ouverture du salon via ${tr.label}...`, 'info');
      try {
        const ch = await openRoomChannel(tr, code, hostId, token);
        if (stateNet.sessionToken !== token) { ch.close(); return; }
        stateNet.channel = ch;
        stateNet.connected = true;
        stateNet.phase = 'lobby';
        const myProf = buildMyProfile(hostId);
        myProf.ready = true;
        stateNet.roster.set(hostId, myProf);
        setStatus(`Salon ${code} ouvert (${tr.label}) ! Partage le code à tes potes.`, 'ok');
        const log = document.getElementById('onlineChatLog'); if (log) log.innerHTML = '';
        appendChat('', `Salon privé ${code} créé (${tr.label}). En attente de tes amis...`, true);
        startHeartbeatLoop();
        renderLobbyUI(true);
        return;
      } catch (err) {
        lastErr = err;
      }
    }
    disconnectSilent();
    setStatus(lastErr ? `Impossible d'ouvrir un salon (${lastErr.message}). Vérifie ta connexion Internet.` : 'Impossible de créer le salon.', 'error');
    renderLobbyUI(true);
  }

  async function joinRoom(forcedCode) {
    const codeInput = document.getElementById('onlineJoinCodeInput');
    const raw = (forcedCode || (codeInput && codeInput.value) || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (raw.length < 4) {
      setStatus('Entre un code de salon valide (ex. GW4829).', 'error');
      return;
    }
    disconnectSilent();
    const token = ++stateNet.sessionToken;
    const tr = transportFromCode(raw);
    const guestId = 'g-' + Math.random().toString(36).slice(2, 9);
    stateNet.transport = tr;
    stateNet.isHost = false;
    stateNet.roomCode = raw;
    stateNet.hostPeerId = 'h-' + raw;
    stateNet.myPeerId = guestId;
    stateNet.hostLastSeen = Date.now();
    stateNet.lastHostPhaseSeq = -1;
    setStatus(`Connexion au salon ${raw} (${tr.label})...`, 'info');

    try {
      const ch = await openRoomChannel(tr, raw, guestId, token);
      if (stateNet.sessionToken !== token) { ch.close(); return; }
      stateNet.channel = ch;
      const myProf = buildMyProfile(guestId);
      let tries = 0;
      const sendHello = () => {
        if (stateNet.sessionToken !== token || stateNet.connected) return;
        tries++;
        sendPacket(stateNet.hostPeerId, { type: 'HELLO', profile: myProf }, false);
        if (tries >= 6) {
          if (stateNet.joinRetryTimer) { clearInterval(stateNet.joinRetryTimer); stateNet.joinRetryTimer = null; }
          disconnectSilent();
          setStatus(`Aucun salon actif trouvé pour le code ${raw}. Vérifie le code (l'hôte doit laisser son salon ouvert).`, 'error');
          renderLobbyUI(true);
        }
      };
      sendHello();
      stateNet.joinRetryTimer = setInterval(sendHello, 1250);
    } catch (err) {
      if (stateNet.sessionToken !== token) return;
      disconnectSilent();
      setStatus(`Connexion impossible au salon ${raw} (${err && err.message ? err.message : 'réseau bloqué'}).`, 'error');
      renderLobbyUI(true);
    }
  }

  function disconnectSilent(notifyPeers) {
    if (notifyPeers && stateNet.connected && stateNet.channel && stateNet.channel.isOpen()) {
      if (stateNet.isHost) sendPacket('*', { type: 'HOST_CLOSED' }, false);
      else sendPacket(stateNet.hostPeerId, { type: 'BYE' }, false);
    }
    stateNet.sessionToken++;
    if (stateNet.qualifGraceTimer) { clearTimeout(stateNet.qualifGraceTimer); stateNet.qualifGraceTimer = null; }
    if (stateNet.gridLaunchTimer) { clearTimeout(stateNet.gridLaunchTimer); stateNet.gridLaunchTimer = null; }
    if (stateNet.heartbeatTimer) { clearInterval(stateNet.heartbeatTimer); stateNet.heartbeatTimer = null; }
    if (stateNet.joinRetryTimer) { clearInterval(stateNet.joinRetryTimer); stateNet.joinRetryTimer = null; }
    if (stateNet.preloadTimer) { clearTimeout(stateNet.preloadTimer); stateNet.preloadTimer = null; }
    clearRemoteCars();
    if (stateNet.channel) { try { stateNet.channel.close(); } catch (_) {} stateNet.channel = null; }
    stateNet.connected = false;
    stateNet.isHost = false;
    stateNet.roomCode = '';
    stateNet.hostPeerId = '';
    stateNet.phase = 'idle';
    stateNet.phaseSeq = 0;
    stateNet.lastHostPhaseSeq = -1;
    stateNet.hostLastSeen = 0;
    stateNet.lastHudHtml = '';
    stateNet.roster.clear();
    stateNet.lastSeen.clear();
    updateReturnBanner();
  }

  function leaveRoom() {
    disconnectSilent(true);
    setStatus('Salon quitté.', 'info');
    renderLobbyUI(true);
  }

  function leaveToMenu() {
    disconnectSilent(true);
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
    // L'hôte précharge aussi en arrière-plan pour un départ instantané
    scheduleGuestPreload(stateNet.config);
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
    stateNet.phaseSeq++;
    if (stateNet.config.format === 'qualif') {
      players.forEach(p => { p.qualifDone = false; p.qualifTime = null; p.qualifReset = false; p.finishTime = null; });
      broadcastFromHost({ type: 'PHASE_QUALIF', config: stateNet.config, players, seq: stateNet.phaseSeq });
      enterOnlineQualif(stateNet.config, players);
    } else {
      const grid = players.map((p, idx) => Object.assign({}, p, { gridSlot: idx, qualifDone: false, qualifTime: null, qualifReset: false, finishTime: null }));
      const delayMs = 3200;
      stateNet.gridStartsAt = Date.now() + delayMs;
      broadcastFromHost({ type: 'PHASE_GRID', config: stateNet.config, grid, seq: stateNet.phaseSeq, delayMs });
      enterGridAndStartRace(grid, stateNet.config, delayMs);
    }
  }

  function hostReturnToLobby() {
    if (!stateNet.isHost) return;
    stateNet.phaseSeq++;
    broadcastFromHost({ type: 'RETURN_LOBBY', seq: stateNet.phaseSeq });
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

  /* ==================== INTERPOLATION 60 FPS FLUIDE, CULLING & CONTACTS ==================== */

  function shortestAngleDiff(a, b) {
    return Math.atan2(Math.sin(b - a), Math.cos(b - a));
  }

  function interpolateRemoteCars(dt, now, playerX, playerZ) {
    const api = global.GTGameAPI;
    const wMode = api.weatherMode;
    const isWet = wMode === 3;
    const lightPwr = wMode === 2 ? 0.95 : wMode === 3 ? 0.55 : wMode === 1 ? 0.36 : 0;
    const smoothPos = 1 - Math.exp(-9.5 * dt);
    const smoothYaw = 1 - Math.exp(-12.0 * dt);
    const hasPlayerPos = Number.isFinite(playerX) && Number.isFinite(playerZ);

    stateNet.remoteCars.forEach(rc => {
      const p = rc.pose, t = rc.target;
      const ageMs = Math.max(0, now - rc.lastRxAt);
      // Extrapolation bornée douce (stoppée si le joueur freeze > 600 ms pour éviter les sorties de piste fantômes)
      const lead = ageMs < 600 ? Math.min(0.055, ageMs * 0.001) : 0;
      const predX = t.x - Math.sin(t.yw) * t.u * lead;
      const predZ = t.z - Math.cos(t.yw) * t.u * lead;
      const dx = predX - p.x, dz = predZ - p.z;
      const jumpSq = dx * dx + dz * dz;
      if (jumpSq > 1225) {
        p.x = predX; p.z = predZ; p.yw = t.yw;
      } else {
        p.x += dx * smoothPos;
        p.z += dz * smoothPos;
        p.yw += shortestAngleDiff(p.yw, t.yw) * smoothYaw;
      }
      p.u += (t.u - p.u) * smoothPos;
      p.st += (t.st - p.st) * smoothPos;
      p.br = t.br; p.t = t.t; p.lp = t.lp; p.pr = t.pr; p.d = t.d;
      rc.visual.root.position.set(p.x, 0.02, p.z);
      rc.visual.root.rotation.y = p.yw;

      let distSq = 0;
      if (hasPlayerPos) {
        const rx = p.x - playerX, rz = p.z - playerZ;
        distSq = rx * rx + rz * rz;
      }

      // Culling distance : évite d'animer roues/phares/étiquettes quand un joueur est loin
      if (!hasPlayerPos || distSq < 32400) { // < 180 m
        const wheelSpin = p.u * dt / 0.34;
        const steerRot = Math.max(-0.5, Math.min(0.5, p.st * 2.4));
        const wheels = rc.visual.wheels;
        for (let i = 0; i < wheels.length; i++) {
          const w = wheels[i];
          if (w.userData.spinGroup) w.userData.spinGroup.rotation.x -= wheelSpin;
          if (i < 2) w.rotation.y = steerRot;
        }
      }
      if (rc.nameplate) {
        rc.nameplate.visible = !hasPlayerPos || distSq < 48400; // < 220 m
      }
      if (rc.visual.lightRig) {
        const wantLightKey = (lightPwr > 0 ? 2 : 0) + (p.br ? 1 : 0) + (isWet ? 4 : 0);
        if ((!hasPlayerPos || distSq < 25600) && (wantLightKey !== rc.lastLightState || lightPwr > 0)) {
          rc.lastLightState = wantLightKey;
          rc.visual.lightRig.update(lightPwr, p.br ? 1 : 0, true, isWet ? 1 : 0);
        }
      }
    });
  }

  function updateOnlineHud(now) {
    if (now - stateNet.lastHudAt < 350) return;
    stateNet.lastHudAt = now;
    const hud = document.getElementById('racePositionHud');
    if (!hud) return;
    const api = global.GTGameAPI;
    let html = '';
    if (stateNet.phase === 'qualif') {
      const players = Array.from(stateNet.roster.values()).slice().sort((a, b) => {
        const av = a.qualifDone && !a.qualifReset && Number.isFinite(a.qualifTime);
        const bv = b.qualifDone && !b.qualifReset && Number.isFinite(b.qualifTime);
        if (av && bv) return a.qualifTime - b.qualifTime;
        if (av) return -1; if (bv) return 1; return 0;
      });
      html = `<div class="race-title">⚡ QUALIF EN LIGNE · ${stateNet.roomCode}</div>` +
        players.map((p, i) => {
          const val = p.qualifDone
            ? (p.qualifReset || p.qualifTime === null ? '✖ (R)' : api.formatTime(p.qualifTime))
            : 'En piste';
          return `<div class="race-row ${p.peerId === stateNet.myPeerId ? 'player' : ''}"><span>${i + 1} · ${escHtml(p.name)}</span><span>${val}</span></div>`;
        }).join('');
    } else if (stateNet.phase === 'race') {
      const rows = Array.from(stateNet.roster.values()).map(p => {
        const isMe = p.peerId === stateNet.myPeerId;
        const rc = stateNet.remoteCars.get(p.peerId);
        const prog = isMe
          ? (api.state.preLine ? 0 : api.state.lap) + api.state.trackT
          : (rc ? ((rc.pose.pr ? 0 : rc.pose.lp) + rc.pose.t) : 0);
        return { name: p.name, isMe, prog, fin: p.finishTime !== null };
      }).sort((a, b) => b.prog - a.prog);
      const rank = rows.findIndex(r => r.isMe) + 1;
      html = `<div class="race-title">🌐 ${rank === 1 ? '1er' : rank + 'e'} / ${rows.length} · TOUR ${Math.min(api.state.lap, stateNet.config.laps)} / ${stateNet.config.laps}</div>` +
        rows.map((r, i) => `<div class="race-row ${r.isMe ? 'player' : ''}"><span>${i + 1} · ${escHtml(r.name)}</span><span>${r.fin ? 'ARR.' : ''}</span></div>`).join('');
    }
    if (html && html !== stateNet.lastHudHtml) {
      stateNet.lastHudHtml = html;
      hud.style.display = 'block';
      hud.innerHTML = html;
    }
  }

  function tick(dt, now, RP, SP, isBraking) {
    if (!stateNet.connected) return;
    interpolateRemoteCars(dt, now, RP.x, RP.z);
    const api = global.GTGameAPI;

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

    const sendMs = (stateNet.transport && stateNet.transport.sendMs) || 66;
    if (now - stateNet.lastSendAt >= sendMs) {
      stateNet.lastSendAt = now;
      // Format tableau ultra-compact (~65 octets) avec protection anti-congestion WebSocket
      const packed = [
        Math.round(RP.x * 100) / 100,
        Math.round(RP.z * 100) / 100,
        Math.round(RP.yaw * 1000) / 1000,
        Math.round(Math.max(0, SP.u) * 10) / 10,
        Math.round(SP.delta * 100) / 100,
        isBraking ? 1 : 0,
        Math.round(SP.t * 10000) / 10000,
        api.state.lap,
        api.state.preLine ? 1 : 0,
        Math.round(SP.d * 10) / 10,
        api.isFinished ? 1 : 0,
        api.isFinished ? Math.round(api.state.sessionTime * 100) / 100 : null
      ];
      sendPacket('*', { type: 'S', s: packed }, true);
    }
    updateOnlineHud(now);
  }

  function tickRemoteOnly(dt, now) {
    if (!stateNet.connected) return;
    interpolateRemoteCars(dt, now, NaN, NaN);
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
    renderLobbyUI(true);
    updateReturnBanner();
  }

  function closeOnlineLobbyModal() {
    const overlay = document.getElementById('onlineLobbyOverlay');
    if (overlay) overlay.style.display = 'none';
    updateReturnBanner();
  }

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

  function sendGoodbyeOnExit() {
    if (stateNet.connected && stateNet.channel && stateNet.channel.isOpen()) {
      if (stateNet.isHost) sendPacket('*', { type: 'HOST_CLOSED' }, false);
      else sendPacket(stateNet.hostPeerId, { type: 'BYE' }, false);
    }
  }
  window.addEventListener('beforeunload', sendGoodbyeOnExit);
  window.addEventListener('pagehide', sendGoodbyeOnExit);

  // Lien d'invitation direct : ?room=GW4829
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
    disconnectSilent: () => disconnectSilent(true),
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
    rebuildRemoteCarsForQuality,
    getDraftBoost,
    drawMinimapDots
  };
})(window);
