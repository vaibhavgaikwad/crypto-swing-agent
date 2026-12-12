// ============================================================================
// strategies.js — Pure Quantitative Indicators, Market Regime Detector & 2 Strategies
// ============================================================================

const STRATEGY_CATALOG = {
  CURRENT_HYBRID: {
    id: "CURRENT_HYBRID",
    shortName: "ADX+VWAP / BB Snap",
    label: "1. ADX(≥22)+VWAP / BB Snap (Hybrid)"
  },
  RSI_DIV_RECLAIM: {
    id: "RSI_DIV_RECLAIM",
    shortName: "RSI Divergence + 20-EMA",
    label: "2. RSI Divergence + 20-EMA Reclaim (1.50R)"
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
// MARKET REGIME ANALYZER (Selects Between Strategy 1 & Strategy 2 on Refresh)
// ============================================================================
function recommendBestStrategyForMarket(btc4h, eth4h, btc1d, eth1d) {
  const ethCloses4h = eth4h.map(c => c.close);
  const ethCloses1d = eth1d.map(c => c.close);

  const btcAdx = calcADX(btc4h, 14);
  const ethAdx = calcADX(eth4h, 14);
  const avgAdx = (btcAdx + ethAdx) / 2;

  const ethRsi4h = calcRSI(ethCloses4h, 14);
  const ethRsi1d = calcRSI(ethCloses1d, 14);

  if (avgAdx < 24) {
    return {
      strategyId: "RSI_DIV_RECLAIM",
      regimeLabel: `Range / Turning (ADX ${avgAdx.toFixed(0)} • 20-EMA Reclaim)`
    };
  }

  return {
    strategyId: "CURRENT_HYBRID",
    regimeLabel: `Active Trend/Snap (ADX ${avgAdx.toFixed(0)} • 1D RSI ${ethRsi1d.toFixed(0)} / 4H RSI ${ethRsi4h.toFixed(0)})`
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

    // Exact "Perfect Entry @ 75%+" price calculation:
    // On 30m, a 75%+ setup requires dipping into the 21-EMA / VWAP value zone and closing back above 9-EMA & VWAP
    let perfectEntry75, perfectStop75, perfectTarget75, perfectEntryNote;
    let stopLoss, targetPrice;

    if (preferredSide === "LONG") {
      const valueFloor = Math.max(ema50 * 0.997, Math.min(ema21, vwap24));
      const reclaimLevel = Math.max(ema9, vwap24) * 1.0008;
      // If score is already >75%, current price is valid; otherwise ideal dip/reclaim level is valueFloor -> reclaimLevel
      perfectEntry75 = baseScore > 75 ? cmp : Number(valueFloor.toFixed(4));
      stopLoss = Math.min(cmp - (atrMult * atr14), Math.min(ema21, last.low) - (0.4 * atr14));
      const risk = Math.max(cmp * 0.003, cmp - stopLoss);
      targetPrice = cmp + (rrMult * risk);

      perfectStop75 = Math.min(perfectEntry75 - (atrMult * atr14), ema50 - (0.4 * atr14));
      const pRisk = Math.max(perfectEntry75 * 0.003, perfectEntry75 - perfectStop75);
      perfectTarget75 = perfectEntry75 + (rrMult * pRisk);
      perfectEntryNote = `Dip to ${valueFloor.toFixed(2)} & reclaim > ${reclaimLevel.toFixed(2)}`;
    } else {
      const valueCeil = Math.min(ema50 * 1.003, Math.max(ema21, vwap24));
      const reclaimLevel = Math.min(ema9, vwap24) * 0.9992;
      perfectEntry75 = baseScore > 75 ? cmp : Number(valueCeil.toFixed(4));
      stopLoss = Math.max(cmp + (atrMult * atr14), Math.max(ema21, last.high) + (0.4 * atr14));
      const risk = Math.max(cmp * 0.003, stopLoss - cmp);
      targetPrice = cmp - (rrMult * risk);

      perfectStop75 = Math.max(perfectEntry75 + (atrMult * atr14), ema50 + (0.4 * atr14));
      const pRisk = Math.max(perfectEntry75 * 0.003, perfectStop75 - perfectEntry75);
      perfectTarget75 = perfectEntry75 - (rrMult * pRisk);
      perfectEntryNote = `Rally to ${valueCeil.toFixed(2)} & reject < ${reclaimLevel.toFixed(2)}`;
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
      perfectEntry75,
      perfectStop75,
      perfectTarget75,
      perfectEntryNote,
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
        : `Waiting for pullback into 21-EMA/VWAP (${perfectEntryNote}) to reach >75% confidence.`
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

  // Exact "Perfect Entry @ 75%+" price calculation for 1H & 4H BB(2.15) Snap:
  // Reaches >75% when price touches/pierces the outer Bollinger Band (2.15) with RSI <= 35 / >= 65
  let stopLoss, targetPrice, perfectEntry75, perfectStop75, perfectTarget75, perfectEntryNote;
  if (preferredSide === "LONG") {
    stopLoss = Math.min(cmp - (atrMult * atr14), last.low - (0.4 * atr14));
    const risk = Math.max(cmp * 0.004, cmp - stopLoss);
    targetPrice = cmp + (rrMult * risk);

    perfectEntry75 = baseScore > 75 ? cmp : Number(bb.lower.toFixed(4));
    perfectStop75 = perfectEntry75 - (atrMult * atr14);
    const pRisk = Math.max(perfectEntry75 * 0.004, perfectEntry75 - perfectStop75);
    perfectTarget75 = perfectEntry75 + (rrMult * pRisk);
    perfectEntryNote = `Lower BB(2.15) snap zone`;
  } else {
    stopLoss = Math.max(cmp + (atrMult * atr14), last.high + (0.4 * atr14));
    const risk = Math.max(cmp * 0.004, stopLoss - cmp);
    targetPrice = cmp - (rrMult * risk);

    perfectEntry75 = baseScore > 75 ? cmp : Number(bb.upper.toFixed(4));
    perfectStop75 = perfectEntry75 + (atrMult * atr14);
    const pRisk = Math.max(perfectEntry75 * 0.004, perfectStop75 - perfectEntry75);
    perfectTarget75 = perfectEntry75 - (rrMult * pRisk);
    perfectEntryNote = `Upper BB(2.15) fade zone`;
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
    perfectEntry75,
    perfectStop75,
    perfectTarget75,
    perfectEntryNote,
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
// STRATEGY 2: RSI Divergence + 20-EMA Reclaim (1.50R + BE @ 0.85R)
// ============================================================================
function evalStrategyRsiDivReclaim(triggerCandlesSlice, dailyCandlesSlice) {
  const dailyCloses = dailyCandlesSlice.map(c => c.close);
  const dailyEma50 = calcEMA(dailyCloses, 50).slice(-1)[0];
  const dailyEma100 = calcEMA(dailyCloses, Math.min(100, dailyCloses.length)).slice(-1)[0];
  const dailyPrice = dailyCloses[dailyCloses.length - 1];

  const closes = triggerCandlesSlice.map(c => c.close);
  const volumes = triggerCandlesSlice.map(c => c.volume);
  const last = triggerCandlesSlice[triggerCandlesSlice.length - 1];
  const prev = triggerCandlesSlice[triggerCandlesSlice.length - 2];
  const cmp = last.close;

  const ema20Series = calcEMA(closes, 20);
  const ema20 = ema20Series[ema20Series.length - 1];
  const rsi14 = calcRSI(closes, 14);
  const rsi4Ago = calcRSI(closes.slice(0, -4), 14);
  const rsi8Ago = calcRSI(closes.slice(0, -8), 14);
  const atr14 = calcATR(triggerCandlesSlice, 14);
  const avgVol20 = calcSMA(volumes.slice(0, -1), 20);
  const volRatio = avgVol20 > 0 ? last.volume / avgVol20 : 1.0;

  const recentWindow = triggerCandlesSlice.slice(-6);
  const priorWindow = triggerCandlesSlice.slice(-18, -6);
  const recentLow = Math.min(...recentWindow.map(c => c.low));
  const priorLow = Math.min(...priorWindow.map(c => c.low));
  const recentHigh = Math.max(...recentWindow.map(c => c.high));
  const priorHigh = Math.max(...priorWindow.map(c => c.high));

  const bullDivergence = (recentLow <= priorLow * 1.002) && (rsi14 > Math.min(rsi4Ago, rsi8Ago) + 2) && (rsi14 <= 56);
  const bearDivergence = (recentHigh >= priorHigh * 0.998) && (rsi14 < Math.max(rsi4Ago, rsi8Ago) - 2) && (rsi14 >= 44);

  const preferredSide = bullDivergence ? "LONG" : (bearDivergence ? "SHORT" : (cmp >= ema20 ? "LONG" : "SHORT"));

  let divPts = 0;
  const hasDiv = preferredSide === "LONG" ? bullDivergence : bearDivergence;
  if (hasDiv) divPts = 35;
  else if (preferredSide === "LONG" && rsi14 > rsi4Ago && rsi14 <= 52) divPts = 18;
  else if (preferredSide === "SHORT" && rsi14 < rsi4Ago && rsi14 >= 48) divPts = 18;
  else divPts = 5;

  let reclaimPts = 0;
  let reclaimed = false;
  if (preferredSide === "LONG") {
    reclaimed = cmp > ema20 && (prev.close <= ema20 * 1.003 || recentLow < ema20);
    if (reclaimed) reclaimPts = 25;
    else if (cmp >= ema20 * 0.996) reclaimPts = 14;
    else reclaimPts = 4;
  } else {
    reclaimed = cmp < ema20 && (prev.close >= ema20 * 0.997 || recentHigh > ema20);
    if (reclaimed) reclaimPts = 25;
    else if (cmp <= ema20 * 1.004) reclaimPts = 14;
    else reclaimPts = 4;
  }

  let regimePts = 0;
  const macroHealthy = preferredSide === "LONG"
    ? (dailyPrice >= dailyEma100 * 0.97 || rsi14 <= 46)
    : (dailyPrice <= dailyEma50 * 1.01);
  if (macroHealthy) regimePts = 20;
  else regimePts = 6;

  const strongBody = preferredSide === "LONG"
    ? (last.close > last.open && last.close > prev.close)
    : (last.close < last.open && last.close < prev.close);
  let triggerPts = (strongBody ? 12 : 0) + (volRatio >= 1.1 ? 8 : (volRatio >= 0.85 ? 5 : 2));

  let baseScore = Math.min(100, divPts + reclaimPts + regimePts + triggerPts);
  if (!hasDiv || !reclaimed || !macroHealthy) {
    baseScore = Math.min(62, baseScore);
  }

  const atrMult = 2.2;
  const rrMult = 1.50;
  const beTriggerR = 0.85;

  let stopLoss, targetPrice, perfectEntry75, perfectStop75, perfectTarget75, perfectEntryNote;
  if (preferredSide === "LONG") {
    stopLoss = Math.min(cmp - (atrMult * atr14), recentLow - (0.35 * atr14));
    const risk = Math.max(cmp * 0.004, cmp - stopLoss);
    targetPrice = cmp + (rrMult * risk);

    perfectEntry75 = baseScore > 75 ? cmp : Number((ema20 * 1.001).toFixed(4));
    perfectStop75 = Math.min(perfectEntry75 - (atrMult * atr14), recentLow - (0.35 * atr14));
    const pRisk = Math.max(perfectEntry75 * 0.004, perfectEntry75 - perfectStop75);
    perfectTarget75 = perfectEntry75 + (rrMult * pRisk);
    perfectEntryNote = `Close > 20-EMA (${ema20.toFixed(2)})`;
  } else {
    stopLoss = Math.max(cmp + (atrMult * atr14), recentHigh + (0.35 * atr14));
    const risk = Math.max(cmp * 0.004, stopLoss - cmp);
    targetPrice = cmp - (rrMult * risk);

    perfectEntry75 = baseScore > 75 ? cmp : Number((ema20 * 0.999).toFixed(4));
    perfectStop75 = Math.max(perfectEntry75 + (atrMult * atr14), recentHigh + (0.35 * atr14));
    const pRisk = Math.max(perfectEntry75 * 0.004, perfectStop75 - perfectEntry75);
    perfectTarget75 = perfectEntry75 - (rrMult * pRisk);
    perfectEntryNote = `Close < 20-EMA (${ema20.toFixed(2)})`;
  }

  return {
    strategyId: "RSI_DIV_RECLAIM",
    strategyName: "RSI Divergence + 20-EMA Reclaim (1.50R)",
    preferredSide,
    baseScore,
    rrMult,
    atrMult,
    beTriggerR,
    cmp,
    stopLoss,
    targetPrice,
    perfectEntry75,
    perfectStop75,
    perfectTarget75,
    perfectEntryNote,
    rsi14,
    volRatio,
    emaSeries: ema20Series,
    checks: [
      { label: preferredSide === "LONG" ? "Bullish RSI Divergence" : "Bearish RSI Divergence", pts: `${divPts}/35`, pass: hasDiv },
      { label: "20-EMA Reclaim Close", pts: `${reclaimPts}/25`, pass: reclaimed },
      { label: `Macro Regime (${preferredSide})`, pts: `${regimePts}/20`, pass: macroHealthy },
      { label: `Candle + Vol (${volRatio.toFixed(2)}×)`, pts: `${triggerPts}/20`, pass: triggerPts >= 15 }
    ],
    activeSummary: `RSI Divergence ${preferredSide} reclaim (${baseScore}%): Momentum diverged at swing extreme and reclaimed 20-EMA (${ema20.toFixed(2)}) with ${volRatio.toFixed(2)}× volume toward 1.50R.`,
    waitSummary: `Waiting for clear price-vs-RSI divergence followed by a decisive 20-EMA reclaim close.`
  };
}

// ============================================================================
// MASTER DISPATCHER CALLED BY LIVE SCANNER & HISTORICAL BACKTESTER
// ============================================================================
function evaluateSelectedStrategy(strategyId, triggerCandlesSlice, dailyCandlesSlice, triggerTf = "4h") {
  if (strategyId === "RSI_DIV_RECLAIM") {
    return evalStrategyRsiDivReclaim(triggerCandlesSlice, dailyCandlesSlice);
  }
  return evalStrategyCurrentHybrid(triggerCandlesSlice, dailyCandlesSlice, triggerTf);
}
