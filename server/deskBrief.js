const briefCache = new Map();
const CACHE_TTL_MS = 30 * 1000;

function buildContextPrompt(asset, opp, setup, globalSentiment) {
  const ind = opp.indicators || {};
  const recentWhales = (asset.whales || []).slice(0, 6).map((w) => ({
    side: w.side,
    usdValue: w.usdValue,
    price: w.price,
    tag: w.tag,
  }));
  const headlines = (asset.news || [])
    .slice(0, 5)
    .map((n) => `${n.title} (${n.publisher})`);

  const context = {
    symbol: asset.symbol,
    assetClass: asset.assetClass,
    marketState: asset.marketState,
    livePrice: asset.price,
    changePct: asset.changePct,
    technicals: {
      ema9: ind.ema9,
      ema21: ind.ema21,
      vwap: ind.vwap,
      vwapDiffPct: ind.vwapDiffPct,
      rsi14: ind.rsi,
      atr5mPct: ind.atrPct,
      htf1hTrend: ind.htfTrend,
      relativeStrength1h: `${ind.rsAlpha1h}% vs ${ind.rsBenchmark}`,
      oiPriceRegime: ind.oiRegimeLabel,
      fundingSqueeze: ind.fundingSqueeze,
      orbState: ind.orbState,
      overnightGapPct: ind.overnightGapPct,
      overnightGapType: ind.overnightGapType,
    },
    microstructure: {
      orderbookSource: asset.orderbook?.source,
      orderbookImbalancePct: ind.obImbalance,
      orderbookPersistence30s: ind.obPersistenceRatio,
      venueDivergenceVsKrakenPct: ind.venueDivergencePct,
      antiManipulationFlags: ind.integrityFlags,
      whaleBuy15mUsd: ind.whaleBuyUsd,
      whaleSell15mUsd: ind.whaleSellUsd,
      recentWhaleEvents: recentWhales,
      fundingRatePct: ind.fundingRatePct,
      openInterestUsd: asset.hyperliquid?.oiUsd ?? asset.openInterestUsd,
      perpOiDelta1hUsd: asset.hyperliquid?.oiDelta1hUsd,
      perpOiDelta4hUsd: asset.hyperliquid?.oiDelta4hUsd,
      perpFundingAnnPct: asset.hyperliquid?.fundingAnnPct,
      perpBasisPct: asset.hyperliquid?.basisPct,
      hyperliquidSharps: asset.hyperliquid
        ? {
            longUsd: asset.hyperliquid.sharpLongUsd,
            shortUsd: asset.hyperliquid.sharpShortUsd,
            netUsd: asset.hyperliquid.sharpNetUsd,
            leanPct: asset.hyperliquid.sharpLeanPct,
            netDelta4hUsd: asset.hyperliquid.sharpNetDelta4hUsd,
            longCount: asset.hyperliquid.sharpLongCount,
            shortCount: asset.hyperliquid.sharpShortCount,
          }
        : null,
      longShortRatio: asset.longShortRatio,
    },
    macroSentiment: globalSentiment,
    headlines,
    signalSummary: {
      direction: opp.direction,
      previewDirection: opp.previewDirection,
      confidence: opp.confidence,
      guardrailWarning: opp.guardrailWarning,
      reasons: opp.reasons,
    },
    feeAdjustedSetup: setup
      ? {
          wagerUsd: setup.wagerUsd,
          leverage: setup.leverage,
          bustPrice: setup.bustPrice,
          bustMovePct: setup.bustMovePct,
          autoProfitPrice: setup.autoProfitPrice,
          targetMovePct: setup.targetMovePct,
          autoLossPrice: setup.autoLossPrice,
          stopMovePct: setup.stopMovePct,
          openFeeUsd: setup.openFeeUsd,
          dynamicRoiFeePct: setup.roiFeePct,
          netWinUsd: setup.netWinUsd,
          netLossUsd: setup.netLossUsd,
          netRR: setup.netRR,
          breakEvenWinRatePct: setup.breakEvenWinRate,
        }
      : null,
  };

  return `You are a disciplined derivatives desk analyst evaluating a paper-trading setup on Moon.com.
Account for Moon.com mechanics:
- 1% open fee on wager plus dynamic profit fee (~52.5% on 0.1% moves, ~21% on 1% moves, ~18% on 2% moves).
- Full liquidation at 100%/leverage.
- Holding fees apply after 8 hours.
- US equities (NVDA, TSLA) should only be traded during REGULAR market hours to avoid off-hours oracle jumps and reopen gaps.

Return ONLY valid JSON matching this schema:
{
  "verdict": "UP" | "DOWN" | "STAND_ASIDE",
  "conviction": number (0 to 100),
  "headline": "One concise sentence summarizing the setup",
  "thesis": "2-3 sentences synthesizing technicals, orderflow, whale prints, and headlines",
  "whaleAndSentimentRead": "1-2 sentences interpreting whale/sweep activity, orderbook imbalance, and sentiment",
  "catalysts": ["up to 3 short strings from news or flow"],
  "executionPlan": "1-2 sentences with entry, leverage, Auto Profit, Auto Loss, and hold-time discipline",
  "redFlags": ["up to 3 concrete risks or fee-drag warnings"],
  "invalidationRule": "One specific price or structure condition that cancels the idea"
}

If confluence is weak, fees erode edge, or US equities are outside REGULAR hours, recommend "STAND_ASIDE".

SNAPSHOT:
${JSON.stringify(context, null, 2)}`;
}

async function callPrimaryEngine(prompt) {
  const apiKey = process.env.PRIMARY_BRIEF_API_KEY;
  const endpoint = process.env.PRIMARY_BRIEF_ENDPOINT;
  const model = process.env.PRIMARY_BRIEF_MODEL;
  if (!apiKey || !endpoint || !model) {
    throw new Error('Primary brief engine environment variables are not configured');
  }

  const url = `${endpoint.replace(/\/$/, '')}/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.3,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Primary engine HTTP ${res.status}: ${errText.slice(0, 180)}`);
  }

  const data = await res.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) throw new Error('Primary engine returned an empty response');
  return {
    engine: 'primary',
    analysis: JSON.parse(rawText),
  };
}

async function callSecondaryEngine(prompt) {
  const apiKey = process.env.SECONDARY_BRIEF_API_KEY;
  const endpoint = process.env.SECONDARY_BRIEF_ENDPOINT;
  const model = process.env.SECONDARY_BRIEF_MODEL;
  if (!apiKey || !endpoint || !model) {
    throw new Error('Secondary brief engine environment variables are not configured');
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.3,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: 'Respond strictly with valid JSON matching the requested schema.',
        },
        { role: 'user', content: prompt },
      ],
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Secondary engine HTTP ${res.status}: ${errText.slice(0, 180)}`);
  }

  const data = await res.json();
  const rawText = data?.choices?.[0]?.message?.content;
  if (!rawText) throw new Error('Secondary engine returned an empty response');
  return {
    engine: 'secondary',
    analysis: JSON.parse(rawText),
  };
}

export function getBriefEngineStatus() {
  return {
    primary: Boolean(
      process.env.PRIMARY_BRIEF_API_KEY &&
        process.env.PRIMARY_BRIEF_ENDPOINT &&
        process.env.PRIMARY_BRIEF_MODEL
    ),
    secondary: Boolean(
      process.env.SECONDARY_BRIEF_API_KEY &&
        process.env.SECONDARY_BRIEF_ENDPOINT &&
        process.env.SECONDARY_BRIEF_MODEL
    ),
  };
}

export async function generateDeskBrief({
  asset,
  opportunity,
  setup,
  globalSentiment,
  engine = 'auto',
  forceRefresh = false,
}) {
  const status = getBriefEngineStatus();

  if (!status.primary && !status.secondary) {
    return {
      configured: false,
      error:
        'Configure PRIMARY_BRIEF_* and/or SECONDARY_BRIEF_* environment variables to enable live desk briefs.',
    };
  }

  const cacheKey = `${asset.symbol}:${engine}`;
  const cached = briefCache.get(cacheKey);
  if (!forceRefresh && cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return { configured: true, cached: true, ...cached.result };
  }

  const prompt = buildContextPrompt(asset, opportunity, setup, globalSentiment);
  let result;

  if (engine === 'primary') {
    result = await callPrimaryEngine(prompt);
  } else if (engine === 'secondary') {
    result = await callSecondaryEngine(prompt);
  } else if (status.primary) {
    try {
      result = await callPrimaryEngine(prompt);
    } catch (primaryErr) {
      if (status.secondary) {
        console.warn(`[DeskBrief] Primary failed (${primaryErr.message}), using secondary`);
        result = await callSecondaryEngine(prompt);
        result.fallbackFrom = 'primary';
      } else {
        throw primaryErr;
      }
    }
  } else {
    result = await callSecondaryEngine(prompt);
  }

  const wrapped = {
    ...result,
    generatedAt: Date.now(),
  };
  briefCache.set(cacheKey, { ts: Date.now(), result: wrapped });
  return { configured: true, cached: false, ...wrapped };
}
