/**
 * MRT3Client — Optimized browser Web Audio <-> Magenta 3 RT (MLX) WebSocket bridge.
 *
 * - Compact Int16 stereo PCM transport (7.6 KB/frame @ 48 kHz, half the bandwidth & GC)
 * - Adaptive jitter buffer (default 4 frames = 160 ms cushion) with clickless micro-fades
 * - Automatic linear resampling if the AudioContext isn't 48 kHz
 */

const FRAME_SAMPLES = 1920; // 40 ms @ 48 kHz
const TARGET_SR = 48000;

const WORKLET_CODE = `
class MRT3Processor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.frameSize = (options.processorOptions && options.processorOptions.frameSize) || 1920;
    this.targetSr = (options.processorOptions && options.processorOptions.targetSr) || 48000;
    this.ratio = sampleRate / this.targetSr;

    // Capture buffer (interleaved stereo Int16 at 48 kHz)
    this.capBuf = new Int16Array(this.frameSize * 2);
    this.capPos = 0;
    this.resampPhase = 0;

    // Playback ring buffer (40 frames = 1.6s capacity)
    this.ringFrames = 40;
    this.ringCap = this.frameSize * this.ringFrames;
    this.ringL = new Float32Array(this.ringCap);
    this.ringR = new Float32Array(this.ringCap);
    this.readIdx = 0;
    this.writeIdx = 0;
    this.buffered = 0;
    this.primed = false;
    this.primeThreshold = this.frameSize * 4; // 160 ms smooth playout cushion
    this.maxBuffered = this.frameSize * 9;    // 360 ms max before gentle trim
    this.fadeGain = 0;                        // clickless ramp on underrun/recovery
    this.active = false;

    this.port.onmessage = (e) => {
      const msg = e.data;
      if (msg && msg.type === 'active') {
        this.active = !!msg.value;
        if (!this.active) {
          this.readIdx = this.writeIdx = this.buffered = 0;
          this.primed = false;
          this.fadeGain = 0;
          this.capPos = 0;
        }
        return;
      }
      if (msg && msg.type === 'cushion') {
        const f = Math.max(2, Math.min(10, Number(msg.frames) || 4));
        this.primeThreshold = Math.floor(f * this.frameSize);
        this.maxBuffered = Math.floor((f + 5) * this.frameSize);
        return;
      }
      if (msg instanceof Int16Array) {
        this._pushPlaybackInt16(msg);
      } else if (msg instanceof Float32Array) {
        this._pushPlaybackFloat32(msg);
      }
    };
  }

  _pushSample(l, r) {
    this.ringL[this.writeIdx] = l;
    this.ringR[this.writeIdx] = r;
    this.writeIdx = (this.writeIdx + 1) % this.ringCap;
    if (this.buffered < this.ringCap) this.buffered++;
    else this.readIdx = (this.readIdx + 1) % this.ringCap;
  }

  _finishPush() {
    if (!this.primed && this.buffered >= this.primeThreshold) {
      this.primed = true;
    }
    if (this.buffered > this.maxBuffered) {
      const drop = this.buffered - this.primeThreshold;
      this.readIdx = (this.readIdx + drop) % this.ringCap;
      this.buffered -= drop;
      this.fadeGain = 0; // ramp smoothly after jump
    }
  }

  _pushPlaybackInt16(interleaved) {
    const nIn = interleaved.length >> 1;
    const inv = 1.0 / 32768.0;
    if (Math.abs(this.ratio - 1.0) < 1e-4) {
      for (let i = 0; i < nIn; i++) {
        this._pushSample(interleaved[i * 2] * inv, interleaved[i * 2 + 1] * inv);
      }
    } else {
      const nOut = Math.round(nIn * this.ratio);
      for (let i = 0; i < nOut; i++) {
        const src = i / this.ratio;
        const i0 = Math.min(nIn - 1, Math.floor(src));
        const i1 = Math.min(nIn - 1, i0 + 1);
        const f = src - i0;
        const l = (interleaved[i0 * 2] * (1 - f) + interleaved[i1 * 2] * f) * inv;
        const r = (interleaved[i0 * 2 + 1] * (1 - f) + interleaved[i1 * 2 + 1] * f) * inv;
        this._pushSample(l, r);
      }
    }
    this._finishPush();
  }

  _pushPlaybackFloat32(interleaved) {
    const nIn = interleaved.length >> 1;
    for (let i = 0; i < nIn; i++) {
      this._pushSample(interleaved[i * 2], interleaved[i * 2 + 1]);
    }
    this._finishPush();
  }

  _toI16(v) {
    const c = v < -1 ? -1 : v > 1 ? 1 : v;
    return (c * 32767) | 0;
  }

  process(inputs, outputs) {
    const inp = inputs[0];
    const out = outputs[0];
    const outL = out[0];
    const outR = out[1] || out[0];
    const blockLen = outL.length;

    // 1. Capture incoming instrument audio -> 40 ms Int16 stereo frames
    if (this.active && inp && inp.length > 0) {
      const inL = inp[0];
      const inR = inp.length > 1 ? inp[1] : inp[0];
      if (Math.abs(this.ratio - 1.0) < 1e-4) {
        for (let i = 0; i < inL.length; i++) {
          this.capBuf[this.capPos * 2] = this._toI16(inL[i]);
          this.capBuf[this.capPos * 2 + 1] = this._toI16(inR[i]);
          this.capPos++;
          if (this.capPos >= this.frameSize) {
            const copy = new Int16Array(this.capBuf);
            this.port.postMessage(copy, [copy.buffer]);
            this.capPos = 0;
          }
        }
      } else {
        while (this.resampPhase < inL.length) {
          const i0 = Math.floor(this.resampPhase);
          const i1 = Math.min(inL.length - 1, i0 + 1);
          const f = this.resampPhase - i0;
          this.capBuf[this.capPos * 2] = this._toI16(inL[i0] * (1 - f) + inL[i1] * f);
          this.capBuf[this.capPos * 2 + 1] = this._toI16(inR[i0] * (1 - f) + inR[i1] * f);
          this.capPos++;
          if (this.capPos >= this.frameSize) {
            const copy = new Int16Array(this.capBuf);
            this.port.postMessage(copy, [copy.buffer]);
            this.capPos = 0;
          }
          this.resampPhase += this.ratio;
        }
        this.resampPhase -= inL.length;
      }
    }

    // 2. Play returned MRT3 accompaniment with clickless ramp
    if (this.active && this.primed && this.buffered >= blockLen) {
      for (let i = 0; i < blockLen; i++) {
        if (this.fadeGain < 1) this.fadeGain = Math.min(1, this.fadeGain + 0.015);
        outL[i] = this.ringL[this.readIdx] * this.fadeGain;
        if (outR !== outL) outR[i] = this.ringR[this.readIdx] * this.fadeGain;
        this.readIdx = (this.readIdx + 1) % this.ringCap;
      }
      this.buffered -= blockLen;
    } else {
      for (let i = 0; i < blockLen; i++) {
        if (this.fadeGain > 0) this.fadeGain = Math.max(0, this.fadeGain - 0.015);
        outL[i] = 0;
        if (outR !== outL) outR[i] = 0;
      }
      if (this.buffered === 0) this.primed = false;
    }
    return true;
  }
}
registerProcessor('mrt3-processor', MRT3Processor);
`;

export class MRT3Client {
  constructor(opts = {}) {
    this.url = opts.url || `ws://${location.hostname || '127.0.0.1'}:8787/ws`;
    this.onStatus = opts.onStatus || (() => {});
    this.onTelemetry = opts.onTelemetry || (() => {});
    this.onParams = opts.onParams || (() => {});

    this.ac = null;
    this.node = null;
    this.wetGain = null;
    this.ws = null;
    this.connected = false;
    this.jamming = false;
    this._workletLoaded = new WeakSet();
  }

  async attach(audioContext, sourceNode, destNode = null) {
    this.ac = audioContext;
    if (!this._workletLoaded.has(audioContext)) {
      const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
      const url = URL.createObjectURL(blob);
      await audioContext.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      this._workletLoaded.add(audioContext);
    }

    this.node = new AudioWorkletNode(audioContext, 'mrt3-processor', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      processorOptions: { frameSize: FRAME_SAMPLES, targetSr: TARGET_SR },
    });

    this.wetGain = new GainNode(audioContext, { gain: 0.9 });
    sourceNode.connect(this.node);
    this.node.connect(this.wetGain).connect(destNode || audioContext.destination);

    this.node.port.onmessage = (e) => {
      if (this.jamming && this.ws && this.ws.readyState === WebSocket.OPEN && e.data instanceof Int16Array) {
        // Backpressure guard: drop frame if socket buffer backs up
        if (this.ws.bufferedAmount < 65536) {
          this.ws.send(e.data.buffer);
        }
      }
    };
  }

  setWet(gain) {
    if (this.wetGain && this.ac) {
      this.wetGain.gain.setTargetAtTime(Math.max(0, Math.min(2, gain)), this.ac.currentTime, 0.03);
    }
  }

  setCushion(frames) {
    if (this.node) this.node.port.postMessage({ type: 'cushion', frames });
  }

  connect(url = null) {
    if (url) this.url = url;
    this.disconnect();
    this.onStatus('connecting', 'Connecting to Magenta 3 RT…');

    const ws = new WebSocket(this.url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      this.connected = true;
      this.jamming = true;
      if (this.node) this.node.port.postMessage({ type: 'active', value: true });
      this.onStatus('live', 'Connected · Live A2A');
    };

    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'telemetry') this.onTelemetry(msg);
          else if (msg.type === 'params') this.onParams(msg);
        } catch {}
      } else if (ev.data instanceof ArrayBuffer && this.node && this.jamming) {
        if (ev.data.byteLength === FRAME_SAMPLES * 4) {
          const i16 = new Int16Array(ev.data);
          this.node.port.postMessage(i16, [i16.buffer]);
        } else if (ev.data.byteLength === FRAME_SAMPLES * 8) {
          const f32 = new Float32Array(ev.data);
          this.node.port.postMessage(f32, [f32.buffer]);
        }
      }
    };

    ws.onerror = () => {
      this.onStatus('error', 'Could not reach MRT3 bridge');
    };

    ws.onclose = () => {
      this.connected = false;
      this.jamming = false;
      if (this.node) this.node.port.postMessage({ type: 'active', value: false });
      this.onStatus('off', 'Disconnected');
    };
  }

  disconnect() {
    this.jamming = false;
    if (this.node) this.node.port.postMessage({ type: 'active', value: false });
    if (this.ws) {
      try { this.ws.close(); } catch {}
      this.ws = null;
    }
    this.connected = false;
  }

  setParams(params) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(params));
    }
  }

  reset() {
    this.setParams({ reset: true });
  }
}

export default MRT3Client;
