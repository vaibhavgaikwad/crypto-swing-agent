// ============================================================================
// strategies.js — Pure Quantitative Indicators & 4 Selectable Swing Strategies
// ============================================================================

const STRATEGY_CATALOG = {
  CURRENT_HYBRID: {
    id: "CURRENT_HYBRID",
    shortName: "ADX+VWAP / BB Snap",
    label: "1. Current: ADX(≥22)+VWAP / BB Snap (Default)"
  },
  MACD_EMA_TREND: {
    id: "MACD_EMA_TREND",
    shortName: "MACD + 20/50 EMA",
    label: "2. Trend Pullback: MACD + 20/50 EMA (1.60R)"
  },
  BB_RSI_REVERSION: {
    id: "BB_RSI_REVERSION",
    shortName: "BB(2.2) + RSI Extreme",
    label: "3. Rubber-Band Snap: BB(2.2) + RSI Extreme (1.10R)"
  },
  DONCHIAN_BREAKOUT: {
    id: "DONCHIAN_BREAKOUT",
    shortName: "Donchian + ADX Breakout",
    label: "4. Volatility Breakout: 20-Bar Donchian + ADX (1.80R)"
  }
};

// --- Technical Indicator Math Helpers ---
function calcEMA(prices, period) {
  const k = 2 / (period + 1);
  const ema = [prices[0]];
  for (let i = 1; i < prices.length; i++) {
    ema.push(prices[i] * k + ema[i - 1] * (1 - k));
  }
  return ema;
}

function calcSMA(prices, period) {
  const len = Math.min(prices.length, period);
  const slice = prices.slice(-len);
  return slice.reduce((a, b) => a + b, 0) / len;
}

function calcRollingVWAP(candles, period = 24) {
  const slice = candles.slice(-period);
  let pvSum = 0;
  let volSum = 0;
  for (const c of slice) {
    const typicalPrice = (c.high + c.low + c.close) / 3;
    pvSum += typicalPrice * c.volume;
    volSum += c.volume;
  }
  return volSum > 0 ? pvSum / volSum : slice[slice.length - 1].close;
}

function calcMACD(prices, fast = 12, slow = 26, signal = 9) {
  const emaFast = calcEMA(prices, fast);
  const emaSlow = calcEMA(prices, slow);
  const macdLine = emaFast.map((v, i) => v - emaSlow[i]);
  const signalLine = calcEMA(macdLine, signal);
  const hist = macdLine.map((v, i) => v - signalLine[i]);
  return {
    macd: macdLine[macdLine.length - 1],
    signal: signalLine[signalLine.length - 1],
    hist: hist[hist.length - 1],
    prevHist: hist[Math.max(0, hist.length - 2)]
  };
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

function calcBollinger(prices, period = 20, mult = 2.15) {
  const slice = prices.slice(-period);
  const mean = slice.reduce((a, b) => a + b, 0) / slice.length;
  const variance = slice.reduce((acc, p) => acc + Math.pow(p - mean, 2), 0) / slice.length;
  const stdDev = Math.sqrt(variance);
  return { upper: mean + mult * stdDev, middle: mean, lower: mean - mult * stdDev };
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
// STRATEGY 1 (CURRENT — KEPT UNCHANGED): ADX(>=22)+VWAP on 30m / BB Snap on 1H & 4H
// ============================================================================
function evalStrategyCurrentHybrid(triggerCandlesSlice, dailyCandlesSlice, triggerTf = "4h") {
  const dailyCloses = dailyCandlesSlice.map(c => c.close);
  const dailyEma50 = calcEMA(dailyCloses, 50).slice(-1)[0];
  const dailyPrice = dailyCloses[dailyCloses.length - 1];

  const closes = triggerCandlesSlice.map(c => c.close);
  const volumes = triggerCandlesSlice.map(c => c.volume);
  const last = triggerCandlesSlice[triggerCandlesSlice.length - 1];
  const prev = triggerCandlesSlice[triggerCandlesSlice.length - 2];
  const cmp = last.close;

  if (triggerTf === "30m") {
    const ema9 = calcEMA(closes, 9).slice(-1)[0];
    const ema21Series = calcEMA(closes, 21);
    const ema21 = ema21Series[ema21Series.length - 1];
    const ema50 = calcEMA(closes, Math.min(50, closes.length)).slice(-1)[0];
    const vwap24 = calcRollingVWAP(triggerCandlesSlice, 24);
    const adx14 = calcADX(triggerCandlesSlice, 14);
    const rsi14 = calcRSI(closes, 14);
    const atr14 = calcATR(triggerCandlesSlice, 14);
    const avgVol20 = calcSMA(volumes.slice(0, -1), 20);
    const volRatio = avgVol20 > 0 ? last.volume / avgVol20 : 1.0;

    const is30mBullish = (ema21 > ema50) && (cmp >= ema50 * 0.997);
    const is30mBearish = (ema21 < ema50) && (cmp <= ema50 * 1.003);
    const preferredSide = is30mBullish ? "LONG" : (is30mBearish ? "SHORT" : (dailyPrice >= dailyEma50 ? "LONG" : "SHORT"));

    const adxStrong = adx14 >= 22;
    let trendPts = 0;
    let regimeHealthy = false;
    if (preferredSide === "LONG") {
      regimeHealthy = is30mBullish && adxStrong && (cmp >= vwap24 * 0.996);
      if (regimeHealthy && dailyPrice >= dailyEma50) trendPts = 30;
      else if (regimeHealthy) trendPts = 25;
      else if (is30mBullish) trendPts = 12;
    } else {
      regimeHealthy = is30mBearish && adxStrong && (cmp <= vwap24 * 1.004);
      if (regimeHealthy && dailyPrice <= dailyEma50) trendPts = 30;
      else if (regimeHealthy) trendPts = 25;
      else if (is30mBearish) trendPts = 12;
    }

    let bandPts = 0;
    if (preferredSide === "LONG") {
      const pulledIntoZone = (last.low <= Math.max(ema21, vwap24) * 1.0015) && (last.low >= ema50 * 0.994);
      const notChasing = cmp <= ema21 * 1.009;
      if (pulledIntoZone && notChasing) bandPts = 25;
      else if (notChasing && cmp >= ema21 * 0.994) bandPts = 15;
      else bandPts = 4;
    } else {
      const pulledIntoZone = (last.high >= Math.min(ema21, vwap24) * 0.9985) && (last.high <= ema50 * 1.006);
      const notChasing = cmp >= ema21 * 0.991;
      if (pulledIntoZone && notChasing) bandPts = 25;
      else if (notChasing && cmp <= ema21 * 1.006) bandPts = 15;
      else bandPts = 4;
    }

    let rsiPts = 0;
    if (preferredSide === "LONG") {
      if (rsi14 >= 42 && rsi14 <= 56) rsiPts = 25;
      else if (rsi14 >= 36 && rsi14 <= 61) rsiPts = 17;
      else rsiPts = 5;
    } else {
      if (rsi14 >= 44 && rsi14 <= 58) rsiPts = 25;
      else if (rsi14 >= 39 && rsi14 <= 64) rsiPts = 17;
      else rsiPts = 5;
    }

    const candleRange = Math.max(0.0001, last.high - last.low);
    const bodyRatio = Math.abs(last.close - last.open) / candleRange;
    let triggerPts = 0;
    let confirmedCandle = false;
    if (preferredSide === "LONG") {
      confirmedCandle = (last.close > last.open) && (bodyRatio >= 0.42) && (last.close > Math.max(ema9, vwap24)) && (last.close > prev.high);
      if (confirmedCandle) triggerPts += 12;
    } else {
      confirmedCandle = (last.close < last.open) && (bodyRatio >= 0.42) && (last.close < Math.min(ema9, vwap24)) && (last.close < prev.low);
      if (confirmedCandle) triggerPts += 12;
    }
    if (volRatio >= 1.15) triggerPts += 8;
    else if (volRatio >= 0.95) triggerPts += 5;

    let baseScore = Math.min(100, trendPts + bandPts + rsiPts + triggerPts);
    if (!regimeHealthy || !confirmedCandle) baseScore = Math.min(60, baseScore);

    const atrMult = 2.0;
    const rrMult = 1.35;
    const beTriggerR = 0.80;

    let stopLoss, targetPrice;
    if (preferredSide === "LONG") {
      stopLoss = Math.min(cmp - (atrMult * atr14), Math.min(ema21, last.low) - (0.4 * atr14));
      const risk = Math.max(cmp * 0.003, cmp - stopLoss);
      targetPrice = cmp + (rrMult * risk);
    } else {
      stopLoss = Math.max(cmp + (atrMult * atr14), Math.max(ema21, last.high) + (0.4 * atr14));
      const risk = Math.max(cmp * 0.003, stopLoss - cmp);
      targetPrice = cmp - (rrMult * risk);
    }

    return {
      strategyId: "CURRENT_HYBRID",
      strategyName: "30m ADX(≥22) + VWAP Reclaim",
      preferredSide,
      baseScore,
      rrMult,
      atrMult,
      beTriggerR,
      cmp,
      stopLoss,
      targetPrice,
      rsi14,
      volRatio,
      emaSeries: ema21Series,
      checks: [
        { label: `ADX(14): ${adx14.toFixed(1)} ${adxStrong ? "(Trend)" : "(Chop)"}`, pts: `${trendPts}/30`, pass: trendPts >= 25 },
        { label: "21-EMA + VWAP Pullback", pts: `${bandPts}/25`, pass: bandPts >= 20 },
        { label: `Momentum RSI: ${rsi14.toFixed(1)}`, pts: `${rsiPts}/25`, pass: rsiPts >= 17 },
        { label: `Reclaim + Vol (${volRatio.toFixed(2)}×)`, pts: `${triggerPts}/20`, pass: triggerPts >= 15 }
      ],
      activeSummary: `Confirmed 30m ${preferredSide} reclaim (${baseScore}%): ADX(14) at ${adx14.toFixed(1)} confirms trend, price reclaimed VWAP (${vwap24.toFixed(2)}) & 9-EMA with ${volRatio.toFixed(2)}× volume.`,
      waitSummary: adx14 < 22
        ? `30m ADX(14) is ${adx14.toFixed(1)} (< 22 chop filter active) — skipping sideways noise.`
        : `Waiting for pullback into 21-EMA/VWAP followed by a strong-body reclaim candle.`
    };
  }

  // 1H and 4H Current Strategy (BB 2.15 Snap)
  const is1H = triggerTf === "1h";
  const dailyEma100 = calcEMA(dailyCloses, Math.min(100, dailyCloses.length)).slice(-1)[0];
  const dailyRsi = calcRSI(dailyCloses, 14);
  const ema20Series = calcEMA(closes, 20);
  const ema50Local = calcEMA(closes, Math.min(50, closes.length)).slice(-1)[0];
  const bb = calcBollinger(closes, 20, 2.15);
  const rsi14 = calcRSI(closes, 14);
  const atr14 = calcATR(triggerCandlesSlice, 14);
  const avgVol20 = calcSMA(volumes.slice(0, -1), 20);
  const volRatio = avgVol20 > 0 ? last.volume / avgVol20 : 1.0;

  const distToLower = (cmp - bb.lower) / (bb.middle - bb.lower || 1);
  const distToUpper = (bb.upper - cmp) / (bb.upper - bb.middle || 1);
  const preferredSide = distToLower <= distToUpper ? "LONG" : "SHORT";

  let trendPts = 0;
  let regimeHealthy = false;
  if (preferredSide === "LONG") {
    const macroOk = (dailyPrice > dailyEma100) || (dailyRsi >= 44);
    const localOk = !is1H || (cmp >= ema50Local * 0.988);
    regimeHealthy = macroOk && localOk;
    if (dailyPrice > dailyEma50 && cmp >= ema50Local) trendPts = 25;
    else if (regimeHealthy) trendPts = 20;
    else trendPts = 5;
  } else {
    const macroBear = (dailyPrice < dailyEma50) && (dailyRsi <= 54);
    const localBear = !is1H || (cmp <= ema50Local * 1.012);
    regimeHealthy = macroBear && localBear;
    if (regimeHealthy) trendPts = 25;
    else trendPts = 0;
  }

  let bandPts = 0;
  if (preferredSide === "LONG") {
    if (last.low <= bb.lower) bandPts = 30;
    else if (last.low <= bb.lower * 1.004) bandPts = 25;
    else if (distToLower <= 0.22) bandPts = 16;
    else bandPts = Math.max(0, Math.round((1 - distToLower) * 12));
  } else {
    if (last.high >= bb.upper) bandPts = 30;
    else if (last.high >= bb.upper * 0.996) bandPts = 25;
    else if (distToUpper <= 0.22) bandPts = 16;
    else bandPts = Math.max(0, Math.round((1 - distToUpper) * 12));
  }

  let rsiPts = 0;
  if (preferredSide === "LONG") {
    if (rsi14 <= 30) rsiPts = 25;
    else if (rsi14 <= 35) rsiPts = 22;
    else if (rsi14 <= 40) rsiPts = 15;
    else if (rsi14 <= 45) rsiPts = 8;
  } else {
    if (rsi14 >= 70) rsiPts = 25;
    else if (rsi14 >= 65) rsiPts = 22;
    else if (rsi14 >= 60) rsiPts = 15;
    else if (rsi14 >= 55) rsiPts = 8;
  }

  const candleRange = Math.max(0.0001, last.high - last.low);
  const lowerWickRatio = (Math.min(last.open, last.close) - last.low) / candleRange;
  const upperWickRatio = (last.high - Math.max(last.open, last.close)) / candleRange;

  let triggerPts = 0;
  let confirmedReversal = false;
  if (preferredSide === "LONG") {
    confirmedReversal = (last.close > last.open) || (lowerWickRatio >= 0.48 && last.close >= prev.close);
    if (confirmedReversal) triggerPts += 12;
  } else {
    confirmedReversal = (last.close < last.open) || (upperWickRatio >= 0.48 && last.close <= prev.close);
    if (confirmedReversal) triggerPts += 12;
  }
  if (volRatio >= 1.15) triggerPts += 8;
  else if (volRatio >= 0.9) triggerPts += 5;

  let baseScore = Math.min(100, trendPts + bandPts + rsiPts + triggerPts);
  if (!regimeHealthy || !confirmedReversal) baseScore = Math.min(60, baseScore);

  const atrMult = is1H ? 2.1 : 2.3;
  const rrMult = is1H ? 1.45 : 1.15;
  const beTriggerR = 1.05;

  let stopLoss, targetPrice;
  if (preferredSide === "LONG") {
    stopLoss = Math.min(cmp - (atrMult * atr14), last.low - (0.4 * atr14));
    const risk = Math.max(cmp * 0.004, cmp - stopLoss);
    targetPrice = cmp + (rrMult * risk);
  } else {
    stopLoss = Math.max(cmp + (atrMult * atr14), last.high + (0.4 * atr14));
    const risk = Math.max(cmp * 0.004, stopLoss - cmp);
    targetPrice = cmp - (rrMult * risk);
  }

  return {
    strategyId: "CURRENT_HYBRID",
    strategyName: is1H ? "1H BB(2.15) Reversal (1.45R)" : "4H BB(2.15) Snap (1.15R)",
    preferredSide,
    baseScore,
    rrMult,
    atrMult,
    beTriggerR,
    cmp,
    stopLoss,
    targetPrice,
    rsi14,
    volRatio,
    emaSeries: ema20Series,
    checks: [
      { label: regimeHealthy ? `Dual Trend OK (${preferredSide})` : "Trend Regime Blocks Trade", pts: `${trendPts}/25`, pass: trendPts >= 20 },
      { label: preferredSide === "LONG" ? "Lower BB(2.15) Stretch" : "Upper BB(2.15) Stretch", pts: `${bandPts}/30`, pass: bandPts >= 24 },
      { label: `RSI(14): ${rsi14.toFixed(1)}`, pts: `${rsiPts}/25`, pass: rsiPts >= 20 },
      { label: `Reversal + Vol (${volRatio.toFixed(2)}×)`, pts: `${triggerPts}/20`, pass: triggerPts >= 15 }
    ],
    activeSummary: `Confirmed ${preferredSide} snap (${baseScore}%): Stretched into outer BB(2.15) band with RSI at ${rsi14.toFixed(1)} and confirmed reversal candle.`,
    waitSummary: `Waiting for ${preferredSide === "LONG" ? "lower BB(2.15) pierce with RSI ≤ 35" : "upper BB(2.15) spike with RSI ≥ 65"} + reversal candle.`
  };
}

// ============================================================================
// STRATEGY 2: MACD Momentum Turn + 20/50 EMA Trend Pullback (1.60R)
// ============================================================================
function evalStrategyMacdEmaTrend(triggerCandlesSlice, dailyCandlesSlice) {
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
  const ema50 = calcEMA(closes, Math.min(50, closes.length)).slice(-1)[0];
  const macdObj = calcMACD(closes, 12, 26, 9);
  const rsi14 = calcRSI(closes, 14);
  const atr14 = calcATR(triggerCandlesSlice, 14);
  const avgVol20 = calcSMA(volumes.slice(0, -1), 20);
  const volRatio = avgVol20 > 0 ? last.volume / avgVol20 : 1.0;

  const isBullTrend = ema20 > ema50;
  const preferredSide = isBullTrend ? "LONG" : "SHORT";

  // Pillar 1: 20/50 EMA + 1D Trend Alignment (0–30 pts)
  let trendPts = 0;
  const dailyAligned = preferredSide === "LONG" ? dailyPrice >= dailyEma50 : dailyPrice <= dailyEma50;
  const priceAligned = preferredSide === "LONG" ? cmp > ema50 : cmp < ema50;
  if (priceAligned && dailyAligned) trendPts = 30;
  else if (priceAligned) trendPts = 22;
  else trendPts = 6;

  // Pillar 2: Pullback into 20-EMA Value Zone (0–25 pts)
  let zonePts = 0;
  if (preferredSide === "LONG") {
    const touched20 = last.low <= ema20 * 1.003 && cmp >= ema20 * 0.992;
    if (touched20) zonePts = 25;
    else if (Math.abs(cmp - ema20) / ema20 <= 0.012) zonePts = 16;
    else zonePts = 5;
  } else {
    const touched20 = last.high >= ema20 * 0.997 && cmp <= ema20 * 1.008;
    if (touched20) zonePts = 25;
    else if (Math.abs(cmp - ema20) / ema20 <= 0.012) zonePts = 16;
    else zonePts = 5;
  }

  // Pillar 3: MACD Histogram Momentum Turn (0–25 pts)
  let macdPts = 0;
  let macdTurned = false;
  if (preferredSide === "LONG") {
    macdTurned = macdObj.hist > macdObj.prevHist && (macdObj.hist > 0 || macdObj.prevHist < 0);
    if (macdTurned && macdObj.hist > 0) macdPts = 25;
    else if (macdTurned) macdPts = 19;
    else macdPts = 6;
  } else {
    macdTurned = macdObj.hist < macdObj.prevHist && (macdObj.hist < 0 || macdObj.prevHist > 0);
    if (macdTurned && macdObj.hist < 0) macdPts = 25;
    else if (macdTurned) macdPts = 19;
    else macdPts = 6;
  }

  // Pillar 4: Candle Confirmation + Volume (0–20 pts)
  let triggerPts = 0;
  const candleOk = preferredSide === "LONG" ? (last.close > last.open && last.close > prev.close) : (last.close < last.open && last.close < prev.close);
  if (candleOk) triggerPts += 12;
  if (volRatio >= 1.1) triggerPts += 8;
  else if (volRatio >= 0.85) triggerPts += 4;

  let baseScore = Math.min(100, trendPts + zonePts + macdPts + triggerPts);
  if (!priceAligned || !candleOk) baseScore = Math.min(62, baseScore);

  const atrMult = 2.0;
  const rrMult = 1.60;
  const beTriggerR = 1.0;

  let stopLoss, targetPrice;
  if (preferredSide === "LONG") {
    stopLoss = Math.min(cmp - (atrMult * atr14), ema50 - (0.3 * atr14));
    const risk = Math.max(cmp * 0.004, cmp - stopLoss);
    targetPrice = cmp + (rrMult * risk);
  } else {
    stopLoss = Math.max(cmp + (atrMult * atr14), ema50 + (0.3 * atr14));
    const risk = Math.max(cmp * 0.004, stopLoss - cmp);
    targetPrice = cmp - (rrMult * risk);
  }

  return {
    strategyId: "MACD_EMA_TREND",
    strategyName: "MACD + 20/50 EMA Pullback (1.60R)",
    preferredSide,
    baseScore,
    rrMult,
    atrMult,
    beTriggerR,
    cmp,
    stopLoss,
    targetPrice,
    rsi14,
    volRatio,
    emaSeries: ema20Series,
    checks: [
      { label: `20/50 EMA + 1D (${preferredSide})`, pts: `${trendPts}/30`, pass: trendPts >= 22 },
      { label: "20-EMA Pullback Touch", pts: `${zonePts}/25`, pass: zonePts >= 20 },
      { label: `MACD Hist Turn (${macdObj.hist.toFixed(2)})`, pts: `${macdPts}/25`, pass: macdPts >= 19 },
      { label: `Candle + Vol (${volRatio.toFixed(2)}×)`, pts: `${triggerPts}/20`, pass: triggerPts >= 15 }
    ],
    activeSummary: `MACD + 20-EMA ${preferredSide} continuation (${baseScore}%): Trend aligned above/below 50-EMA with fresh MACD momentum turn and ${volRatio.toFixed(2)}× volume.`,
    waitSummary: `Waiting for pullback to 20-EMA followed by a positive/negative MACD histogram turn.`
  };
}

// ============================================================================
// STRATEGY 3: Pure Rubber-Band Snap — BB(20, 2.2) + RSI(14) Extreme (1.10R)
// ============================================================================
function evalStrategyBbRsiReversion(triggerCandlesSlice) {
  const closes = triggerCandlesSlice.map(c => c.close);
  const volumes = triggerCandlesSlice.map(c => c.volume);
  const last = triggerCandlesSlice[triggerCandlesSlice.length - 1];
  const prev = triggerCandlesSlice[triggerCandlesSlice.length - 2];
  const cmp = last.close;

  const ema20Series = calcEMA(closes, 20);
  const bb = calcBollinger(closes, 20, 2.2);
  const rsi14 = calcRSI(closes, 14);
  const atr14 = calcATR(triggerCandlesSlice, 14);
  const avgVol20 = calcSMA(volumes.slice(0, -1), 20);
  const volRatio = avgVol20 > 0 ? last.volume / avgVol20 : 1.0;

  const distToLower = (cmp - bb.lower) / (bb.middle - bb.lower || 1);
  const distToUpper = (bb.upper - cmp) / (bb.upper - bb.middle || 1);
  const preferredSide = distToLower <= distToUpper ? "LONG" : "SHORT";

  // Pillar 1: Outer Bollinger(2.2) Band Pierce (0–35 pts)
  let bandPts = 0;
  if (preferredSide === "LONG") {
    if (last.low < bb.lower && cmp >= bb.lower * 0.995) bandPts = 35;
    else if (last.low <= bb.lower * 1.003) bandPts = 26;
    else bandPts = Math.max(0, Math.round((1 - distToLower) * 14));
  } else {
    if (last.high > bb.upper && cmp <= bb.upper * 1.005) bandPts = 35;
    else if (last.high >= bb.upper * 0.997) bandPts = 26;
    else bandPts = Math.max(0, Math.round((1 - distToUpper) * 14));
  }

  // Pillar 2: RSI(14) Deep Exhaustion (0–30 pts)
  let rsiPts = 0;
  if (preferredSide === "LONG") {
    if (rsi14 <= 28) rsiPts = 30;
    else if (rsi14 <= 33) rsiPts = 25;
    else if (rsi14 <= 38) rsiPts = 16;
    else rsiPts = 4;
  } else {
    if (rsi14 >= 72) rsiPts = 30;
    else if (rsi14 >= 67) rsiPts = 25;
    else if (rsi14 >= 62) rsiPts = 16;
    else rsiPts = 4;
  }

  // Pillar 3: Rejection Wick Snap Back Inside Band (0–20 pts)
  const range = Math.max(0.0001, last.high - last.low);
  const lowerWick = (Math.min(last.open, last.close) - last.low) / range;
  const upperWick = (last.high - Math.max(last.open, last.close)) / range;
  let wickPts = 0;
  const wickConfirmed = preferredSide === "LONG"
    ? (last.close > last.open || lowerWick >= 0.45) && cmp > prev.low
    : (last.close < last.open || upperWick >= 0.45) && cmp < prev.high;
  if (wickConfirmed) wickPts = 20;
  else wickPts = 6;

  // Pillar 4: Exhaustion Volume Climax (0–15 pts)
  let volPts = volRatio >= 1.25 ? 15 : (volRatio >= 0.95 ? 10 : 4);

  let baseScore = Math.min(100, bandPts + rsiPts + wickPts + volPts);
  if (!wickConfirmed) baseScore = Math.min(62, baseScore);

  const atrMult = 2.3;
  const rrMult = 1.10;
  const beTriggerR = 0.75;

  let stopLoss, targetPrice;
  if (preferredSide === "LONG") {
    stopLoss = Math.min(cmp - (atrMult * atr14), last.low - (0.5 * atr14));
    const risk = Math.max(cmp * 0.004, cmp - stopLoss);
    targetPrice = cmp + (rrMult * risk);
  } else {
    stopLoss = Math.max(cmp + (atrMult * atr14), last.high + (0.5 * atr14));
    const risk = Math.max(cmp * 0.004, stopLoss - cmp);
    targetPrice = cmp - (rrMult * risk);
  }

  return {
    strategyId: "BB_RSI_REVERSION",
    strategyName: "BB(2.2) + RSI Extreme Snap (1.10R)",
    preferredSide,
    baseScore,
    rrMult,
    atrMult,
    beTriggerR,
    cmp,
    stopLoss,
    targetPrice,
    rsi14,
    volRatio,
    emaSeries: ema20Series,
    checks: [
      { label: preferredSide === "LONG" ? "Lower BB(2.2) Pierce" : "Upper BB(2.2) Pierce", pts: `${bandPts}/35`, pass: bandPts >= 26 },
      { label: `Extreme RSI: ${rsi14.toFixed(1)}`, pts: `${rsiPts}/30`, pass: rsiPts >= 25 },
      { label: "Rejection Wick Snap", pts: `${wickPts}/20`, pass: wickPts >= 20 },
      { label: `Climax Vol (${volRatio.toFixed(2)}×)`, pts: `${volPts}/15`, pass: volPts >= 10 }
    ],
    activeSummary: `Rubber-Band ${preferredSide} snap (${baseScore}%): Extreme BB(2.2) pierce with RSI at ${rsi14.toFixed(1)} and rejection wick targeting mid-band.`,
    waitSummary: `Waiting for deep outer Bollinger(2.2) pierce with RSI ≤ 33 or ≥ 67.`
  };
}

// ============================================================================
// STRATEGY 4: 20-Bar Donchian Channel Volatility Breakout + ADX (1.80R)
// ============================================================================
function evalStrategyDonchianBreakout(triggerCandlesSlice, dailyCandlesSlice) {
  const dailyCloses = dailyCandlesSlice.map(c => c.close);
  const dailyEma50 = calcEMA(dailyCloses, 50).slice(-1)[0];
  const dailyPrice = dailyCloses[dailyCloses.length - 1];

  const closes = triggerCandlesSlice.map(c => c.close);
  const volumes = triggerCandlesSlice.map(c => c.volume);
  const last = triggerCandlesSlice[triggerCandlesSlice.length - 1];
  const prior20 = triggerCandlesSlice.slice(-21, -1);
  const cmp = last.close;

  const ema20Series = calcEMA(closes, 20);
  const highest20 = Math.max(...prior20.map(c => c.high));
  const lowest20 = Math.min(...prior20.map(c => c.low));
  const midChannel = (highest20 + lowest20) / 2;

  const adx14 = calcADX(triggerCandlesSlice, 14);
  const rsi14 = calcRSI(closes, 14);
  const atr14 = calcATR(triggerCandlesSlice, 14);
  const avgVol20 = calcSMA(volumes.slice(0, -1), 20);
  const volRatio = avgVol20 > 0 ? last.volume / avgVol20 : 1.0;

  const preferredSide = cmp >= midChannel ? "LONG" : "SHORT";

  // Pillar 1: 20-Bar Channel Breakout Close (0–35 pts)
  let breakPts = 0;
  let brokeOut = false;
  if (preferredSide === "LONG") {
    brokeOut = cmp > highest20;
    if (brokeOut) breakPts = 35;
    else if (cmp >= highest20 * 0.996) breakPts = 22;
    else breakPts = 5;
  } else {
    brokeOut = cmp < lowest20;
    if (brokeOut) breakPts = 35;
    else if (cmp <= lowest20 * 1.004) breakPts = 22;
    else breakPts = 5;
  }

  // Pillar 2: ADX(14) Trend Expansion Strength (0–25 pts)
  let adxPts = adx14 >= 25 ? 25 : (adx14 >= 20 ? 18 : 6);

  // Pillar 3: Breakout Volume Expansion (0–25 pts)
  let volPts = volRatio >= 1.35 ? 25 : (volRatio >= 1.1 ? 18 : 5);

  // Pillar 4: 1D Macro Trend Alignment (0–15 pts)
  const macroAligned = preferredSide === "LONG" ? dailyPrice >= dailyEma50 : dailyPrice <= dailyEma50;
  let macroPts = macroAligned ? 15 : 5;

  let baseScore = Math.min(100, breakPts + adxPts + volPts + macroPts);
  if (!brokeOut) baseScore = Math.min(60, baseScore);

  const atrMult = 2.0;
  const rrMult = 1.80;
  const beTriggerR = 1.10;

  let stopLoss, targetPrice;
  if (preferredSide === "LONG") {
    stopLoss = cmp - (atrMult * atr14);
    const risk = Math.max(cmp * 0.004, cmp - stopLoss);
    targetPrice = cmp + (rrMult * risk);
  } else {
    stopLoss = cmp + (atrMult * atr14);
    const risk = Math.max(cmp * 0.004, stopLoss - cmp);
    targetPrice = cmp - (rrMult * risk);
  }

  return {
    strategyId: "DONCHIAN_BREAKOUT",
    strategyName: "20-Bar Donchian Breakout (1.80R)",
    preferredSide,
    baseScore,
    rrMult,
    atrMult,
    beTriggerR,
    cmp,
    stopLoss,
    targetPrice,
    rsi14,
    volRatio,
    emaSeries: ema20Series,
    checks: [
      { label: preferredSide === "LONG" ? "20-Bar High Breakout" : "20-Bar Low Breakdown", pts: `${breakPts}/35`, pass: brokeOut },
      { label: `ADX(14): ${adx14.toFixed(1)}`, pts: `${adxPts}/25`, pass: adxPts >= 18 },
      { label: `Breakout Vol (${volRatio.toFixed(2)}×)`, pts: `${volPts}/25`, pass: volPts >= 18 },
      { label: "1D Macro Alignment", pts: `${macroPts}/15`, pass: macroAligned }
    ],
    activeSummary: `Donchian 20-bar ${preferredSide} breakout (${baseScore}%): Cleared channel boundary on ${volRatio.toFixed(2)}× volume with ADX at ${adx14.toFixed(1)} targeting 1.80R.`,
    waitSummary: `Waiting for decisive close beyond the 20-bar Donchian channel (${preferredSide === "LONG" ? highest20.toFixed(2) : lowest20.toFixed(2)}) with volume surge.`
  };
}

// ============================================================================
// MASTER DISPATCHER CALLED BY LIVE SCANNER & HISTORICAL BACKTESTER
// ============================================================================
function evaluateSelectedStrategy(strategyId, triggerCandlesSlice, dailyCandlesSlice, triggerTf = "4h") {
  switch (strategyId) {
    case "MACD_EMA_TREND":
      return evalStrategyMacdEmaTrend(triggerCandlesSlice, dailyCandlesSlice, triggerTf);
    case "BB_RSI_REVERSION":
      return evalStrategyBbRsiReversion(triggerCandlesSlice, dailyCandlesSlice, triggerTf);
    case "DONCHIAN_BREAKOUT":
      return evalStrategyDonchianBreakout(triggerCandlesSlice, dailyCandlesSlice, triggerTf);
    case "CURRENT_HYBRID":
    default:
      return evalStrategyCurrentHybrid(triggerCandlesSlice, dailyCandlesSlice, triggerTf);
  }
}
