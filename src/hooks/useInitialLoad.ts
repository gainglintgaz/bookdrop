import { useEffect } from 'react'

// Wait for the effect to settle before starting the request. React can replay
// the effect in Strict Mode or replace its inputs before this microtask runs.
export function scheduleInitialLoad(load: () => Promise<void>) {
  let current = true
  queueMicrotask(() => {
    if (current) void load()
  })
  return () => {
    current = false
  }
}

export function useInitialLoad(load: () => Promise<void>) {
  useEffect(() => scheduleInitialLoad(load), [load])
}
