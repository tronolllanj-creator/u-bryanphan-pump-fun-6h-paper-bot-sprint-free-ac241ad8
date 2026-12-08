# FIRST LIGHT Bot — Design Document

## Strategy Overview

FIRST LIGHT is an automated Solana memecoin trading bot designed to capture early momentum while strictly controlling risk through mechanical entry filters, scaled position building, dynamic trailing exits, and rigorous safety guards. The system operates entirely deterministically, making decisions based solely on ordered state transitions rather than wall-clock time or external randomness.

### 1. Early-Flow Entry
A token is eligible for entry only when it satisfies all of the following conditions within its first 3 slots of existence:
- **Buyer Diversity:** At least 6 distinct buyers.
- **Price Action:** Current price is $\ge 1.5\times$ the initial creation price.
- **Volume Dominance:** Buy volume accounts for $\ge 60\%$ of total volume.
- **Creator Integrity:** The creator has not sold any tokens, and the creator's initial buy amount was $\le 0.5\text{ SOL}$.

### 2. Sizing and Scale-Ins
Positions are built progressively as the trade proves itself:
- **Initial Buy:** 0.05 SOL upon meeting entry criteria.
- **Scale-In Adds:** Up to 3 additional buys of 0.2 SOL each.
- **Add Triggers:** Each add fires sequentially when price increases by $+30\%$ relative to the previous fill price, subject to a minimum 5-slot gap between consecutive fills.

### 3. Exits and Risk Management
Positions are managed dynamically without fixed targets, letting winners run while protecting capital:
- **Trailing Stop:** Armed automatically once the position reaches $+15\%$ peak gain. It triggers a full exit if price gives back $25\%$ from its high-water mark.
- **Stop-Loss:** Triggers a full exit if price drops $-20\%$ below the average entry price.
- **Time Stop:** Hard cap of 20,000 slots maximum hold time.
- **Forbidden Exits:** No fixed take-profit targets and no passive "fade" exits.

### 4. Safety Guards
- **Pending-Sell Guard:** Tracks in-flight transaction states to ensure a duplicate sell order is never dispatched while a previous sell is pending confirmation.
- **Concurrency Cap:** Maximum of 5 open positions concurrently.

### 5. Determinism Engine
To guarantee absolute reproducibility and testing reliability, the bot contains:
- **Zero Clocks:** No dependence on system time or asynchronous timers.
- **Zero Randomness:** No stochastic elements or pseudo-random generators.
- **Zero Network Dependency:** Core logic evaluates pure state inputs.
- **Deterministic Data Structures:** Insertion-ordered maps only, ensuring deterministic iteration order across all internal state evaluations.

---

## Parameter Table

| Parameter | Value | Description |
| :--- | :--- | :--- |
| Max Token Age | $\le 3$ slots | Eligibility window from token creation |
| Min Distinct Buyers | $\ge 6$ | Unique wallet count required for entry |
| Min Price Multiplier | $\ge 1.5\times$ | Minimum price growth from creation |
| Min Buy Volume Share | $\ge 60\%$ | Buy volume divided by total volume |
| Creator Max Buy | $\le 0.5\text{ SOL}$ | Maximum allowable creator allocation |
| Creator Sold | False | Creator must retain 100% of holdings |
| Initial Buy Size | $0.05\text{ SOL}$ | Size of the first entry transaction |
| Scale-In Size | $0.20\text{ SOL}$ | Size of each subsequent add (up to 3) |
| Scale-In Step | $+30\%$ | Price increase required per add |
| Scale-In Min Gap | 5 slots | Minimum slot spacing between adds |
| Trailing Stop Arm | $+15\%$ | Peak gain required to arm trailing stop |
| Trailing Stop Drawback | $25\%$ | Retracement from peak to trigger exit |
| Stop-Loss | $-20\%$ | Maximum allowable drawdown from avg entry |
| Max Hold Time | 20,000 slots | Maximum slot duration before forced exit |
| Max Open Positions | 5 | Hard ceiling on concurrent active positions |

---

## Guardrails

The strategy must continuously satisfy the following operational constraints during backtesting and live execution: round-trip transaction costs and slippage allowances must maintain a net return $\ge 0.01\text{ SOL}$ across a sample size of $\ge 20$ qualifying coins; the strategy peak-to-trough drawdown must not exceed $50\%$; and cumulative net PnL must remain strictly positive ($> 0$).
