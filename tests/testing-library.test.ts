import '@testing-library/jest-dom/vitest'
import { getDefaultNormalizer } from '@testing-library/react'
import { expect, it } from 'vitest'

// The rest of this suite runs in Node and never imports the UI test adapters.
// Check their shared DOM peer and Vitest matcher registration without a browser.
it('loads Testing Library with its DOM helpers and Vitest matchers', () => {
  expect(getDefaultNormalizer()('  Upload\n  document ')).toBe('Upload document')
  expect(null).not.toBeInTheDocument()
})
