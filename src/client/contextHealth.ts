import { computeGaugeHealth, GAUGE_THRESHOLDS, type GaugeHealth, type GaugeThresholds } from '../shared/gauge'

const HEALTH_OUTPUT_WINDOW = 21

export function contextHealthOf(
  tokens: number | null,
  pressurePct: number | null,
  requests: readonly { output?: number }[],
  thresholds: GaugeThresholds = GAUGE_THRESHOLDS,
): GaugeHealth {
  return computeGaugeHealth({
    tokens,
    pressurePct,
    outputs: requests.slice(-HEALTH_OUTPUT_WINDOW).map(request => request.output),
  }, thresholds)
}
