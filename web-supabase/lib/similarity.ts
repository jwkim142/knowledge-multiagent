export function thresholds() {
  const same = Number(process.env.SIM_SAME || "0.86");
  const similar = Number(process.env.SIM_SIMILAR || "0.6");
  return { same, similar };
}

/** best 매치 score 로 분기 판정. */
export function classify(matches: { score: number }[]): "duplicate" | "similar" | "none" {
  if (!matches.length) return "none";
  const { same, similar } = thresholds();
  const best = matches[0].score;
  if (best >= same) return "duplicate";
  if (best >= similar) return "similar";
  return "none";
}
