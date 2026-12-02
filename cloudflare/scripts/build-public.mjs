import { cp, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const frontend = resolve(project, "..", "frontend");
const extras = join(project, "static-extra");
const staging = join(project, ".public-build");
const publicDir = join(project, "public");

async function copyContents(source, destination) {
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error(`Static asset cannot be a symlink: ${entry.name}`);
    await cp(join(source, entry.name), join(destination, entry.name), { recursive: true, force: true });
  }
}

await rm(staging, { recursive: true, force: true });
await mkdir(staging, { recursive: true });
await copyContents(frontend, staging);
await copyContents(extras, staging);

const indexPath = join(staging, "index.html");
const index = await readFile(indexPath, "utf8");
if (!/<html\b[^>]*>/i.test(index)) throw new Error("frontend/index.html has no html element");
const configured = index.replace(/<html\b([^>]*)>/i, (_match, attrs) =>
  `<html${attrs.replace(/\sdata-api=("[^"]*"|'[^']*')/i, "")} data-api="/api/v1">`);
await writeFile(indexPath, configured);

await rm(publicDir, { recursive: true, force: true });
await rename(staging, publicDir);
console.log(`Built ${publicDir} from frontend and static-extra`);
