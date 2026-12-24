import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcPath = path.join(root, "src", "main.js");
const outPath = path.join(root, "main.js");

execFileSync(process.execPath, ["--check", srcPath], { stdio: "inherit" });

const source = fs.readFileSync(srcPath);
fs.writeFileSync(outPath, source);

console.log(`Built main.js from src/main.js (${source.length} bytes)`);
