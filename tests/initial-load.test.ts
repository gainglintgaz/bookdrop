import { expect, it, vi } from 'vitest'
import { scheduleInitialLoad } from '../src/hooks/useInitialLoad'

it('starts only the current request when an effect is replayed', async () => {
  const load = vi.fn(async () => {})
  const cleanup = scheduleInitialLoad(load)
  cleanup()
  scheduleInitialLoad(load)
  expect(load).not.toHaveBeenCalled()
  await Promise.resolve()
  expect(load).toHaveBeenCalledTimes(1)
})

it('skips a pending request when the component unmounts', async () => {
  const load = vi.fn(async () => {})
  const cleanup = scheduleInitialLoad(load)
  cleanup()
  await Promise.resolve()
  expect(load).not.toHaveBeenCalled()
})
