const $ = (selector) => document.querySelector(selector);
const urlInput = $("#urlInput");
const statusEl = $("#status");
const output = $("#output");
const controlsEl = $(".controls");
const intervalRadios = document.querySelectorAll('input[name="interval"]');
const DAY_MS = 24 * 60 * 60 * 1000;

let chartInstance = null;
let lastItems = null;
let fetchVersion = 0;

$("#fetchBtn").addEventListener("click", fetchAndRender);
$("#clearBtn").addEventListener("click", () => {
  fetchVersion += 1;
  lastItems = null;
  destroyChart();
  output.innerHTML = "";
  setStatus("");
});

intervalRadios.forEach((radio) => {
  radio.addEventListener("change", () => {
    if (lastItems !== null) renderSessions();
  });
});

window.addEventListener("resize", () => {
  if (!chartInstance) return;
  applyChartSizing(chartInstance.data.labels.length);
  chartInstance.resize();
});

function getIntervalDays() {
  const checked = $('input[name="interval"]:checked');
  return checked && checked.value === "7" ? 7 : 1;
}

async function fetchAndRender() {
  const url = urlInput.value.trim();
  if (!url) return;

  const version = ++fetchVersion;
  lastItems = null;
  destroyChart();
  output.innerHTML = "";
  setStatus(`Fetching ${url} ...`);

  try {
    const response = await fetch(url, { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);
    const data = await response.json();
    if (version !== fetchVersion) return;
    if (!Array.isArray(data)) throw new Error("Response is not a JSON array.");

    lastItems = data;
    renderSessions();
  } catch (error) {
    if (version !== fetchVersion) return;
    setError(`Error: ${error.message}. ${corsHint(url)}`);
  }
}

function renderSessions() {
  const rows = buildSessionRows(lastItems, getIntervalDays());
  if (!renderChart(rows)) return;

  const total = rows.reduce((sum, row) => sum + row.iosCount + row.androidCount, 0);
  const skipped = lastItems.length - total;
  setStatus(
    `Showing ${total.toLocaleString()} session(s) in ${rows.length.toLocaleString()} interval(s).` +
    (skipped ? ` Skipped ${skipped.toLocaleString()} record(s) without a valid date or Android/iOS platform.` : "")
  );
}

function buildSessionRows(items, intervalDays) {
  const dateKey = findKey(items, "datetime");
  const platformKey = findKey(items, "platform");
  if (!dateKey || !platformKey) return [];

  const sessions = [];
  let firstDay = Infinity;
  let lastDay = -Infinity;

  for (const item of items) {
    if (!isRecord(item)) continue;
    const timestamp = toTimestamp(item[dateKey]);
    const platform = normalizePlatform(item[platformKey]);
    if (timestamp === null || !platform) continue;

    const day = Math.floor(timestamp / DAY_MS);
    sessions.push({ day, platform });
    firstDay = Math.min(firstDay, day);
    lastDay = Math.max(lastDay, day);
  }
  if (!sessions.length) return [];

  // Use whole UTC dates, anchoring consecutive intervals at the latest date.
  const bucketCount = Math.floor((lastDay - firstDay) / intervalDays) + 1;
  const rows = Array.from({ length: bucketCount }, (_, index) => {
    const endDay = lastDay - (bucketCount - index - 1) * intervalDays;
    const startDay = endDay - intervalDays + 1;
    return {
      label: intervalDays === 1
        ? formatDate(endDay * DAY_MS)
        : [formatDate(startDay * DAY_MS), "-", formatDate(endDay * DAY_MS)],
      iosCount: 0,
      androidCount: 0
    };
  });

  for (const session of sessions) {
    const index = bucketCount - 1 - Math.floor((lastDay - session.day) / intervalDays);
    if (session.platform === "ios") rows[index].iosCount += 1;
    else rows[index].androidCount += 1;
  }
  return rows;
}

function renderChart(rows) {
  destroyChart();
  output.innerHTML = "";
  if (!rows.length) {
    output.innerHTML = "<p>No Android or iOS sessions with valid dates found.</p>";
    return true;
  }
  if (typeof Chart === "undefined") {
    setError("Chart.js failed to load.");
    return false;
  }

  output.innerHTML = `
    <div class="chart-panel">
      <div class="chart-canvas-wrap">
        <canvas id="sessionCountChart" role="img" aria-label="Stacked Android and iOS session counts by date"></canvas>
      </div>
    </div>`;
  applyChartSizing(rows.length);
  const intervalDays = getIntervalDays();

  chartInstance = new Chart($("#sessionCountChart"), {
    type: "bar",
    data: {
      labels: rows.map((row) => row.label),
      datasets: [
        {
          label: "iOS",
          data: rows.map((row) => row.iosCount),
          backgroundColor: "#1f77d0",
          borderColor: "#1f77d0",
          borderWidth: 1
        },
        {
          label: "Android",
          data: rows.map((row) => row.androidCount),
          backgroundColor: "#2ca02c",
          borderColor: "#2ca02c",
          borderWidth: 1
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: true },
        tooltip: {
          callbacks: {
            label(context) {
              return `${context.dataset.label}: ${context.parsed.y.toLocaleString()} session(s)`;
            },
            footer(contexts) {
              const total = contexts.reduce((sum, context) => sum + context.parsed.y, 0);
              return `Total: ${total.toLocaleString()} session(s)`;
            }
          }
        }
      },
      scales: {
        x: {
          stacked: true,
          title: { display: true, text: intervalDays === 1 ? "Date (UTC)" : "7-Day Interval (UTC)" },
          ticks: { autoSkip: false, maxRotation: 0, minRotation: 0 }
        },
        y: {
          stacked: true,
          beginAtZero: true,
          ticks: { precision: 0 },
          title: { display: true, text: "Sessions" }
        }
      }
    }
  });
  return true;
}

function applyChartSizing(barCount) {
  const wrap = output.querySelector(".chart-canvas-wrap");
  if (!wrap) return;
  const frameWidth = Math.max(320, output.clientWidth - 26);
  wrap.style.width = `${Math.max(frameWidth, barCount * (getIntervalDays() === 1 ? 100 : 120))}px`;
  wrap.style.height = `${getChartHeightPx()}px`;
}

function getChartHeightPx() {
  const viewportHeight = window.innerHeight;
  const controlsHeight = controlsEl ? controlsEl.getBoundingClientRect().height : 0;
  const bodyStyle = getComputedStyle(document.body);
  const gap = Number.parseFloat(bodyStyle.gap) || 0;
  const paddingTop = Number.parseFloat(bodyStyle.paddingTop) || 0;
  const paddingBottom = Number.parseFloat(bodyStyle.paddingBottom) || 0;
  const available = Math.max(0, viewportHeight - controlsHeight - gap - paddingTop - paddingBottom - 8);
  return Math.floor(Math.min(available, viewportHeight * 0.62));
}

function normalizePlatform(value) {
  const platform = String(value ?? "").trim().toLowerCase();
  if (platform === "0" || platform === "ios") return "ios";
  if (platform === "1" || platform === "android") return "android";
  return null;
}

function toTimestamp(value) {
  let timestamp = null;
  if (value instanceof Date) timestamp = value.getTime();
  else if (typeof value === "number") {
    timestamp = value > 1e9 && value <= 1e12 ? value * 1000 : value;
  } else if (typeof value === "string" && value.trim()) timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && Math.abs(timestamp) <= 8.64e15 ? timestamp : null;
}

function findKey(items, expectedKey) {
  for (const item of items) {
    if (!isRecord(item)) continue;
    const key = Object.keys(item).find((name) => name.toLowerCase() === expectedKey);
    if (key) return key;
  }
  return null;
}

function isRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value);
}

function formatDate(timestamp) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function destroyChart() {
  if (!chartInstance) return;
  chartInstance.destroy();
  chartInstance = null;
}

function setStatus(message) {
  statusEl.textContent = message;
  statusEl.className = "status";
}

function setError(message) {
  statusEl.textContent = message;
  statusEl.className = "status error";
}

function corsHint(url) {
  try {
    const parsed = new URL(url);
    if (location.protocol === "file:" || location.origin !== parsed.origin) {
      return "If this page is opened from file:// or a different origin, enable CORS on the API or host this HTML from the same origin/port.";
    }
  } catch {}
  return "";
}
