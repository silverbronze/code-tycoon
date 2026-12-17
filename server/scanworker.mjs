// The thread that lists the session folders (asked by scan.mjs).
import { parentPort } from 'node:worker_threads';
import { transcriptFolders } from './paths.mjs';

parentPort.on('message', () => parentPort.postMessage(transcriptFolders()));
