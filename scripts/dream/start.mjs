// npm run dream: the dream sidecar under its venv's Python (WINKELAMP_PY_DREAM overrides the path).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const py = process.env.WINKELAMP_PY_DREAM
  || join(homedir(), '.venvs', 'wa-dream', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
if (!existsSync(py)) { console.error(`no dream Python at ${py} (set WINKELAMP_PY_DREAM)`); process.exit(1); }
const child = spawn(py, [join(dirname(fileURLToPath(import.meta.url)), 'server.py'), ...process.argv.slice(2)], { stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 1));
process.on('SIGINT', () => child.kill());
