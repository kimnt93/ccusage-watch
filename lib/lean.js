// The worker runs in a process of its own, so a smaller young generation is its to choose: the
// garbage of a refresh then stays lower than with V8's defaults.
import { setFlagsFromString } from 'node:v8';

setFlagsFromString('--optimize-for-size');
setFlagsFromString('--max-semi-space-size=2');
