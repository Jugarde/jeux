/* UI preferences, accessible settings, and graphics presets. */
var uiPreferences = Object.assign({ quality: detectDefaultQuality(), volume: 55, telemetry: false, line: true, ghost: true, assists: true, adaptive: true }, readStoredObject('gt-interface-v2'));
var settingsPausedSession = false;
var settingsReturnFocus = null;
function persistInterface() {
  try { localStorage.setItem('gt-interface-v2', JSON.stringify(uiPreferences)); } catch (_) {}
}
function applyGraphicsQuality() {
  const quality = ['ultra','performance','balanced','high'].includes(uiPreferences.quality) ? uiPreferences.quality : 'balanced';
  uiPreferences.quality = quality;
  const isUltra = quality === 'ultra';
  // Cap render resolution to avoid GPU-bound frame spikes on high-DPI screens.
  const dpr = quality === 'high' ? 1.25 : quality === 'balanced' ? 1 : quality === 'performance' ? 0.72 : (typeof isSoftwareGPU !== 'undefined' && isSoftwareGPU ? 0.45 : 0.56);
  AdaptRes.enabled = uiPreferences.adaptive !== false;
  AdaptRes.base = Math.min(window.devicePixelRatio || 1, dpr);
  AdaptRes.reset();
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = quality !== 'performance' && !isUltra;
  const shadowSize = quality === 'high' ? 1024 : quality === 'balanced' ? 512 : 256;
  if (sunLight.shadow.mapSize.x !== shadowSize) {
    sunLight.shadow.mapSize.set(shadowSize, shadowSize);
    if (sunLight.shadow.map) { sunLight.shadow.map.dispose(); sunLight.shadow.map = null; }
  }
  if (typeof window.setTurbo60Mode === 'function') {
    window.setTurbo60Mode(isUltra, false, true);
  }
  persistInterface();
}
function syncInterfacePreferences() {
  uiPreferences.volume = Math.max(0,Math.min(100,Number(uiPreferences.volume) || 0));
  document.getElementById('qualitySetting').value = uiPreferences.quality;
  const wSel = document.getElementById('weatherSetting');
  if (wSel && typeof weatherMode !== 'undefined') wSel.value = String(weatherMode);
  document.getElementById('volumeSetting').value = uiPreferences.volume;
  document.getElementById('adaptiveSetting').checked = uiPreferences.adaptive !== false;
  document.getElementById('lineSetting').checked = showRacingLine;
  const gEl = document.getElementById('ghostSetting');
  if (gEl) gEl.checked = uiPreferences.ghost !== false;
  document.getElementById('telemetrySetting').checked = !!uiPreferences.telemetry;
  document.getElementById('assistSetting').checked = SIM.P.tc && SIM.P.abs && SIM.P.assist;
  document.body.dataset.telemetry = String(!!uiPreferences.telemetry);
  if (typeof updateSaveStatusUI === 'function') updateSaveStatusUI();
}
window.openSettings = function(showControls) {
  settingsReturnFocus = document.activeElement;
  settingsPausedSession = isPlaying && !isPaused && !isFinished;
  if (settingsPausedSession) window.togglePause();
  const overlay = document.getElementById('settingsOverlay');
  overlay.style.display = 'flex';
  document.getElementById('controlsDetails').open = !!showControls;
  syncInterfacePreferences();
  if (typeof updateGpuDiagnosticUI === 'function') updateGpuDiagnosticUI();
  overlay.querySelector('button').focus();
};
window.closeSettings = function() {
  document.getElementById('settingsOverlay').style.display = 'none';
  if (settingsPausedSession) window.resumeGame();
  else if (settingsReturnFocus && settingsReturnFocus.isConnected) settingsReturnFocus.focus();
  settingsPausedSession = false;
};
function settingsAreOpen() { return document.getElementById('settingsOverlay').style.display === 'flex'; }
document.getElementById('qualitySetting').addEventListener('change', event => { uiPreferences.quality=event.target.value; applyGraphicsQuality(); });
const weatherSettingEl = document.getElementById('weatherSetting');
if (weatherSettingEl) weatherSettingEl.addEventListener('change', event => { if (typeof window.selectWeather === 'function') window.selectWeather(Number(event.target.value)); });
document.getElementById('adaptiveSetting').addEventListener('change', event => { uiPreferences.adaptive=event.target.checked; applyGraphicsQuality(); });
document.getElementById('volumeSetting').addEventListener('input', event => {
  uiPreferences.volume=Number(event.target.value); persistInterface();
  if (engineGain && audioCtx) engineGain.gain.setTargetAtTime(isPaused ? 0 : uiPreferences.volume/100*0.05,audioCtx.currentTime,.05);
});
document.getElementById('lineSetting').addEventListener('change', event => {
  showRacingLine=event.target.checked;uiPreferences.line=showRacingLine;persistInterface();
});
const ghostSettingEl = document.getElementById('ghostSetting');
if (ghostSettingEl) ghostSettingEl.addEventListener('change', event => {
  uiPreferences.ghost = event.target.checked;
  persistInterface();
  if (typeof syncGhostVisibility === 'function') syncGhostVisibility();
});
document.getElementById('assistSetting').addEventListener('change', event => {
  SIM.P.tc=SIM.P.abs=SIM.P.assist=event.target.checked;uiPreferences.assists=event.target.checked;persistInterface();
});
document.getElementById('telemetrySetting').addEventListener('change', event => {
  uiPreferences.telemetry=event.target.checked;document.body.dataset.telemetry=String(event.target.checked);persistInterface();
});
document.getElementById('settingsOverlay').addEventListener('click', event => { if(event.target.id==='settingsOverlay') closeSettings(); });
document.addEventListener('keydown', event => {
  if(event.key!=='Tab')return;
  const dialog=settingsAreOpen()?document.querySelector('.settings-dialog'):document.getElementById('sessionOverlay').style.display==='flex'?document.querySelector('.session-dialog'):null;
  if(!dialog)return;
  const items=Array.from(dialog.querySelectorAll('button,select,input,summary')).filter(el=>el.getClientRects().length&&!el.disabled);
  const first=items[0],last=items[items.length-1];
  if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}
  else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
});
showRacingLine = uiPreferences.line !== false;
SIM.P.tc=SIM.P.abs=SIM.P.assist=uiPreferences.assists !== false;
applyGraphicsQuality();
syncInterfacePreferences();
applyScenePresentation();
if (typeof updateGpuDiagnosticUI === 'function') updateGpuDiagnosticUI();
