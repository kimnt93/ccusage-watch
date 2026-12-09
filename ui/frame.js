// The Orca plugin frame: it asks the plugin's worker, which is the only way out of the frame.
import { createApp } from './app.js';

const { orca } = window;
const ask = (name, input) => orca.plugin.request(name, input, { timeoutMs: 30_000 });

// A custom editor frame must take its document; its content is not used.
orca.document?.onDidChange(() => {});

createApp({ ask });
