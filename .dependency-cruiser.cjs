/**
 * Architectural boundaries. Each rule's `comment` is printed on violation and says how to fix it.
 * @type {import('dependency-cruiser').IConfiguration}
 */
module.exports = {
  forbidden: [
    {
      name: "no-unresolvable",
      severity: "error",
      comment:
        "Import cannot be resolved. If it is a package, add it to THIS package's package.json (pnpm --filter <pkg> add <dep>); workspace packages are only visible where declared.",
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: "no-undeclared-dependency",
      severity: "error",
      comment: "Package is used but not declared in the importing package's package.json.",
      from: {},
      to: { dependencyTypes: ["npm-no-pkg", "npm-unknown"] },
    },
    {
      name: "no-circular",
      severity: "error",
      comment: "Circular import. Extract the shared part into a lower-level module.",
      from: {},
      to: { circular: true },
    },
    {
      name: "shared-is-leaf",
      severity: "error",
      comment:
        "packages/shared holds contracts (Zod schemas, types) used by both browser and server. It must not import other workspace packages.",
      from: { path: "^packages/shared/" },
      to: { path: "^(packages|apps)/", pathNot: "^packages/shared/" },
    },
    {
      name: "packages-do-not-import-apps",
      severity: "error",
      comment: "Libraries must not depend on applications. Move the needed code into a package.",
      from: { path: "^packages/" },
      to: { path: "^apps/" },
    },
    {
      name: "apps-are-independent",
      severity: "error",
      comment: "An application must not reach into another one. Shared code belongs in a package.",
      from: { path: "^apps/([^/]+)/" },
      to: { path: "^apps/", pathNot: "^apps/$1/" },
    },
    {
      name: "evaluation-is-offline-only",
      severity: "error",
      comment: "packages/evaluation measures quality from the outside. Runtime code must not depend on it.",
      from: { path: "^(apps|packages)/", pathNot: "^packages/evaluation/" },
      to: { path: "^packages/evaluation/" },
    },
    {
      name: "ingest-is-offline-only",
      severity: "error",
      comment:
        "packages/ingest holds one-off data tooling (HTML parsing, import). Runtime code must read laws through @pla/db instead.",
      from: { path: "^(apps|packages)/", pathNot: "^packages/ingest/" },
      to: { path: "^packages/ingest/" },
    },
    {
      name: "web-only-uses-shared",
      severity: "error",
      comment:
        "The web app may only import @pla/shared. Server code (core, db) must stay behind the HTTP API so the frontend can be deployed separately (e.g. Cloudflare).",
      from: { path: "^apps/web/" },
      to: { path: "^packages/", pathNot: "^packages/shared/" },
    },
    {
      name: "routes-go-through-services",
      severity: "error",
      comment:
        "API route handlers must not access the database or LLM clients directly. Put that logic in apps/api/src/services/ and call it from the route.",
      from: { path: "^apps/api/src/routes/" },
      to: { path: "^packages/(db|core)/" },
    },
    {
      name: "agent-does-not-touch-db",
      severity: "error",
      comment:
        "Agent nodes must not query the database directly. Use a tool or retrieval function injected through dependencies.",
      from: { path: "^packages/core/src/agent/" },
      to: { path: "^packages/db/" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: "(^|/)(\\.next|dist|coverage)/|\\.d\\.ts$" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.base.json" },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "default"],
      extensions: [".ts", ".tsx", ".js", ".json"],
    },
  },
};
