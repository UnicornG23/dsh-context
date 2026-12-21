import { computeGaugeHealth, type GaugeHealth } from '../shared/gauge'

const HEALTH_OUTPUT_WINDOW = 21

export function contextHealthOf(
  pressurePct: number | null,
  requests: readonly { output?: number }[],
): GaugeHealth {
  return computeGaugeHealth({
    pressurePct,
    outputs: requests.slice(-HEALTH_OUTPUT_WINDOW).map(request => request.output),
  })
}
