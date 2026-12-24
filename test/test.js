const assert = require("assert");
const { Notice } = require("obsidian");
const PluginProfiles = require("./main.js");

/* ---------- 模拟 Obsidian 环境 ---------- */
const ALL = [
  "dataview", "tasks", "templater", "weread", "tag-wrangler",
  "simpread", "recent-files", "query-control", "periodic-para", "editing-toolbar",
  "brat", "zoom", "prettifier", "fullscreen", "auto-link-title",
  "remotely-save", "obsidian-git", "homepage", "graph-presets", "excalidraw",
  "plugin-profiles",
];
const manifests = {};
ALL.forEach((id) => { manifests[id] = { id, name: id, description: "desc of " + id }; });

const enabled = new Set([
  "dataview", "tasks", "templater", "weread", "tag-wrangler",
  "simpread", "recent-files", "query-control", "periodic-para", "editing-toolbar",
  "remotely-save", "obsidian-git", "plugin-profiles",
]); // 13 个（含自身）

const app = {
  plugins: {
    manifests,
    enabledPlugins: enabled,
    async enablePlugin(id) { if (!manifests[id]) throw new Error("no manifest " + id); enabled.add(id); },
    async disablePlugin(id) { enabled.delete(id); },
    async saveEnabledPlugins() {},
  },
};

let store = null;
const p = new PluginProfiles();
p.app = app;
p.loadData = async () => store;
p.saveData = async (d) => { store = JSON.parse(JSON.stringify(d)); };

const on = () => ALL.filter((id) => enabled.has(id));

(async () => {
  await p.loadSettings();
  p.settings.showStatusBar = false;
  p.settings.pinned = ["remotely-save", "obsidian-git"];

  /* ---- T1. 保存档案 A = 当前 13 个 ---- */
  await p.saveSlot("A");
  assert.strictEqual(p.getProfile("A").known.length, 21, "A 追踪范围应为 21");
  assert.strictEqual(p.getProfile("A").enabled.length, 13, "A 启用数应为 13");
  console.log("T1  保存档案 A      OK");

  /* ---- T2. 手工做出档案 B：只留 5 个 ---- */
  ["simpread", "recent-files", "query-control", "periodic-para", "editing-toolbar",
    "dataview", "tasks", "templater"].forEach((id) => enabled.delete(id));
  assert.deepStrictEqual(on(), ["weread", "tag-wrangler", "remotely-save", "obsidian-git", "plugin-profiles"]);
  await p.saveSlot("B");
  assert.strictEqual(p.getProfile("B").enabled.length, 5, "B 启用数应为 5");
  console.log("T2  保存档案 B      OK");

  /* ---- T3. A -> B ---- */
  await p.applySlot("B");
  assert.deepStrictEqual(on(), ["weread", "tag-wrangler", "remotely-save", "obsidian-git", "plugin-profiles"]);
  assert.strictEqual(p.settings.active, "B");
  console.log("T3  切到 B          OK");

  /* ---- T4. B -> A ---- */
  await p.applySlot("A");
  assert.strictEqual(on().length, 13);
  assert.strictEqual(p.settings.active, "A");
  assert.strictEqual(p.settings.previousActive, "B");
  console.log("T4  切回 A          OK");

  /* ---- T5. 增量插件不被改动 + untracked 汇总 ---- */
  ALL.push("brand-new-plugin");
  manifests["brand-new-plugin"] = { id: "brand-new-plugin", name: "Brand New" };
  enabled.add("brand-new-plugin");

  const untracked = p.untrackedPluginsSummary();
  assert.strictEqual(untracked.length, 1);
  assert.strictEqual(untracked[0].id, "brand-new-plugin");
  assert.deepStrictEqual(untracked[0].missingIn, ["A", "B"]);

  await p.applySlot("B");
  assert.ok(enabled.has("brand-new-plugin"), "增量插件切到 B 应保持启用");
  await p.applySlot("A");
  assert.ok(enabled.has("brand-new-plugin"), "增量插件切回 A 应保持启用");
  console.log("T5  增量插件保护    OK");

  /* ---- T6. 锁定名单保护 ---- */
  p.getProfile("A").enabled = p.getProfile("A").enabled.filter((x) => x !== "remotely-save");
  enabled.delete("remotely-save");
  await p.applySlot("A");
  assert.ok(!enabled.has("remotely-save"), "锁定插件不应被切换打开");
  enabled.add("remotely-save");
  p.getProfile("A").enabled.push("remotely-save");
  console.log("T6  锁定名单保护    OK");

  /* ---- T7. 多步历史与撤销 ---- */
  enabled.delete("brand-new-plugin");
  const snapBefore = on().slice().sort();
  await p.applySlot("B");
  assert.notDeepStrictEqual(on().slice().sort(), snapBefore);
  await p.undoLast();
  assert.deepStrictEqual(on().slice().sort(), snapBefore, "撤销应回到切换前状态");
  console.log("T7  切换与撤销      OK");

  /* ---- T8. 自身永不被关闭 ---- */
  const selfId = "plugin-profiles";
  p.getProfile("B").enabled = p.getProfile("B").enabled.filter((x) => x !== selfId);
  await p.applySlot("B");
  assert.ok(enabled.has(selfId), "本插件自身必须始终保持启用");
  console.log("T8  自我保护        OK");

  /* ---- T9. 未保存档案保护 ---- */
  const savedBackup = p.getProfile("A").savedAt;
  p.getProfile("A").savedAt = null;
  Notice.log.length = 0;
  await p.applySlot("A");
  assert.ok(Notice.log[0].indexOf("还没有保存过") !== -1);
  p.getProfile("A").savedAt = savedBackup;
  console.log("T9  空档案保护      OK");

  /* ---- T10. 静态审计：只碰开关，无文件写入/不合规 API 调用 ---- */
  const src = require("fs").readFileSync("./main.js", "utf8");
  [
    "require(\"fs\")",
    "writeFile",
    "adapter.",
    "vault.modify",
    "vault.create",
    "vault.append",
    "vault.process",
    "vault.delete",
    "innerHTML",
    "outerHTML",
    "execCommand",
    ".style.",
    "setTooltip",
    "aria-label",
    "setAttribute(\"title",
  ].forEach((k) => {
    assert.ok(src.indexOf(k) === -1, "源码中不应出现禁用/不合规调用: " + k);
  });
  assert.ok(src.indexOf("loadData") !== -1 && src.indexOf("saveData") !== -1);
  console.log("T10 静态合规审计    OK");

  /* ---- T11. v1 -> v2 无损数据迁移 ---- */
  const v1Raw = {
    slots: {
      A: { enabled: ["dataview", "plugin-profiles"], known: ["dataview", "tasks", "plugin-profiles"], savedAt: 1000, note: "少数" },
      B: { enabled: ["dataview", "tasks", "plugin-profiles"], known: ["dataview", "tasks", "plugin-profiles"], savedAt: 2000, note: "多数" },
    },
    active: "A",
    pinned: ["remotely-save"],
    showStatusBar: true,
    lastOp: { enabled: ["dataview", "tasks", "plugin-profiles"], touched: ["tasks"], active: "B", at: 3000 },
  };
  let migStore = v1Raw;
  const p2 = new PluginProfiles();
  p2.app = app;
  p2.loadData = async () => migStore;
  p2.saveData = async (d) => { migStore = JSON.parse(JSON.stringify(d)); };
  await p2.loadSettings();

  assert.strictEqual(p2.settings.schemaVersion, 2);
  assert.strictEqual(p2.getProfile("A").name, "少数", "短备注应自动升级为档案名称");
  assert.strictEqual(p2.getProfile("B").name, "多数");
  assert.strictEqual(p2.settings.active, "A");
  assert.strictEqual(p2.settings.previousActive, "B");
  assert.strictEqual(p2.settings.history.length, 1, "v1 lastOp 应迁入 history");
  assert.deepStrictEqual(p2.settings.history[0].touched, ["tasks"]);
  console.log("T11 v1→v2 无损迁移  OK");

  /* ---- T12. 多档案 CRUD（极简创建 / 复制 / 排序 / 删除）---- */
  const minProf = await p.createProfile({ name: "极简专注", mode: "minimal", icon: "🧘", color: "purple" });
  assert.deepStrictEqual(minProf.enabled, ["obsidian-git", "plugin-profiles", "remotely-save"]);
  assert.strictEqual(p.listProfiles().length, 3);
  const cloneProf = await p.createProfile({ name: "极简副本", mode: "clone", sourceId: minProf.id });
  assert.deepStrictEqual(cloneProf.enabled, minProf.enabled);
  await p.moveProfile(cloneProf.id, -1);
  assert.strictEqual(p.settings.profileOrder[2], cloneProf.id);
  await p.deleteProfile(cloneProf.id);
  assert.strictEqual(p.listProfiles().length, 3);
  console.log("T12 多档案 CRUD     OK");

  /* ---- T13. 直接编辑档案 + 覆盖前快照恢复 ---- */
  const origAEnabled = p.getProfile("A").enabled.slice();
  await p.updateProfilePlugins("A", ["dataview", "plugin-profiles"], p.installedIds(), { name: "写作模式" });
  assert.strictEqual(p.getProfile("A").name, "写作模式");
  assert.strictEqual(p.getProfile("A").enabled.length, 2);
  assert.ok(p.getProfile("A").prevSnapshot, "应保留修改前快照");
  assert.deepStrictEqual(p.getProfile("A").prevSnapshot.enabled, origAEnabled.slice().sort());

  await p.restorePreviousSnapshot("A");
  assert.deepStrictEqual(p.getProfile("A").enabled, origAEnabled.slice().sort(), "应一键恢复修改前");
  console.log("T13 离线编辑与恢复  OK");

  /* ---- T14. 一键在当前与上一个档案间互切 ---- */
  await p.applyProfile("A");
  await p.applyProfile("B");
  assert.strictEqual(p.settings.active, "B");
  assert.strictEqual(p.settings.previousActive, "A");
  await p.togglePreviousProfile();
  assert.strictEqual(p.settings.active, "A");
  await p.togglePreviousProfile();
  assert.strictEqual(p.settings.active, "B");
  console.log("T14 A⇄B 一键互切    OK");

  /* ---- T15. 实时状态偏离检测 ---- */
  assert.strictEqual(p.computeDiff("B").isExactMatch, true);
  enabled.add("dataview"); // 手动偏离
  const driftDiff = p.computeDiff("B");
  assert.strictEqual(driftDiff.isExactMatch, false);
  assert.ok(driftDiff.disable.indexOf("dataview") !== -1);
  await p.applyProfile("B");
  assert.strictEqual(p.computeDiff("B").isExactMatch, true);
  console.log("T15 偏离检测与恢复  OK");

  /* ---- T16. 纳入新装插件 + 清理已卸载插件 ---- */
  const addedCount = await p.incorporateExtra("B", ["brand-new-plugin"], "on");
  assert.strictEqual(addedCount, 1);
  assert.ok(p.getProfile("B").known.indexOf("brand-new-plugin") !== -1);
  assert.ok(p.getProfile("B").enabled.indexOf("brand-new-plugin") !== -1);

  p.getProfile("B").known.push("deleted-ghost-plugin");
  p.getProfile("B").enabled.push("deleted-ghost-plugin");
  assert.deepStrictEqual(p.computeDiff("B").missing, ["deleted-ghost-plugin"]);
  const cleaned = await p.cleanMissing("B");
  assert.strictEqual(cleaned, 1);
  assert.strictEqual(p.computeDiff("B").missing.length, 0);
  console.log("T16 纳入与清理      OK");

  /* ---- T17. 档案对比 ---- */
  const cmp = p.compareProfiles("A", "B");
  assert.ok(cmp.onlyA.includes("dataview"));
  assert.ok(cmp.bothOn.includes("weread"));
  console.log("T17 档案差异对比    OK");

  /* ---- T18. 临时极简锁定模式 + 撤销还原 ---- */
  await p.applyProfile("A");
  const beforeMin = on().slice().sort();
  await p.applyMinimalLocked();
  assert.deepStrictEqual(on().slice().sort(), ["obsidian-git", "plugin-profiles", "remotely-save"]);
  await p.undoLast();
  assert.deepStrictEqual(on().slice().sort(), beforeMin);
  console.log("T18 临时极简与撤销  OK");

  /* ---- T19. JSON 导出与导入 ---- */
  const exported = p.exportConfigJson("A");
  const countBefore = p.listProfiles().length;
  const imported = await p.importConfigJson(exported);
  assert.strictEqual(imported, 1);
  assert.strictEqual(p.listProfiles().length, countBefore + 1);
  console.log("T19 JSON 导入导出   OK");

  /* ---- T20. 并发切换防重入锁 ---- */
  p._switching = true;
  const blocked = await p.applyProfile("B");
  assert.strictEqual(blocked, false);
  p._switching = false;
  console.log("T20 并发防重入锁    OK");

  console.log("\n全部 20 项测试通过 ✅");
})().catch((e) => { console.error("测试失败 ❌", e); process.exit(1); });
