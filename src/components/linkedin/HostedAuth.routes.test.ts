import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

// The Connect button and the return-from-Unipile sync reach the API by a plain
// string. Nothing type-checks those strings, so a wrong one only shows up in
// production, as "Could not start the LinkedIn connection flow". This fails as
// soon as an address in HostedAuth.tsx has no route file behind it.
const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, "../../app");
const source = readFileSync(join(here, "HostedAuth.tsx"), "utf8");

function fetchedApiPaths(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/fetch\(\s*["'`](\/api\/[^"'`?]+)["'`]/g)) {
    const path = match[1];
    if (path) found.push(path);
  }
  return found;
}

describe("HostedAuth API addresses", () => {
  const paths = fetchedApiPaths(source);

  test("the component calls the hosted-auth and the sync endpoint", () => {
    assert.equal(paths.length, 2);
    assert.ok(paths.some((p) => p.endsWith("/hosted-auth")));
    assert.ok(paths.some((p) => p.endsWith("/sync")));
  });

  for (const path of paths) {
    test(`${path} has a route file`, () => {
      const routeFile = join(appDir, ...path.split("/").filter(Boolean), "route.ts");
      assert.ok(existsSync(routeFile), `no route file at ${routeFile}`);
    });
  }
});
