// Vercel's zero-config Hono entry. Sentry can't be preloaded with --import there, so it's
// initialized first here instead. Local dev and `npm start` run src/server.ts
import './instrument.js'
export { default } from './app.js'
