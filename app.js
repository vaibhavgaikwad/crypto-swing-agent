// ============================================================================
// app.js — Multi-Strategy Live Scanner, Delta India Sync, >75% Alerts & Backtester
// ============================================================================

const STORAGE_KEY = "alphapulse_pro_crypto_history_v2";
const REFRESH_PREF_KEY = "alphapulse_refresh_interval_v2";
const ALERTS_PREF_KEY = "alphapulse_score_alerts_enabled_v1";
const MULTI_STRAT_PREF_KEY = "alphapulse_live_strategies_v1";
const AI_KEY_PREF = "alphapulse_gemini_api_key_v1";
const AI_MODE_PREF = "alphapulse_gemini_mode_v1";
const MAX_HISTORY_ITEMS = 20;

let usdToInrRate = 84.5;
let lastFxFetchedAt = 0;
let activeFeedSource = "Connecting...";
let currentSetups = [];
let lastBacktestData = null;
const candleCache = {};
const liveTickerCache = {};
const aiVerdictCache = {};
const notifiedAlertCooldown = {};
const selectedIds = new Set();

let alertsEnabled = true;
let isScanning = false;
let aiQuotaExhausted = false;
let countdownSec = 0;
let countdownTimerId = null;

const PAIRS_CONFIG = {
  BTC_ETH_ALL: [
    { symbol: "BTCUSDT", ticker: "BTC/USD", name: "Bitcoin", triggerTf: "30m", tfLabel: "30m Intraday" },
    { symbol: "ETHUSDT", ticker: "ETH/USD", name: "Ethereum", triggerTf: "30m", tfLabel: "30m Intraday" },
    { symbol: "BTCUSDT", ticker: "BTC/USD", name: "Bitcoin", triggerTf: "1h", tfLabel: "1H Scalp-Swing" },
    { symbol: "ETHUSDT", ticker: "ETH/USD", name: "Ethereum", triggerTf: "1h", tfLabel: "1H Scalp-Swing" },
    { symbol: "BTCUSDT", ticker: "BTC/USD", name: "Bitcoin", triggerTf: "4h", tfLabel: "4H Swing" },
    { symbol: "ETHUSDT", ticker: "ETH/USD", name: "Ethereum", triggerTf: "4h", tfLabel: "4H Swing" }
  ],
  BTC_ETH_30M: [
    { symbol: "BTCUSDT", ticker: "BTC/USD", name: "Bitcoin", triggerTf: "30m", tfLabel: "30m Intraday" },
    { symbol: "ETHUSDT", ticker: "ETH/USD", name: "Ethereum", triggerTf: "30m", tfLabel: "30m Intraday" }
  ],
  MAJORS_30M: [
    { symbol: "BTCUSDT", ticker: "BTC/USD", name: "Bitcoin", triggerTf: "30m", tfLabel: "30m Intraday" },
    { symbol: "ETHUSDT", ticker: "ETH/USD", name: "Ethereum", triggerTf: "30m", tfLabel: "30m Intraday" },
    { symbol: "SOLUSDT", ticker: "SOL/USD", name: "Solana", triggerTf: "30m", tfLabel: "30m Intraday" },
    { symbol: "BNBUSDT", ticker: "BNB/USD", name: "BNB", triggerTf: "30m", tfLabel: "30m Intraday" },
    { symbol: "XRPUSDT", ticker: "XRP/USD", name: "XRP", triggerTf: "30m", tfLabel: "30m Intraday" }
  ],
  MAJORS_4H: [
    { symbol: "BTCUSDT", ticker: "BTC/USD", name: "Bitcoin", triggerTf: "4h", tfLabel: "4H Swing" },
    { symbol: "ETHUSDT", ticker: "ETH/USD", name: "Ethereum", triggerTf: "4h", tfLabel: "4H Swing" },
    { symbol: "SOLUSDT", ticker: "SOL/USD", name: "Solana", triggerTf: "4h", tfLabel: "4H Swing" },
    { symbol: "BNBUSDT", ticker: "BNB/USD", name: "BNB", triggerTf: "4h", tfLabel: "4H Swing" },
    { symbol: "XRPUSDT", ticker: "XRP/USD", name: "XRP", triggerTf: "4h", tfLabel: "4H Swing" }
  ]
};

// --- Multi-Select Strategy Helpers ---
function getSelectedLiveStrategies() {
  const checked = [];
  if (document.getElementById("chkStratHybrid")?.checked) checked.push("CURRENT_HYBRID");
  if (document.getElementById("chkStratRsiDiv")?.checked) checked.push("RSI_DIV_RECLAIM");
  return checked.length ? checked : ["CURRENT_HYBRID"];
}

function onLiveStrategyCheckboxChange(changedEl) {
  const selected = getSelectedLiveStrategies();
  // Prevent unchecking both boxes so at least 1 strategy stays active
  if (!document.getElementById("chkStratHybrid").checked && !document.getElementById("chkStratRsiDiv").checked) {
    changedEl.checked = true;
    return;
  }
  localStorage.setItem(MULTI_STRAT_PREF_KEY, JSON.stringify(selected));
  runHighProbScreener();
}

// --- Notification & Audio Alert Engine (Triggers when Confidence Score > 75%) ---
function playAlertChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    [660, 880].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + idx * 0.14);
      gain.gain.setValueAtTime(0.14, now + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.14);
      osc.stop(now + idx * 0.14 + 0.36);
    });
  } catch {}
}

function showVisualAlertToast(setup) {
  const container = document.getElementById("alertToastContainer");
  if (!container) return;

  const isLong = setup.preferredSide === "LONG";
  const accentColor = isLong ? "#10b981" : "#ef4444";
  const toast = document.createElement("div");
  toast.style.cssText = `
    background: #131a2a;
    border: 1.5px solid ${accentColor};
    box-shadow: 0 10px 28px rgba(0,0,0,0.55);
    border-radius: 10px;
    padding: 12px 14px;
    color: #f1f5f9;
    font-size: 0.84rem;
  `;
  toast.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px;">
      <strong style="color:${accentColor}; font-size:0.9rem;">🔔 ${setup.ticker} (${setup.interval.toUpperCase()}) • ${setup.score}%</strong>
      <button onclick="this.parentElement.parentElement.remove()" style="background:transparent; color:#94a3b8; border:none; min-height:auto; padding:0 4px; font-size:1rem;">✕</button>
    </div>
    <div style="font-size:0.75rem; color:#c4b5fd; margin-bottom:4px; font-weight:600;">
      Strategy: ${setup.strategyShort}
    </div>
    <div style="margin-bottom:4px;">
      <strong>${isLong ? "▲ GO LONG" : "▼ GO SHORT"}</strong> • Entry: <strong style="color:#38bdf8;">${formatMoney(setup.cmp)}</strong>
    </div>
    <div style="color:#94a3b8; font-size:0.78rem;">
      SL: <span style="color:#ef4444;">${formatMoney(setup.stopLoss)}</span> | Target: <span style="color:#10b981;">${formatMoney(setup.targetPrice)}</span>
    </div>
  `;
  container.prepend(toast);
  setTimeout(() => {
    if (toast.parentElement) toast.remove();
  }, 14000);
}

function triggerHighConfidenceNotification(setup) {
  if (!alertsEnabled || setup.score <= 75) return;

  const alertKey = `${setup.strategyId}_${setup.symbol}_${setup.interval}_${setup.preferredSide}`;
  const lastSent = notifiedAlertCooldown[alertKey] || 0;
  if (Date.now() - lastSent < 900000) return;
  notifiedAlertCooldown[alertKey] = Date.now();

  playAlertChime();
  showVisualAlertToast(setup);

  if ("Notification" in window && Notification.permission === "granted") {
    const dir = setup.preferredSide === "LONG" ? "▲ LONG" : "▼ SHORT";
    new Notification(`[${setup.strategyShort}] ${setup.ticker} (${setup.score}%)`, {
      body: `${dir} on ${setup.interval.toUpperCase()} | Entry: ${formatMoney(setup.cmp)} | SL: ${formatMoney(setup.stopLoss)} | Target: ${formatMoney(setup.targetPrice)}`
    });
  }
}

async function toggleScoreAlerts() {
  alertsEnabled = !alertsEnabled;
  localStorage.setItem(ALERTS_PREF_KEY, alertsEnabled ? "1" : "0");
  updateAlertButtonUI();

  if (alertsEnabled) {
    if ("Notification" in window && Notification.permission === "default") {
      await Notification.requestPermission();
    }
    playAlertChime();
  }
}

function updateAlertButtonUI() {
  const btn = document.getElementById("alertToggleBtn");
  if (!btn) return;
  if (alertsEnabled) {
    btn.className = "ai-btn";
    btn.textContent = "🔔 Alerts (>75%): ON";
  } else {
    btn.className = "secondary";
    btn.textContent = "🔕 Alerts (>75%): OFF";
  }
}

function copyPriceToClipboard(val, btnEl) {
  navigator.clipboard?.writeText(String(val));
  if (btnEl) {
    const orig = btnEl.textContent;
    btnEl.textContent = "Copied!";
    setTimeout(() => { btnEl.textContent = orig; }, 1200);
  }
}

// --- Preferences ---
function loadPrefs() {
  const savedRefresh = localStorage.getItem(REFRESH_PREF_KEY);
  document.getElementById("refreshIntervalSelect").value = savedRefresh !== null ? savedRefresh : "0";

  try {
    const savedStrats = JSON.parse(localStorage.getItem(MULTI_STRAT_PREF_KEY) || "null");
    if (Array.isArray(savedStrats) && savedStrats.length > 0) {
      document.getElementById("chkStratHybrid").checked = savedStrats.includes("CURRENT_HYBRID");
      document.getElementById("chkStratRsiDiv").checked = savedStrats.includes("RSI_DIV_RECLAIM");
    } else {
      // Default: both strategies checked so user receives alerts for both
      document.getElementById("chkStratHybrid").checked = true;
      document.getElementById("chkStratRsiDiv").checked = true;
    }
  } catch {}

  const savedAlerts = localStorage.getItem(ALERTS_PREF_KEY);
  alertsEnabled = savedAlerts === null ? true : savedAlerts === "1";
  updateAlertButtonUI();

  const savedKey = localStorage.getItem(AI_KEY_PREF) || "";
  document.getElementById("geminiKeyInput").value = savedKey;

  const savedAiMode = localStorage.getItem(AI_MODE_PREF) || "AUTO_HIGH";
  document.getElementById("aiModeSelect").value = savedAiMode;

  updateAiStatusBadge();
}

// Runs once when page loads / refreshes to display market regime & set backtester default
async function autoSelectBestStrategyOnPageRefresh() {
  const regimeBadge = document.getElementById("regimeBadge");
  try {
    const [btc4h, eth4h, btc1d, eth1d] = await Promise.all([
      fetchBinanceCandles("BTCUSDT", "4h", 90),
      fetchBinanceCandles("ETHUSDT", "4h", 90),
      fetchBinanceCandles("BTCUSDT", "1d", 90),
      fetchBinanceCandles("ETHUSDT", "1d", 90)
    ]);

    const rec = recommendBestStrategyForMarket(btc4h, eth4h, btc1d, eth1d);
    document.getElementById("btStrategySelect").value = rec.strategyId;
    regimeBadge.textContent = `Market: ${rec.regimeLabel}`;
  } catch {
    document.getElementById("btStrategySelect").value = "CURRENT_HYBRID";
    regimeBadge.textContent = "Market: Both Strategies Active";
  }
}

function saveAiPrefs() {
  const key = document.getElementById("geminiKeyInput").value.trim();
  const mode = document.getElementById("aiModeSelect").value;
  localStorage.setItem(AI_KEY_PREF, key);
  localStorage.setItem(AI_MODE_PREF, mode);
  aiQuotaExhausted = false;
  updateAiStatusBadge();
}

function updateAiStatusBadge() {
  const badge = document.getElementById("aiStatusBadge");
  const key = document.getElementById("geminiKeyInput").value.trim();
  const mode = document.getElementById("aiModeSelect").value;

  if (mode === "OFF" || !key) {
    badge.className = "pill ai-warn";
    badge.textContent = mode === "OFF" ? "AI: Disabled (Technical)" : "AI: No Key (Technical)";
    return;
  }
  if (aiQuotaExhausted) {
    badge.className = "pill ai-warn";
    badge.textContent = "AI: Limit Reached → Technical";
    return;
  }
  badge.className = "pill ai-ok";
  badge.textContent = "AI: Gemini Connected";
}

function updateRefreshInterval() {
  const val = document.getElementById("refreshIntervalSelect").value;
  localStorage.setItem(REFRESH_PREF_KEY, val);
  startAutoRefreshLoop();
}

function startAutoRefreshLoop() {
  if (countdownTimerId) clearInterval(countdownTimerId);
  const intervalSec = Number(document.getElementById("refreshIntervalSelect").value);
  const badge = document.getElementById("countdownBadge");

  if (!intervalSec || intervalSec <= 0) {
    badge.textContent = "Auto-refresh: Off";
    return;
  }

  countdownSec = intervalSec;
  badge.textContent = `Next refresh: ${countdownSec}s`;

  countdownTimerId = setInterval(() => {
    if (isScanning) {
      badge.textContent = "Refreshing...";
      return;
    }
    countdownSec--;
    if (countdownSec <= 0) {
      countdownSec = intervalSec;
      runHighProbScreener();
    }
    badge.textContent = `Next refresh: ${countdownSec}s`;
  }, 1000);
}

function formatMoney(usdtValue) {
  const currency = document.getElementById("currencySelect").value;
  if (currency === "INR") {
    const inr = usdtValue * usdToInrRate;
    return "₹" + inr.toLocaleString("en-IN", { maximumFractionDigits: inr >= 1000 ? 0 : 2 });
  }
  return "$" + usdtValue.toLocaleString("en-US", {
    minimumFractionDigits: usdtValue < 10 ? 4 : 2,
    maximumFractionDigits: usdtValue < 10 ? 4 : 2
  });
}

async function updateUsdInrRate() {
  if (Date.now() - lastFxFetchedAt < 300000) return;
  try {
    const res = await fetch("https://open.er-api.com/v6/latest/USD");
    const data = await res.json();
    if (data?.rates?.INR) {
      usdToInrRate = Number(data.rates.INR);
      lastFxFetchedAt = Date.now();
    }
  } catch {}
}

// --- Live Perpetual Ticker Sync (Matches Delta Exchange India & Shark Exchange) ---
async function fetchDeltaIndiaLivePrice(symbol) {
  if (liveTickerCache[symbol] && Date.now() - liveTickerCache[symbol].fetchedAt < 2500) {
    return liveTickerCache[symbol].price;
  }

  const deltaSymbol = symbol.replace("USDT", "USD");

  try {
    const res = await fetchWithTimeout(`https://api.india.delta.exchange/v2/tickers/${deltaSymbol}`, 4500);
    if (res.ok) {
      const json = await res.json();
      const result = json?.result;
      const livePx = Number(result?.close || result?.mark_price || result?.spot_price);
      if (livePx > 0) {
        activeFeedSource = "Delta India Live";
        liveTickerCache[symbol] = { fetchedAt: Date.now(), price: livePx };
        return livePx;
      }
    }
  } catch {}

  try {
    const res = await fetchWithTimeout(`https://api.bybit.com/v5/market/tickers?category=linear&symbol=${symbol}`, 4500);
    if (res.ok) {
      const json = await res.json();
      const item = json?.result?.list?.[0];
      const livePx = Number(item?.lastPrice || item?.markPrice);
      if (livePx > 0) {
        activeFeedSource = "Perpetual Live";
        liveTickerCache[symbol] = { fetchedAt: Date.now(), price: livePx };
        return livePx;
      }
    }
  } catch {}

  return null;
}

// --- Multi-Exchange Public Candle Fetcher ---
async function fetchWithTimeout(url, ms = 7000) {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    clearTimeout(id);
    return res;
  } catch (err) {
    clearTimeout(id);
    throw err;
  }
}

async function fetchBinanceCandles(symbol, interval = "4h", limit = 120) {
  const cacheKey = `${symbol}_${interval}_${limit}`;
  const ttl = limit > 200 ? 60000 : (interval === "1d" ? 60000 : 3000);
  if (candleCache[cacheKey] && Date.now() - candleCache[cacheKey].fetchedAt < ttl) {
    return candleCache[cacheKey].data;
  }

  const intervalMsMap = { "30m": 1800000, "1h": 3600000, "4h": 14400000, "1d": 86400000 };
  const barMs = intervalMsMap[interval] || 3600000;

  try {
    const deltaSymbol = symbol.replace("USDT", "USD");
    const resSecMap = { "30m": 1800, "1h": 3600, "4h": 14400, "1d": 86400 };
    const stepSec = resSecMap[interval] || 3600;
    const endSec = Math.floor(Date.now() / 1000);
    const startSec = endSec - (limit * stepSec);
    const deltaUrl = `https://api.india.delta.exchange/v2/history/candles?resolution=${interval}&symbol=${deltaSymbol}&start=${startSec}&end=${endSec}`;
    const res = await fetchWithTimeout(deltaUrl, 6500);
    if (res.ok) {
      const json = await res.json();
      const list = json?.result;
      if (Array.isArray(list) && list.length >= 55) {
        const sorted = list.slice().sort((a, b) => Number(a.time) - Number(b.time));
        const candles = sorted.map(k => ({
          openTime: Number(k.time) * 1000,
          open: Number(k.open),
          high: Number(k.high),
          low: Number(k.low),
          close: Number(k.close),
          volume: Number(k.volume || 1),
          closeTime: (Number(k.time) * 1000) + barMs - 1
        }));
        activeFeedSource = "Delta India Live";
        candleCache[cacheKey] = { fetchedAt: Date.now(), data: candles };
        return candles;
      }
    }
  } catch {}

  try {
    const bybitIntervalMap = { "30m": "30", "1h": "60", "4h": "240", "1d": "D" };
    const bInt = bybitIntervalMap[interval] || "60";
    const bybitUrl = `https://api.bybit.com/v5/market/kline?category=linear&symbol=${symbol}&interval=${bInt}&limit=${Math.min(1000, limit)}`;
    const res = await fetchWithTimeout(bybitUrl, 6500);
    if (res.ok) {
      const json = await res.json();
      const list = json?.result?.list;
      if (Array.isArray(list) && list.length >= 55) {
        const candles = list.slice().reverse().map(k => ({
          openTime: Number(k[0]),
          open: Number(k[1]),
          high: Number(k[2]),
          low: Number(k[3]),
          close: Number(k[4]),
          volume: Number(k[5]),
          closeTime: Number(k[0]) + barMs - 1
        }));
        activeFeedSource = "Perpetual Live";
        candleCache[cacheKey] = { fetchedAt: Date.now(), data: candles };
        return candles;
      }
    }
  } catch {}

  const binanceUrls = [
    `https://data-api.binance.vision/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`,
    `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`
  ];

  for (const url of binanceUrls) {
    try {
      const res = await fetchWithTimeout(url, 6000);
      if (!res.ok) continue;
      const raw = await res.json();
      if (Array.isArray(raw) && raw.length >= 55) {
        const candles = raw.map(k => ({
          openTime: Number(k[0]),
          open: Number(k[1]),
          high: Number(k[2]),
          low: Number(k[3]),
          close: Number(k[4]),
          volume: Number(k[5]),
          closeTime: Number(k[6])
        }));
        activeFeedSource = "Binance Live";
        candleCache[cacheKey] = { fetchedAt: Date.now(), data: candles };
        return candles;
      }
    } catch {}
  }

  throw new Error(`All public market feeds unreachable for ${symbol} ${interval}`);
}

// --- Historical Backtesting Engine ---
async function runStrategyBacktest() {
  const btn = document.getElementById("runBacktestBtn");
  const statusEl = document.getElementById("btStatusText");
  const strategyId = document.getElementById("btStrategySelect").value;
  const symbol = document.getElementById("btSymbolSelect").value;
  const interval = document.getElementById("btIntervalSelect").value;
  const bars = Number(document.getElementById("btBarsSelect").value) || 1000;
  const minScore = Number(document.getElementById("btMinScoreSelect").value) || 75;
  const useBreakeven = document.getElementById("btBreakevenSelect").value === "ON";
  const roundTripFee = Number(document.getElementById("btFeeSelect").value) || 0.001;
  const startCapital = parseFloat(document.getElementById("capitalInput").value) || 2500;
  const riskPct = (parseFloat(document.getElementById("riskInput").value) || 1.5) / 100;

  btn.disabled = true;
  btn.textContent = "Running Backtest...";
  statusEl.textContent = `Fetching ${bars} closed ${interval.toUpperCase()} candles + 250 daily candles for ${symbol}...`;

  try {
    await updateUsdInrRate();
    const [triggerCandles, dailyCandles] = await Promise.all([
      fetchBinanceCandles(symbol, interval, bars),
      fetchBinanceCandles(symbol, "1d", 250)
    ]);

    const closedTrigger = triggerCandles.slice(0, -1);
    const trades = [];
    let activeTrade = null;
    let cooldownUntilBar = 0;
    let equity = startCapital;
    let peakEquity = startCapital;
    let maxDrawdownPct = 0;

    for (let i = 60; i < closedTrigger.length; i++) {
      const bar = closedTrigger[i];

      if (activeTrade) {
        let exitReason = null;
        let exitPrice = null;

        if (activeTrade.side === "LONG") {
          if (bar.low <= activeTrade.currentStop) {
            exitReason = activeTrade.beLocked ? "BREAKEVEN_EXIT" : "STOPLOSS_HIT";
            exitPrice = activeTrade.currentStop;
          } else if (bar.high >= activeTrade.targetPrice) {
            exitReason = "TARGET_HIT";
            exitPrice = activeTrade.targetPrice;
          } else if (useBreakeven && !activeTrade.beLocked) {
            const beTrigger = activeTrade.entryPrice + (activeTrade.beTriggerR * activeTrade.initialRisk);
            if (bar.high >= beTrigger) {
              activeTrade.currentStop = activeTrade.entryPrice * (1 + roundTripFee + 0.0005);
              activeTrade.beLocked = true;
            }
          }
        } else {
          if (bar.high >= activeTrade.currentStop) {
            exitReason = activeTrade.beLocked ? "BREAKEVEN_EXIT" : "STOPLOSS_HIT";
            exitPrice = activeTrade.currentStop;
          } else if (bar.low <= activeTrade.targetPrice) {
            exitReason = "TARGET_HIT";
            exitPrice = activeTrade.targetPrice;
          } else if (useBreakeven && !activeTrade.beLocked) {
            const beTrigger = activeTrade.entryPrice - (activeTrade.beTriggerR * activeTrade.initialRisk);
            if (bar.low <= beTrigger) {
              activeTrade.currentStop = activeTrade.entryPrice * (1 - roundTripFee - 0.0005);
              activeTrade.beLocked = true;
            }
          }
        }

        if (exitReason) {
          const rawReturnPct = activeTrade.side === "LONG"
            ? (exitPrice - activeTrade.entryPrice) / activeTrade.entryPrice
            : (activeTrade.entryPrice - exitPrice) / activeTrade.entryPrice;

          const netReturnPct = rawReturnPct - roundTripFee;
          const dollarPnl = activeTrade.notional * netReturnPct;
          equity += dollarPnl;

          if (equity > peakEquity) peakEquity = equity;
          const dd = ((peakEquity - equity) / peakEquity) * 100;
          if (dd > maxDrawdownPct) maxDrawdownPct = dd;

          if (exitReason === "STOPLOSS_HIT") {
            cooldownUntilBar = i + (interval === "30m" ? 4 : 3);
          }

          trades.push({
            ...activeTrade,
            exitTime: bar.closeTime,
            exitPrice,
            outcome: exitReason,
            netReturnPct: netReturnPct * 100,
            dollarPnl,
            equityAfter: equity
          });
          activeTrade = null;
        }
        continue;
      }

      if (i < cooldownUntilBar) continue;

      const triggerWindow = closedTrigger.slice(Math.max(0, i - 79), i + 1);
      const validDailyWindow = dailyCandles.filter(d => d.closeTime <= bar.closeTime);
      if (validDailyWindow.length < 55) continue;

      const snap = evaluateSelectedStrategy(strategyId, triggerWindow, validDailyWindow.slice(-110), interval);
      if (snap.baseScore >= minScore) {
        const riskPerUnit = Math.abs(snap.cmp - snap.stopLoss);
        if (riskPerUnit <= 0) continue;
        const riskDollars = equity * riskPct;
        const units = riskDollars / riskPerUnit;
        const notional = Math.min(equity * 2, units * snap.cmp);

        activeTrade = {
          entryTime: bar.closeTime,
          side: snap.preferredSide,
          score: snap.baseScore,
          entryPrice: snap.cmp,
          stopLoss: snap.stopLoss,
          currentStop: snap.stopLoss,
          targetPrice: snap.targetPrice,
          initialRisk: riskPerUnit,
          beTriggerR: snap.beTriggerR,
          beLocked: false,
          notional
        };
      }
    }

    if (activeTrade) {
      const finalBar = closedTrigger[closedTrigger.length - 1];
      const rawReturnPct = activeTrade.side === "LONG"
        ? (finalBar.close - activeTrade.entryPrice) / activeTrade.entryPrice
        : (activeTrade.entryPrice - finalBar.close) / activeTrade.entryPrice;
      const netReturnPct = rawReturnPct - roundTripFee;
      const dollarPnl = activeTrade.notional * netReturnPct;
      equity += dollarPnl;

      trades.push({
        ...activeTrade,
        exitTime: finalBar.closeTime,
        exitPrice: finalBar.close,
        outcome: "OPEN_END",
        netReturnPct: netReturnPct * 100,
        dollarPnl,
        equityAfter: equity
      });
    }

    const firstDate = new Date(closedTrigger[60].openTime).toLocaleDateString("en-IN");
    const lastDate = new Date(closedTrigger[closedTrigger.length - 1].closeTime).toLocaleDateString("en-IN");

    lastBacktestData = {
      strategyId,
      symbol,
      interval,
      firstDate,
      lastDate,
      startCapital,
      finalEquity: equity,
      maxDrawdownPct,
      trades
    };

    renderBacktestResults();
  } catch (err) {
    statusEl.innerHTML = `<span style="color: var(--red);">Backtest error: ${err.message}</span>`;
  } finally {
    btn.disabled = false;
    btn.textContent = "▶ Run Historical Backtest";
  }
}

function renderBacktestResults() {
  if (!lastBacktestData) return;
  const { strategyId, symbol, interval, firstDate, lastDate, startCapital, finalEquity, trades } = lastBacktestData;
  const statusEl = document.getElementById("btStatusText");
  const statsRow = document.getElementById("btStatsRow");
  const tableWrap = document.getElementById("btTableWrap");
  const tbody = document.getElementById("btTradesBody");

  const closedTrades = trades.filter(t => t.outcome !== "OPEN_END");
  const wins = closedTrades.filter(t => t.outcome === "TARGET_HIT");
  const beExits = closedTrades.filter(t => t.outcome === "BREAKEVEN_EXIT");
  const losses = closedTrades.filter(t => t.outcome === "STOPLOSS_HIT");

  const nonLossRate = closedTrades.length > 0
    ? (((wins.length + beExits.length) / closedTrades.length) * 100).toFixed(1) + "%"
    : "—";
  const strictWinRate = closedTrades.length > 0
    ? ((wins.length / closedTrades.length) * 100).toFixed(1) + "%"
    : "—";

  const grossProfit = closedTrades.reduce((acc, t) => acc + Math.max(0, t.dollarPnl), 0);
  const grossLoss = Math.abs(closedTrades.reduce((acc, t) => acc + Math.min(0, t.dollarPnl), 0));
  const profitFactor = grossLoss > 0 ? (grossProfit / grossLoss).toFixed(2) : (grossProfit > 0 ? "∞" : "0.00");
  const totalReturnPct = (((finalEquity - startCapital) / startCapital) * 100).toFixed(2);

  const stratLabel = STRATEGY_CATALOG[strategyId]?.shortName || strategyId;
  statusEl.innerHTML = `Backtested <strong>${symbol} (${interval.toUpperCase()})</strong> using <strong>${stratLabel}</strong> from <strong>${firstDate}</strong> to <strong>${lastDate}</strong> • ${closedTrades.length} completed trades (${wins.length} Targets, ${beExits.length} Breakeven, ${losses.length} SL).`;

  statsRow.innerHTML = `
    <div class="stat-chip accuracy-chip"><span>Win / Non-Loss Rate:</span> <strong class="accuracy-value">${nonLossRate}</strong></div>
    <div class="stat-chip"><span>Profitable Trade %:</span> <strong style="color: var(--green);">${strictWinRate}</strong></div>
    <div class="stat-chip"><span>Trades (Win/BE/SL):</span> <strong>${wins.length} / ${beExits.length} / ${losses.length}</strong></div>
    <div class="stat-chip"><span>Profit Factor:</span> <strong style="color: var(--accent);">${profitFactor}</strong></div>
    <div class="stat-chip"><span>Net Return:</span> <strong style="color: ${Number(totalReturnPct) >= 0 ? "var(--green)" : "var(--red)"};">${Number(totalReturnPct) >= 0 ? "+" : ""}${totalReturnPct}%</strong></div>
    <div class="stat-chip"><span>End Equity:</span> <strong>${formatMoney(finalEquity)}</strong></div>
  `;

  if (!trades.length) {
    tableWrap.style.display = "none";
    statusEl.innerHTML += ` <span style="color: var(--amber);">No setups reached your selected Min Score threshold in this window—try lowering Min Score to 70% or 65%.</span>`;
    return;
  }

  tableWrap.style.display = "block";
  tbody.innerHTML = [...trades].reverse().map(t => {
    const entryDate = new Date(t.entryTime).toLocaleDateString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
    const exitDate = new Date(t.exitTime).toLocaleDateString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
    let outcomeBadge = `<span class="status-pill status-open">STILL OPEN</span>`;
    if (t.outcome === "TARGET_HIT") outcomeBadge = `<span class="status-pill status-target">TARGET HIT</span>`;
    else if (t.outcome === "BREAKEVEN_EXIT") outcomeBadge = `<span class="status-pill status-be">BREAKEVEN</span>`;
    else if (t.outcome === "STOPLOSS_HIT") outcomeBadge = `<span class="status-pill status-sl">STOP-LOSS HIT</span>`;

    return `
      <tr>
        <td>${entryDate}</td>
        <td>${exitDate}</td>
        <td><span class="dir-pill ${t.side === "SHORT" ? "dir-short" : "dir-long"}">${t.side === "SHORT" ? "▼ SHORT" : "▲ LONG"}</span></td>
        <td><span class="table-score-pill ${t.score >= 70 ? "table-score-high" : "table-score-mid"}">${t.score}%</span></td>
        <td style="color: var(--accent);">${formatMoney(t.entryPrice)}</td>
        <td style="color: var(--red);">${formatMoney(t.stopLoss)}</td>
        <td style="color: var(--green);">${formatMoney(t.targetPrice)}</td>
        <td>${outcomeBadge}</td>
        <td style="font-weight: 800; color: ${t.netReturnPct >= 0 ? "var(--green)" : "var(--red)"};">${t.netReturnPct >= 0 ? "+" : ""}${t.netReturnPct.toFixed(2)}%</td>
        <td><strong>${formatMoney(t.equityAfter)}</strong></td>
      </tr>
    `;
  }).join("");
}

// --- Apply AI Score Adjustment cleanly ---
function applyAiScoreAdjustment(setup) {
  const minScore = Number(document.getElementById("strictnessSelect").value) || 75;
  let aiDelta = 0;

  if (setup.aiAnalysis) {
    if (setup.aiAnalysis.verdict === "APPROVE") aiDelta = 5;
    else if (setup.aiAnalysis.verdict === "CAUTION") aiDelta = -10;
    else if (setup.aiAnalysis.verdict === "VETO") aiDelta = -25;
  }

  const adjusted = Math.max(0, Math.min(100, setup.baseScore + aiDelta));
  setup.score = adjusted;
  setup.aiDelta = aiDelta;
  const effectiveMin = minScore === 75 ? 76 : minScore;
  setup.isActionable = adjusted >= effectiveMin && setup.aiAnalysis?.verdict !== "VETO";
  setup.side = setup.isActionable ? setup.preferredSide : "WAIT";
}

// --- Gemini AI Catalyst & News Gatekeeper ---
async function runGeminiCatalystCheck(setup, forceRefresh = false) {
  const apiKey = document.getElementById("geminiKeyInput").value.trim();
  const aiMode = document.getElementById("aiModeSelect").value;

  if (!apiKey || aiMode === "OFF") return null;
  if (aiQuotaExhausted && !forceRefresh) return null;

  const cacheKey = `${setup.strategyId}_${setup.symbol}_${setup.interval}_${setup.preferredSide}`;
  const cached = aiVerdictCache[cacheKey];
  if (!forceRefresh && cached && Date.now() - cached.timestamp < 900000) {
    return cached;
  }

  const prompt = `You are a senior crypto swing-trading risk analyst. Evaluate whether current macro news, regulatory headlines, or market sentiment supports or vetoes this technical setup:
Asset: ${setup.name} (${setup.ticker})
Strategy: ${setup.strategy} (${setup.tfLabel})
Proposed Direction: ${setup.preferredSide}
Current Price: $${setup.cmp.toFixed(2)}
Stop-Loss: $${setup.stopLoss.toFixed(2)} | Target: $${setup.targetPrice.toFixed(2)}
Technical Confluence Score: ${setup.baseScore}% (RSI: ${setup.rsi14.toFixed(1)}, Volume Ratio: ${setup.volRatio.toFixed(2)}x)

Reply in strict JSON with exactly two keys:
{"verdict": "APPROVE" | "CAUTION" | "VETO", "summary": "Max 2 concise sentences explaining current news/macro catalysts and whether to take or skip the trade."}`;

  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        tools: [{ google_search: {} }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 220 }
      })
    });

    if (res.status === 429 || res.status === 403) {
      aiQuotaExhausted = true;
      updateAiStatusBadge();
      return {
        verdict: "FALLBACK",
        summary: "AI quota/rate limit reached — continuing with verified technical engine.",
        timestamp: Date.now()
      };
    }

    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const data = await res.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("") || "";
    const cleaned = rawText.replace(/```json|```/g, "").trim();
    let parsed;
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      parsed = { verdict: "CAUTION", summary: cleaned.slice(0, 220) || "AI check completed." };
    }

    const result = {
      verdict: (parsed.verdict || "CAUTION").toUpperCase(),
      summary: parsed.summary || "No major conflicting news catalysts detected.",
      timestamp: Date.now()
    };
    aiVerdictCache[cacheKey] = result;
    aiQuotaExhausted = false;
    updateAiStatusBadge();
    return result;
  } catch (err) {
    console.warn("AI fallback triggered:", err);
    return {
      verdict: "FALLBACK",
      summary: "AI service temporarily unreachable — running on pure technical rules.",
      timestamp: Date.now()
    };
  }
}

async function manualTriggerAiForCard(idx) {
  const setup = currentSetups[idx];
  if (!setup) return;
  const key = document.getElementById("geminiKeyInput").value.trim();
  if (!key) {
    alert("Paste your free Google AI Studio API key in the 'Gemini API Key' box first, or keep using the app in pure technical mode.");
    return;
  }
  setup.aiLoading = true;
  renderCards();
  setup.aiAnalysis = await runGeminiCatalystCheck(setup, true);
  setup.aiLoading = false;
  applyAiScoreAdjustment(setup);
  if (setup.score > 75) triggerHighConfidenceNotification(setup);
  renderCards();
}

// --- Live Setup Evaluator (Evaluates a Specific Strategy for a Pair/Timeframe) ---
function evaluateLiveCardForStrategy(strategyId, cfg, triggerCandles, dailyCandles, exactLivePrice = null) {
  const syncedCandles = triggerCandles.map((c, idx) => {
    if (idx === triggerCandles.length - 1 && exactLivePrice && exactLivePrice > 0) {
      return {
        ...c,
        close: exactLivePrice,
        high: Math.max(c.high, exactLivePrice),
        low: Math.min(c.low, exactLivePrice)
      };
    }
    return c;
  });

  const snap = evaluateSelectedStrategy(strategyId, syncedCandles, dailyCandles, cfg.triggerTf);
  const closes = syncedCandles.map(c => c.close);

  const cacheKey = `${strategyId}_${cfg.symbol}_${cfg.triggerTf}_${snap.preferredSide}`;
  const setup = {
    strategyId,
    strategyShort: STRATEGY_CATALOG[strategyId]?.shortName || strategyId,
    symbol: cfg.symbol,
    ticker: cfg.ticker,
    name: cfg.name,
    interval: cfg.triggerTf,
    tfLabel: cfg.tfLabel,
    side: snap.preferredSide,
    preferredSide: snap.preferredSide,
    isActionable: false,
    baseScore: snap.baseScore,
    score: snap.baseScore,
    aiDelta: 0,
    rrMult: snap.rrMult,
    atrMult: snap.atrMult,
    beTriggerR: snap.beTriggerR,
    checks: snap.checks,
    cmp: exactLivePrice || snap.cmp,
    stopLoss: snap.stopLoss,
    targetPrice: snap.targetPrice,
    perfectEntry75: snap.perfectEntry75,
    perfectStop75: snap.perfectStop75,
    perfectTarget75: snap.perfectTarget75,
    perfectEntryNote: snap.perfectEntryNote,
    strategy: snap.strategyName,
    rsi14: snap.rsi14,
    volRatio: snap.volRatio,
    rationale: "",
    aiAnalysis: aiVerdictCache[cacheKey] || null,
    aiLoading: false,
    recentCloses: closes.slice(-30),
    recentEma: snap.emaSeries.slice(-30)
  };

  applyAiScoreAdjustment(setup);

  setup.rationale = setup.isActionable
    ? snap.activeSummary
    : `Confidence ${setup.score}% (needs > 75%): ${snap.waitSummary}`;

  return setup;
}

function buildMiniChartSVG(closes, ema, entry, sl, target) {
  const allVals = [...closes, sl, target];
  const min = Math.min(...allVals) * 0.995;
  const max = Math.max(...allVals) * 1.005;
  const w = 300, h = 92;
  const toY = v => h - ((v - min) / (max - min || 1)) * h;
  const toX = i => (i / (closes.length - 1)) * w;

  const pricePts = closes.map((c, i) => `${toX(i).toFixed(1)},${toY(c).toFixed(1)}`).join(" ");
  const emaPts = ema.map((e, i) => `${toX(i).toFixed(1)},${toY(e).toFixed(1)}`).join(" ");

  return `
    <svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
      <line x1="0" y1="${toY(target)}" x2="${w}" y2="${toY(target)}" stroke="#10b981" stroke-dasharray="3,3" stroke-width="1"/>
      <line x1="0" y1="${toY(entry)}" x2="${w}" y2="${toY(entry)}" stroke="#38bdf8" stroke-dasharray="3,3" stroke-width="1"/>
      <line x1="0" y1="${toY(sl)}" x2="${w}" y2="${toY(sl)}" stroke="#ef4444" stroke-dasharray="3,3" stroke-width="1"/>
      <polyline fill="none" stroke="#f59e0b" stroke-width="1.4" points="${emaPts}" opacity="0.85"/>
      <polyline fill="none" stroke="#f1f5f9" stroke-width="2" points="${pricePts}"/>
    </svg>
  `;
}

function renderCards() {
  const grid = document.getElementById("resultsGrid");
  const dirFilter = document.getElementById("directionFilterSelect").value;
  const capitalUSDT = parseFloat(document.getElementById("capitalInput").value) || 2500;
  const riskPct = parseFloat(document.getElementById("riskInput").value) || 1.5;
  const maxRiskUSDT = capitalUSDT * (riskPct / 100);

  if (!currentSetups.length) {
    grid.innerHTML = `<div style="grid-column: 1/-1; background: var(--card); border: 1px solid var(--border); padding: 24px; border-radius: 12px; text-align: center; color: var(--muted);">Loading live market candles... If this persists, check your internet connection and click <strong>Scan High-Prob Setups</strong>.</div>`;
    return;
  }

  const visibleSetups = currentSetups.filter(s => {
    if (dirFilter === "LONG") return s.preferredSide === "LONG";
    if (dirFilter === "SHORT") return s.preferredSide === "SHORT";
    return true;
  });

  if (!visibleSetups.length) {
    grid.innerHTML = `<div style="grid-column: 1/-1; background: var(--card); border: 1px solid var(--border); padding: 24px; border-radius: 12px; text-align: center; color: var(--muted);">No ${dirFilter} setups match the current market trend. Switch Direction Filter back to "All Setups".</div>`;
    return;
  }

  grid.innerHTML = visibleSetups.map(s => {
    const originalIdx = currentSetups.indexOf(s);
    const activeEntry = s.score > 75 ? s.cmp : s.perfectEntry75;
    const activeStop = s.score > 75 ? s.stopLoss : s.perfectStop75;
    const activeTarget = s.score > 75 ? s.targetPrice : s.perfectTarget75;

    const riskPerUnit = Math.max(0.0001, Math.abs(activeEntry - activeStop));
    const units = maxRiskUSDT / riskPerUnit;
    const positionNotional = units * activeEntry;

    const slPct = (((activeStop - activeEntry) / activeEntry) * 100).toFixed(1);
    const tgtPct = (((activeTarget - activeEntry) / activeEntry) * 100).toFixed(1);
    const distFromCmpPct = (((s.perfectEntry75 - s.cmp) / s.cmp) * 100).toFixed(2);

    const dirClass = s.side === "LONG" ? "dir-long" : (s.side === "SHORT" ? "dir-short" : "dir-wait");
    const isLongBias = s.preferredSide === "LONG";

    const confTierClass = s.score > 75 ? "conf-high" : (s.score >= 55 ? "conf-mid" : "conf-low");
    const gradeBadgeClass = s.score > 75 ? "grade-high" : (s.score >= 55 ? "grade-mid" : "grade-low");
    const gradeLabel = s.score >= 85 ? "ULTRA SNIPER" : (s.score > 75 ? ">75% TRIGGERED" : (s.score >= 55 ? "DEVELOPING" : "LOW / WAIT"));

    const aiDeltaNote = s.aiDelta !== 0
      ? ` (Tech ${s.baseScore}% ${s.aiDelta > 0 ? "+" + s.aiDelta : s.aiDelta}% AI)`
      : ` (${s.strategyShort})`;

    const bannerText = s.isActionable
      ? (isLongBias ? "▲ GO LONG (SCORE > 75%)" : "▼ GO SHORT (SCORE > 75%)")
      : (isLongBias ? "⏸ WAIT — TREND BIAS: LONG" : "⏸ WAIT — TREND BIAS: SHORT");

    const bannerSub = s.isActionable ? `BE Lock @ +${s.beTriggerR}R` : `Limit @ ${formatMoney(s.perfectEntry75)}`;

    let aiHtml = "";
    if (s.aiLoading) {
      aiHtml = `
        <div class="ai-box">
          <div class="ai-box-header"><span>✨ Gemini AI Catalyst Check</span><span>Analyzing...</span></div>
          <div style="color: var(--muted);">Scanning live news & macro catalysts...</div>
        </div>
      `;
    } else if (s.aiAnalysis) {
      const v = s.aiAnalysis.verdict;
      const vClass = v === "APPROVE" ? "ai-verdict-approve" : (v === "VETO" ? "ai-verdict-veto" : "ai-verdict-caution");
      aiHtml = `
        <div class="ai-box">
          <div class="ai-box-header">
            <span>✨ Gemini AI Verdict</span>
            <span class="${vClass}">${v}</span>
          </div>
          <div>${s.aiAnalysis.summary}</div>
        </div>
      `;
    }

    return `
      <div class="card ${s.isActionable ? "sniper-card" : "wait-card"}">
        <div class="card-header">
          <div>
            <div class="ticker">
              ${s.ticker}
              <span class="dir-pill ${dirClass}">${s.side}</span>
              <span class="cmp-tag">CMP: ${formatMoney(s.cmp)}</span>
            </div>
            <div class="sector">${s.name} • <strong>${s.tfLabel}</strong> • <span class="strat-tag">${s.strategyShort}</span></div>
          </div>
          <div class="card-actions">
            <button class="ai-btn small" onclick="manualTriggerAiForCard(${originalIdx})" title="Run Gemini AI News Check">✨ AI</button>
            <button class="secondary small" onclick="manualMoveToHistory(${originalIdx})">+ History</button>
          </div>
        </div>

        <div class="confidence-hero ${confTierClass}">
          <div class="conf-top-row">
            <span class="conf-title">Confidence Score</span>
            <span class="conf-grade-badge ${gradeBadgeClass}">${gradeLabel}</span>
          </div>
          <div class="conf-value-row">
            <span class="conf-big-number">${s.score}%</span>
            <span class="conf-breakdown">${aiDeltaNote}</span>
          </div>
          <div class="conf-bar-track">
            <div class="conf-bar-fill" style="width: ${s.score}%;"></div>
          </div>
        </div>

        <div style="background: rgba(56, 189, 248, 0.1); border: 1px solid rgba(56, 189, 248, 0.38); border-radius: 8px; padding: 9px 12px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 6px;">
          <div>
            <div style="font-size: 0.7rem; text-transform: uppercase; letter-spacing: 0.04em; color: #7dd3fc; font-weight: 700;">
              ${s.score > 75 ? "✓ Perfect Entry Active (>75%)" : "🎯 Perfect Entry Level (At 75% Score)"}
            </div>
            <div style="font-size: 0.76rem; color: var(--muted);">${s.perfectEntryNote}</div>
          </div>
          <div style="display: flex; align-items: center; gap: 6px;">
            <strong style="font-size: 1.02rem; color: #38bdf8;">${formatMoney(s.perfectEntry75)}</strong>
            <span class="pct-badge pct-neutral" style="margin-top:0;">${Number(distFromCmpPct) >= 0 ? "+" + distFromCmpPct : distFromCmpPct}%</span>
            <button class="secondary small" onclick="copyPriceToClipboard(${s.perfectEntry75}, this)" title="Copy Exact Entry Price">Copy</button>
          </div>
        </div>

        <div class="bias-banner ${isLongBias ? "bias-long" : "bias-short"}">
          <span>${bannerText}</span>
          <span class="bias-sub">${bannerSub}</span>
        </div>

        ${aiHtml}

        <div class="checklist">
          ${s.checks.map(c => `
            <div class="chk-item ${c.pass ? "chk-pass" : "chk-fail"}">
              <span class="chk-label">${c.pass ? "✓" : "○"} ${c.label}</span>
              <span class="chk-pts">${c.pts}</span>
            </div>
          `).join("")}
        </div>

        ${buildMiniChartSVG(s.recentCloses, s.recentEma, activeEntry, activeStop, activeTarget)}

        <div class="levels">
          <div class="level-box">
            <span class="lbl">${s.score > 75 ? (isLongBias ? "BUY ENTRY" : "SHORT ENTRY") : "ENTRY @ 75%"}</span>
            <strong class="entry">${formatMoney(activeEntry)}</strong>
            <span class="pct-badge pct-neutral">${s.score > 75 ? "LIVE" : (Number(distFromCmpPct) >= 0 ? "+" + distFromCmpPct : distFromCmpPct) + "%"}</span>
          </div>
          <div class="level-box">
            <span class="lbl">STOP (${s.atrMult}× ATR)</span>
            <strong class="sl">${formatMoney(activeStop)}</strong>
            <span class="pct-badge pct-sl">${slPct > 0 ? "+" + slPct : slPct}%</span>
          </div>
          <div class="level-box">
            <span class="lbl">TARGET (${s.rrMult}R)</span>
            <strong class="target">${formatMoney(activeTarget)}</strong>
            <span class="pct-badge pct-target">${tgtPct > 0 ? "+" + tgtPct : tgtPct}%</span>
          </div>
        </div>

        <div class="metrics">
          <span>Setup: <strong>${s.strategy}</strong></span>
          <span>Trail: <strong>BE @ +${s.beTriggerR}R</strong></span>
          <span>Vol: <strong>${s.volRatio.toFixed(2)}×</strong></span>
        </div>

        <p class="rationale">${s.rationale}</p>

        <div class="sizing">
          <span>Risk ${formatMoney(maxRiskUSDT)} (<span class="pct-amber">${riskPct}%</span>):</span>
          <strong>${isLongBias ? "Long" : "Short"} ${units.toFixed(4)} ${s.ticker.split("/")[0]} @ ${formatMoney(activeEntry)} (~${formatMoney(positionNotional)})</strong>
        </div>
      </div>
    `;
  }).join("");
}

// --- History Management & Multi-Select Deletion ---
function loadHistory() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.slice(0, MAX_HISTORY_ITEMS) : [];
  } catch {
    return [];
  }
}

function saveHistory(list) {
  const trimmed = list.slice(0, MAX_HISTORY_ITEMS);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
  const validIds = new Set(trimmed.map(item => item.id));
  for (const id of Array.from(selectedIds)) {
    if (!validIds.has(id)) selectedIds.delete(id);
  }
  renderHistory();
}

function toggleRowSelection(id, isChecked) {
  if (isChecked) selectedIds.add(id);
  else selectedIds.delete(id);
  renderHistory();
}

function toggleSelectAll(isChecked) {
  const history = loadHistory();
  selectedIds.clear();
  if (isChecked) {
    history.forEach(item => selectedIds.add(item.id));
  }
  renderHistory();
}

function deleteSelectedHistory() {
  if (selectedIds.size === 0) return;
  const remaining = loadHistory().filter(item => !selectedIds.has(item.id));
  selectedIds.clear();
  saveHistory(remaining);
}

function deleteSingleHistory(id) {
  selectedIds.delete(id);
  const remaining = loadHistory().filter(item => item.id !== id);
  saveHistory(remaining);
}

function addSetupToHistory(setup) {
  const history = loadHistory();
  const sideToLog = setup.side === "WAIT" ? setup.preferredSide : setup.side;

  // Prevent duplicate open entry for the same symbol + timeframe + strategy
  const alreadyOpen = history.find(
    h => h.symbol === setup.symbol &&
         h.interval === setup.interval &&
         (h.strategyId || "CURRENT_HYBRID") === setup.strategyId &&
         h.status === "OPEN"
  );
  if (alreadyOpen) return;

  const entryPx = setup.score > 75 ? setup.cmp : setup.perfectEntry75;
  const stopPx = setup.score > 75 ? setup.stopLoss : setup.perfectStop75;
  const targetPx = setup.score > 75 ? setup.targetPrice : setup.perfectTarget75;

  const record = {
    id: `${setup.strategyId}_${setup.symbol}_${setup.interval}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: Date.now(),
    dateStr: new Date().toLocaleDateString("en-IN"),
    timeStr: new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }),
    strategyId: setup.strategyId,
    symbol: setup.symbol,
    ticker: setup.ticker,
    interval: setup.interval,
    tfLabel: setup.interval.toUpperCase(),
    strategyShort: setup.strategyShort || "ADX+VWAP",
    side: sideToLog,
    score: setup.score,
    entryPrice: Number(entryPx),
    stopLoss: Number(stopPx),
    targetPrice: Number(targetPx),
    latestPrice: Number(setup.cmp),
    status: "OPEN"
  };
  saveHistory([record, ...history]);
}

function manualMoveToHistory(idx) {
  if (currentSetups[idx]) addSetupToHistory(currentSetups[idx]);
}

function setManualOutcome(id, newStatus) {
  const updated = loadHistory().map(item =>
    item.id === id ? { ...item, status: newStatus } : item
  );
  saveHistory(updated);
}

function clearHistory() {
  selectedIds.clear();
  localStorage.removeItem(STORAGE_KEY);
  renderHistory();
}

async function evaluateHistoryOutcomes() {
  const btn = document.getElementById("checkOutcomesBtn");
  btn.disabled = true;
  btn.textContent = "Checking...";

  const history = loadHistory();
  for (const item of history) {
    let candles;
    try {
      candles = await fetchBinanceCandles(item.symbol, item.interval || "30m", 60);
    } catch {
      continue;
    }

    const livePx = await fetchDeltaIndiaLivePrice(item.symbol);
    const latestCandle = candles[candles.length - 1];
    item.latestPrice = livePx || latestCandle.close;

    if (item.status === "OPEN") {
      const sinceEntry = candles.filter(c => c.closeTime >= item.timestamp);
      const checkSet = sinceEntry.length ? sinceEntry : [latestCandle];

      for (const c of checkSet) {
        if (item.side === "SHORT") {
          if (c.high >= item.stopLoss) { item.status = "STOPLOSS_HIT"; break; }
          if (c.low <= item.targetPrice) { item.status = "TARGET_HIT"; break; }
        } else {
          if (c.low <= item.stopLoss) { item.status = "STOPLOSS_HIT"; break; }
          if (c.high >= item.targetPrice) { item.status = "TARGET_HIT"; break; }
        }
      }
    }
  }

  saveHistory(history);
  btn.disabled = false;
  btn.textContent = "Refresh Live Results";
}

function renderHistory() {
  const history = loadHistory();
  const tbody = document.getElementById("historyBody");
  const statsRow = document.getElementById("historyStats");
  const deleteSelectedBtn = document.getElementById("deleteSelectedBtn");
  const selectAllCheckbox = document.getElementById("selectAllCheckbox");

  deleteSelectedBtn.textContent = `Delete Selected (${selectedIds.size})`;
  deleteSelectedBtn.disabled = selectedIds.size === 0;
  selectAllCheckbox.checked = history.length > 0 && history.every(item => selectedIds.has(item.id));
  selectAllCheckbox.disabled = history.length === 0;

  const targetHits = history.filter(h => h.status === "TARGET_HIT").length;
  const slHits = history.filter(h => h.status === "STOPLOSS_HIT").length;
  const openCount = history.filter(h => h.status === "OPEN").length;
  const closedCount = targetHits + slHits;
  const winRate = closedCount > 0 ? ((targetHits / closedCount) * 100).toFixed(1) + "%" : "—";

  statsRow.innerHTML = `
    <div class="stat-chip"><span>Tracked (Max 20):</span> <strong>${history.length} / 20</strong></div>
    <div class="stat-chip" style="color: var(--green);"><span>Target Hit:</span> <strong>${targetHits}</strong></div>
    <div class="stat-chip" style="color: var(--red);"><span>Stop-Loss Hit:</span> <strong>${slHits}</strong></div>
    <div class="stat-chip" style="color: var(--accent);"><span>Open:</span> <strong>${openCount}</strong></div>
    <div class="stat-chip accuracy-chip"><span>Live Accuracy:</span> <strong class="accuracy-value">${winRate}</strong></div>
  `;

  if (!history.length) {
    tbody.innerHTML = `<tr><td colspan="12" style="color: var(--muted); text-align: center; padding: 20px;">No verified signals logged yet. Signals scoring > 75% are tracked here automatically.</td></tr>`;
    return;
  }

  tbody.innerHTML = history.map(item => {
    const isSelected = selectedIds.has(item.id);
    const itemScore = item.score || 76;
    const scorePillClass = itemScore > 75 ? "table-score-high" : "table-score-mid";
    let badge = `<span class="status-pill status-open">OPEN</span>`;
    if (item.status === "TARGET_HIT") badge = `<span class="status-pill status-target">TARGET HIT</span>`;
    else if (item.status === "STOPLOSS_HIT") badge = `<span class="status-pill status-sl">STOP-LOSS HIT</span>`;

    return `
      <tr class="${isSelected ? "selected-row" : ""}">
        <td>
          <input type="checkbox" ${isSelected ? "checked" : ""} onchange="toggleRowSelection('${item.id}', this.checked)" />
        </td>
        <td>${item.dateStr} <span style="color:var(--muted);font-size:0.78rem;">${item.timeStr}</span></td>
        <td><strong>${item.ticker}</strong> <span style="color:var(--muted);font-size:0.78rem;">(${item.tfLabel})</span></td>
        <td style="color:#c4b5fd;font-size:0.78rem;font-weight:600;">${item.strategyShort || "ADX+VWAP"}</td>
        <td><span class="dir-pill ${item.side === "SHORT" ? "dir-short" : "dir-long"}">${item.side === "SHORT" ? "▼ SHORT" : "▲ LONG"}</span></td>
        <td><span class="table-score-pill ${scorePillClass}">${itemScore}%</span></td>
        <td style="color:var(--accent);">${formatMoney(item.entryPrice)}</td>
        <td style="color:var(--red);">${formatMoney(item.stopLoss)}</td>
        <td style="color:var(--green);">${formatMoney(item.targetPrice)}</td>
        <td><strong>${formatMoney(item.latestPrice)}</strong></td>
        <td>${badge}</td>
        <td style="display:flex; gap:4px;">
          <button class="secondary small" onclick="setManualOutcome('${item.id}', 'OPEN')" title="Reset to Open">↺ Open</button>
          <button class="secondary small" onclick="setManualOutcome('${item.id}', 'TARGET_HIT')" title="Mark Target Hit">✓ Target</button>
          <button class="secondary small" onclick="setManualOutcome('${item.id}', 'STOPLOSS_HIT')" title="Mark Stop-Loss Hit">✕ SL</button>
          <button class="danger small" onclick="deleteSingleHistory('${item.id}')" title="Delete Row">🗑</button>
        </td>
      </tr>
    `;
  }).join("");
}

async function runHighProbScreener() {
  if (isScanning) return;
  isScanning = true;

  const btn = document.getElementById("scanBtn");
  const status = document.getElementById("statusText");
  const modeBadge = document.getElementById("modeBadge");
  const scope = document.getElementById("scopeSelect").value;
  const selectedStrategies = getSelectedLiveStrategies();
  const aiMode = document.getElementById("aiModeSelect").value;
  const hasApiKey = Boolean(document.getElementById("geminiKeyInput").value.trim());
  const autoLog = document.getElementById("autoLogSelect").value === "AUTO";
  const configs = PAIRS_CONFIG[scope];

  btn.disabled = true;
  btn.textContent = "Scanning...";
  status.textContent = `Scanning ${selectedStrategies.length} selected strateg${selectedStrategies.length > 1 ? "ies" : "y"} across live perpetuals...`;

  await updateUsdInrRate();

  const results = [];
  let lastErrorMsg = "";
  for (const cfg of configs) {
    try {
      const [triggerCandles, dailyCandles, exactLivePrice] = await Promise.all([
        fetchBinanceCandles(cfg.symbol, cfg.triggerTf, 120),
        fetchBinanceCandles(cfg.symbol, "1d", 120),
        fetchDeltaIndiaLivePrice(cfg.symbol)
      ]);

      // Evaluate every selected strategy on this pair/timeframe
      for (const strategyId of selectedStrategies) {
        const setup = evaluateLiveCardForStrategy(strategyId, cfg, triggerCandles, dailyCandles, exactLivePrice);

        if (hasApiKey && aiMode === "AUTO_HIGH" && setup.score > 75 && !aiQuotaExhausted) {
          setup.aiAnalysis = await runGeminiCatalystCheck(setup, false);
          applyAiScoreAdjustment(setup);
        }

        if (setup.score > 75) {
          triggerHighConfidenceNotification(setup);
        }

        results.push(setup);
      }
    } catch (err) {
      lastErrorMsg = err.message;
      console.error(err);
    }
  }

  results.sort((a, b) => b.score - a.score);
  currentSetups = results;

  if (autoLog) {
    currentSetups
      .filter(s => s.isActionable)
      .reverse()
      .forEach(s => addSetupToHistory(s));
  }

  await evaluateHistoryOutcomes();

  const validCount = currentSetups.filter(s => s.isActionable).length;
  const activeStratNames = selectedStrategies.map(id => STRATEGY_CATALOG[id]?.shortName || id).join(" + ");
  if (currentSetups.length > 0) {
    modeBadge.className = "pill live-ok";
    modeBadge.textContent = `Feed: ${activeFeedSource} (1 USD = ₹${usdToInrRate.toFixed(2)})`;
    status.textContent = `Scan complete [${activeStratNames}] • ${validCount} alert setup(s) > 75% (${new Date().toLocaleTimeString()})`;
  } else {
    modeBadge.className = "pill live-err";
    modeBadge.textContent = "Feed: Connection Error";
    status.textContent = `Could not reach market feeds (${lastErrorMsg || "network error"}).`;
  }

  renderCards();
  renderHistory();
  btn.disabled = false;
  btn.textContent = "Scan High-Prob Setups";
  isScanning = false;

  const intervalSec = Number(document.getElementById("refreshIntervalSelect").value);
  if (intervalSec > 0) countdownSec = intervalSec;
}

function exportCSV() {
  if (!currentSetups.length) return;
  const headers = ["Pair", "Timeframe", "Strategy", "Signal", "Trend_Bias", "Confidence_Score", "CMP_USD", "Perfect_Entry_75_USD", "Stop_Loss_USD", "Target_USD"];
  const rows = currentSetups.map(s => [
    s.ticker, s.tfLabel, `"${s.strategy}"`, s.side, s.preferredSide, `${s.score}%`,
    s.cmp.toFixed(2), s.perfectEntry75.toFixed(2), s.stopLoss.toFixed(2), s.targetPrice.toFixed(2)
  ].join(","));
  const blob = new Blob([[headers.join(","), ...rows].join("\n")], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `Crypto_MultiStrategy_Setups_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
}

window.addEventListener("DOMContentLoaded", async () => {
  loadPrefs();
  renderHistory();
  await autoSelectBestStrategyOnPageRefresh();
  runHighProbScreener();
  startAutoRefreshLoop();
});
