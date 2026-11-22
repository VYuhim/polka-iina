const { defineConfig } = require("@playwright/test");
if (!process.env.POLKA_UI_OUTPUT) throw new Error("Запускайте через npm run test:ui");

module.exports = defineConfig({
  testDir: __dirname,
  testMatch: "*.spec.cjs",
  outputDir: process.env.POLKA_UI_OUTPUT,
  reporter: "list",
  use: { browserName: "webkit", trace: "retain-on-failure" },
});
