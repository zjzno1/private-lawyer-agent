import { defineConfig } from "drizzle-kit";

/** Only used to generate migrations from the schema; it never connects to a database. */
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./migrations",
});
