// The analytics side without the harness: the public version's server (its server/index.mjs).
import './moves-apply.mjs'; // first: queued folder moves, before anything reads a project
import { start } from './app.mjs';

start();
