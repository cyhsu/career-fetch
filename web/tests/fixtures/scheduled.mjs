import fs from "node:fs";
import path from "node:path";

export function writePrerequisites(root) {
  fs.mkdirSync(path.join(root, "config"));
  fs.mkdirSync(path.join(root, "modes"));
  fs.writeFileSync(path.join(root, "resume.md"), "# Synthetic\n");
  fs.writeFileSync(path.join(root, "config/profile.yml"), "language: {output: en}\n");
  fs.writeFileSync(path.join(root, "modes/_profile.md"), "# Synthetic targeting\n");
  fs.writeFileSync(path.join(root, "portals.yml"), "title_filter: {positive: [Analyst]}\n");
}

export function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith("CAREER_OPS_")) delete env[key];
  return { ...env, ...extra };
}
