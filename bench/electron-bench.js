"use strict";

// Run with Electron. The benchmark loads only the local fixture and the
// explicitly selected Etch builds. No Electron dependency is shipped.
// eslint-disable-next-line n/no-missing-require
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    out: { type: "string" },
    baseline: { type: "string" },
    library: { type: "string" },
    retention: { type: "boolean" },
  },
});
if (!values.out) throw new Error("Provide --out <new benchmark directory>");
const out = path.resolve(values.out);
fs.mkdirSync(out);
app.setPath("userData", path.join(out, "profile"));

async function measure(win) {
  const contents = win.webContents;
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event) => event.preventDefault());
  await win.loadFile(path.join(__dirname, "renderer.html"));
  const dev = contents.debugger;
  dev.attach("1.3");
  await dev.sendCommand("Performance.enable");
  const metrics = async () =>
    Object.fromEntries(
      (await dev.sendCommand("Performance.getMetrics")).metrics.map(({ name, value }) => [
        name,
        value,
      ]),
    );
  const call = (method, ...args) =>
    contents.executeJavaScript(
      "require('./" +
        (values.retention ? "retention" : "renderer") +
        "-cases.js')." +
        method +
        "(..." +
        JSON.stringify(args) +
        ")",
    );
  const candidate = values.library
    ? path.resolve(values.library)
    : path.resolve(__dirname, "../lib");
  const baseline = values.baseline ? path.resolve(values.baseline) : null;
  const report = {
    electron: process.versions.electron,
    window: await call("environment"),
    samples: [],
  };
  for (const library of baseline ? [baseline, candidate, candidate, baseline] : [candidate]) {
    const build = library === baseline ? "baseline" : "candidate";
    for (const name of await call("cases", library)) {
      await call("prepare", library, name);
      if (values.retention) {
        // A WeakRef target survives the job that created or read it.
        // Keep collection and inspection in separate renderer jobs.
        for (const phase of ["pending", "settled"]) {
          if (phase === "settled") await call("drain");
          await dev.sendCommand("HeapProfiler.collectGarbage");
          await dev.sendCommand("HeapProfiler.collectGarbage");
          report.samples.push({ build, name, phase, ...(await call("inspect")) });
        }
        await call("reset");
        continue;
      }
      const before = await metrics();
      const timing = await call("run");
      const after = await metrics();
      const checks = await call("verify");
      report.samples.push({
        build,
        name,
        ...timing,
        layouts: after.LayoutCount - before.LayoutCount,
        styles: after.RecalcStyleCount - before.RecalcStyleCount,
        ...checks,
      });
    }
  }
  dev.detach();
  return report;
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 980,
    height: 720,
    show: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  try {
    const report = await measure(win);
    fs.writeFileSync(path.join(out, "results.json"), JSON.stringify(report, null, 2) + "\n");
    console.table(report.samples);
  } catch (error) {
    fs.writeFileSync(path.join(out, "failure.txt"), String(error.stack || error));
    console.error(error);
    process.exitCode = 1;
  } finally {
    win.close();
    app.quit();
  }
});
