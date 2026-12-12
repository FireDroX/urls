import { useCallback, useEffect, useState } from 'react'

function remainingOrNull(seconds: number | null): number | null {
  return seconds !== null && seconds > 0 ? seconds : null
}

export function useCountdown() {
  const [secondsRemaining, setSecondsRemaining] = useState<number | null>(null)

  useEffect(() => {
    if (secondsRemaining === null) return
    const timer = setTimeout(() => setSecondsRemaining((seconds) => remainingOrNull((seconds ?? 0) - 1)), 1000)
    return () => clearTimeout(timer)
  }, [secondsRemaining])

  const start = useCallback((seconds: number | null) => setSecondsRemaining(remainingOrNull(seconds)), [])

  return { secondsRemaining, start }
}
