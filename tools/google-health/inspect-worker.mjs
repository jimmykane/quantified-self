import { parentPort, workerData } from 'node:worker_threads';
import { inspectExport } from './compare.mjs';

const result = await inspectExport(Buffer.from(workerData.bytes), workerData.exercise);

parentPort.postMessage(result);
