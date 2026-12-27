import { installPolyfills } from './polyfills.mjs';
installPolyfills(globalThis);
await import('./app.js');
