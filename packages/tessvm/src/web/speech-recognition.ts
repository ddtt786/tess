/**
 * @fileoverview Speech recognition for the `음성 인식` blocks.
 *
 * Speaks entry's own `/vc` protocol (socket.io 2 over engine.io 3): 16 kHz mono
 * 16-bit WAV chunks go out as `message` events, and the server answers with
 * `END_POINT_DETECTED`, `NOT_RECOGNIZED` or a JSON array of candidate sentences.
 */
import type { SpeechRecognizer } from '../runtime/engine.ts';

const SERVER = 'wss://playentry.org/vc/';
/** Languages the server takes; anything else is read as Korean. */
const LANGUAGES = new Set(['Kor', 'Eng', 'Jpn']);
const SAMPLE_RATE = 16000;
/** Samples per chunk sent to the server (100 ms). */
const CHUNK_SAMPLES = 1600;
/** How long a connection may take before the attempt is given up. */
const CONNECT_TIMEOUT_MS = 5000;
/** How long a timed recording waits for its answer after the audio is sent. */
const ANSWER_TIMEOUT_MS = 15000;
/** Longest server message read; anything larger is dropped. */
const MAX_MESSAGE = 64 * 1024;
/** Longest sentence handed to the work. */
const MAX_RESULT = 1000;

/** Asks the viewer before the microphone is opened; true when allowed. */
export type MicrophoneConsent = () => Promise<boolean>;

/** Thrown when the microphone cannot be used, so the block reports it. */
export class MicrophoneError extends Error {}

interface Microphone {
  stream: MediaStream;
  context: AudioContext;
  analyser: AnalyserNode;
  processor: ScriptProcessorNode;
}

/** One recording: where its chunks go and how it ends. */
interface Session {
  push(samples: Float32Array): void;
  cancel(): void;
}

/** Linear resampling of one block to 16 kHz, carrying the phase across blocks. */
class Resampler {
  private position = 0;
  private last = 0;
  private readonly ratio: number;
  constructor(ratio: number) {
    this.ratio = ratio;
  }

  run(input: Float32Array): Float32Array {
    const out: number[] = [];
    let position = this.position;
    while (position < input.length) {
      const index = Math.floor(position);
      const frac = position - index;
      const a = index === 0 ? this.last : input[index - 1]!;
      const b = input[index]!;
      out.push(a + (b - a) * frac);
      position += this.ratio;
    }
    this.position = position - input.length;
    this.last = input[input.length - 1] ?? this.last;
    return Float32Array.from(out);
  }
}

/** `audiobuffer-to-wav` layout: PCM, mono, 16-bit, 16 kHz. */
export function wavChunk(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (at: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) view.setUint8(at + i, value.charCodeAt(i));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return bytes;
}

/**
 * Reads one server frame of the `/vc` socket. Returns the `message` payload, a
 * marker for the server's own `open` and close events, or null for anything else.
 */
export function readFrame(frame: string): { kind: 'open' | 'close' | 'message'; text: string } | null {
  if (frame.length > MAX_MESSAGE) return null;
  if (frame === '41' || frame === '1') return { kind: 'close', text: '' };
  if (!frame.startsWith('42')) return null;
  let event: unknown;
  try {
    event = JSON.parse(frame.slice(2));
  } catch {
    return null;
  }
  if (!Array.isArray(event) || typeof event[0] !== 'string') return null;
  if (event[0] === 'open') return { kind: 'open', text: '' };
  if (event[0] === 'close') return { kind: 'close', text: '' };
  if (event[0] === 'message' && typeof event[1] === 'string') return { kind: 'message', text: event[1] };
  return null;
}

/** The sentence in a `message` payload, '' for no sentence, null when the payload is a status. */
export function recognized(text: string): string | null {
  if (text === 'CONNECTED' || text === 'END_POINT_DETECTED') return null;
  if (text === 'NOT_RECOGNIZED') return '';
  try {
    const parsed: unknown = JSON.parse(text);
    const first = Array.isArray(parsed) ? parsed[0] : '';
    return typeof first === 'string' ? first.slice(0, MAX_RESULT) : '';
  } catch {
    return '';
  }
}

export class EntrySpeechRecognizer implements SpeechRecognizer {
  private mic: Microphone | null = null;
  private opening: Promise<Microphone> | null = null;
  private session: Session | null = null;
  private allowed: boolean | null = null;
  private badge: HTMLElement | null = null;
  /** Set once the work reads the input level; the microphone then stays open until stop. */
  private keepOpen = false;

  private readonly consent: MicrophoneConsent;
  private readonly parent: HTMLElement | null;

  constructor(consent: MicrophoneConsent, parent: HTMLElement | null = null) {
    this.consent = consent;
    this.parent = parent;
  }

  async hasMicrophone(): Promise<boolean> {
    try {
      await this.open();
      return true;
    } catch {
      return false;
    }
  }

  async volume(): Promise<number> {
    this.keepOpen = true;
    const mic = await this.open();
    const data = new Uint8Array(mic.analyser.frequencyBinCount);
    mic.analyser.getByteFrequencyData(data);
    let total = 0;
    for (const value of data) total += value;
    return data.length ? total / data.length : 0;
  }

  async recognize(language: string, ms: number, timed: boolean): Promise<string> {
    const mic = await this.open();
    if (mic.context.state === 'suspended') await mic.context.resume().catch(() => undefined);
    const lang = LANGUAGES.has(language) ? language : 'Kor';
    this.showBadge('듣는 중');
    try {
      return await this.listen(lang, Math.max(0, ms), timed);
    } finally {
      this.session = null;
      if (this.keepOpen) {
        this.showBadge(this.mic ? '마이크 켜짐' : null);
      } else {
        this.release();
      }
    }
  }

  stop(): void {
    this.session?.cancel();
    this.session = null;
    this.keepOpen = false;
    this.release();
  }

  /** Closes the microphone; the viewer's answer is kept. */
  private release(): void {
    const mic = this.mic;
    this.mic = null;
    this.opening = null;
    if (mic) {
      mic.processor.onaudioprocess = null;
      for (const track of mic.stream.getTracks()) track.stop();
      void mic.context.close().catch(() => undefined);
    }
    this.showBadge(null);
  }

  dispose(): void {
    this.stop();
    this.badge?.remove();
    this.badge = null;
  }

  private async open(): Promise<Microphone> {
    if (this.mic) return this.mic;
    if (this.opening) return this.opening;
    const opening = this.openFresh();
    this.opening = opening;
    try {
      const mic = await opening;
      if (this.opening !== opening) {
        // Stopped while the browser was still asking.
        for (const track of mic.stream.getTracks()) track.stop();
        void mic.context.close().catch(() => undefined);
        throw new MicrophoneError('마이크 사용이 취소되었습니다');
      }
      this.mic = mic;
      this.showBadge('마이크 켜짐');
      return mic;
    } finally {
      if (this.opening === opening) this.opening = null;
    }
  }

  private async openFresh(): Promise<Microphone> {
    const media = globalThis.navigator?.mediaDevices;
    if (!media?.getUserMedia || typeof AudioContext === 'undefined') {
      throw new MicrophoneError('이 브라우저에서는 마이크를 쓸 수 없습니다');
    }
    if (this.allowed === null) this.allowed = await this.consent();
    if (!this.allowed) throw new MicrophoneError('마이크 사용을 허용하지 않았습니다');
    let stream: MediaStream;
    try {
      stream = await media.getUserMedia({
        audio: { autoGainControl: true, noiseSuppression: true, echoCancellation: true },
      });
    } catch {
      throw new MicrophoneError('마이크를 확인해 주세요');
    }
    const context = new AudioContext();
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 4096;
    analyser.smoothingTimeConstant = 0;
    analyser.minDecibels = -80;
    analyser.maxDecibels = -40;
    const processor = context.createScriptProcessor(4096, 1, 1);
    // The processor only runs while connected to the output; it writes silence.
    const sink = context.createGain();
    sink.gain.value = 0;
    source.connect(analyser);
    analyser.connect(processor);
    processor.connect(sink);
    sink.connect(context.destination);
    const resampler = new Resampler(context.sampleRate / SAMPLE_RATE);
    processor.onaudioprocess = (event) => {
      const samples = resampler.run(event.inputBuffer.getChannelData(0));
      this.session?.push(samples);
    };
    return { stream, context, analyser, processor };
  }

  private listen(language: string, ms: number, timed: boolean): Promise<string> {
    return new Promise<string>((resolve) => {
      const socket = new WebSocket(`${SERVER}?${new URLSearchParams({ language, EIO: '3', transport: 'websocket' })}`);
      socket.binaryType = 'arraybuffer';
      let streaming = false;
      let finished = false;
      let pending = new Float32Array(0);
      const held: Float32Array[] = [];
      const timers: number[] = [];
      let ping = 0;

      const finish = (text: string) => {
        if (finished) return;
        finished = true;
        for (const timer of timers) clearTimeout(timer);
        clearInterval(ping);
        if (this.session === session) this.session = null;
        try {
          socket.close();
        } catch {
          // Already closed.
        }
        resolve(text);
      };
      const send = (samples: Float32Array) => {
        if (socket.readyState !== WebSocket.OPEN) return;
        const wav = wavChunk(samples);
        const frame = new Uint8Array(wav.length + 1);
        frame[0] = 4;
        frame.set(wav, 1);
        socket.send('451-["message",{"_placeholder":true,"num":0}]');
        socket.send(frame);
      };
      const flush = (all: boolean) => {
        while (pending.length >= CHUNK_SAMPLES || (all && pending.length)) {
          send(pending.subarray(0, CHUNK_SAMPLES));
          pending = pending.slice(Math.min(CHUNK_SAMPLES, pending.length));
        }
      };
      const session: Session = {
        push(samples) {
          if (finished) return;
          if (timed) {
            held.push(samples);
          } else if (streaming) {
            const joined = new Float32Array(pending.length + samples.length);
            joined.set(pending);
            joined.set(samples, pending.length);
            pending = joined;
            flush(false);
          }
        },
        cancel: () => finish(''),
      };
      this.session?.cancel();
      this.session = session;

      timers.push(window.setTimeout(() => {
        if (!streaming) finish('');
      }, CONNECT_TIMEOUT_MS));
      timers.push(window.setTimeout(() => {
        if (!timed) {
          finish('');
          return;
        }
        // Timed: the whole recording goes out at once, then the answer is awaited.
        timed = false;
        streaming = false;
        for (const samples of held.splice(0)) {
          pending = Float32Array.from([...pending, ...samples]);
          flush(false);
        }
        flush(true);
        timers.push(window.setTimeout(() => finish(''), ANSWER_TIMEOUT_MS));
      }, ms));

      socket.onmessage = (event) => {
        if (typeof event.data !== 'string') return;
        const data = event.data;
        if (data.startsWith('0{')) {
          try {
            const interval = Number(JSON.parse(data.slice(1)).pingInterval);
            if (interval > 0) ping = window.setInterval(() => socket.send('2'), Math.max(1000, interval));
          } catch {
            // No ping interval; the recording is shorter than the server's limit.
          }
          return;
        }
        const frame = readFrame(data);
        if (!frame) return;
        if (frame.kind === 'open') {
          streaming = true;
          return;
        }
        if (frame.kind === 'close') {
          finish('');
          return;
        }
        const text = recognized(frame.text);
        if (text !== null) finish(text);
      };
      socket.onclose = () => finish('');
      socket.onerror = () => finish('');
    });
  }

  /** A badge over the stage while the microphone is open; null takes it down. */
  private showBadge(text: string | null): void {
    if (!this.parent || typeof document === 'undefined') return;
    if (!this.badge) {
      this.badge = document.createElement('div');
      this.badge.className = 'tessvm-mic';
      this.badge.setAttribute('role', 'status');
      this.parent.appendChild(this.badge);
    }
    this.badge.hidden = text === null;
    this.badge.textContent = text ?? '';
    this.badge.classList.toggle('is-listening', text === '듣는 중');
  }
}
