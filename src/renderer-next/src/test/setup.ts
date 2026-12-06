import '@testing-library/jest-dom/vitest';

import { vi } from 'vitest';

vi.stubGlobal('matchMedia', (media: string) => ({
  matches: false, media, addEventListener() {}, removeEventListener() {},
}));
vi.stubGlobal('ResizeObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
});
HTMLElement.prototype.scrollIntoView = vi.fn();
