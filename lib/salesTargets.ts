// Monthly sales plans per year (used by Goals). Marketing plan is sales ÷ ROAS.
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export interface YearPlan {
  sales: Record<string, number>;
  /** Target return on ad spend: marketing plan = sales plan ÷ roas. */
  roas: number;
}

export const PLANS: Record<number, YearPlan> = {
  // Aug–Dec ramps linearly from 700K to 1M (+75K/month). Marketing 15% of sales.
  2026: {
    sales: {
      Jan: 200_000, Feb: 300_000, Mar: 400_000, Apr: 500_000, May: 600_000,
      Jun: 400_000, Jul: 400_000, Aug: 700_000, Sep: 775_000,
      Oct: 850_000, Nov: 925_000, Dec: 1_000_000,
    },
    roas: 1 / 0.15,
  },
  // +1M each month: Jan 1M … Dec 12M. Marketing at 7x.
  2027: {
    sales: Object.fromEntries(MONTHS.map((m, i) => [m, (i + 1) * 1_000_000])),
    roas: 7,
  },
};

/** Plan rows for a year, or null when there is no plan for it. */
export function planFor(year: number) {
  const p = PLANS[year];
  if (!p) return null;
  return MONTHS.map(month => {
    const salesTgt = p.sales[month] ?? 0;
    return { month, salesTgt, mktTgt: Math.round(salesTgt / p.roas) };
  });
}

/** Years that have a plan, ascending. */
export const PLAN_YEARS = Object.keys(PLANS).map(Number).sort((a, b) => a - b);
