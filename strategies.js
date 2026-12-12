// ============================================================================
// strategies.js — Timeframe-Calibrated ADX(>=22)+VWAP / BB Snap (Strict 2:1 R:R)
// ============================================================================

const STRATEGY_INFO = {
  id: "CURRENT_HYBRID",
  shortName: "ADX(≥22)+VWAP / BB Snap",
  label: "ADX(≥22)+VWAP / BB Snap (Timeframe-Calibrated 2:1 R:R)"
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

// --- Timeframe-Calibrated 2:1 Reward-to-Risk Calculator ---
// 30m: min 1.8% target / 0.9% SL | 1H: min 3.6% target / 1.8% SL | 4H: min 8.0% target / 4.0% SL
function computeCalibrated2to1Levels(entryPrice, side, atr14, atrMult, triggerTf) {
  const minStopByTf = {
    "30m": 0.009, // 0.9% min stop -> 1.8% min target (2:1)
    "1h": 0.018,  // 1.8% min stop -> 3.6% min target (2:1)
    "4h": 0.040   // 4.0% min stop -> 8.0% min target (2:1)
  };
  const minStopPct = minStopByTf[triggerTf] || 0.018;
  const RR_RATIO = 2.0;

  const atrRiskDist = atrMult * atr14;
  const riskDist = Math.max(atrRiskDist, entryPrice * minStopPct);
  const rewardDist = riskDist * RR_RATIO;
  const minTargetPctLabel = (minStopPct * RR_RATIO * 100).toFixed(1);

  if (side === "LONG") {
    return {
      stopLoss: entryPrice - riskDist,
      targetPrice: entryPrice + rewardDist,
      minTargetPctLabel
    };
  }
  return {
    stopLoss: entryPrice + riskDist,
    targetPrice: entryPrice - rewardDist,
    minTargetPctLabel
  };
}

// ============================================================================
// CORE STRATEGY: ADX(>=22)+VWAP+EMA Slope on 30m / BB Snap on 1H & 4H
// ============================================================================
function evaluateCoreStrategy(triggerCandlesSlice, dailyCandlesSlice, triggerTf = "4h") {
  const dailyCloses = dailyCandlesSlice.map(c => c.close);
  const dailyEma50 = calcEMA(dailyCloses, 50).slice(-1)[0];
  const dailyPrice = dailyCloses[dailyCloses.length - 1];

  const closes = triggerCandlesSlice.map(c => c.close);
  const volumes = triggerCandlesSlice.map(c => c.volume);
  const last = triggerCandlesSlice[triggerCandlesSlice.length - 1];
  const prev = triggerCandlesSlice[triggerCandlesSlice.length - 2];
  const cmp = last.close;
  const rrMult = 2.0;

  if (triggerTf === "30m") {
    const ema9 = calcEMA(closes, 9).slice(-1)[0];
    const ema21Series = calcEMA(closes, 21);
    const ema21 = ema21Series[ema21Series.length - 1];
    const ema21Prev3 = ema21Series[Math.max(0, ema21Series.length - 4)];
    const ema50 = calcEMA(closes, Math.min(50, closes.length)).slice(-1)[0];
    const vwap24 = calcRollingVWAP(triggerCandlesSlice, 24);
    const adx14 = calcADX(triggerCandlesSlice, 14);
    const rsi14 = calcRSI(closes, 14);
    const atr14 = calcATR(triggerCandlesSlice, 14);
    const avgVol20 = calcSMA(volumes.slice(0, -1), 20);
    const volRatio = avgVol20 > 0 ? last.volume / avgVol20 : 1.0;

    // Require 21-EMA to actively slope in trade direction (eliminates flat chop)
    const is30mBullish = (ema21 > ema50) && (ema21 > ema21Prev3) && (cmp >= ema50 * 0.998);
    const is30mBearish = (ema21 < ema50) && (ema21 < ema21Prev3) && (cmp <= ema50 * 1.002);
    const preferredSide = is30mBullish ? "LONG" : (is30mBearish ? "SHORT" : (dailyPrice >= dailyEma50 ? "LONG" : "SHORT"));

    const adxStrong = adx14 >= 22;
    let trendPts = 0;
    let regimeHealthy = false;
    if (preferredSide === "LONG") {
      regimeHealthy = is30mBullish && adxStrong && (cmp >= vwap24 * 0.997);
      if (regimeHealthy && dailyPrice >= dailyEma50) trendPts = 30;
      else if (regimeHealthy) trendPts = 25;
      else if (is30mBullish) trendPts = 12;
    } else {
      regimeHealthy = is30mBearish && adxStrong && (cmp <= vwap24 * 1.003);
      if (regimeHealthy && dailyPrice <= dailyEma50) trendPts = 30;
      else if (regimeHealthy) trendPts = 25;
      else if (is30mBearish) trendPts = 12;
    }

    let bandPts = 0;
    if (preferredSide === "LONG") {
      const pulledIntoZone = (last.low <= Math.max(ema21, vwap24) * 1.0012) && (last.low >= ema50 * 0.995);
      const notChasing = cmp <= ema21 * 1.007;
      if (pulledIntoZone && notChasing) bandPts = 25;
      else if (notChasing && cmp >= ema21 * 0.994) bandPts = 15;
      else bandPts = 4;
    } else {
      const pulledIntoZone = (last.high >= Math.min(ema21, vwap24) * 0.9988) && (last.high <= ema50 * 1.005);
      const notChasing = cmp >= ema21 * 0.993;
      if (pulledIntoZone && notChasing) bandPts = 25;
      else if (notChasing && cmp <= ema21 * 1.006) bandPts = 15;
      else bandPts = 4;
    }

    let rsiPts = 0;
    if (preferredSide === "LONG") {
      if (rsi14 >= 44 && rsi14 <= 56) rsiPts = 25;
      else if (rsi14 >= 38 && rsi14 <= 61) rsiPts = 17;
      else rsiPts = 5;
    } else {
      if (rsi14 >= 44 && rsi14 <= 56) rsiPts = 25;
      else if (rsi14 >= 39 && rsi14 <= 62) rsiPts = 17;
      else rsiPts = 5;
    }

    const candleRange = Math.max(0.0001, last.high - last.low);
    const bodyRatio = Math.abs(last.close - last.open) / candleRange;
    let triggerPts = 0;
    let confirmedCandle = false;
    if (preferredSide === "LONG") {
      confirmedCandle = (last.close > last.open) && (bodyRatio >= 0.45) && (last.close > Math.max(ema9, vwap24)) && (last.close > prev.high);
      if (confirmedCandle) triggerPts += 12;
    } else {
      confirmedCandle = (last.close < last.open) && (bodyRatio >= 0.45) && (last.close < Math.min(ema9, vwap24)) && (last.close < prev.low);
      if (confirmedCandle) triggerPts += 12;
    }
    if (volRatio >= 1.25) triggerPts += 8;
    else if (volRatio >= 1.0) triggerPts += 5;

    let baseScore = Math.min(100, trendPts + bandPts + rsiPts + triggerPts);
    if (!regimeHealthy || !confirmedCandle) baseScore = Math.min(60, baseScore);

    const atrMult = 1.8;
    const liveLevels = computeCalibrated2to1Levels(cmp, preferredSide, atr14, atrMult, "30m");

    let perfectEntry75, perfectEntryNote;
    if (preferredSide === "LONG") {
      const valueFloor = Math.max(ema50 * 0.997, Math.min(ema21, vwap24));
      const reclaimLevel = Math.max(ema9, vwap24) * 1.0008;
      perfectEntry75 = baseScore > 75 ? cmp : Number(valueFloor.toFixed(4));
      perfectEntryNote = `Dip to ${valueFloor.toFixed(2)} & reclaim > ${reclaimLevel.toFixed(2)}`;
    } else {
      const valueCeil = Math.min(ema50 * 1.003, Math.max(ema21, vwap24));
      const reclaimLevel = Math.min(ema9, vwap24) * 0.9992;
      perfectEntry75 = baseScore > 75 ? cmp : Number(valueCeil.toFixed(4));
      perfectEntryNote = `Rally to ${valueCeil.toFixed(2)} & reject < ${reclaimLevel.toFixed(2)}`;
    }

    const perfectLevels = computeCalibrated2to1Levels(perfectEntry75, preferredSide, atr14, atrMult, "30m");

    return {
      strategyId: "CURRENT_HYBRID",
      strategyName: "30m ADX(≥22) + VWAP Reclaim (2:1)",
      preferredSide,
      baseScore,
      rrMult,
      atrMult,
      minTargetPctLabel: liveLevels.minTargetPctLabel,
      cmp,
      stopLoss: liveLevels.stopLoss,
      targetPrice: liveLevels.targetPrice,
      perfectEntry75,
      perfectStop75: perfectLevels.stopLoss,
      perfectTarget75: perfectLevels.targetPrice,
      perfectEntryNote,
      rsi14,
      volRatio,
      emaSeries: ema21Series,
      checks: [
        { label: `ADX(14): ${adx14.toFixed(1)} + EMA Slope`, pts: `${trendPts}/30`, pass: trendPts >= 25 },
        { label: "21-EMA + VWAP Pullback", pts: `${bandPts}/25`, pass: bandPts >= 20 },
        { label: `Momentum RSI: ${rsi14.toFixed(1)}`, pts: `${rsiPts}/25`, pass: rsiPts >= 17 },
        { label: `Reclaim + Vol (${volRatio.toFixed(2)}×)`, pts: `${triggerPts}/20`, pass: triggerPts >= 17 }
      ],
      activeSummary: `Confirmed 30m ${preferredSide} reclaim (${baseScore}%): ADX(14) at ${adx14.toFixed(1)} with sloping 21-EMA, calibrated 1.8× ATR stop and 2:1 target (≥${liveLevels.minTargetPctLabel}%).`,
      waitSummary: adx14 < 22
        ? `30m ADX(14) is ${adx14.toFixed(1)} (< 22 chop filter active) — skipping low-momentum range.`
        : `Waiting for pullback into 21-EMA/VWAP (${perfectEntryNote}) to reach >75% confidence.`
    };
  }

  // 1H (min 3.6% target / 1.8% SL) and 4H (min 8.0% target / 4.0% SL)
  const is1H = triggerTf === "1h";
  const dailyEma100 = calcEMA(dailyCloses, Math.min(100, dailyCloses.length)).slice(-1)[0];
  const dailyRsi = calcRSI(dailyCloses, 14);
  const ema20Series = calcEMA(closes, 20);
  const ema50Local = calcEMA(closes, Math.min(50, closes.length)).slice(-1)[0];
  const bb = calcBollinger(closes, 20, is1H ? 2.15 : 2.2);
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
    const macroOk = (dailyPrice > dailyEma100 * 0.985) || (dailyRsi >= 45);
    const localOk = !is1H || (cmp >= ema50Local * 0.99);
    regimeHealthy = macroOk && localOk;
    if (dailyPrice > dailyEma50 && cmp >= ema50Local) trendPts = 25;
    else if (regimeHealthy) trendPts = 20;
    else trendPts = 5;
  } else {
    const macroBear = (dailyPrice < dailyEma50) && (dailyRsi <= 52);
    const localBear = !is1H || (cmp <= ema50Local * 1.01);
    regimeHealthy = macroBear && localBear;
    if (regimeHealthy) trendPts = 25;
    else trendPts = 0;
  }

  let bandPts = 0;
  if (preferredSide === "LONG") {
    if (last.low <= bb.lower) bandPts = 30;
    else if (last.low <= bb.lower * 1.003) bandPts = 25;
    else if (distToLower <= 0.20) bandPts = 15;
    else bandPts = Math.max(0, Math.round((1 - distToLower) * 10));
  } else {
    if (last.high >= bb.upper) bandPts = 30;
    else if (last.high >= bb.upper * 0.997) bandPts = 25;
    else if (distToUpper <= 0.20) bandPts = 15;
    else bandPts = Math.max(0, Math.round((1 - distToUpper) * 10));
  }

  let rsiPts = 0;
  if (preferredSide === "LONG") {
    if (rsi14 <= 30) rsiPts = 25;
    else if (rsi14 <= 34) rsiPts = 22;
    else if (rsi14 <= 39) rsiPts = 14;
    else rsiPts = 5;
  } else {
    if (rsi14 >= 70) rsiPts = 25;
    else if (rsi14 >= 66) rsiPts = 22;
    else if (rsi14 >= 61) rsiPts = 14;
    else rsiPts = 5;
  }

  const candleRange = Math.max(0.0001, last.high - last.low);
  const lowerWickRatio = (Math.min(last.open, last.close) - last.low) / candleRange;
  const upperWickRatio = (last.high - Math.max(last.open, last.close)) / candleRange;

  let triggerPts = 0;
  let confirmedReversal = false;
  if (preferredSide === "LONG") {
    confirmedReversal = (last.close > last.open) || (lowerWickRatio >= 0.50 && last.close >= prev.close);
    if (confirmedReversal) triggerPts += 12;
  } else {
    confirmedReversal = (last.close < last.open) || (upperWickRatio >= 0.50 && last.close <= prev.close);
    if (confirmedReversal) triggerPts += 12;
  }
  if (volRatio >= 1.2) triggerPts += 8;
  else if (volRatio >= 0.95) triggerPts += 5;

  let baseScore = Math.min(100, trendPts + bandPts + rsiPts + triggerPts);
  if (!regimeHealthy || !confirmedReversal) baseScore = Math.min(60, baseScore);

  const atrMult = is1H ? 2.2 : 2.8;
  const liveLevels = computeCalibrated2to1Levels(cmp, preferredSide, atr14, atrMult, triggerTf);
  const perfectEntry75 = baseScore > 75
    ? cmp
    : Number((preferredSide === "LONG" ? bb.lower : bb.upper).toFixed(4));
  const perfectEntryNote = preferredSide === "LONG" ? "Lower BB extreme snap zone" : "Upper BB extreme fade zone";
  const perfectLevels = computeCalibrated2to1Levels(perfectEntry75, preferredSide, atr14, atrMult, triggerTf);

  return {
    strategyId: "CURRENT_HYBRID",
    strategyName: is1H ? "1H BB(2.15) Snap (2:1 • Min 3.6%)" : "4H BB(2.2) Swing (2:1 • Min 8%)",
    preferredSide,
    baseScore,
    rrMult,
    atrMult,
    minTargetPctLabel: liveLevels.minTargetPctLabel,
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
      { label: regimeHealthy ? `Dual Trend OK (${preferredSide})` : "Trend Regime Blocks Trade", pts: `${trendPts}/25`, pass: trendPts >= 20 },
      { label: preferredSide === "LONG" ? "Lower BB Extreme" : "Upper BB Extreme", pts: `${bandPts}/30`, pass: bandPts >= 25 },
      { label: `RSI(14): ${rsi14.toFixed(1)}`, pts: `${rsiPts}/25`, pass: rsiPts >= 22 },
      { label: `Reversal + Vol (${volRatio.toFixed(2)}×)`, pts: `${triggerPts}/20`, pass: triggerPts >= 17 }
    ],
    activeSummary: `Confirmed ${preferredSide} snap (${baseScore}%): Pierced outer BB band with RSI at ${rsi14.toFixed(1)}, calibrated to ${is1H ? "1H (≥3.6%)" : "4H (≥8.0%)"} 2:1 R:R target.`,
    waitSummary: `Waiting for ${preferredSide === "LONG" ? "lower BB pierce with RSI ≤ 34" : "upper BB spike with RSI ≥ 66"} + reversal candle.`
  };
}
