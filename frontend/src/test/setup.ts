import "@testing-library/jest-dom/vitest"

import { cleanup } from "@testing-library/react"
import { afterEach } from "vitest"

// Unmount every rendered tree between tests (globals are disabled, so the
// automatic Testing Library cleanup does not run on its own).
afterEach(() => {
  cleanup()
})
