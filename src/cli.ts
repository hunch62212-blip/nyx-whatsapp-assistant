// Test without WhatsApp: npm run ask -- "what have I been working on?"
import { answer } from "./gemini.js";
console.log(await answer("cli", process.argv.slice(2).join(" ") || "What is this repo about?"));
