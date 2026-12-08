import { existsSync, globSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vite-plus/test";

const dist = resolve(import.meta.dirname, "../../dist");

it.skipIf(!existsSync(dist))("keeps bundle entries without source maps", () => {
  for (const entry of ["index", "cli", "mcp", "ai", "tools"]) {
    expect(existsSync(join(dist, `${entry}.mjs`)), entry).toBe(true);
  }
  for (const entry of ["index", "mcp", "ai"]) {
    expect(existsSync(join(dist, `${entry}.d.mts`)), entry).toBe(true);
  }

  const pointers = globSync("**/*.{mjs,d.mts}", { cwd: dist }).filter((file) =>
    /sourceMappingURL\s*=/.test(readFileSync(join(dist, file), "utf8")),
  );

  expect([...globSync("**/*.map", { cwd: dist }), ...pointers]).toEqual([]);
});
