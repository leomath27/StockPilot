import type { StrategyMode } from "@prisma/client";
import { defaultRiskForMode, type RiskParams } from "./risk-params";

export interface LiquidityProbe {
  avgVolume: number;
  bid: number;
  ask: number;
  openInterest?: number;
}

export interface SectorHolding {
  sector: string | null;
  marketValue: number;
}

export interface EquityPoint {
  at: Date;
  value: number;
}

export class RiskEngine {
  constructor(
    private mode: StrategyMode,
    private overrides?: Partial<RiskParams>,
  ) {}

  params(): RiskParams {
    const base = defaultRiskForMode(this.mode);
    return { ...base, ...this.overrides };
  }

  liquidityOk(probe: LiquidityProbe): { ok: boolean; reason?: string } {
    const p = this.params();
    if (probe.avgVolume < p.minAvgDailyVolume) {
      return { ok: false, reason: "Volume below minimum liquidity threshold." };
    }
    const mid = (probe.bid + probe.ask) / 2;
    const spreadPct =
      mid > 0 ? ((probe.ask - probe.bid) / mid) * 100 : Number.POSITIVE_INFINITY;
    if (spreadPct > p.maxBidAskSpreadPct) {
      return { ok: false, reason: "Bid-ask spread too wide for simulated execution." };
    }
    if (
      probe.openInterest !== undefined &&
      probe.openInterest < p.minOpenInterest
    ) {
      return { ok: false, reason: "Open interest too low for options simulation." };
    }
    return { ok: true };
  }

  positionSizeNotional(
    portfolioValue: number,
    proposedNotional: number,
  ): { ok: boolean; reason?: string } {
    const p = this.params();
    const max = (portfolioValue * p.maxPositionPct) / 100;
    if (proposedNotional > max) {
      return {
        ok: false,
        reason: `Exceeds max position size (${p.maxPositionPct}% of portfolio).`,
      };
    }
    return { ok: true };
  }

  heatOk(currentGrossExposure: number, portfolioValue: number): boolean {
    const p = this.params();
    const heat = portfolioValue > 0 ? (currentGrossExposure / portfolioValue) * 100 : 0;
    return heat <= p.maxPortfolioHeatPct + 1e-6;
  }

  /** Sector concentration after adding `proposedNotional` in `sector`. Unknown sectors are not capped. */
  sectorExposureOk(
    holdings: SectorHolding[],
    sector: string | null | undefined,
    proposedNotional: number,
    portfolioValue: number,
  ): { ok: boolean; reason?: string; pctAfter: number } {
    if (!sector || portfolioValue <= 0) return { ok: true, pctAfter: 0 };
    const p = this.params();
    const current = holdings
      .filter((h) => h.sector === sector)
      .reduce((s, h) => s + h.marketValue, 0);
    const pctAfter = ((current + proposedNotional) / portfolioValue) * 100;
    if (pctAfter > p.maxSectorPct + 1e-9) {
      return {
        ok: false,
        pctAfter,
        reason: `Would put ${pctAfter.toFixed(1)}% of the portfolio in ${sector} (max ${p.maxSectorPct}%).`,
      };
    }
    return { ok: true, pctAfter };
  }

  /**
   * Loss lockout from equity history (oldest first). Compares the latest value with the
   * start of the day and with the peak of the trailing week.
   */
  lockout(history: EquityPoint[], now: Date = new Date()): { locked: boolean; reason?: string } {
    if (history.length < 2) return { locked: false };
    const p = this.params();
    const sorted = [...history].sort((a, b) => a.at.getTime() - b.at.getTime());
    const latest = sorted[sorted.length - 1];
    const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const todays = sorted.filter((e) => e.at.getTime() >= dayStart);
    const prior = sorted.filter((e) => e.at.getTime() < dayStart);
    const dayOpen = prior.length ? prior[prior.length - 1].value : todays[0]?.value;
    if (dayOpen && dayOpen > 0) {
      const dayLoss = ((dayOpen - latest.value) / dayOpen) * 100;
      if (dayLoss >= p.dailyMaxLossLockoutPct) {
        return { locked: true, reason: `Daily loss ${dayLoss.toFixed(1)}% reached the ${p.dailyMaxLossLockoutPct}% lockout.` };
      }
    }
    const weekStart = now.getTime() - 7 * 24 * 3600 * 1000;
    const peak = Math.max(...sorted.filter((e) => e.at.getTime() >= weekStart).map((e) => e.value));
    if (peak > 0) {
      const dd = ((peak - latest.value) / peak) * 100;
      if (dd >= p.weeklyMaxDrawdownLockoutPct) {
        return { locked: true, reason: `Weekly drawdown ${dd.toFixed(1)}% reached the ${p.weeklyMaxDrawdownLockoutPct}% lockout.` };
      }
    }
    return { locked: false };
  }
}
