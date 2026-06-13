const canvas = document.getElementById("ecgCanvas");
const ctx = canvas.getContext("2d");
const bpmEl = document.getElementById("bpm");
const mqttStatusEl = document.getElementById("mqttStatus");

const MQTT_URL = "wss://broker.hivemq.com:8884/mqtt";
const MQTT_TOPIC_ECG = "esp32/ecg";
const MQTT_TOPIC_BPM = "esp32/bpm";

let samples = [];
let phase = 0;
let maxSamples = 700;
let hasLiveData = false;
let renderQueued = false;
let statusState = "offline";
let ecgZoom = 1;
const ECG_MIN_ZOOM = 0.7;
const ECG_MAX_ZOOM = 2.5;
const ECG_ZOOM_STEP = 0.15;
const ECG_BASE_HORIZONTAL_ZOOM = 0.62;
const zoomInBtn = document.getElementById("zoomInBtn");
const zoomOutBtn = document.getElementById("zoomOutBtn");
const zoomLevelEl = document.getElementById("zoomLevel");

function resizeCanvas() {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();

  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  maxSamples = Math.floor(rect.width);

  if (samples.length > maxSamples) {
    samples = samples.slice(samples.length - maxSamples);
  }
}

window.addEventListener("resize", resizeCanvas);
resizeCanvas();

function ecgWave(t) {
  const cycle = t % 1;
  let value = 0;

  // P wave
  value += 0.12 * Math.exp(-Math.pow((cycle - 0.18) / 0.035, 2));

  // Q dip
  value += -0.18 * Math.exp(-Math.pow((cycle - 0.36) / 0.012, 2));

  // R peak
  value += 1.1 * Math.exp(-Math.pow((cycle - 0.4) / 0.01, 2));

  // S dip
  value += -0.3 * Math.exp(-Math.pow((cycle - 0.43) / 0.014, 2));

  // T wave
  value += 0.3 * Math.exp(-Math.pow((cycle - 0.66) / 0.07, 2));

  return value;
}

function toNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeEcgValue(value) {
  const number = toNumber(value);

  if (number === null) {
    return null;
  }

  if (number >= 1300 && number <= 3000) {
    return number;
  }

  if (number >= 0 && number <= 1) {
    return 1300 + number * 1700;
  }

  if (number > 1 && number <= 5) {
    return 1300 + (number / 5) * 1700;
  }

  const clamped = Math.max(0, Math.min(number, 4095));
  return 1300 + (clamped / 4095) * 1700;
}

function scheduleDraw() {
  if (renderQueued) {
    return;
  }

  renderQueued = true;

  requestAnimationFrame(() => {
    renderQueued = false;
    drawECG();
  });
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function updateZoomLabel() {
  if (zoomLevelEl) {
    zoomLevelEl.textContent = `${Math.round(ecgZoom * 100)}%`;
  }
}

function setZoom(nextZoom) {
  ecgZoom = clamp(nextZoom, ECG_MIN_ZOOM, ECG_MAX_ZOOM);
  updateZoomLabel();
  scheduleDraw();
}

function drawGrid(width, height) {
  ctx.strokeStyle = "rgba(255,255,255,0.06)";
  ctx.lineWidth = 1;

  ctx.beginPath();

  for (let x = 0; x < width; x += 40) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
  }

  for (let y = 0; y < height; y += 40) {
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
  }

  ctx.stroke();
}

function drawECG() {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;

  ctx.clearRect(0, 0, width, height);
  drawGrid(width, height);

  if (!hasLiveData) {
    ctx.fillStyle = "rgba(255,255,255,0.45)";
    ctx.font = "14px Arial, Helvetica, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("Menunggu koneksi sensor ECG ESP32...", width / 2, height / 2);
    return;
  }

  if (samples.length < 2) return;

  const minValue = 1300;
  const maxValue = 3000;
  const visibleCount = Math.max(
    2,
    Math.min(
      samples.length,
      Math.floor((maxSamples * ECG_BASE_HORIZONTAL_ZOOM) / ecgZoom),
    ),
  );
  const startIndex = samples.length - visibleCount;

  ctx.beginPath();
  ctx.strokeStyle = "#33e69b";
  ctx.lineWidth = 2;

  for (let i = 0; i < visibleCount; i++) {
    const sampleIndex = startIndex + i;
    const x = visibleCount === 1 ? width : i * (width / (visibleCount - 1));

    const normalized =
      (samples[sampleIndex] - minValue) / (maxValue - minValue);
    const y = height - normalized * height;

    if (i === 0) {
      ctx.moveTo(x, y);
    } else {
      ctx.lineTo(x, y);
    }
  }

  ctx.stroke();
}

function setConnectionStatus(text, state = "connecting") {
  mqttStatusEl.textContent = text;
  statusState = state;
  document.querySelector(".status")?.setAttribute("data-state", state);
}

function updateBPM(value) {
  const bpm = toNumber(value);

  if (bpm !== null) {
    bpmEl.textContent = Math.round(bpm);
  }
}

function pushSample(value) {
  const sample = normalizeEcgValue(value);

  if (sample === null) {
    return;
  }

  hasLiveData = true;
  samples.push(sample);

  if (samples.length > maxSamples) {
    samples.shift();
  }

  scheduleDraw();
}

function parsePayload(payload) {
  const text = payload.toString().trim();

  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function handleMessage(topic, payload) {
  const data = parsePayload(payload);
  hasLiveData = true;

  if (statusState !== "online") {
    setConnectionStatus("Online", "online");
  }

  if (topic === MQTT_TOPIC_BPM) {
    if (typeof data === "object" && data !== null) {
      updateBPM(data.bpm ?? data.value ?? data.rate ?? data.heartRate);
    } else {
      updateBPM(data);
    }
    return;
  }

  if (topic === MQTT_TOPIC_ECG) {
    if (Array.isArray(data)) {
      data.forEach(pushSample);
      return;
    }

    if (typeof data === "object" && data !== null) {
      pushSample(
        data.sample ?? data.value ?? data.ecg ?? data.adc ?? data.signal,
      );
      updateBPM(data.bpm ?? data.valueBpm ?? data.heartRate);
      return;
    }

    pushSample(data);
  }
}

function connectMqtt() {
  if (typeof mqtt === "undefined") {
    setConnectionStatus("MQTT library tidak dimuat", "error");
    return;
  }

  const client = mqtt.connect(MQTT_URL, {
    reconnectPeriod: 3000,
    connectTimeout: 10000,
    clean: true,
    clientId: `ecg-viewer-${Math.random().toString(16).slice(2, 10)}`,
  });

  client.on("connect", () => {
    setConnectionStatus(
      "Offline - menunggu koneksi sensor ECG ESP32",
      "offline",
    );
    client.subscribe([MQTT_TOPIC_ECG, MQTT_TOPIC_BPM], (error) => {
      if (error) {
        setConnectionStatus("Gagal subscribe", "error");
      }
    });
  });

  client.on("reconnect", () => {
    setConnectionStatus("Menyambung ulang...", "reconnect");
  });

  client.on("offline", () => {
    setConnectionStatus("Offline", "offline");
  });

  client.on("error", () => {
    setConnectionStatus("Koneksi error", "error");
  });

  client.on("message", handleMessage);
}

zoomInBtn?.addEventListener("click", () => {
  setZoom(ecgZoom + ECG_ZOOM_STEP);
});

zoomOutBtn?.addEventListener("click", () => {
  setZoom(ecgZoom - ECG_ZOOM_STEP);
});

canvas.addEventListener(
  "wheel",
  (event) => {
    event.preventDefault();
    const direction = event.deltaY < 0 ? 1 : -1;
    setZoom(ecgZoom + direction * ECG_ZOOM_STEP);
  },
  { passive: false },
);

connectMqtt();

setConnectionStatus("Offline - menunggu koneksi sensor ECG ESP32", "offline");
updateZoomLabel();

window.addEventListener("resize", () => {
  resizeCanvas();
  scheduleDraw();
});

scheduleDraw();
