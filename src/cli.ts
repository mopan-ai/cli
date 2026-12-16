#!/usr/bin/env node
import { main } from "./main.ts";

if (typeof fetch !== "function") {
  console.error("mopan needs Node.js 20 or later.");
  process.exit(1);
}
main(process.argv.slice(2)).then(code => process.exit(code), error => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
});
