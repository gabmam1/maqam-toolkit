// tuner.js - microphone in, nearest maqam degree and cents deviation out.
//
// Signal chain:
//   microphone --> MediaStreamSource --> AnalyserNode --> (we read raw samples)
// Note: the analyser is NOT connected to the speakers. We only listen.

import { detectPitch } from './yin.js';
import { MAQAMS, midiToFreq, freqToCents, nearestDegree } from './scales.js';

// TODO 1: connect to the controls on the page (same idea as in drone.js)
const maqamSelect = document.getElementById('maqam');
const noteSelect = document.getElementById('note');
const octaveSelect = document.getElementById('octave');
const freqOutput = document.getElementById('freq');
const degreeOutput = document.getElementById('degree');
const centsOutput = document.getElementById('cents');
const toggleButton = document.getElementById('toggle');

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];


const DEFAULT_MAQAM = 'rast';
const DEFAULT_NOTE = 'D';
const DEFAULT_OCTAVE = 4;
const OCTAVES = [3, 4, 5];

const MIN_LEVEL = 0.01; // about -40 dBFS: quieter than this is treated as silence


Object.entries(MAQAMS).forEach(([key, maqam]) => {
  const isDefault = key === DEFAULT_MAQAM;
  maqamSelect.add(new Option(maqam.name, key, isDefault, isDefault));
});

NOTE_NAMES.forEach((name, index) => {
  const isDefault = name === DEFAULT_NOTE;
  noteSelect.add(new Option(name, index, isDefault, isDefault));
});

OCTAVES.forEach((octave) => {
  const isDefault = octave === DEFAULT_OCTAVE;
  octaveSelect.add(new Option(octave, octave, isDefault, isDefault));
});
 

function getTonicFreq() {
  const noteIndex = Number(noteSelect.value);
  const octave = Number(octaveSelect.value);
  return midiToFreq(12 * (octave + 1) + noteIndex);
}

// - navigator.mediaDevices.getUserMedia({ audio: { ... } }) returns a Promise<MediaStream>.
// - Turn OFF echoCancellation, noiseSuppression and autoGainControl, otherwise the
//   browser "cleans" the sound and distorts the measurement.
// - Create an AudioContext, a MediaStreamSource from the stream and an AnalyserNode.
//   fftSize = 2048 gives you 2048 raw samples per read.
// - Remember: the browser only allows audio after a click, so call this from the
//   click handler.
const FET_SIZE = 4096;
let audioContext = null;
let analyser = null;
let stream = null;
let samples = null; // Float32Array we reuse every frame
let running = false;

async function startMicrophone() {
  stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: false, // false because we want unprocessed signal
      noiseSuppression: false,
      autoGainControl: false,
    },
  });

  audioContext = new AudioContext();
  await audioContext.resume();

  const source = audioContext.createMediaStreamSource(stream);
  analyser = audioContext.createAnalyser();
  analyser.fftSize = FET_SIZE;
  source.connect(analyser);

  samples = new Float32Array(analyser.fftSize);
}

function stopMicrophone() {
  if (!stream) return;
  stream.getTracks().forEach((track) => track.stop());
  audioContext.close();
  stream = null;
  audioContext = null;
  analyser = null;
  
}

const HISTORY_SIZE = 7;        // how many recent readings the median is taken over
const MAX_MISSED_FRAMES = 10;  // frames without a pitch before we give up the old value

const recentFreqs = [];
let missedFrames = 0;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

const UPDATE_INTERVAL_MS = 250; // the screen is updated at most this often
let lastUpdateTime = 0;

// Takes the raw reading (a number or null) and returns a steadier one.
function smoothFreq(freq) {
  if (freq === null) {
    missedFrames++;
    if (missedFrames > MAX_MISSED_FRAMES) recentFreqs.length = 0;
  } else {
    missedFrames = 0;
    recentFreqs.push(freq);
    if (recentFreqs.length > HISTORY_SIZE) recentFreqs.shift();
  }
  return recentFreqs.length > 0 ? median(recentFreqs) : null;
}


// Root mean square: the "average loudness" of one buffer of samples.
function rms(buffer) {
  let sumOfSquares = 0;
  for (let i = 0; i < buffer.length; i++) {
    sumOfSquares += buffer[i] * buffer[i];
  }
  return Math.sqrt(sumOfSquares / buffer.length);
}

//the measurement loop, ~60 times per second.
// Each frame:
//   1. analyser.getFloatTimeDomainData(samples)
//   2. freq = detectPitch(samples, audioContext.sampleRate)
//   3. if freq is null -> show "-" and skip
//   4. cents above the tonic = freqToCents(freq, getTonicFreq())
//   5. nearest degree = nearestDegree(cents, MAQAMS[maqamSelect.value].cents)
//   6. write freq, degree number and deviation (rounded) to the outputs
//   7. requestAnimationFrame(loop) again, as long as `running` is true
function loop(now = performance.now()) {
  if (!running) return;

  analyser.getFloatTimeDomainData(samples);
  const level = rms(samples);
  const rawFreq = level >= MIN_LEVEL ? detectPitch(samples, audioContext.sampleRate) : null;
  const freq = smoothFreq(rawFreq);
  // Only touch the screen when a pitch exists, and not more often than
  // every UPDATE_INTERVAL_MS. With no pitch we do nothing, so the last
  // reading stays on the screen.
  if (freq !== null && now - lastUpdateTime >= UPDATE_INTERVAL_MS) {
    lastUpdateTime = now;

    const scale = MAQAMS[maqamSelect.value].cents;
    const cents = freqToCents(freq, getTonicFreq());
    const { index, deviation } = nearestDegree(cents, scale);

    // The last list entry (1200) is the tonic again, so 8 entries = 7 degrees.
    const degreeNumber = (index % (scale.length - 1)) + 1;
    const rounded = Math.round(deviation);
    const sign = rounded > 0 ? '+' : '';

    freqOutput.textContent = `${freq.toFixed(1)} Hz`;
    degreeOutput.textContent = degreeNumber;
    centsOutput.textContent = `${sign}${rounded} cents`;
  }

  requestAnimationFrame(loop);
}

const START_LABEL = 'Start microphone';
const STOP_LABEL = 'Stop microphone';

async function toggle() {
  if (running) {
    running = false;
    stopMicrophone();
    toggleButton.textContent = START_LABEL;
    toggleButton.setAttribute('aria-pressed', 'false');
    return;
  }

  toggleButton.disabled = true;
  try {
    await startMicrophone();
  } catch (error) {
    console.error('Could not start the microphone:', error);
    alert(
      error.name === 'NotAllowedError'
        ? 'Microphone access was blocked. Click the icon left of the address bar, allow the microphone and try again.'
        : 'Could not start the microphone.'
    );
    return;
  } finally {
    toggleButton.disabled = false;
  }

  recentFreqs.length = 0;
  missedFrames = 0;
  running = true;
  toggleButton.textContent = STOP_LABEL;
  toggleButton.setAttribute('aria-pressed', 'true');
  requestAnimationFrame(loop);
}

toggleButton.addEventListener('click', toggle);

