import { bundle } from "@remotion/bundler";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
await bundle({ entryPoint: path.join(here, "src/index.ts"), outDir: path.join(here, "bundle") });
console.log("prebundled");
