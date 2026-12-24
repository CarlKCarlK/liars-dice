import { copyFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "esbuild";

const rootDir = process.cwd();
const clientSrcDir = resolve(rootDir, "src/client");
const outDir = resolve(rootDir, "dist/client");

await mkdir(outDir, { recursive: true });

await build({
  entryPoints: [resolve(clientSrcDir, "main.ts")],
  outfile: resolve(outDir, "main.js"),
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["es2022", "safari15", "chrome100"],
  minify: process.env.NODE_ENV === "production",
  sourcemap: true,
});

await Promise.all([
  copyFile(resolve(clientSrcDir, "index.html"), resolve(outDir, "index.html")),
  copyFile(resolve(clientSrcDir, "style.css"), resolve(outDir, "style.css")),
]);

console.log("Built client assets to dist/client");
