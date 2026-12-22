import { useCallback, useSyncExternalStore } from 'react'
import type { GaugeThresholds } from '../shared/gauge'
import { gaugeThresholdsOf } from '../shared/gaugeConfig'
import type { ContextSettings } from './settings'

export function useGaugeThresholds(settings: ContextSettings): GaugeThresholds {
  const subscribe = useCallback((listener: () => void) => settings.store.subscribe(listener), [settings])
  const state = useSyncExternalStore(subscribe, () => settings.store.getSnapshot())
  return gaugeThresholdsOf({
    watchPressure: state.gaugeWatchPressure,
    handoffPressure: state.gaugeHandoffPressure,
    suggestionCooldownSeqs: state.gaugeSuggestionCooldownSeqs,
    eventCooldownSeqs: state.gaugeEventCooldownSeqs,
  })
}
