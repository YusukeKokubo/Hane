import type { HaneApi } from '../preload/ui.ts';

declare global {
  interface Window {
    hane: HaneApi;
  }
}
