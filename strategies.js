// ============================================================================
// strategies.js — Pure Quantitative Indicators, Market Regime Detector & 4 Strategies
// ============================================================================

const STRATEGY_CATALOG = {
  CURRENT_HYBRID: {
    id: "CURRENT_HYBRID",
    shortName: "ADX+VWAP / BB Snap",
    label: "1. ADX(≥22)+VWAP / BB Snap (Hybrid)"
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
  SQUEEZE_RUNNER: {
    id: "SQUEEZE_RUNNER",
    shortName: "Squeeze Breakout + Partial Runner",
    label: "4. Squeeze Breakout + Partial Runner (50% @ 1R + 50% @ 2.2R)"
  }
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

function calcRollingVWAP(candles, period = 24) {
  const slice = candles.slice(-period);
  let pvSum = 0;
  let volSum = 0;
  for (const c of slice) {
    const typicalPrice = (c.high + c.low + c.close) / 3;
    pvSum += typicalPrice * (c.volume || 1);
    volSum += (c.volume || 1);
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
// MARKET REGIME ANALYZER (Runs Once When Page Loads / Refreshes)
// ============================================================================
function recommendBestStrategyForMarket(btc4h, eth4h, btc1d, eth1d) {
  const btcCloses4h = btc4h.map(c => c.close);
  const ethCloses4h = eth4h.map(c => c.close);
  const ethCloses1d = eth1d.map(c => c.close);

  const btcAdx = calcADX(btc4h, 14);
  const ethAdx = calcADX(eth4h, 14);
  const avgAdx = (btcAdx + ethAdx) / 2;

  const ethRsi4h = calcRSI(ethCloses4h, 14);
  const ethRsi1d = calcRSI(ethCloses1d, 14);
  const ethEma20_1d = calcEMA(ethCloses1d, 20).slice(-1)[0];
  const ethEma50_1d = calcEMA(ethCloses1d, 50).slice(-1)[0];
  const ethPrice = ethCloses1d[ethCloses1d.length - 1];

  // Check if Bollinger bandwidth is compressed (volatility squeeze condition)
  const ethBb = calcBollinger(ethCloses4h, 20, 2.0);
  const bbWidthPct = ((ethBb.upper - ethBb.lower) / ethBb.middle) * 100;

  // Regime 1: Volatility Compression / Breakout Expansion (Squeeze + Rising ADX)
  if (bbWidthPct < 4.5 && avgAdx >= 20) {
    return {
      strategyId: "SQUEEZE_RUNNER",
      regimeLabel: `Squeeze Expansion (BBW ${bbWidthPct.toFixed(1)}% • ADX ${avgAdx.toFixed(0)})`
    };
  }

  // Regime 2: Oversold / Overbought Range or Macro Downtrend Counter-Bounce (like RSI < 36 or < 1D 50-EMA)
  if (ethRsi1d <= 36 || ethRsi4h <= 35 || (ethPrice < ethEma50_1d && avgAdx < 26)) {
    return {
      strategyId: "BB_RSI_REVERSION",
      regimeLabel: `Oversold/Range Snap (1D RSI ${ethRsi1d.toFixed(0)} • ADX ${avgAdx.toFixed(0)})`
    };
  }

  // Regime 3: Strong Directional Trend (ADX >= 26 & Price aligned with 1D 20/50 EMA)
  if (avgAdx >= 26 && ((ethPrice > ethEma20_1d && ethEma20_1d > ethEma50_1d) || (ethPrice < ethEma20_1d && ethEma20_1d < ethEma50_1d))) {
    return {
      strategyId: "MACD_EMA_TREND",
      regimeLabel: `Strong Trend (ADX ${avgAdx.toFixed(0)} • EMA Aligned)`
    };
  }

  // Regime 4: Mixed / Multi-Timeframe Chop -> Hybrid ADX+VWAP / BB Snap
  return {
    strategyId: "CURRENT_HYBRID",
    regimeLabel: `Mixed Regime (ADX ${avgAdx.toFixed(0)} • Hybrid Filter)`
  };
}

// ============================================================================
// STRATEGY 1: ADX(>=22)+VWAP on 30m / BB Snap on 1H & 4H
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
      partialTakeProfitR: null,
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
    partialTakeProfitR: null,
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

  let trendPts = 0;
  const dailyAligned = preferredSide === "LONG" ? dailyPrice >= dailyEma50 : dailyPrice <= dailyEma50;
  const priceAligned = preferredSide === "LONG" ? cmp > ema50 : cmp < ema50;
  if (priceAligned && dailyAligned) trendPts = 30;
  else if (priceAligned) trendPts = 22;
  else trendPts = 6;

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
    partialTakeProfitR: null,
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

  const range = Math.max(0.0001, last.high - last.low);
  const lowerWick = (Math.min(last.open, last.close) - last.low) / range;
  const upperWick = (last.high - Math.max(last.open, last.close)) / range;
  let wickPts = 0;
  const wickConfirmed = preferredSide === "LONG"
    ? (last.close > last.open || lowerWick >= 0.45) && cmp > prev.low
    : (last.close < last.open || upperWick >= 0.45) && cmp < prev.high;
  if (wickConfirmed) wickPts = 20;
  else wickPts = 6;

  const volPts = volRatio >= 1.25 ? 15 : (volRatio >= 0.95 ? 10 : 4);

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
    partialTakeProfitR: null,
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
// STRATEGY 4 (UPGRADED): Volatility Squeeze Breakout + Partial Runner (50% @ 1.0R + 50% @ 2.2R)
// ============================================================================
function evalStrategySqueezeRunner(triggerCandlesSlice, dailyCandlesSlice) {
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
  const bb = calcBollinger(closes, 20, 2.0);
  const bbPrev = calcBollinger(closes.slice(0, -1), 20, 2.0);

  // Measure volatility squeeze over prior 10 bars
  const priorSlice = triggerCandlesSlice.slice(-12, -1);
  const priorHigh = Math.max(...priorSlice.map(c => c.high));
  const priorLow = Math.min(...priorSlice.map(c => c.low));
  const bbWidthPct = ((bbPrev.upper - bbPrev.lower) / bbPrev.middle) * 100;

  const adx14 = calcADX(triggerCandlesSlice, 14);
  const adxPrev = calcADX(triggerCandlesSlice.slice(0, -2), 14);
  const rsi14 = calcRSI(closes, 14);
  const atr14 = calcATR(triggerCandlesSlice, 14);
  const avgVol20 = calcSMA(volumes.slice(0, -1), 20);
  const volRatio = avgVol20 > 0 ? last.volume / avgVol20 : 1.0;

  // Direction follows 20/50 EMA + breakout side
  const preferredSide = (cmp >= ema20 && ema20 >= ema50 * 0.996) ? "LONG" : "SHORT";

  // Pillar 1: Squeeze Compression + Range Breakout (0–30 pts)
  let breakPts = 0;
  let brokeOut = false;
  const hasSqueeze = bbWidthPct <= 5.5;
  if (preferredSide === "LONG") {
    brokeOut = cmp > priorHigh && cmp > bbPrev.upper * 0.998;
    if (brokeOut && hasSqueeze) breakPts = 30;
    else if (brokeOut) breakPts = 24;
    else if (cmp >= priorHigh * 0.996) breakPts = 14;
  } else {
    brokeOut = cmp < priorLow && cmp < bbPrev.lower * 1.002;
    if (brokeOut && hasSqueeze) breakPts = 30;
    else if (brokeOut) breakPts = 24;
    else if (cmp <= priorLow * 1.004) breakPts = 14;
  }

  // Pillar 2: ADX(14) Trend Expansion (ADX >= 22 & Rising) (0–25 pts)
  let adxPts = 0;
  const adxRising = adx14 >= 22 && adx14 >= adxPrev - 0.5;
  if (adx14 >= 25 && adx14 > adxPrev) adxPts = 25;
  else if (adxRising) adxPts = 20;
  else adxPts = 6;

  // Pillar 3: Institutional Breakout Volume Surge (0–25 pts)
  let volPts = 0;
  if (volRatio >= 1.35) volPts = 25;
  else if (volRatio >= 1.15) volPts = 20;
  else if (volRatio >= 0.95) volPts = 10;
  else volPts = 3;

  // Pillar 4: Dual Trend & Momentum Confirmation (0–20 pts)
  const macroAligned = preferredSide === "LONG" ? (dailyPrice >= dailyEma50 * 0.98 && rsi14 >= 52 && rsi14 <= 74) : (dailyPrice <= dailyEma50 * 1.02 && rsi14 <= 48 && rsi14 >= 26);
  const candleStrong = preferredSide === "LONG" ? (last.close > last.open && last.close > prev.high) : (last.close < last.open && last.close < prev.low);
  let trendPts = (macroAligned ? 12 : 4) + (candleStrong ? 8 : 0);

  let baseScore = Math.min(100, breakPts + adxPts + volPts + trendPts);
  if (!brokeOut || !adxRising) baseScore = Math.min(62, baseScore);

  // Partial Runner Calibration:
  // 2.1x ATR Stop | Locks 50% Profit + Breakeven Stop at +1.0R | Trails remaining 50% to 2.2R
  const atrMult = 2.1;
  const rrMult = 2.20;
  const beTriggerR = 1.00;
  const partialTakeProfitR = 1.00;

  let stopLoss, targetPrice;
  if (preferredSide === "LONG") {
    stopLoss = Math.min(cmp - (atrMult * atr14), ema20 - (0.5 * atr14));
    const risk = Math.max(cmp * 0.004, cmp - stopLoss);
    targetPrice = cmp + (rrMult * risk);
  } else {
    stopLoss = Math.max(cmp + (atrMult * atr14), ema20 + (0.5 * atr14));
    const risk = Math.max(cmp * 0.004, stopLoss - cmp);
    targetPrice = cmp - (rrMult * risk);
  }

  return {
    strategyId: "SQUEEZE_RUNNER",
    strategyName: "Squeeze Breakout + Partial Runner (2.2R)",
    preferredSide,
    baseScore,
    rrMult,
    atrMult,
    beTriggerR,
    partialTakeProfitR,
    cmp,
    stopLoss,
    targetPrice,
    rsi14,
    volRatio,
    emaSeries: ema20Series,
    checks: [
      { label: preferredSide === "LONG" ? "Squeeze High Breakout" : "Squeeze Low Breakdown", pts: `${breakPts}/30`, pass: brokeOut },
      { label: `ADX(14): ${adx14.toFixed(1)} ${adxRising ? "(Rising)" : "(Flat)"}`, pts: `${adxPts}/25`, pass: adxPts >= 20 },
      { label: `Surge Vol (${volRatio.toFixed(2)}×)`, pts: `${volPts}/25`, pass: volPts >= 20 },
      { label: "50% @ 1R + 50% @ 2.2R", pts: `${trendPts}/20`, pass: trendPts >= 16 }
    ],
    activeSummary: `Squeeze ${preferredSide} breakout (${baseScore}%): Volatility compression resolved on ${volRatio.toFixed(2)}× volume with ADX at ${adx14.toFixed(1)}. Locks 50% profit + BE at 1.0R, runners target 2.2R.`,
    waitSummary: `Waiting for volatility squeeze breakout beyond ${preferredSide === "LONG" ? priorHigh.toFixed(2) : priorLow.toFixed(2)} with rising ADX ≥ 22 & ≥ 1.15× volume.`
  };
}

// ============================================================================
// MASTER DISPATCHER CALLED BY LIVE SCANNER & HISTORICAL BACKTESTER
// ============================================================================
function evaluateSelectedStrategy(strategyId, triggerCandlesSlice, dailyCandlesSlice, triggerTf = "4h") {
  switch (strategyId) {
    case "MACD_EMA_TREND":
      return evalStrategyMacdEmaTrend(triggerCandlesSlice, dailyCandlesSlice);
    case "BB_RSI_REVERSION":
      return evalStrategyBbRsiReversion(triggerCandlesSlice);
    case "SQUEEZE_RUNNER":
    case "DONCHIAN_BREAKOUT":
      return evalStrategySqueezeRunner(triggerCandlesSlice, dailyCandlesSlice);
    case "CURRENT_HYBRID":
    default:
      return evalStrategyCurrentHybrid(triggerCandlesSlice, dailyCandlesSlice, triggerTf);
  }
}
