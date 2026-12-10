/**
 * Universal 1-line Magenta 3 RT overlay for Underspace or ANY Web Audio page!
 *
 * Drop this into Underspace (or paste in DevTools Console BEFORE starting audio):
 *
 *   import('http://127.0.0.1:8787/mrt3-overlay.js')
 *
 * Or add to any student HTML / p5.js page:
 *
 *   <script type="module" src="http://127.0.0.1:8787/mrt3-overlay.js"></script>
 *
 * It transparently taps every node connected to AudioDestinationNode, streams
 * 48 kHz audio to the local Magenta 3 RT MLX bridge, and plays the live AI
 * accompaniment back in the same AudioContext with a compact floating HUD.
 */

import { MRT3Client } from './mrt3-client.js';

const BASE = new URL('.', import.meta.url);
const WS_URL = `${BASE.protocol === 'https:' ? 'wss:' : 'ws:'}//${BASE.host}/ws`;

let tappedCtx = null;
let tapBus = null;
let mrt = null;
let attached = false;

// Patch AudioNode.prototype.connect so ANY Web Audio app (including Underspace)
// gets tapped cleanly before hitting audio.destination.
const origConnect = AudioNode.prototype.connect;
AudioNode.prototype.connect = function patchedConnect(dest, ...rest) {
  if (dest && dest instanceof AudioDestinationNode && this !== tapBus && !(this instanceof AudioWorkletNode)) {
    const ctx = dest.context;
    if (!tappedCtx) {
      tappedCtx = ctx;
      tapBus = new GainNode(ctx, { gain: 1.0 });
      origConnect.call(tapBus, dest);
      if (window.__mrtOverlayReady) window.__mrtOverlayReady(ctx, tapBus);
    }
    if (ctx === tappedCtx && tapBus) {
      return origConnect.call(this, tapBus, ...rest);
    }
  }
  return origConnect.call(this, dest, ...rest);
};

// Mount a sleek floating HUD in the bottom-right corner
function mountHud() {
  if (document.getElementById('mrt3-floating-hud')) return;
  const el = document.createElement('div');
  el.id = 'mrt3-floating-hud';
  el.innerHTML = `
    <style>
      #mrt3-floating-hud {
        position: fixed; right: 14px; bottom: 14px; z-index: 99999; width: 290px;
        background: rgba(18, 18, 24, 0.92); color: #eee8dc; border: 1px solid #3d3b48;
        border-radius: 10px; padding: 10px 12px; font: 12.5px/1.4 system-ui, -apple-system, sans-serif;
        backdrop-filter: blur(8px); box-shadow: 0 10px 30px rgba(0,0,0,0.45);
      }
      #mrt3-floating-hud .hd { display: flex; align-items: center; justify-content: space-between; font-weight: 650; margin-bottom: 8px; }
      #mrt3-floating-hud .dot { width: 8px; height: 8px; border-radius: 50%; background: #666; display: inline-block; margin-right: 6px; }
      #mrt3-floating-hud .dot.live { background: #52d17c; box-shadow: 0 0 8px #52d17c; }
      #mrt3-floating-hud .row { display: flex; gap: 6px; margin-top: 6px; }
      #mrt3-floating-hud button { background: #2a2a34; color: #eee; border: 1px solid #444450; border-radius: 6px; padding: 5px 10px; cursor: pointer; font-size: 12px; }
      #mrt3-floating-hud button.primary { background: #c8664f; border-color: #c8664f; color: #fff; font-weight: 600; flex: 1; }
      #mrt3-floating-hud input[type="text"], #mrt3-floating-hud select {
        background: #17171e; color: #eee; border: 1px solid #444450; border-radius: 6px; padding: 4px 7px; font-size: 12px; width: 100%;
      }
      #mrt3-floating-hud label { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-top: 6px; color: #aaa; font-size: 11.5px; }
      #mrt3-floating-hud .stat { margin-top: 6px; font-size: 11px; color: #9a958c; font-variant-numeric: tabular-nums; }
    </style>
    <div class="hd">
      <span><i class="dot" id="mh-dot"></i>Magenta 3 RT</span>
      <span id="mh-step" style="font-weight:400;font-size:11px;color:#9a958c;">ready</span>
    </div>
    <div class="row">
      <button class="primary" id="mh-go">Connect & Jam</button>
      <button id="mh-rst">Reset</button>
    </div>
    <div class="row">
      <input id="mh-prompt" type="text" value="ambient synth bass and brushed drums">
      <button id="mh-set">Set</button>
    </div>
    <div class="row">
      <select id="mh-role">
        <option value="bass+drums" selected>bass + drums</option>
        <option value="bass">bass</option>
        <option value="drums">drums</option>
        <option value="other">other</option>
        <option value="bass+other">bass + other</option>
        <option value="drums+other">drums + other</option>
        <option value="bass+drums+other">full band</option>
      </select>
    </div>
    <label>Bandmate level <input id="mh-wet" type="range" min="0" max="1.5" step="0.02" value="0.9"></label>
    <label>Input drive (dB) <input id="mh-gain" type="range" min="-6" max="24" step="1" value="8"></label>
    <div class="stat" id="mh-stat">Play any sound on the canvas, then click Connect & Jam.</div>
  `;
  document.body.appendChild(el);

  const $ = id => el.querySelector('#' + id);
  mrt = new MRT3Client({
    url: WS_URL,
    onStatus(state, text) {
      $('mh-dot').className = 'dot ' + state;
      $('mh-stat').textContent = text;
      $('mh-go').textContent = state === 'live' ? 'Disconnect' : 'Connect & Jam';
    },
    onTelemetry(t) {
      $('mh-step').textContent = `${t.step_ms.toFixed(1)} ms · in ${t.in_dbfs.toFixed(0)} dB`;
      $('mh-step').style.color = t.step_ms <= 40 ? '#52d17c' : '#f2c14e';
    },
  });

  const pushParams = () => mrt.setParams({
    prompt: $('mh-prompt').value.trim(),
    role: $('mh-role').value,
    input_gain_db: parseFloat($('mh-gain').value),
  });

  $('mh-go').onclick = async () => {
    if (mrt.connected) return mrt.disconnect();
    if (!tappedCtx) {
      $('mh-stat').textContent = 'Play a note or score first so Web Audio initializes!';
      return;
    }
    if (!attached) {
      await mrt.attach(tappedCtx, tapBus, tappedCtx.destination);
      mrt.setWet(parseFloat($('mh-wet').value));
      attached = true;
    }
    mrt.connect(WS_URL);
    setTimeout(pushParams, 250);
  };
  $('mh-rst').onclick = () => mrt.reset();
  $('mh-set').onclick = pushParams;
  $('mh-role').onchange = pushParams;
  $('mh-gain').oninput = pushParams;
  $('mh-wet').oninput = () => mrt.setWet(parseFloat($('mh-wet').value));
  $('mh-prompt').onkeydown = e => { if (e.key === 'Enter') pushParams(); };
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountHud);
else mountHud();
