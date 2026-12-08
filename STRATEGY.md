# BTC Ledger Bot Strategy

## Overview

This bot trades ETH, SOL, and RAY against BTC using a momentum-based strategy
combined with drawdown risk management to maximize the final BTC balance while
minimizing worst-case drawdown.

## Core Strategy: Dual Moving Average Momentum

The bot uses two exponential windows of price history to detect trend direction:

- **Short window (3 candles, ~45 minutes):** Captures recent price movement
- **Long window (8 candles, ~2 hours):** Captures medium-term trend

A **bullish signal** fires when the short moving average exceeds the long MA by
more than 0.5% — indicating upward momentum relative to BTC.

A **bearish signal** fires when the short MA falls below the long MA by more
than 0.5% — indicating the asset is losing value against BTC.

## Entry Rules

- **Buy 25%:** Bullish signal with no or small position (under 25% of portfolio)
- **Add 20%:** Very strong bullish signal (>1% MA spread) with position under 50%

Each trade uses at least 20% of total holdings (pct ≥ 20) as required.

## Exit Rules

- **Sell 20%:** Bearish signal with an open position
- **Sell 100%:** Very strong bearish signal (>1.5% MA spread) — full exit

## Risk Management

- **Drawdown protection:** If portfolio drawdown exceeds 15%, the bot sells 50%
  of any position to reduce exposure and preserve BTC
- Position sizing caps at 50% of portfolio per asset to maintain diversification

## Score Optimization

The score formula is `floor(F × (1 − D))` where F is final BTC and D is worst
drawdown. This strategy balances:

1. Capturing upside by buying into momentum
2. Cutting losses quickly when momentum reverses
3. Hard drawdown cap to protect the (1 − D) multiplier

## Determinism

The bot is fully deterministic: given the same candle sequence, it always
produces the same decisions. No randomness is used.
