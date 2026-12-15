// ============================================================================
// strategies.js — Quantitative Trend + Pullback/Breakout Strategy (1.5R Target)
// ============================================================================

const STRATEGY_INFO = {
  id: "QUANT_REGIME_V2",
  shortName: "Quant Trend + Pullback (1.5R)",
  label: "Quant Trend + Pullback/Breakout (1.5R Target • ATR Stop)"
};

// --- Technical Indicator Math Helpers ---
function calcEMA(prices, period) {
  if (!prices || !prices.length) return [0];
  const k = 2 / (period + 1);
  const ema = [prices[0]];
  for (let i = 1; i < prices.length; i++) {
    ema.push(prices[i] * k + ema[i - 1] * (1 - k));
  }
  return ema;
}

function calcSMA(prices, period) {
  if (!prices || !prices.length) return 0;
  const len = Math.min(prices.length, period);
  const slice = prices.slice(-len);
  return slice.reduce((a, b) => a + b, 0) / len;
}

function calcADX(candles, period = 14) {
  if (candles.length < period * 2) return 20;
  const trs = [], plusDM = [], minusDM = [];
  for (let i = 1; i < candles.length; i++) {
    const curr = candles[i], prev = candles[i - 1];
    const tr = Math.max(curr.high - curr.low, Math.abs(curr.high - prev.close), Math.abs(curr.low - prev.close));
    const upMove = curr.high - prev.high;
    const downMove = prev.low - curr.low;
    trs.push(tr);
    plusDM.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDM.push(downMove > upMove && downMove > 0 ? downMove : 0);
  }
  let smoothTR = trs.slice(0, period).reduce((a, b) => a + b, 0);
  let smoothPlus = plusDM.slice(0, period).reduce((a, b) => a + b, 0);
  let smoothMinus = minusDM.slice(0, period).reduce((a, b) => a + b, 0);
  const dxList = [];

  for (let i = period; i < trs.length; i++) {
    smoothTR = smoothTR - (smoothTR / period) + trs[i];
    smoothPlus = smoothPlus - (smoothPlus / period) + plusDM[i];
    smoothMinus = smoothMinus - (smoothMinus / period) + minusDM[i];
    const pDI = smoothTR > 0 ? (smoothPlus / smoothTR) * 100 : 0;
    const mDI = smoothTR > 0 ? (smoothMinus / smoothTR) * 100 : 0;
    const diSum = pDI + mDI;
    const dx = diSum > 0 ? (Math.abs(pDI - mDI) / diSum) * 100 : 0;
    dxList.push(dx);
  }
  if (dxList.length < period) return 20;
  let adx = dxList.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < dxList.length; i++) {
    adx = ((adx * (period - 1)) + dxList[i]) / period;
  }
  return adx;
}

function calcRSI(prices, period = 14) {
  if (prices.length <= period) return 50;
  let gains = 0, losses = 0;
  for (let i = prices.length - period; i < prices.length; i++) {
    const diff = prices[i] - prices[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  if (losses === 0) return 75;
  const rs = (gains / period) / (losses / period);
  return 100 - (100 / (1 + rs));
}

function calcATR(candles, period = 14) {
  if (candles.length <= period) return candles[candles.length - 1].close * 0.02;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const h = candles[i].high, l = candles[i].low, pc = candles[i - 1].close;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  const recent = trs.slice(-period);
  return recent.reduce((a, b) => a + b, 0) / period;
}

// ============================================================================
// QUANTITATIVE STRATEGY ENGINE: Multi-Timeframe Trend + Pullback/Breakout (1.5R)
// ============================================================================
function evaluateCoreStrategy(triggerCandlesSlice, dailyCandlesSlice, triggerTf = "1h") {
  const dailyCloses = dailyCandlesSlice.map(c => c.close);
  const dailyEma50 = calcEMA(dailyCloses, 50).slice(-1)[0];
  const dailyPrice = dailyCloses[dailyCloses.length - 1];

  const closes = triggerCandlesSlice.map(c => c.close);
  const volumes = triggerCandlesSlice.map(c => c.volume);
  const last = triggerCandlesSlice[triggerCandlesSlice.length - 1];
  const prev = triggerCandlesSlice[triggerCandlesSlice.length - 2];
  const cmp = last.close;

  const ema20Series = calcEMA(closes, 20);
  const ema20 = ema20Series[ema20Series.length - 1];
  const ema20Prev3 = ema20Series[Math.max(0, ema20Series.length - 4)];
  const ema50 = calcEMA(closes, Math.min(50, closes.length)).slice(-1)[0];

  const adx14 = calcADX(triggerCandlesSlice, 14);
  const rsi14 = calcRSI(closes, 14);
  const atr14 = calcATR(triggerCandlesSlice, 14);
  const avgVol20 = calcSMA(volumes.slice(0, -1), 20);
  const volRatio = avgVol20 > 0 ? last.volume / avgVol20 : 1.0;

  const lookback = triggerTf === "30m" ? 12 : (triggerTf === "1h" ? 14 : 16);
  const priorBars = triggerCandlesSlice.slice(-(lookback + 1), -1);
  const swingHigh = Math.max(...priorBars.map(c => c.high));
  const swingLow = Math.min(...priorBars.map(c => c.low));

  const bullTrend = (ema20 > ema50) && (ema20 >= ema20Prev3 * 0.998) && (cmp > ema50 * 0.997);
  const bearTrend = (ema20 < ema50) && (ema20 <= ema20Prev3 * 1.002) && (cmp < ema50 * 1.003);
  const preferredSide = bullTrend ? "LONG" : (bearTrend ? "SHORT" : (cmp >= ema50 ? "LONG" : "SHORT"));

  // 1. Trend & Daily Regime Alignment (35 pts)
  let trendPts = 0;
  let regimeOk = false;
  if (preferredSide === "LONG") {
    regimeOk = bullTrend && (dailyPrice >= dailyEma50 * 0.96);
    if (bullTrend && dailyPrice >= dailyEma50) trendPts = 35;
    else if (regimeOk) trendPts = 26;
    else if (ema20 > ema50) trendPts = 12;
  } else {
    regimeOk = bearTrend && (dailyPrice <= dailyEma50 * 1.04);
    if (bearTrend && dailyPrice <= dailyEma50) trendPts = 35;
    else if (regimeOk) trendPts = 26;
    else if (ema20 < ema50) trendPts = 12;
  }

  // 2. ADX(14) Trend Strength Filter (20 pts)
  const adxStrong = adx14 >= 22;
  const adxPts = adx14 >= 26 ? 20 : (adxStrong ? 16 : 5);

  // 3. Pullback to 20-EMA or Confirmed Swing Breakout + RSI Continuation Zone (25 pts)
  const pullbackLong = (last.low <= ema20 * 1.003) && (cmp > ema20) && (last.close > last.open);
  const breakoutLong = (cmp > swingHigh) && (last.close > last.open) && (last.close > prev.high);

  const pullbackShort = (last.high >= ema20 * 0.997) && (cmp < ema20) && (last.close < last.open);
  const breakoutShort = (cmp < swingLow) && (last.close < last.open) && (last.close < prev.low);

  const validEntryMove = preferredSide === "LONG"
    ? (pullbackLong || breakoutLong)
    : (pullbackShort || breakoutShort);

  const rsiGood = preferredSide === "LONG"
    ? (rsi14 >= 44 && rsi14 <= 68)
    : (rsi14 >= 32 && rsi14 <= 56);

  let timingPts = 0;
  if (validEntryMove && rsiGood) timingPts = 25;
  else if (validEntryMove || rsiGood) timingPts = 14;
  else timingPts = 4;

  // 4. Candle Body & Volume Confirmation (20 pts)
  const candleRange = Math.max(0.0001, last.high - last.low);
  const bodyRatio = Math.abs(last.close - last.open) / candleRange;
  let confPts = 0;
  if (bodyRatio >= 0.45) confPts += 10;
  else if (bodyRatio >= 0.32) confPts += 6;
  if (volRatio >= 1.15) confPts += 10;
  else if (volRatio >= 0.9) confPts += 6;

  let baseScore = Math.min(100, trendPts + adxPts + timingPts + confPts);
  if (!regimeOk || !adxStrong || !validEntryMove) {
    baseScore = Math.min(62, baseScore);
  }

  // Calibrated Stop-Loss (ATR-based with timeframe noise floor) + 1.5R Target
  const tfConfig = {
    "30m": { atrMult: 1.7, rrMult: 1.5, minStopPct: 0.007 },
    "1h":  { atrMult: 2.0, rrMult: 1.5, minStopPct: 0.014 },
    "4h":  { atrMult: 2.2, rrMult: 1.5, minStopPct: 0.028 }
  }[triggerTf] || { atrMult: 2.0, rrMult: 1.5, minStopPct: 0.014 };

  const calcLevels = (entryPx) => {
    const riskDist = Math.max(tfConfig.atrMult * atr14, entryPx * tfConfig.minStopPct);
    const rewardDist = riskDist * tfConfig.rrMult;
    return preferredSide === "LONG"
      ? { stopLoss: entryPx - riskDist, targetPrice: entryPx + rewardDist }
      : { stopLoss: entryPx + riskDist, targetPrice: entryPx - rewardDist };
  };

  const liveLevels = calcLevels(cmp);
  const perfectEntry75 = baseScore > 75
    ? cmp
    : Number((preferredSide === "LONG" ? ema20 * 1.0005 : ema20 * 0.9995).toFixed(4));
  const perfectEntryNote = preferredSide === "LONG"
    ? `20-EMA pullback/reclaim near ${ema20.toFixed(2)}`
    : `20-EMA pullback/rejection near ${ema20.toFixed(2)}`;
  const perfectLevels = calcLevels(perfectEntry75);
  const targetPctLabel = (Math.abs((liveLevels.targetPrice - cmp) / cmp) * 100).toFixed(1);

  return {
    strategyId: STRATEGY_INFO.id,
    strategyName: `${triggerTf.toUpperCase()} Quant Trend + 1.5R`,
    preferredSide,
    baseScore,
    rrMult: tfConfig.rrMult,
    atrMult: tfConfig.atrMult,
    minTargetPctLabel: targetPctLabel,
    cmp,
    stopLoss: liveLevels.stopLoss,
    targetPrice: liveLevels.targetPrice,
    perfectEntry75,
    perfectStop75: perfectLevels.stopLoss,
    perfectTarget75: perfectLevels.targetPrice,
    perfectEntryNote,
    rsi14,
    volRatio,
    emaSeries: ema20Series,
    checks: [
      { label: `Trend + 1D Regime (${preferredSide})`, pts: `${trendPts}/35`, pass: trendPts >= 26 },
      { label: `ADX(14): ${adx14.toFixed(1)} (≥22)`, pts: `${adxPts}/20`, pass: adxStrong },
      { label: `EMA20/Breakout + RSI(${rsi14.toFixed(0)})`, pts: `${timingPts}/25`, pass: timingPts >= 20 },
      { label: `Body + Vol (${volRatio.toFixed(2)}×)`, pts: `${confPts}/20`, pass: confPts >= 14 }
    ],
    activeSummary: `Quant ${preferredSide} setup (${baseScore}%): Trend & ADX(${adx14.toFixed(1)}) aligned with ${tfConfig.atrMult}× ATR stop and ${tfConfig.rrMult}R target (+${targetPctLabel}%).`,
    waitSummary: adx14 < 22
      ? `ADX(14) is ${adx14.toFixed(1)} (< 22) — filtering out sideways chop.`
      : `Waiting for ${perfectEntryNote} with momentum confirmation.`
  };
}
