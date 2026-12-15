// ============================================================================
// strategies.js — 1. Profit-Maximizer Trend Breakout (2.5R-3.2R)
//                 2. EMA 9 & 15 Angle + Pin/Marubozu Breakout (1:2)
// ============================================================================

const STRATEGY_CATALOG = {
  PROFIT_MAX_V1: {
    id: "PROFIT_MAX_V1",
    shortName: "Profit-Max Breakout",
    label: "1. Profit-Maximizer Trend Breakout (2.5R–3.2R)"
  },
  EMA_9_15_SCALP: {
    id: "EMA_9_15_SCALP",
    shortName: "EMA 9/15 Breakout (1:2)",
    label: "2. EMA 9 & 15 Angle + Pin/Marubozu Breakout (1:2)"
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
// STRATEGY 1: PROFIT-MAXIMIZER TREND & RANGE BREAKOUT (30m / 1H / 4H)
// Built strictly to maximize monthly & yearly compounded net profit:
// - Triple EMA Stack (EMA 20 > EMA 50 > EMA 200) + Daily Trend Filter
// - ADX(14) >= 23 Trend Expansion + Donchian Channel Breakout + Volume Surge
// - Asymmetric R:R: 2.5R (30m), 2.8R (1H), 3.2R (4H) so big trends compound
// ============================================================================
function evalStrategyProfitMax(triggerCandlesSlice, dailyCandlesSlice, triggerTf = "4h") {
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
  const ema100 = calcEMA(closes, Math.min(100, closes.length)).slice(-1)[0];

  const adx14 = calcADX(triggerCandlesSlice, 14);
  const rsi14 = calcRSI(closes, 14);
  const atr14 = calcATR(triggerCandlesSlice, 14);
  const avgVol20 = calcSMA(volumes.slice(0, -1), 20);
  const volRatio = avgVol20 > 0 ? last.volume / avgVol20 : 1.0;

  // Donchian breakout window calibrated by timeframe
  const lookback = triggerTf === "30m" ? 16 : (triggerTf === "1h" ? 18 : 20);
  const priorBars = triggerCandlesSlice.slice(-(lookback + 1), -1);
  const channelHigh = Math.max(...priorBars.map(c => c.high));
  const channelLow = Math.min(...priorBars.map(c => c.low));

  const bullStack = (ema20 > ema50) && (ema50 >= ema100 * 0.998) && (cmp > ema20);
  const bearStack = (ema20 < ema50) && (ema50 <= ema100 * 1.002) && (cmp < ema20);
  const preferredSide = bullStack ? "LONG" : (bearStack ? "SHORT" : (cmp >= ema50 ? "LONG" : "SHORT"));

  // 1. Macro + Triple EMA Trend Stack (30 pts)
  let trendPts = 0;
  let trendAligned = false;
  if (preferredSide === "LONG") {
    trendAligned = bullStack && (dailyPrice >= dailyEma50 * 0.99);
    if (bullStack && dailyPrice >= dailyEma50) trendPts = 30;
    else if (bullStack) trendPts = 22;
    else if (cmp > ema20) trendPts = 10;
  } else {
    trendAligned = bearStack && (dailyPrice <= dailyEma50 * 1.01);
    if (bearStack && dailyPrice <= dailyEma50) trendPts = 30;
    else if (bearStack) trendPts = 22;
    else if (cmp < ema20) trendPts = 10;
  }

  // 2. Range / Channel Breakout Expansion (30 pts)
  let breakoutPts = 0;
  let brokeOut = false;
  if (preferredSide === "LONG") {
    brokeOut = (cmp >= channelHigh * 0.999) && (last.close > last.open) && (last.close > prev.high);
    if (cmp > channelHigh && brokeOut) breakoutPts = 30;
    else if (brokeOut) breakoutPts = 25;
    else if (cmp >= channelHigh * 0.994) breakoutPts = 14;
    else breakoutPts = 4;
  } else {
    brokeOut = (cmp <= channelLow * 1.001) && (last.close < last.open) && (last.close < prev.low);
    if (cmp < channelLow && brokeOut) breakoutPts = 30;
    else if (brokeOut) breakoutPts = 25;
    else if (cmp <= channelLow * 1.006) breakoutPts = 14;
    else breakoutPts = 4;
  }

  // 3. Trend Strength ADX(14) >= 23 + Momentum RSI (20 pts)
  const adxOk = adx14 >= 23;
  const rsiOk = preferredSide === "LONG" ? (rsi14 >= 52 && rsi14 <= 74) : (rsi14 <= 48 && rsi14 >= 26);
  let momPts = 0;
  if (adxOk && rsiOk) momPts = 20;
  else if (adxOk || rsiOk) momPts = 12;
  else momPts = 4;

  // 4. Institutional Volume Surge & Strong Body Candle (20 pts)
  const candleRange = Math.max(0.0001, last.high - last.low);
  const bodyRatio = Math.abs(last.close - last.open) / candleRange;
  let volPts = 0;
  if (bodyRatio >= 0.50) volPts += 10;
  else if (bodyRatio >= 0.38) volPts += 6;
  if (volRatio >= 1.25) volPts += 10;
  else if (volRatio >= 1.0) volPts += 6;

  let baseScore = Math.min(100, trendPts + breakoutPts + momPts + volPts);
  if (!trendAligned || !brokeOut || !adxOk) {
    baseScore = Math.min(62, baseScore);
  }

  // Asymmetric Profit-Maximizer R:R calibrated per timeframe
  const tfParams = {
    "30m": { atrMult: 1.8, rrMult: 2.5, minStopPct: 0.008 },
    "1h":  { atrMult: 2.1, rrMult: 2.8, minStopPct: 0.014 },
    "4h":  { atrMult: 2.5, rrMult: 3.2, minStopPct: 0.028 }
  }[triggerTf] || { atrMult: 2.1, rrMult: 2.8, minStopPct: 0.014 };

  const calcLevels = (entryPx) => {
    const riskDist = Math.max(tfParams.atrMult * atr14, entryPx * tfParams.minStopPct);
    const rewardDist = riskDist * tfParams.rrMult;
    return preferredSide === "LONG"
      ? { stopLoss: entryPx - riskDist, targetPrice: entryPx + rewardDist }
      : { stopLoss: entryPx + riskDist, targetPrice: entryPx - rewardDist };
  };

  const liveLevels = calcLevels(cmp);
  const perfectEntry75 = baseScore > 75
    ? cmp
    : Number((preferredSide === "LONG" ? channelHigh * 1.0005 : channelLow * 0.9995).toFixed(4));
  const perfectEntryNote = preferredSide === "LONG"
    ? `Breakout close > ${channelHigh.toFixed(2)}`
    : `Breakdown close < ${channelLow.toFixed(2)}`;
  const perfectLevels = calcLevels(perfectEntry75);
  const targetPctLabel = (Math.abs((liveLevels.targetPrice - cmp) / cmp) * 100).toFixed(1);

  return {
    strategyId: "PROFIT_MAX_V1",
    strategyName: `Profit-Max ${triggerTf.toUpperCase()} Breakout (${tfParams.rrMult}R)`,
    preferredSide,
    baseScore,
    rrMult: tfParams.rrMult,
    atrMult: tfParams.atrMult,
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
      { label: `EMA 20/50/100 + 1D Trend`, pts: `${trendPts}/30`, pass: trendPts >= 22 },
      { label: `${lookback}-Bar Channel Breakout`, pts: `${breakoutPts}/30`, pass: breakoutPts >= 25 },
      { label: `ADX(${adx14.toFixed(1)}) + RSI(${rsi14.toFixed(0)})`, pts: `${momPts}/20`, pass: momPts >= 16 },
      { label: `Body + Vol (${volRatio.toFixed(2)}×)`, pts: `${volPts}/20`, pass: volPts >= 16 }
    ],
    activeSummary: `Profit-Max ${preferredSide} breakout (${baseScore}%): ${lookback}-bar channel breakout on ${volRatio.toFixed(2)}× volume with ADX ${adx14.toFixed(1)}, targeting ${tfParams.rrMult}R (+${targetPctLabel}%).`,
    waitSummary: `Waiting for confirmed ${preferredSide === "LONG" ? `breakout above ${channelHigh.toFixed(2)}` : `breakdown below ${channelLow.toFixed(2)}`} with ADX ≥ 23 & volume surge.`
  };
}

// ============================================================================
// STRATEGY 2: EMA 9 & 15 ANGLE + PIN BAR / MARUBOZU / BIG CANDLE (1:2 R:R)
// Implements the exact rules from the video:
// - EMA(9) and EMA(15) trending with strong upward/downward angle
// - Trigger Candle: Bullish/Bearish Pin Bar, Marubozu, or Big Body Candle
// - Entry at trigger candle High (Long) / Low (Short)
// - Stop-Loss at trigger candle Low (Long) / High (Short)
// - Strict 1:2 Risk-to-Reward Target
// ============================================================================
function evalStrategyEma915Scalp(triggerCandlesSlice, dailyCandlesSlice, triggerTf = "30m") {
  const closes = triggerCandlesSlice.map(c => c.close);
  const volumes = triggerCandlesSlice.map(c => c.volume);
  const last = triggerCandlesSlice[triggerCandlesSlice.length - 1];
  const cmp = last.close;

  const ema9Series = calcEMA(closes, 9);
  const ema15Series = calcEMA(closes, 15);
  const ema9 = ema9Series[ema9Series.length - 1];
  const ema15 = ema15Series[ema15Series.length - 1];

  // Measure slope/angle of EMA 9 & EMA 15 normalized by ATR(14) over the last 4 bars
  const atr14 = calcATR(triggerCandlesSlice, 14);
  const ema9Past = ema9Series[Math.max(0, ema9Series.length - 5)];
  const ema15Past = ema15Series[Math.max(0, ema15Series.length - 5)];
  const ema9SlopeAtr = atr14 > 0 ? (ema9 - ema9Past) / atr14 : 0;
  const ema15SlopeAtr = atr14 > 0 ? (ema15 - ema15Past) / atr14 : 0;

  // Approximate visual chart angle (atan of normalized ATR slope)
  const angleDeg = Math.atan((ema9SlopeAtr + ema15SlopeAtr) / 2) * (180 / Math.PI);

  const rsi14 = calcRSI(closes, 14);
  const avgVol20 = calcSMA(volumes.slice(0, -1), 20);
  const volRatio = avgVol20 > 0 ? last.volume / avgVol20 : 1.0;

  const isUptrend = (ema9 > ema15) && (ema9SlopeAtr > 0) && (ema15SlopeAtr > 0);
  const isDowntrend = (ema9 < ema15) && (ema9SlopeAtr < 0) && (ema15SlopeAtr < 0);
  const preferredSide = isUptrend ? "LONG" : (isDowntrend ? "SHORT" : (ema9 >= ema15 ? "LONG" : "SHORT"));

  // 1. EMA 9 & 15 Alignment + ~30° Angle Slope (35 pts)
  const absAngle = Math.abs(angleDeg);
  const angleStrong = absAngle >= 25;
  let emaPts = 0;
  if ((preferredSide === "LONG" && isUptrend) || (preferredSide === "SHORT" && isDowntrend)) {
    if (angleStrong) emaPts = 35;
    else if (absAngle >= 15) emaPts = 22;
    else emaPts = 12;
  } else {
    emaPts = 5;
  }

  // 2. Price Action Trigger Candle: Pin Bar, Marubozu, or Big Body Candle (35 pts)
  const candleRange = Math.max(0.0001, last.high - last.low);
  const bodySize = Math.abs(last.close - last.open);
  const bodyRatio = bodySize / candleRange;
  const lowerWick = Math.min(last.open, last.close) - last.low;
  const upperWick = last.high - Math.max(last.open, last.close);

  let candleType = "None";
  let validTriggerCandle = false;

  if (preferredSide === "LONG" && last.close > last.open) {
    const isMarubozu = bodyRatio >= 0.78 && candleRange >= 0.85 * atr14;
    const isBigBull = bodyRatio >= 0.58 && candleRange >= 1.15 * atr14;
    const isBullPinBar = (lowerWick / candleRange) >= 0.55 && bodyRatio <= 0.35 && last.low <= ema15 * 1.002;
    if (isMarubozu) { candleType = "Bullish Marubozu"; validTriggerCandle = true; }
    else if (isBigBull) { candleType = "Big Bullish Candle"; validTriggerCandle = true; }
    else if (isBullPinBar) { candleType = "Bullish Pin Bar"; validTriggerCandle = true; }
  } else if (preferredSide === "SHORT" && last.close < last.open) {
    const isMarubozu = bodyRatio >= 0.78 && candleRange >= 0.85 * atr14;
    const isBigBear = bodyRatio >= 0.58 && candleRange >= 1.15 * atr14;
    const isBearPinBar = (upperWick / candleRange) >= 0.55 && bodyRatio <= 0.35 && last.high >= ema15 * 0.998;
    if (isMarubozu) { candleType = "Bearish Marubozu"; validTriggerCandle = true; }
    else if (isBigBear) { candleType = "Big Bearish Candle"; validTriggerCandle = true; }
    else if (isBearPinBar) { candleType = "Bearish Pin Bar"; validTriggerCandle = true; }
  }

  const candlePts = validTriggerCandle ? 35 : (bodyRatio >= 0.45 ? 14 : 4);

  // 3. EMA Proximity (Not overextended far away from EMA 9) (15 pts)
  const distFromEma9 = Math.abs(cmp - ema9) / (atr14 || 1);
  const proxPts = distFromEma9 <= 1.8 ? 15 : (distFromEma9 <= 2.6 ? 9 : 3);

  // 4. Volume Confirmation (15 pts)
  const volPts = volRatio >= 1.15 ? 15 : (volRatio >= 0.9 ? 9 : 4);

  let baseScore = Math.min(100, emaPts + candlePts + proxPts + volPts);
  if (!angleStrong || !validTriggerCandle) {
    baseScore = Math.min(62, baseScore);
  }

  // Video Rules: Entry at candle High (Long) / Low (Short), SL at candle Low (Long) / High (Short), 1:2 Target
  const minStopDist = cmp * (triggerTf === "30m" ? 0.004 : (triggerTf === "1h" ? 0.008 : 0.015));
  let entryLevel, stopLoss, targetPrice;

  if (preferredSide === "LONG") {
    entryLevel = last.high;
    const rawRisk = Math.max(entryLevel - last.low, minStopDist);
    stopLoss = entryLevel - rawRisk;
    targetPrice = entryLevel + (2.0 * rawRisk);
  } else {
    entryLevel = last.low;
    const rawRisk = Math.max(last.high - entryLevel, minStopDist);
    stopLoss = entryLevel + rawRisk;
    targetPrice = entryLevel - (2.0 * rawRisk);
  }

  const targetPctLabel = (Math.abs((targetPrice - entryLevel) / entryLevel) * 100).toFixed(1);

  return {
    strategyId: "EMA_9_15_SCALP",
    strategyName: `EMA 9/15 ${candleType !== "None" ? candleType : "Breakout"} (1:2)`,
    preferredSide,
    baseScore,
    rrMult: 2.0,
    atrMult: 1.0,
    minTargetPctLabel: targetPctLabel,
    cmp: validTriggerCandle ? entryLevel : cmp,
    stopLoss,
    targetPrice,
    perfectEntry75: Number(entryLevel.toFixed(4)),
    perfectStop75: stopLoss,
    perfectTarget75: targetPrice,
    perfectEntryNote: preferredSide === "LONG"
      ? `Trigger candle High (${entryLevel.toFixed(2)})`
      : `Trigger candle Low (${entryLevel.toFixed(2)})`,
    rsi14,
    volRatio,
    emaSeries: ema9Series,
    checks: [
      { label: `EMA 9/15 Angle: ${angleDeg.toFixed(0)}°`, pts: `${emaPts}/35`, pass: emaPts >= 30 },
      { label: `Candle: ${candleType}`, pts: `${candlePts}/35`, pass: validTriggerCandle },
      { label: `EMA 9 Proximity (${distFromEma9.toFixed(1)}× ATR)`, pts: `${proxPts}/15`, pass: proxPts >= 12 },
      { label: `Volume (${volRatio.toFixed(2)}× avg)`, pts: `${volPts}/15`, pass: volPts >= 12 }
    ],
    activeSummary: `EMA 9/15 ${preferredSide} (${baseScore}%): ${angleDeg.toFixed(0)}° EMA slope + ${candleType}, entry at candle ${preferredSide === "LONG" ? "high" : "low"} with 1:2 target.`,
    waitSummary: `Waiting for EMA 9 & 15 ~30° angle + Pin Bar, Marubozu, or Big Body candle.`
  };
}

// ============================================================================
// MASTER DISPATCHER CALLED BY LIVE SCANNER & HISTORICAL BACKTESTER
// ============================================================================
function evaluateSelectedStrategy(strategyId, triggerCandlesSlice, dailyCandlesSlice, triggerTf = "4h") {
  if (strategyId === "EMA_9_15_SCALP") {
    return evalStrategyEma915Scalp(triggerCandlesSlice, dailyCandlesSlice, triggerTf);
  }
  return evalStrategyProfitMax(triggerCandlesSlice, dailyCandlesSlice, triggerTf);
}
