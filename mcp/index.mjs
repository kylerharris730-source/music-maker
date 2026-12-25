#!/usr/bin/env node
// Starts the MCP server. A file of its own, because an AI app's launcher may
// load it in a way that server.mjs cannot tell from being imported.
import { serve } from './server.mjs';

serve();
