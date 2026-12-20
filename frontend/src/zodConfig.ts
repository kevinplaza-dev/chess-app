import { z } from "zod";

// Interpreted parsing only: zod's compiled fast path (and its probe) needs eval, which the CSP forbids.
// main.tsx imports this first, because object schemas pick their parser when they are created.
z.config({ jitless: true });
