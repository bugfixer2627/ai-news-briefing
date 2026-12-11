const { copyFileSync, lstatSync, mkdirSync, readdirSync } = require("node:fs");
const { join } = require("node:path");

const root = join(__dirname, "..");
const output = join(root, "dist");
const assets = ["index.html", "script.js", "style.css"];

mkdirSync(output, { recursive: true });
if (!lstatSync(output).isDirectory()) throw new Error("dist must be a regular directory.");

for (const entry of readdirSync(output, { withFileTypes: true })) {
  if (!assets.includes(entry.name) || !entry.isFile() || lstatSync(join(output, entry.name)).nlink !== 1) {
    throw new Error("Unexpected file in dist. Use an empty directory for the public build.");
  }
}

for (const asset of assets) {
  const source = join(root, asset);
  if (!lstatSync(source).isFile()) throw new Error("Public asset must be a regular file: " + asset);
  copyFileSync(source, join(output, asset));
}
console.log("dist contains index.html, script.js and style.css.");
