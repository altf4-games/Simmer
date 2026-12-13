// Dev tool: builds a demo repo mid-night. Usage: pnpm --filter simmer-cli demo <dir> [iso-time]
import { buildDemo } from '../src/demo.ts';

const dir = process.argv[2];
if (!dir) throw new Error('usage: demo <dir> [iso-time]');
console.log(buildDemo(dir, process.argv[3] ? Date.parse(process.argv[3]) : Date.now()));
