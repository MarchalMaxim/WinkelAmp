/// <reference types="vite/client" />
// The pulse list as bundled by Vite. Browser only: pure modules and tests use pulse.ts.
import pulseJson from '/lab/pulse.json?raw';
import { parsePulse, type PulseList } from './pulse';

export const PULSE: PulseList = parsePulse(pulseJson);
export const PULSE_IDS: readonly string[] = [...PULSE.keys()];
