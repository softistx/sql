import ts from "typescript";
const cfgPath = "tsconfig.json";
const cfg = ts.getParsedCommandLineOfConfigFile(cfgPath, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} })!;
const files = new Map<string, { v: number }>();
const host: ts.LanguageServiceHost = {
  getScriptFileNames: () => cfg.fileNames, getScriptVersion: () => "1", getCurrentDirectory: () => process.cwd(),
  getScriptSnapshot: (f) => ts.sys.fileExists(f) ? ts.ScriptSnapshot.fromString(ts.sys.readFile(f)!) : undefined,
  getCompilationSettings: () => cfg.options, getDefaultLibFileName: ts.getDefaultLibFilePath, fileExists: ts.sys.fileExists, readFile: ts.sys.readFile, readDirectory: ts.sys.readDirectory,
};
// virtual probe file
const probe = process.cwd() + "/test/probe.ts";
const raw = `import { db, orders } from "../fixture/schema.ts";\ndb.find(orders, { with: { cus@@A } });\ndb.select({ a: orders.@@B }).from(orders);\ndb.find(orders, { with: { orderLines: { with: { orderLine@@C } } } });\n`;
const marks = { "/*A*/": raw.indexOf("@@A"), "/*B*/": raw.indexOf("@@B") - 3, "/*C*/": raw.indexOf("@@C") - 6 };
const src = raw.replace("@@A", "").replace("@@B", "").replace("@@C", "");
const orig = host.getScriptSnapshot!;
host.getScriptSnapshot = (f) => f === probe ? ts.ScriptSnapshot.fromString(src) : orig(f);
host.getScriptFileNames = () => [...cfg.fileNames, probe];
host.fileExists = (f) => f === probe || ts.sys.fileExists(f);
const ls = ts.createLanguageService(host);
for (const [label, mark] of [["with level 1", "/*A*/"], ["column pick", "/*B*/"], ["with level 2", "/*C*/"]] as const) {
  const pos = marks[mark];
  const t0 = performance.now(); const r1 = ls.getCompletionsAtPosition(probe, pos, {}); const cold = performance.now() - t0;
  const t1 = performance.now(); const r2 = ls.getCompletionsAtPosition(probe, pos + 0, {}); const warm = performance.now() - t1;
  console.log(label, "first(incl. program build):", cold.toFixed(0), "ms; repeat:", warm.toFixed(0), "ms;", r1?.entries.length, "entries", r1?.entries.slice(0, 5).map((e) => e.name).join(","));
}
for (const [k, p] of Object.entries(marks)) console.log(k, JSON.stringify(src.slice(p - 14, p) + "|" + src.slice(p, p + 6)));
