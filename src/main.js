"use strict";

/*
 * 插件档案 Plugin Profiles v2.0
 * ------------------------------------------------------------------
 * 只保存 / 恢复「插件启用状态」。不读写任何插件的配置，
 * 因此每个插件自己的数据、设置、样式完全不受影响。
 *
 * 切换语义（快照式）：
 *   - 保存档案时，记录当时「全部已安装插件 ID」= 追踪范围 known，
 *     以及其中处于启用状态的插件 = enabled
 *   - 切换时，只对「追踪范围内且当前仍然安装」的插件恢复开关状态
 *   - 保存之后才安装的插件不在追踪范围内 → 完全不改动（增量插件）
 *   - 锁定名单中的插件 + 本插件自身 → 永不改动
 */

const obsidian = require("obsidian");
const {
  Plugin,
  PluginSettingTab,
  Setting,
  Notice,
  Modal,
  FuzzySuggestModal,
  Menu,
  setIcon,
} = obsidian;

const SCHEMA_VERSION = 2;
const MAX_HISTORY = 12;

const ICON_PRESETS = ["⚡", "🚀", "✍️", "🎨", "🧘", "🔍", "📦", "🛠️", "🎯", "🌙", "📚", "🧪"];

const COLOR_PRESETS = [
  { id: "default", label: "默认" },
  { id: "blue", label: "蓝" },
  { id: "green", label: "绿" },
  { id: "orange", label: "橙" },
  { id: "purple", label: "紫" },
  { id: "pink", label: "粉" },
  { id: "red", label: "红" },
];

const DEFAULT_ICONS = ["⚡", "🚀", "✍️", "🎨", "🧘", "🔍"];
const DEFAULT_COLORS = ["blue", "green", "orange", "purple", "pink", "red"];

function defaultProfile(id, name, icon, color) {
  return {
    id: id,
    name: name || ("档案 " + id),
    icon: icon || "📦",
    color: color || "default",
    note: "",
    enabled: [],
    known: [],
    savedAt: null,
    prevSnapshot: null,
  };
}

function defaultSettings() {
  return {
    schemaVersion: SCHEMA_VERSION,
    profiles: {
      A: defaultProfile("A", "档案 A", "⚡", "blue"),
      B: defaultProfile("B", "档案 B", "🚀", "green"),
    },
    profileOrder: ["A", "B"],
    active: null,
    previousActive: null,
    pinned: [],
    showStatusBar: true,
    statusBarClickAction: "panel", // "panel" | "menu"
    confirmBeforeSwitch: false,
    history: [],
  };
}

function uniqSorted(arr) {
  return Array.from(new Set(Array.isArray(arr) ? arr : [])).sort();
}

function fmtTime(ts) {
  if (!ts) return "从未保存";
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, "0");
  return (
    d.getFullYear() +
    "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) +
    " " + p(d.getHours()) + ":" + p(d.getMinutes())
  );
}

function fmtShortTime(ts) {
  if (!ts) return "未保存";
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, "0");
  return p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
}

function genProfileId(existingMap) {
  let n = 1;
  while (existingMap["p_" + n]) n += 1;
  return "p_" + n;
}

function safeSetIcon(el, iconName) {
  if (typeof setIcon === "function") {
    try {
      setIcon(el, iconName);
      return true;
    } catch (e) {
      return false;
    }
  }
  return false;
}

/* ============================ 数据迁移 ============================ */

function migrateSettings(raw) {
  const base = defaultSettings();
  if (!raw || typeof raw !== "object") return base;

  // 已是 v2 结构
  if (raw.schemaVersion >= 2 && raw.profiles && typeof raw.profiles === "object") {
    const settings = Object.assign(base, raw);
    settings.schemaVersion = SCHEMA_VERSION;
    const profiles = {};
    const keys = Object.keys(raw.profiles);
    keys.forEach((id, idx) => {
      const src = raw.profiles[id] || {};
      profiles[id] = {
        id: id,
        name: (src.name && String(src.name).trim()) || ("档案 " + id),
        icon: src.icon !== undefined ? String(src.icon) : DEFAULT_ICONS[idx % DEFAULT_ICONS.length],
        color: src.color || DEFAULT_COLORS[idx % DEFAULT_COLORS.length],
        note: src.note ? String(src.note) : "",
        enabled: uniqSorted(src.enabled),
        known: uniqSorted(src.known),
        savedAt: src.savedAt || null,
        prevSnapshot:
          src.prevSnapshot && Array.isArray(src.prevSnapshot.enabled)
            ? {
                enabled: uniqSorted(src.prevSnapshot.enabled),
                known: uniqSorted(src.prevSnapshot.known),
                savedAt: src.prevSnapshot.savedAt || null,
              }
            : null,
      };
    });
    settings.profiles = profiles;

    const validOrder = (Array.isArray(raw.profileOrder) ? raw.profileOrder : []).filter(
      (id) => Boolean(profiles[id])
    );
    keys.forEach((id) => {
      if (validOrder.indexOf(id) === -1) validOrder.push(id);
    });
    settings.profileOrder = validOrder;
    if (settings.active && !profiles[settings.active]) settings.active = null;
    if (settings.previousActive && !profiles[settings.previousActive]) settings.previousActive = null;
    if (!Array.isArray(settings.pinned)) settings.pinned = [];
    if (!Array.isArray(settings.history)) settings.history = [];
    if (settings.statusBarClickAction !== "menu") settings.statusBarClickAction = "panel";
    settings.confirmBeforeSwitch = Boolean(settings.confirmBeforeSwitch);
    settings.showStatusBar = settings.showStatusBar !== false;
    return settings;
  }

  // 从 v1 (slots.A / slots.B) 无损迁移
  const slots = raw.slots || {};
  const slotKeys = Object.keys(slots);
  if (!slotKeys.length) slotKeys.push("A", "B");

  const profiles = {};
  const profileOrder = [];

  slotKeys.forEach((slot, idx) => {
    const s = slots[slot] || {};
    const rawNote = (s.note && String(s.note).trim()) || "";
    const promoteNoteAsName = rawNote.length > 0 && rawNote.length <= 16;
    profiles[slot] = {
      id: slot,
      name: promoteNoteAsName ? rawNote : ("档案 " + slot),
      icon: DEFAULT_ICONS[idx % DEFAULT_ICONS.length],
      color: DEFAULT_COLORS[idx % DEFAULT_COLORS.length],
      note: promoteNoteAsName ? "" : rawNote,
      enabled: uniqSorted(s.enabled),
      known: uniqSorted(s.known),
      savedAt: s.savedAt || null,
      prevSnapshot: null,
    };
    profileOrder.push(slot);
  });

  const active = raw.active && profiles[raw.active] ? raw.active : null;
  let previousActive = null;
  if (raw.lastOp && raw.lastOp.active && profiles[raw.lastOp.active] && raw.lastOp.active !== active) {
    previousActive = raw.lastOp.active;
  } else if (active) {
    const other = profileOrder.find((id) => id !== active && profiles[id].savedAt);
    if (other) previousActive = other;
  }

  const history = [];
  if (raw.lastOp && Array.isArray(raw.lastOp.touched) && raw.lastOp.touched.length) {
    history.push({
      at: raw.lastOp.at || Date.now(),
      fromActive: raw.lastOp.active === undefined ? null : raw.lastOp.active,
      toProfileId: active,
      toProfileName: active && profiles[active] ? profiles[active].name : "未知档案",
      enabledBefore: uniqSorted(raw.lastOp.enabled),
      touched: uniqSorted(raw.lastOp.touched),
      enabledCount: null,
      disabledCount: null,
    });
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    profiles: profiles,
    profileOrder: profileOrder,
    active: active,
    previousActive: previousActive,
    pinned: uniqSorted(raw.pinned),
    showStatusBar: raw.showStatusBar !== false,
    statusBarClickAction: "panel",
    confirmBeforeSwitch: false,
    history: history,
  };
}

/* ================================ 主插件 ================================ */

class PluginProfiles extends Plugin {
  async onload() {
    await this.loadSettings();

    this.statusEl = null;
    this._switching = false;
    this._registeredDynamicCmdIds = new Set();

    this.addRibbonIcon("layers", "插件档案：切换 / 管理", () => {
      new SwitcherModal(this.app, this).open();
    });

    this.registerCommands();
    this.addSettingTab(new ProfilesSettingTab(this.app, this));
    this.refreshUI();

    if (typeof this.registerInterval === "function" && typeof window !== "undefined") {
      this.registerInterval(window.setInterval(() => this.refreshStatusBar(), 4000));
    }
    if (typeof this.registerDomEvent === "function" && typeof window !== "undefined") {
      this.registerDomEvent(window, "focus", () => this.refreshStatusBar());
    }
  }

  onunload() {
    /* 不做任何破坏性收尾，插件关闭时不动任何东西 */
  }

  registerCommands() {
    const self = this;

    // 保留 v1 命令 ID，确保已有快捷键完全兼容
    ["A", "B"].forEach((slot) => {
      const key = slot.toLowerCase();
      this.addCommand({
        id: "switch-to-" + key,
        name: "切换到档案 " + slot + "（" + self.profileLabel(slot) + "）",
        callback: () => self.requestApplyProfile(slot),
      });
      this.addCommand({
        id: "save-as-" + key,
        name: "用当前状态更新档案 " + slot,
        callback: () => self.confirmAndCaptureProfile(slot),
      });
      this.addCommand({
        id: "details-" + key,
        name: "查看档案 " + slot + " 的切换差异",
        callback: () => new DetailsModal(self.app, self, slot).open(),
      });
    });

    this.addCommand({
      id: "open-panel",
      name: "打开插件档案面板",
      callback: () => new SwitcherModal(self.app, self).open(),
    });
    this.addCommand({
      id: "quick-switcher",
      name: "快速切换档案（模糊搜索）",
      callback: () => new ProfileFuzzyModal(self.app, self).open(),
    });
    this.addCommand({
      id: "toggle-previous",
      name: "在当前与上一个档案间一键互切",
      callback: () => self.togglePreviousProfile(),
    });
    this.addCommand({
      id: "quick-minimal",
      name: "临时仅保留已锁定插件（极简模式）",
      callback: () => self.applyMinimalLocked(),
    });
    this.addCommand({
      id: "undo-last-switch",
      name: "撤销上一次切换",
      callback: () => self.undoLast(),
    });

    this.syncDynamicProfileCommands();
  }

  syncDynamicProfileCommands() {
    if (!this._registeredDynamicCmdIds) this._registeredDynamicCmdIds = new Set();
    const self = this;
    this.listProfiles().forEach((prof) => {
      if (prof.id === "A" || prof.id === "B") return;
      const cmdId = "switch-profile-" + prof.id;
      if (this._registeredDynamicCmdIds.has(cmdId)) return;
      this._registeredDynamicCmdIds.add(cmdId);
      if (typeof this.addCommand === "function") {
        this.addCommand({
          id: cmdId,
          name: "切换到自定义档案：" + prof.name,
          callback: () => self.requestApplyProfile(prof.id),
        });
      }
    });
  }

  /* ---------------------------- 基础读取 ---------------------------- */

  installedIds() {
    const pm = this.app.plugins;
    return Object.keys((pm && pm.manifests) || {});
  }

  installedSet() {
    return new Set(this.installedIds());
  }

  enabledIds() {
    const pm = this.app.plugins;
    if (pm && pm.enabledPlugins && typeof pm.enabledPlugins.forEach === "function") {
      const out = [];
      pm.enabledPlugins.forEach((id) => out.push(id));
      return out;
    }
    return Object.keys((pm && pm.plugins) || {});
  }

  enabledSet() {
    return new Set(this.enabledIds());
  }

  pluginManifest(id) {
    return ((this.app.plugins && this.app.plugins.manifests) || {})[id] || null;
  }

  displayName(id) {
    const m = this.pluginManifest(id);
    return m && m.name ? m.name : id;
  }

  pluginDesc(id) {
    const m = this.pluginManifest(id);
    return m && m.description ? String(m.description) : "";
  }

  pluginAuthor(id) {
    const m = this.pluginManifest(id);
    return m && m.author ? String(m.author) : "";
  }

  isProtected(id) {
    if (id === this.manifest.id) return true;
    return this.settings.pinned.indexOf(id) !== -1;
  }

  listProfiles() {
    return this.settings.profileOrder
      .map((id) => this.settings.profiles[id])
      .filter(Boolean);
  }

  getProfile(id) {
    return (this.settings.profiles && this.settings.profiles[id]) || null;
  }

  profileLabel(id) {
    const p = this.getProfile(id);
    if (!p) return "档案 " + id;
    return (p.icon ? p.icon + " " : "") + p.name;
  }

  /* ---------------------------- 差异计算 ---------------------------- */

  /**
   * 返回 { saved, enable[], disable[], locked[], extra[], missing[], isExactMatch }
   *   enable  : 追踪范围内、档案要求开、当前是关 → 将被开启
   *   disable : 追踪范围内、档案要求关、当前是开 → 将被关闭
   *   locked  : 追踪范围内但与档案不一致，因在锁定名单里 → 保持不动
   *   extra   : 档案保存之后才安装的插件（未追踪）→ 保持不动
   *   missing : 档案追踪范围内但当前已卸载的插件
   */
  computeDiff(id) {
    const res = {
      saved: false,
      enable: [],
      disable: [],
      locked: [],
      extra: [],
      missing: [],
      isExactMatch: false,
    };
    const p = this.getProfile(id);
    if (!p || !p.savedAt) return res;
    res.saved = true;

    const installed = this.installedIds();
    const installedSet = new Set(installed);
    const nowEnabled = this.enabledSet();
    const knownSet = new Set(p.known);
    const wantSet = new Set(p.enabled);

    installed.forEach((pid) => {
      if (!knownSet.has(pid)) {
        res.extra.push(pid);
        return;
      }
      const want = wantSet.has(pid);
      const isOn = nowEnabled.has(pid);
      if (want === isOn) return;
      if (this.isProtected(pid)) res.locked.push(pid);
      else if (want) res.enable.push(pid);
      else res.disable.push(pid);
    });

    p.known.forEach((pid) => {
      if (!installedSet.has(pid)) res.missing.push(pid);
    });

    res.isExactMatch = res.enable.length === 0 && res.disable.length === 0;
    return res;
  }

  // v1 兼容别名
  diff(slot) {
    return this.computeDiff(slot);
  }

  /**
   * 检测所有已保存档案中「未被全部档案追踪」的新装插件
   * 返回 [{ id, missingInProfileIds[] }]
   */
  untrackedPluginsSummary() {
    const savedProfiles = this.listProfiles().filter((p) => Boolean(p.savedAt));
    if (!savedProfiles.length) return [];

    const installed = this.installedIds();
    const out = [];
    installed.forEach((pid) => {
      const missingIn = [];
      savedProfiles.forEach((prof) => {
        if (prof.known.indexOf(pid) === -1) missingIn.push(prof.id);
      });
      if (missingIn.length) {
        out.push({ id: pid, missingIn: missingIn });
      }
    });
    return out.sort((a, b) => this.displayName(a.id).localeCompare(this.displayName(b.id)));
  }

  /**
   * 对比两个档案的启用插件差异
   */
  compareProfiles(idA, idB) {
    const pA = this.getProfile(idA);
    const pB = this.getProfile(idB);
    if (!pA || !pB) return null;
    const setA = new Set(pA.enabled);
    const setB = new Set(pB.enabled);
    const allIds = uniqSorted([].concat(this.installedIds(), pA.known, pB.known));
    const onlyA = [];
    const onlyB = [];
    const bothOn = [];
    const bothOff = [];
    allIds.forEach((pid) => {
      const a = setA.has(pid);
      const b = setB.has(pid);
      if (a && b) bothOn.push(pid);
      else if (a) onlyA.push(pid);
      else if (b) onlyB.push(pid);
      else bothOff.push(pid);
    });
    return { onlyA, onlyB, bothOn, bothOff };
  }

  /* ---------------------------- 档案 CRUD ---------------------------- */

  async createProfile(opts) {
    const o = opts || {};
    const id = genProfileId(this.settings.profiles);
    const idx = this.settings.profileOrder.length;
    const mode = o.mode || "current"; // "current" | "minimal" | "empty" | "clone"

    let enabled = [];
    let known = [];
    let savedAt = Date.now();

    if (mode === "current") {
      enabled = uniqSorted(this.enabledIds());
      known = uniqSorted(this.installedIds());
    } else if (mode === "minimal") {
      known = uniqSorted(this.installedIds());
      const protectedSet = new Set(this.settings.pinned);
      protectedSet.add(this.manifest.id);
      enabled = known.filter((pid) => protectedSet.has(pid));
    } else if (mode === "clone" && o.sourceId && this.getProfile(o.sourceId)) {
      const src = this.getProfile(o.sourceId);
      enabled = src.enabled.slice();
      known = src.known.slice();
      savedAt = src.savedAt ? Date.now() : null;
    } else if (mode === "empty") {
      savedAt = null;
    }

    const prof = {
      id: id,
      name: (o.name && String(o.name).trim()) || ("档案 " + (idx + 1)),
      icon: o.icon !== undefined ? String(o.icon) : DEFAULT_ICONS[idx % DEFAULT_ICONS.length],
      color: o.color || DEFAULT_COLORS[idx % DEFAULT_COLORS.length],
      note: o.note ? String(o.note).trim() : "",
      enabled: uniqSorted(enabled),
      known: uniqSorted(known),
      savedAt: savedAt,
      prevSnapshot: null,
    };

    this.settings.profiles[id] = prof;
    this.settings.profileOrder.push(id);
    if (mode === "current") {
      if (this.settings.active && this.settings.active !== id) {
        this.settings.previousActive = this.settings.active;
      }
      this.settings.active = id;
    }

    await this.saveSettings();
    this.syncDynamicProfileCommands();
    this.refreshUI();
    new Notice("已创建档案「" + prof.name + "」", 4000);
    return prof;
  }

  async deleteProfile(id) {
    const p = this.getProfile(id);
    if (!p) return false;
    delete this.settings.profiles[id];
    this.settings.profileOrder = this.settings.profileOrder.filter((x) => x !== id);
    if (this.settings.active === id) this.settings.active = null;
    if (this.settings.previousActive === id) this.settings.previousActive = null;
    await this.saveSettings();
    this.refreshUI();
    new Notice("已删除档案「" + p.name + "」", 4000);
    return true;
  }

  async moveProfile(id, delta) {
    const order = this.settings.profileOrder;
    const i = order.indexOf(id);
    const j = i + delta;
    if (i === -1 || j < 0 || j >= order.length) return;
    const tmp = order[i];
    order[i] = order[j];
    order[j] = tmp;
    await this.saveSettings();
    this.refreshUI();
  }

  async updateProfileMeta(id, meta) {
    const p = this.getProfile(id);
    if (!p) return;
    if (meta.name !== undefined && String(meta.name).trim()) p.name = String(meta.name).trim();
    if (meta.icon !== undefined) p.icon = String(meta.icon);
    if (meta.color !== undefined) p.color = String(meta.color);
    if (meta.note !== undefined) p.note = String(meta.note);
    await this.saveSettings();
    this.refreshUI();
  }

  /**
   * 用当前实时插件状态覆盖保存某档案（自动备份 prevSnapshot 支持 1 键恢复）
   */
  async saveProfile(id) {
    let p = this.getProfile(id);
    if (!p) {
      p = defaultProfile(id, "档案 " + id);
      this.settings.profiles[id] = p;
      if (this.settings.profileOrder.indexOf(id) === -1) this.settings.profileOrder.push(id);
    }

    if (p.savedAt) {
      p.prevSnapshot = {
        enabled: uniqSorted(p.enabled),
        known: uniqSorted(p.known),
        savedAt: p.savedAt,
      };
    }

    p.enabled = uniqSorted(this.enabledIds());
    p.known = uniqSorted(this.installedIds());
    p.savedAt = Date.now();

    if (this.settings.active && this.settings.active !== id) {
      this.settings.previousActive = this.settings.active;
    }
    this.settings.active = id;

    await this.saveSettings();
    this.refreshUI();

    new Notice(
      "已更新档案「" + p.name + "」：启用 " + p.enabled.length + " 个 / 追踪 " + p.known.length + " 个",
      5000
    );
  }

  // v1 兼容别名
  async saveSlot(slot) {
    return this.saveProfile(slot);
  }

  /**
   * 直接编辑档案内的插件开关列表（无需先切换实时状态）
   */
  async updateProfilePlugins(id, nextEnabled, nextKnown, meta) {
    const p = this.getProfile(id);
    if (!p) return;

    if (p.savedAt) {
      p.prevSnapshot = {
        enabled: uniqSorted(p.enabled),
        known: uniqSorted(p.known),
        savedAt: p.savedAt,
      };
    }

    p.enabled = uniqSorted(nextEnabled);
    p.known = uniqSorted(nextKnown);
    p.savedAt = Date.now();

    if (meta) {
      if (meta.name !== undefined && String(meta.name).trim()) p.name = String(meta.name).trim();
      if (meta.icon !== undefined) p.icon = String(meta.icon);
      if (meta.color !== undefined) p.color = String(meta.color);
      if (meta.note !== undefined) p.note = String(meta.note);
    }

    await this.saveSettings();
    this.refreshUI();
  }

  /**
   * 恢复该档案上一次覆盖/编辑前的快照（可互换重做）
   */
  async restorePreviousSnapshot(id) {
    const p = this.getProfile(id);
    if (!p || !p.prevSnapshot) {
      new Notice("该档案没有可恢复的历史快照。", 4000);
      return false;
    }
    const current = {
      enabled: p.enabled.slice(),
      known: p.known.slice(),
      savedAt: p.savedAt,
    };
    const prev = p.prevSnapshot;
    p.enabled = uniqSorted(prev.enabled);
    p.known = uniqSorted(prev.known);
    p.savedAt = prev.savedAt || Date.now();
    p.prevSnapshot = current;

    await this.saveSettings();
    this.refreshUI();
    new Notice("已恢复档案「" + p.name + "」到修改前（启用 " + p.enabled.length + " 个）", 5000);
    return true;
  }

  /**
   * 把未追踪的增量插件纳入指定档案
   * wantState: "current" | "on" | "off"
   */
  async incorporateExtra(profileId, pluginIds, wantState) {
    const p = this.getProfile(profileId);
    if (!p || !p.savedAt) return 0;
    const nowEnabled = this.enabledSet();
    const knownSet = new Set(p.known);
    const enabledSet = new Set(p.enabled);
    let count = 0;

    pluginIds.forEach((pid) => {
      if (knownSet.has(pid)) return;
      knownSet.add(pid);
      const shouldEnable =
        wantState === "on" ? true : wantState === "off" ? false : nowEnabled.has(pid);
      if (shouldEnable) enabledSet.add(pid);
      else enabledSet.delete(pid);
      count += 1;
    });

    if (!count) return 0;
    p.prevSnapshot = {
      enabled: p.enabled.slice(),
      known: p.known.slice(),
      savedAt: p.savedAt,
    };
    p.known = uniqSorted(Array.from(knownSet));
    p.enabled = uniqSorted(Array.from(enabledSet));
    await this.saveSettings();
    this.refreshUI();
    return count;
  }

  /**
   * 清理档案中已卸载的插件记录
   */
  async cleanMissing(profileId) {
    const p = this.getProfile(profileId);
    if (!p) return 0;
    const installed = this.installedSet();
    const before = p.known.length;
    p.known = p.known.filter((pid) => installed.has(pid));
    p.enabled = p.enabled.filter((pid) => installed.has(pid));
    const removed = before - p.known.length;
    if (removed > 0) {
      await this.saveSettings();
      this.refreshUI();
      new Notice("已从「" + p.name + "」清理 " + removed + " 个已卸载插件记录", 4000);
    }
    return removed;
  }

  async togglePinned(pluginId, pinned) {
    if (pluginId === this.manifest.id) return;
    const set = new Set(this.settings.pinned);
    if (pinned === undefined) {
      if (set.has(pluginId)) set.delete(pluginId);
      else set.add(pluginId);
    } else if (pinned) {
      set.add(pluginId);
    } else {
      set.delete(pluginId);
    }
    this.settings.pinned = uniqSorted(Array.from(set));
    await this.saveSettings();
    this.refreshUI();
  }

  /* ---------------------------- 应用档案 ---------------------------- */

  requestApplyProfile(id) {
    const p = this.getProfile(id);
    if (!p || !p.savedAt) {
      new Notice("该档案还没有保存过，请先编辑或保存。", 5000);
      return;
    }
    const d = this.computeDiff(id);
    if (this.settings.confirmBeforeSwitch && (d.enable.length + d.disable.length > 0)) {
      new DetailsModal(this.app, this, id).open();
      return;
    }
    this.applyProfile(id);
  }

  confirmAndCaptureProfile(id, onDone) {
    const p = this.getProfile(id);
    if (!p || !p.savedAt) {
      this.saveProfile(id).then(() => {
        if (onDone) onDone();
      });
      return;
    }
    new CaptureConfirmModal(this.app, this, id, onDone).open();
  }

  async applyProfile(id) {
    if (this._switching) {
      new Notice("正在切换档案，请稍候完成…", 3000);
      return false;
    }

    const p = this.getProfile(id);
    if (!p || !p.savedAt) {
      new Notice("档案 " + id + " 还没有保存过，请先保存或编辑该档案。", 6000);
      return false;
    }

    const d = this.computeDiff(id);
    const touched = d.enable.concat(d.disable);

    if (touched.length === 0) {
      if (this.settings.active && this.settings.active !== id) {
        this.settings.previousActive = this.settings.active;
      }
      this.settings.active = id;
      await this.saveSettings();
      this.refreshUI();
      new Notice(
        "当前已经是「" + p.name + "」的状态" +
          (d.extra.length ? "（" + d.extra.length + " 个未追踪插件保持原样）" : ""),
        4000
      );
      return true;
    }

    return this._executeBatchSwitch({
      toProfileId: id,
      toProfileName: p.name,
      toEnable: d.enable,
      toDisable: d.disable,
      extraCount: d.extra.length,
      lockedCount: d.locked.length,
    });
  }

  // v1 兼容别名
  async applySlot(slot) {
    return this.applyProfile(slot);
  }

  /**
   * 一键在当前与上一个档案之间互切
   */
  async togglePreviousProfile() {
    let target = this.settings.previousActive;
    if (!target || !this.getProfile(target) || !this.getProfile(target).savedAt || target === this.settings.active) {
      const candidates = this.listProfiles().filter(
        (p) => p.savedAt && p.id !== this.settings.active
      );
      if (!candidates.length) {
        new Notice("至少需要 2 个已保存的档案才能一键互切。", 5000);
        return false;
      }
      target = candidates[0].id;
    }
    return this.applyProfile(target);
  }

  /**
   * 临时极简模式：只保留锁定名单 + 本插件自身（支持撤销）
   */
  async applyMinimalLocked() {
    if (this._switching) {
      new Notice("正在切换档案，请稍候完成…", 3000);
      return false;
    }
    const nowOn = this.enabledIds();
    const toDisable = nowOn.filter((pid) => !this.isProtected(pid));
    if (!toDisable.length) {
      new Notice("当前已经只剩锁定插件与本插件自身。", 4000);
      return true;
    }
    return this._executeBatchSwitch({
      toProfileId: null,
      toProfileName: "临时极简模式（仅锁定插件）",
      toEnable: [],
      toDisable: toDisable,
      extraCount: 0,
      lockedCount: nowOn.length - toDisable.length,
    });
  }

  async _executeBatchSwitch(plan) {
    this._switching = true;
    const t0 = Date.now();
    const touched = plan.toDisable.concat(plan.toEnable);
    const total = touched.length;

    const record = {
      at: t0,
      fromActive: this.settings.active,
      toProfileId: plan.toProfileId,
      toProfileName: plan.toProfileName,
      enabledBefore: uniqSorted(this.enabledIds()),
      touched: uniqSorted(touched),
      enabledCount: plan.toEnable.length,
      disabledCount: plan.toDisable.length,
    };

    const progressNotice = total >= 4 ? new Notice("正在切换到「" + plan.toProfileName + "」… (0/" + total + ")", 0) : null;
    const failed = [];
    let done = 0;

    const tick = (actionLabel, pid) => {
      done += 1;
      if (progressNotice && typeof progressNotice.setMessage === "function") {
        progressNotice.setMessage(
          "正在切换到「" + plan.toProfileName + "」… (" + done + "/" + total + ") " + actionLabel + " " + this.displayName(pid)
        );
      }
    };

    try {
      for (const pid of plan.toDisable) {
        try {
          await this.app.plugins.disablePlugin(pid);
        } catch (e) {
          failed.push(this.displayName(pid));
        }
        tick("关闭", pid);
      }
      for (const pid of plan.toEnable) {
        try {
          await this.app.plugins.enablePlugin(pid);
        } catch (e) {
          failed.push(this.displayName(pid));
        }
        tick("开启", pid);
      }

      try {
        if (typeof this.app.plugins.saveEnabledPlugins === "function") {
          await this.app.plugins.saveEnabledPlugins();
        }
      } catch (e) {
        /* 忽略：enable/disable 内部通常已经落盘 */
      }

      if (this.settings.active && this.settings.active !== plan.toProfileId) {
        this.settings.previousActive = this.settings.active;
      }
      this.settings.active = plan.toProfileId;
      this.settings.history.unshift(record);
      if (this.settings.history.length > MAX_HISTORY) {
        this.settings.history = this.settings.history.slice(0, MAX_HISTORY);
      }

      await this.saveSettings();
      this.refreshUI();
    } finally {
      this._switching = false;
      if (progressNotice && typeof progressNotice.hide === "function") {
        progressNotice.hide();
      }
    }

    const sec = ((Date.now() - t0) / 1000).toFixed(1);
    let msg =
      "已切换到「" + plan.toProfileName + "」：开 " + plan.toEnable.length + " / 关 " + plan.toDisable.length + "（" + sec + "s）";
    if (plan.extraCount) msg += "；" + plan.extraCount + " 个未追踪插件不动";
    if (plan.lockedCount) msg += "；" + plan.lockedCount + " 个锁定跳过";
    if (failed.length) msg += "。失败：" + failed.join("、");
    new Notice(msg, failed.length ? 12000 : 5000);
    return true;
  }

  /* ---------------------------- 撤销 ---------------------------- */

  async undoLast() {
    return this.undoHistoryAt(0);
  }

  async undoHistoryAt(index) {
    if (this._switching) {
      new Notice("正在切换档案，请稍候…", 3000);
      return false;
    }
    const hist = this.settings.history || [];
    const target = hist[index];
    if (!target || !Array.isArray(target.touched) || !target.touched.length) {
      new Notice("没有可撤销的切换记录。", 4000);
      return false;
    }

    this._switching = true;
    const installed = this.installedSet();
    const before = new Set(target.enabledBefore || []);
    const scope = new Set();
    for (let i = 0; i <= index; i += 1) {
      (hist[i].touched || []).forEach((pid) => scope.add(pid));
    }

    const failed = [];
    const toDisable = [];
    const toEnable = [];
    const nowOn = this.enabledSet();

    scope.forEach((pid) => {
      if (!installed.has(pid) || this.isProtected(pid)) return;
      const want = before.has(pid);
      const isOn = nowOn.has(pid);
      if (want === isOn) return;
      if (want) toEnable.push(pid);
      else toDisable.push(pid);
    });

    try {
      for (const pid of toDisable) {
        try {
          await this.app.plugins.disablePlugin(pid);
        } catch (e) {
          failed.push(this.displayName(pid));
        }
      }
      for (const pid of toEnable) {
        try {
          await this.app.plugins.enablePlugin(pid);
        } catch (e) {
          failed.push(this.displayName(pid));
        }
      }

      try {
        if (typeof this.app.plugins.saveEnabledPlugins === "function") {
          await this.app.plugins.saveEnabledPlugins();
        }
      } catch (e) {
        /* 忽略 */
      }

      this.settings.active =
        target.fromActive && this.getProfile(target.fromActive) ? target.fromActive : null;
      this.settings.history = hist.slice(index + 1);
      await this.saveSettings();
      this.refreshUI();
    } finally {
      this._switching = false;
    }

    new Notice(
      "已撤销切换（开 " + toEnable.length + " / 关 " + toDisable.length + "）" +
        (failed.length ? "。失败：" + failed.join("、") : ""),
      failed.length ? 10000 : 4500
    );
    return true;
  }

  /* ---------------------------- 导入导出 ---------------------------- */

  exportConfigJson(singleProfileId) {
    if (singleProfileId) {
      const p = this.getProfile(singleProfileId);
      if (!p) return "{}";
      return JSON.stringify(
        {
          format: "obsidian-plugin-profiles",
          version: SCHEMA_VERSION,
          exportedAt: Date.now(),
          profiles: [
            {
              name: p.name,
              icon: p.icon,
              color: p.color,
              note: p.note,
              enabled: p.enabled,
              known: p.known,
              savedAt: p.savedAt,
            },
          ],
        },
        null,
        2
      );
    }

    return JSON.stringify(
      {
        format: "obsidian-plugin-profiles",
        version: SCHEMA_VERSION,
        exportedAt: Date.now(),
        pinned: this.settings.pinned,
        profiles: this.listProfiles().map((p) => ({
          id: p.id,
          name: p.name,
          icon: p.icon,
          color: p.color,
          note: p.note,
          enabled: p.enabled,
          known: p.known,
          savedAt: p.savedAt,
        })),
      },
      null,
      2
    );
  }

  async importConfigJson(jsonText) {
    let parsed;
    try {
      parsed = JSON.parse(jsonText);
    } catch (e) {
      throw new Error("JSON 格式无效：" + e.message);
    }
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.profiles)) {
      throw new Error("未找到有效的 profiles 数组");
    }

    let importedCount = 0;
    parsed.profiles.forEach((item) => {
      if (!item || typeof item !== "object") return;
      const id = genProfileId(this.settings.profiles);
      const idx = this.settings.profileOrder.length;
      const enabled = uniqSorted(item.enabled);
      const known = uniqSorted(
        Array.isArray(item.known) && item.known.length ? item.known : enabled
      );
      this.settings.profiles[id] = {
        id: id,
        name: (item.name && String(item.name).trim()) || ("导入档案 " + (idx + 1)),
        icon: item.icon !== undefined ? String(item.icon) : DEFAULT_ICONS[idx % DEFAULT_ICONS.length],
        color: item.color || DEFAULT_COLORS[idx % DEFAULT_COLORS.length],
        note: item.note ? String(item.note) : "",
        enabled: enabled,
        known: known,
        savedAt: item.savedAt || Date.now(),
        prevSnapshot: null,
      };
      this.settings.profileOrder.push(id);
      importedCount += 1;
    });

    if (Array.isArray(parsed.pinned) && parsed.pinned.length) {
      this.settings.pinned = uniqSorted(this.settings.pinned.concat(parsed.pinned));
    }

    await this.saveSettings();
    this.syncDynamicProfileCommands();
    this.refreshUI();
    return importedCount;
  }

  /* ---------------------------- 状态栏与菜单 ---------------------------- */

  openQuickMenu(evt) {
    if (typeof Menu !== "function") {
      new SwitcherModal(this.app, this).open();
      return;
    }
    const menu = new Menu();
    const profiles = this.listProfiles();

    profiles.forEach((prof) => {
      const d = this.computeDiff(prof.id);
      const isActive = this.settings.active === prof.id;
      let suffix = "";
      if (!prof.savedAt) suffix = "（未保存）";
      else if (d.isExactMatch) suffix = isActive ? "（当前）" : "（状态一致）";
      else suffix = "（+" + d.enable.length + " / -" + d.disable.length + "）";

      menu.addItem((item) => {
        item
          .setTitle((prof.icon ? prof.icon + " " : "") + prof.name + " " + suffix)
          .setChecked(isActive)
          .setDisabled(!prof.savedAt)
          .onClick(() => this.requestApplyProfile(prof.id));
      });
    });

    menu.addSeparator();

    const prevId = this.settings.previousActive;
    if (prevId && this.getProfile(prevId) && prevId !== this.settings.active) {
      menu.addItem((item) => {
        item
          .setTitle("⇄ 切回「" + this.getProfile(prevId).name + "」")
          .onClick(() => this.togglePreviousProfile());
      });
    }

    if (this.settings.history && this.settings.history.length) {
      menu.addItem((item) => {
        item
          .setTitle("↩ 撤销上一次切换")
          .onClick(() => this.undoLast());
      });
    }

    menu.addItem((item) => {
      item
        .setTitle("打开插件档案面板…")
        .onClick(() => new SwitcherModal(this.app, this).open());
    });

    menu.showAtMouseEvent(evt);
  }

  refreshStatusBar() {
    if (!this.settings || !this.settings.showStatusBar) {
      if (this.statusEl) {
        this.statusEl.remove();
        this.statusEl = null;
      }
      return;
    }

    if (!this.statusEl && typeof this.addStatusBarItem === "function") {
      this.statusEl = this.addStatusBarItem();
      this.statusEl.addClass("mod-clickable");
      this.statusEl.addClass("pp-status");
      this.statusEl.addEventListener("click", (evt) => {
        if (this.settings.statusBarClickAction === "menu") {
          this.openQuickMenu(evt);
        } else {
          new SwitcherModal(this.app, this).open();
        }
      });
      this.statusEl.addEventListener("contextmenu", (evt) => {
        evt.preventDefault();
        this.openQuickMenu(evt);
      });
    }

    if (!this.statusEl) return;

    const activeId = this.settings.active;
    const p = activeId ? this.getProfile(activeId) : null;
    if (!p) {
      this.statusEl.setText("档案 —");
      this.statusEl.removeClass("pp-status-drifted");
      return;
    }

    const d = this.computeDiff(activeId);
    const drifted = d.saved && !d.isExactMatch;
    const label = (p.icon ? p.icon + " " : "") + p.name + (drifted ? " *" : "");
    this.statusEl.setText(label);
    if (drifted) {
      this.statusEl.addClass("pp-status-drifted");
    } else {
      this.statusEl.removeClass("pp-status-drifted");
    }
  }

  refreshUI() {
    this.refreshStatusBar();
    if (this.settingTab && this.settingTab.containerEl && this.settingTab.containerEl.isConnected) {
      this.settingTab.display();
    }
  }

  /* ---------------------------- 设置存取 ---------------------------- */

  async loadSettings() {
    const raw = await this.loadData();
    const migrated = migrateSettings(raw);
    this.settings = migrated;
    // 若原始数据是 v1（无 schemaVersion），首次加载时自动升级保存结构，保留全部历史数据
    if (raw && (!raw.schemaVersion || raw.schemaVersion < SCHEMA_VERSION)) {
      await this.saveSettings();
    }
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }
}

/* ============================ 主面板 Modal ============================ */

class SwitcherModal extends Modal {
  constructor(app, plugin, initialTab) {
    super(app);
    this.plugin = plugin;
    this.tab = initialTab || "profiles"; // "profiles" | "pinned" | "history" | "compare"
    this.pinQuery = "";
    this.pinFilter = "all"; // "all" | "pinned" | "enabled"
    this.compareA = null;
    this.compareB = null;
  }

  onOpen() {
    const { contentEl, modalEl } = this;
    if (modalEl) modalEl.addClass("pp-modal-shell", "pp-modal-shell-wide");
    contentEl.empty();
    contentEl.addClass("pp-modal");

    const p = this.plugin;
    const total = p.installedIds().length;
    const onNow = p.enabledIds().length;
    const pinCount = p.settings.pinned.length;

    // 顶部标题栏 + 实时指标
    const header = contentEl.createDiv({ cls: "pp-header" });
    const titleWrap = header.createDiv({ cls: "pp-title-wrap" });
    titleWrap.createEl("h2", { text: "插件档案" });
    const stats = titleWrap.createDiv({ cls: "pp-stat-pills" });
    stats.createSpan({ cls: "pp-stat-pill", text: "已装 " + total });
    stats.createSpan({ cls: "pp-stat-pill pp-stat-on", text: "启用 " + onNow });
    stats.createSpan({ cls: "pp-stat-pill pp-stat-pin", text: "锁定 " + pinCount });

    // 分段导航栏
    const tabs = contentEl.createDiv({ cls: "pp-tabs" });
    const tabDefs = [
      { id: "profiles", label: "档案 (" + p.listProfiles().length + ")" },
      { id: "pinned", label: "锁定名单 (" + pinCount + ")" },
      { id: "compare", label: "档案对比" },
      { id: "history", label: "切换记录 (" + (p.settings.history || []).length + ")" },
    ];
    tabDefs.forEach((t) => {
      const btn = tabs.createEl("button", {
        text: t.label,
        cls: "pp-tab" + (this.tab === t.id ? " is-active" : ""),
      });
      btn.addEventListener("click", () => {
        this.tab = t.id;
        this.onOpen();
      });
    });

    const body = contentEl.createDiv({ cls: "pp-body" });
    if (this.tab === "profiles") this.renderProfilesTab(body);
    else if (this.tab === "pinned") this.renderPinnedTab(body);
    else if (this.tab === "compare") this.renderCompareTab(body);
    else if (this.tab === "history") this.renderHistoryTab(body);

    this.renderFooter(contentEl);
  }

  renderProfilesTab(parent) {
    const p = this.plugin;

    // 新装增量插件提醒条
    const untracked = p.untrackedPluginsSummary();
    if (untracked.length > 0) {
      const banner = parent.createDiv({ cls: "pp-banner" });
      const bannerText = banner.createDiv({ cls: "pp-banner-text" });
      const previewNames = untracked
        .slice(0, 3)
        .map((u) => p.displayName(u.id))
        .join("、");
      bannerText.createEl("strong", {
        text: "发现 " + untracked.length + " 个新装插件未纳入部分档案",
      });
      bannerText.createDiv({
        cls: "pp-muted",
        text: previewNames + (untracked.length > 3 ? " 等" : "") + "（切换档案时默认保持原样）",
      });
      const triageBtn = banner.createEl("button", { text: "批量处理" });
      triageBtn.addEventListener("click", () => {
        new UntrackedTriageModal(this.app, p, () => this.onOpen()).open();
      });
    }

    const profiles = p.listProfiles();
    if (!profiles.length) {
      const empty = parent.createDiv({ cls: "pp-empty" });
      empty.createEl("p", { text: "还没有任何插件档案。" });
      const createBtn = empty.createEl("button", { text: "+ 从当前状态创建第一个档案" });
      createBtn.addClass("mod-cta");
      createBtn.addEventListener("click", async () => {
        await p.createProfile({ name: "日常全开", mode: "current" });
        this.onOpen();
      });
      return;
    }

    const grid = parent.createDiv({ cls: "pp-cards" });
    profiles.forEach((prof) => {
      renderProfileCard(p, grid, prof.id, {
        onChanged: () => this.onOpen(),
        onOpenModal: () => {},
      });
    });
  }

  renderPinnedTab(parent) {
    const p = this.plugin;
    parent.createEl("p", {
      cls: "pp-muted pp-tab-desc",
      text: "锁定名单里的插件永不被档案切换改动（适合同步、核心工具类插件）。本插件自身永久锁定。",
    });

    const bar = parent.createDiv({ cls: "pp-toolbar" });
    const search = bar.createEl("input", { cls: "pp-search" });
    search.type = "text";
    search.placeholder = "搜索插件名、ID 或描述…";
    search.value = this.pinQuery;

    const filterGroup = bar.createDiv({ cls: "pp-filter-pills" });
    [
      { id: "all", label: "全部" },
      { id: "pinned", label: "已锁定" },
      { id: "enabled", label: "当前启用" },
    ].forEach((f) => {
      const b = filterGroup.createEl("button", {
        text: f.label,
        cls: "pp-pill" + (this.pinFilter === f.id ? " is-active" : ""),
      });
      b.addEventListener("click", () => {
        this.pinFilter = f.id;
        renderList();
        filterGroup.querySelectorAll(".pp-pill").forEach((el) => el.removeClass("is-active"));
        b.addClass("is-active");
      });
    });

    const listBox = parent.createDiv({ cls: "pp-scroll-list" });
    const nowOn = p.enabledSet();

    const renderList = () => {
      listBox.empty();
      const kw = (this.pinQuery || "").trim().toLowerCase();
      const ids = p
        .installedIds()
        .slice()
        .sort((a, b) => {
          const pa = p.isProtected(a) ? 0 : 1;
          const pb = p.isProtected(b) ? 0 : 1;
          if (pa !== pb) return pa - pb;
          return p.displayName(a).localeCompare(p.displayName(b));
        });

      let shown = 0;
      ids.forEach((id) => {
        const name = p.displayName(id);
        const desc = p.pluginDesc(id);
        const isPin = p.isProtected(id);
        const isOn = nowOn.has(id);

        if (this.pinFilter === "pinned" && !isPin) return;
        if (this.pinFilter === "enabled" && !isOn) return;
        if (
          kw &&
          name.toLowerCase().indexOf(kw) === -1 &&
          id.toLowerCase().indexOf(kw) === -1 &&
          desc.toLowerCase().indexOf(kw) === -1
        ) {
          return;
        }

        shown += 1;
        const row = listBox.createDiv({ cls: "pp-plugin-row" });
        const lab = row.createEl("label", { cls: "pp-plugin-main" });
        const cb = lab.createEl("input");
        cb.type = "checkbox";
        cb.checked = isPin;
        if (id === p.manifest.id) {
          cb.disabled = true;
        }
        cb.addEventListener("change", async () => {
          await p.togglePinned(id, cb.checked);
          this.onOpen();
        });

        const dot = lab.createSpan({
          cls: "pp-live-dot " + (isOn ? "is-on" : "is-off"),
        });
        dot.createSpan({ cls: "pp-sr-only", text: isOn ? "当前运行中" : "当前已停用" });

        const textWrap = lab.createDiv({ cls: "pp-plugin-text" });
        const titleRow = textWrap.createDiv({ cls: "pp-plugin-title-row" });
        titleRow.createSpan({ text: name, cls: "pp-item-name" });
        if (id === p.manifest.id) {
          titleRow.createSpan({ text: "本插件", cls: "pp-tag pp-tag-lock" });
        }
        if (desc) {
          textWrap.createDiv({ text: desc, cls: "pp-plugin-desc" });
        }
        row.createSpan({ text: id, cls: "pp-item-id" });
      });

      if (!shown) {
        listBox.createDiv({ cls: "pp-empty-inline", text: "没有匹配的插件" });
      }
    };

    search.addEventListener("input", () => {
      this.pinQuery = search.value;
      renderList();
    });
    renderList();
  }

  renderCompareTab(parent) {
    const p = this.plugin;
    const saved = p.listProfiles().filter((x) => Boolean(x.savedAt));
    if (saved.length < 2) {
      parent.createDiv({
        cls: "pp-empty",
        text: "至少需要 2 个已保存的档案才能进行对比。",
      });
      return;
    }

    if (!this.compareA || !p.getProfile(this.compareA)) this.compareA = saved[0].id;
    if (!this.compareB || !p.getProfile(this.compareB) || this.compareB === this.compareA) {
      const other = saved.find((x) => x.id !== this.compareA);
      this.compareB = other ? other.id : saved[0].id;
    }

    const bar = parent.createDiv({ cls: "pp-compare-bar" });
    const makeSelect = (val, onChange) => {
      const sel = bar.createEl("select", { cls: "dropdown" });
      saved.forEach((prof) => {
        const opt = sel.createEl("option", {
          text: (prof.icon ? prof.icon + " " : "") + prof.name + "（" + prof.enabled.length + "）",
          value: prof.id,
        });
        if (prof.id === val) opt.selected = true;
      });
      sel.addEventListener("change", () => onChange(sel.value));
      return sel;
    };

    makeSelect(this.compareA, (v) => {
      this.compareA = v;
      this.onOpen();
    });
    bar.createSpan({ text: "vs", cls: "pp-muted" });
    makeSelect(this.compareB, (v) => {
      this.compareB = v;
      this.onOpen();
    });

    const swapBtn = bar.createEl("button", { text: "⇄ 对调" });
    swapBtn.addEventListener("click", () => {
      const tmp = this.compareA;
      this.compareA = this.compareB;
      this.compareB = tmp;
      this.onOpen();
    });

    const res = p.compareProfiles(this.compareA, this.compareB);
    const profA = p.getProfile(this.compareA);
    const profB = p.getProfile(this.compareB);

    const cols = parent.createDiv({ cls: "pp-compare-grid" });
    const renderSection = (container, heading, ids, cls) => {
      const box = container.createDiv({ cls: "pp-compare-col" });
      box.createEl("h4", { text: heading + "（" + ids.length + "）", cls: cls || "" });
      if (!ids.length) {
        box.createEl("p", { cls: "pp-muted", text: "无" });
        return;
      }
      const list = box.createDiv({ cls: "pp-list" });
      ids
        .slice()
        .sort((a, b) => p.displayName(a).localeCompare(p.displayName(b)))
        .forEach((id) => {
          const row = list.createDiv({ cls: "pp-item" });
          row.createSpan({ text: p.displayName(id), cls: "pp-item-name" });
          row.createSpan({ text: id, cls: "pp-item-id" });
        });
    };

    renderSection(cols, "仅在「" + profA.name + "」启用", res.onlyA, "pp-text-on");
    renderSection(cols, "仅在「" + profB.name + "」启用", res.onlyB, "pp-text-accent");

    parent.createEl("p", {
      cls: "pp-muted pp-compare-summary",
      text:
        "共同启用 " + res.bothOn.length + " 个 · 共同停用 " + res.bothOff.length + " 个",
    });
  }

  renderHistoryTab(parent) {
    const p = this.plugin;
    const hist = p.settings.history || [];
    if (!hist.length) {
      parent.createDiv({ cls: "pp-empty", text: "暂无切换记录。每次切换档案都会自动记录，随时可回退。" });
      return;
    }

    const list = parent.createDiv({ cls: "pp-history-list" });
    hist.forEach((rec, idx) => {
      const row = list.createDiv({ cls: "pp-history-row" });
      const left = row.createDiv({ cls: "pp-history-info" });
      const fromName =
        rec.fromActive && p.getProfile(rec.fromActive)
          ? p.getProfile(rec.fromActive).name
          : rec.fromActive || "未标记";
      const titleLine = left.createDiv({ cls: "pp-history-title" });
      titleLine.createSpan({ text: fromName + " → " + (rec.toProfileName || "未知") });
      if (idx === 0) titleLine.createSpan({ text: "最近一次", cls: "pp-badge pp-badge-active" });

      const meta = [];
      meta.push(fmtTime(rec.at));
      if (rec.enabledCount !== null && rec.enabledCount !== undefined) {
        meta.push("开 " + rec.enabledCount + " / 关 " + rec.disabledCount);
      } else {
        meta.push("影响 " + (rec.touched ? rec.touched.length : 0) + " 个插件");
      }
      left.createDiv({ cls: "pp-muted", text: meta.join(" · ") });

      const btn = row.createEl("button", {
        text: idx === 0 ? "撤销此次" : "回退到此之前",
      });
      btn.addEventListener("click", async () => {
        await p.undoHistoryAt(idx);
        this.onOpen();
      });
    });
  }

  renderFooter(contentEl) {
    const p = this.plugin;
    const foot = contentEl.createDiv({ cls: "pp-foot pp-foot-split" });

    const left = foot.createDiv({ cls: "pp-foot-group" });
    const newBtn = left.createEl("button", { text: "+ 新建档案" });
    newBtn.addEventListener("click", () => {
      new CreateProfileModal(this.app, p, () => this.onOpen()).open();
    });

    const savedCount = p.listProfiles().filter((x) => Boolean(x.savedAt)).length;
    if (savedCount >= 2) {
      const prevProf = p.settings.previousActive ? p.getProfile(p.settings.previousActive) : null;
      const toggleLabel =
        prevProf && prevProf.id !== p.settings.active
          ? "⇄ 切回「" + prevProf.name + "」"
          : "⇄ 互切档案";
      const toggleBtn = left.createEl("button", { text: toggleLabel });
      toggleBtn.addEventListener("click", async () => {
        await p.togglePreviousProfile();
        this.onOpen();
      });
    }

    const right = foot.createDiv({ cls: "pp-foot-group" });
    const undoBtn = right.createEl("button", { text: "↩ 撤销切换" });
    undoBtn.disabled = !(p.settings.history && p.settings.history.length);
    undoBtn.addEventListener("click", async () => {
      await p.undoLast();
      this.onOpen();
    });

    const settingBtn = right.createEl("button", { text: "设置" });
    settingBtn.addEventListener("click", () => {
      this.close();
      const s = this.app.setting;
      if (s && typeof s.open === "function") s.open();
      if (s && typeof s.openTabById === "function") s.openTabById(p.manifest.id);
    });
  }

  onClose() {
    this.contentEl.empty();
  }
}

/* ======================== 档案卡片渲染 ======================== */

function renderProfileCard(plugin, parent, id, opts) {
  const o = opts || {};
  const onChanged = o.onChanged;
  const prof = plugin.getProfile(id);
  if (!prof) return null;

  const d = plugin.computeDiff(id);
  const isActive = plugin.settings.active === id;
  const drifted = isActive && d.saved && !d.isExactMatch;

  const card = parent.createDiv({
    cls: "pp-card" + (isActive ? " is-active" : ""),
  });

  // 头部：名称 + 状态徽章 + 快捷工具按钮
  const head = card.createDiv({ cls: "pp-card-head" });
  const titleSide = head.createDiv({ cls: "pp-card-title-side" });
  titleSide.createSpan({ cls: "pp-card-dot pp-dot-" + (prof.color || "default") });
  titleSide.createEl("h3", {
    text: (prof.icon ? prof.icon + " " : "") + prof.name,
  });

  if (isActive && !drifted) {
    titleSide.createSpan({ cls: "pp-badge pp-badge-active", text: "生效中" });
  } else if (drifted) {
    titleSide.createSpan({ cls: "pp-badge pp-badge-warn", text: "生效中 · 已偏离" });
  } else if (d.saved && d.isExactMatch) {
    titleSide.createSpan({ cls: "pp-badge pp-badge-match", text: "状态一致" });
  }

  const tools = head.createDiv({ cls: "pp-card-tools" });
  const editIconBtn = tools.createEl("button", {
    cls: "pp-icon-btn",
    text: "编辑插件",
  });
  editIconBtn.addEventListener("click", () => {
    new ProfileEditorModal(plugin.app, plugin, id, onChanged).open();
  });

  const moreBtn = tools.createEl("button", {
    cls: "pp-icon-btn pp-more-btn",
    text: "⋯",
  });
  moreBtn.createSpan({ cls: "pp-sr-only", text: "更多操作" });
  moreBtn.addEventListener("click", (evt) => {
    openCardMenu(plugin, id, evt, onChanged);
  });

  // 信息区
  const info = card.createDiv({ cls: "pp-card-info" });
  if (!prof.savedAt) {
    info.createEl("p", {
      cls: "pp-muted",
      text: "尚未保存快照。点击「编辑插件」自由勾选，或点「⋯ → 用当前状态覆盖」。",
    });
  } else {
    info.createEl("p", {
      cls: "pp-muted",
      text:
        "启用 " + prof.enabled.length + " / 追踪 " + prof.known.length + " · 更新于 " + fmtShortTime(prof.savedAt),
    });

    const chips = info.createDiv({ cls: "pp-chips" });
    const openDetails = () => new DetailsModal(plugin.app, plugin, id, onChanged).open();

    const makeChip = (cls, text) => {
      const c = chips.createSpan({ cls: "pp-chip pp-chip-clickable " + cls, text: text });
      c.addEventListener("click", openDetails);
    };

    if (d.enable.length) makeChip("pp-on", "+ 开 " + d.enable.length);
    if (d.disable.length) makeChip("pp-off", "- 关 " + d.disable.length);
    if (!d.enable.length && !d.disable.length) makeChip("pp-match", "✓ 无需改动");
    if (d.extra.length) makeChip("pp-extra", "新装不动 " + d.extra.length);
    if (d.locked.length) makeChip("pp-lock", "🔒 锁定 " + d.locked.length);
    if (d.missing.length) makeChip("pp-missing", "已卸载 " + d.missing.length);
  }

  if (prof.note) {
    card.createEl("p", { cls: "pp-note", text: prof.note });
  }

  // 操作按钮区（主按钮专注“切换”，覆盖收进菜单 + 预览确认，杜绝误点！）
  const btns = card.createDiv({ cls: "pp-card-btns" });
  if (!prof.savedAt) {
    const btnCapture = btns.createEl("button", { text: "保存当前状态到此档案" });
    btnCapture.addClass("mod-cta");
    btnCapture.addEventListener("click", async () => {
      await plugin.saveProfile(id);
      if (onChanged) onChanged();
    });
  } else {
    let switchLabel = "切换到「" + prof.name + "」";
    if (drifted) switchLabel = "↺ 恢复与「" + prof.name + "」一致";
    else if (isActive && d.isExactMatch) switchLabel = "✓ 当前已生效";

    const btnSwitch = btns.createEl("button", { text: switchLabel });
    if (!(isActive && d.isExactMatch)) btnSwitch.addClass("mod-cta");
    btnSwitch.disabled = isActive && d.isExactMatch;
    btnSwitch.addEventListener("click", async () => {
      await plugin.applyProfile(id);
      if (onChanged) onChanged();
    });

    if (drifted) {
      const syncBtn = btns.createEl("button", { text: "同步当前改动到档案" });
      syncBtn.addEventListener("click", () => {
        plugin.confirmAndCaptureProfile(id, onChanged);
      });
    }

    const btnDetail = btns.createEl("button", { text: "差异明细" });
    btnDetail.addEventListener("click", () => {
      new DetailsModal(plugin.app, plugin, id, onChanged).open();
    });

    if (prof.prevSnapshot) {
      const btnRestore = btns.createEl("button", {
        text: "恢复修改前",
        cls: "pp-btn-subtle",
      });
      btnRestore.addEventListener("click", async () => {
        await plugin.restorePreviousSnapshot(id);
        if (onChanged) onChanged();
      });
    }
  }

  return card;
}

function openCardMenu(plugin, id, evt, onChanged) {
  const prof = plugin.getProfile(id);
  if (!prof) return;

  if (typeof Menu !== "function") {
    new ProfileEditorModal(plugin.app, plugin, id, onChanged).open();
    return;
  }

  const order = plugin.settings.profileOrder;
  const idx = order.indexOf(id);
  const d = plugin.computeDiff(id);
  const menu = new Menu();

  menu.addItem((item) => {
    item.setTitle("编辑插件清单与名称…").onClick(() => {
      new ProfileEditorModal(plugin.app, plugin, id, onChanged).open();
    });
  });

  menu.addItem((item) => {
    item.setTitle("用当前实时状态覆盖此档案…").onClick(() => {
      plugin.confirmAndCaptureProfile(id, onChanged);
    });
  });

  if (prof.prevSnapshot) {
    menu.addItem((item) => {
      item
        .setTitle("恢复修改前快照（" + prof.prevSnapshot.enabled.length + " 个启用）")
        .onClick(async () => {
          await plugin.restorePreviousSnapshot(id);
          if (onChanged) onChanged();
        });
    });
  }

  menu.addSeparator();

  menu.addItem((item) => {
    item.setTitle("复制为新档案").onClick(async () => {
      await plugin.createProfile({
        name: prof.name + " 副本",
        icon: prof.icon,
        color: prof.color,
        note: prof.note,
        mode: "clone",
        sourceId: id,
      });
      if (onChanged) onChanged();
    });
  });

  if (d.missing.length > 0) {
    menu.addItem((item) => {
      item.setTitle("清理已卸载插件（" + d.missing.length + "）").onClick(async () => {
        await plugin.cleanMissing(id);
        if (onChanged) onChanged();
      });
    });
  }

  if (idx > 0) {
    menu.addItem((item) => {
      item.setTitle("上移").onClick(async () => {
        await plugin.moveProfile(id, -1);
        if (onChanged) onChanged();
      });
    });
  }

  if (idx !== -1 && idx < order.length - 1) {
    menu.addItem((item) => {
      item.setTitle("下移").onClick(async () => {
        await plugin.moveProfile(id, 1);
        if (onChanged) onChanged();
      });
    });
  }

  menu.addItem((item) => {
    item.setTitle("导出此档案 JSON…").onClick(() => {
      new JsonTransferModal(plugin.app, plugin, "export", id).open();
    });
  });

  menu.addSeparator();

  menu.addItem((item) => {
    item.setTitle("删除此档案…").onClick(() => {
      new ConfirmModal(plugin.app, {
        title: "删除档案「" + prof.name + "」",
        message: "只删除档案配置本身，不会改动任何插件的当前开关或数据。确定删除吗？",
        confirmText: "确认删除",
        danger: true,
        onConfirm: async () => {
          await plugin.deleteProfile(id);
          if (onChanged) onChanged();
        },
      }).open();
    });
  });

  menu.showAtMouseEvent(evt);
}

/* ======================== 直接编辑档案 Modal ======================== */

class ProfileEditorModal extends Modal {
  constructor(app, plugin, profileId, onSaved) {
    super(app);
    this.plugin = plugin;
    this.profileId = profileId;
    this.onSaved = onSaved;

    const p = plugin.getProfile(profileId);
    this.draftName = p ? p.name : "";
    this.draftIcon = p ? p.icon : "📦";
    this.draftColor = p ? p.color : "default";
    this.draftNote = p ? p.note : "";
    this.draftEnabled = new Set(p ? p.enabled : []);
    this.draftKnown = new Set(p && p.savedAt ? p.known : plugin.installedIds());

    this.query = "";
    this.filter = "all"; // "all" | "profileOn" | "liveOn" | "diff" | "pinned" | "untracked"
  }

  onOpen() {
    const { contentEl, modalEl } = this;
    if (modalEl) modalEl.addClass("pp-modal-shell", "pp-modal-shell-editor");
    contentEl.empty();
    contentEl.addClass("pp-modal");
    contentEl.addClass("pp-modal-editor");

    const p = this.plugin;
    const prof = p.getProfile(this.profileId);
    if (!prof) {
      contentEl.createEl("p", { text: "找不到该档案。" });
      return;
    }

    contentEl.createEl("h2", { text: "编辑档案：" + this.draftName });

    // 元信息区：名称 + 备注 + 图标 + 颜色
    const metaGrid = contentEl.createDiv({ cls: "pp-meta-box" });
    const row1 = metaGrid.createDiv({ cls: "pp-meta-row" });

    const nameField = row1.createDiv({ cls: "pp-field pp-field-grow" });
    nameField.createEl("label", { text: "档案名称" });
    const nameInput = nameField.createEl("input");
    nameInput.type = "text";
    nameInput.value = this.draftName;
    nameInput.placeholder = "例如：写作专注 / 日常全开";
    nameInput.addEventListener("input", () => {
      this.draftName = nameInput.value;
    });

    const noteField = row1.createDiv({ cls: "pp-field pp-field-grow" });
    noteField.createEl("label", { text: "备注（可选）" });
    const noteInput = noteField.createEl("input");
    noteInput.type = "text";
    noteInput.value = this.draftNote;
    noteInput.placeholder = "补充说明使用场景";
    noteInput.addEventListener("input", () => {
      this.draftNote = noteInput.value;
    });

    const row2 = metaGrid.createDiv({ cls: "pp-meta-row pp-meta-pickers" });
    const iconWrap = row2.createDiv({ cls: "pp-picker-group" });
    iconWrap.createSpan({ cls: "pp-muted", text: "图标：" });
    ICON_PRESETS.forEach((ic) => {
      const b = iconWrap.createEl("button", {
        text: ic,
        cls: "pp-emoji-btn" + (this.draftIcon === ic ? " is-selected" : ""),
      });
      b.addEventListener("click", () => {
        this.draftIcon = this.draftIcon === ic ? "" : ic;
        iconWrap.querySelectorAll(".pp-emoji-btn").forEach((el) => el.removeClass("is-selected"));
        if (this.draftIcon === ic) b.addClass("is-selected");
      });
    });

    const colorWrap = row2.createDiv({ cls: "pp-picker-group" });
    colorWrap.createSpan({ cls: "pp-muted", text: "色标：" });
    COLOR_PRESETS.forEach((c) => {
      const b = colorWrap.createEl("button", {
        cls: "pp-color-dot pp-dot-" + c.id + (this.draftColor === c.id ? " is-selected" : ""),
      });
      b.createSpan({ cls: "pp-sr-only", text: c.label });
      b.addEventListener("click", () => {
        this.draftColor = c.id;
        colorWrap.querySelectorAll(".pp-color-dot").forEach((el) => el.removeClass("is-selected"));
        b.addClass("is-selected");
      });
    });

    // 工具栏：搜索 + 筛选 + 快捷批量操作
    const toolbar = contentEl.createDiv({ cls: "pp-toolbar" });
    const search = toolbar.createEl("input", { cls: "pp-search" });
    search.type = "text";
    search.placeholder = "搜索插件名、ID、作者或简介…";
    search.value = this.query;

    const filterRow = contentEl.createDiv({ cls: "pp-filter-row" });
    const filterPills = filterRow.createDiv({ cls: "pp-filter-pills" });
    const batchBtns = filterRow.createDiv({ cls: "pp-batch-btns" });

    const listEl = contentEl.createDiv({ cls: "pp-scroll-list pp-editor-list" });
    const footerEl = contentEl.createDiv({ cls: "pp-foot pp-foot-split" });

    const nowOn = p.enabledSet();
    const allInstalled = p
      .installedIds()
      .slice()
      .sort((a, b) => p.displayName(a).localeCompare(p.displayName(b)));

    const getFilteredIds = () => {
      const kw = (this.query || "").trim().toLowerCase();
      return allInstalled.filter((pid) => {
        const tracked = this.draftKnown.has(pid);
        const wantOn = tracked && this.draftEnabled.has(pid);
        const isLiveOn = nowOn.has(pid);
        const isPin = p.isProtected(pid);

        if (this.filter === "profileOn" && !wantOn) return false;
        if (this.filter === "liveOn" && !isLiveOn) return false;
        if (this.filter === "diff" && (!tracked || wantOn === isLiveOn)) return false;
        if (this.filter === "pinned" && !isPin) return false;
        if (this.filter === "untracked" && tracked) return false;

        if (kw) {
          const name = p.displayName(pid).toLowerCase();
          const desc = p.pluginDesc(pid).toLowerCase();
          const author = p.pluginAuthor(pid).toLowerCase();
          if (
            name.indexOf(kw) === -1 &&
            pid.toLowerCase().indexOf(kw) === -1 &&
            desc.indexOf(kw) === -1 &&
            author.indexOf(kw) === -1
          ) {
            return false;
          }
        }
        return true;
      });
    };

    const renderDynamic = () => {
      // 统计数
      let countProfileOn = 0;
      let countDiff = 0;
      let countUntracked = 0;
      let countPinned = 0;
      allInstalled.forEach((pid) => {
        if (p.isProtected(pid)) countPinned += 1;
        if (!this.draftKnown.has(pid)) {
          countUntracked += 1;
          return;
        }
        const wantOn = this.draftEnabled.has(pid);
        if (wantOn) countProfileOn += 1;
        if (wantOn !== nowOn.has(pid)) countDiff += 1;
      });

      // 筛选胶囊
      filterPills.empty();
      [
        { id: "all", label: "全部 " + allInstalled.length },
        { id: "profileOn", label: "档案启用 " + countProfileOn },
        { id: "liveOn", label: "当前运行 " + nowOn.size },
        { id: "diff", label: "与当前不同 " + countDiff },
        { id: "pinned", label: "已锁定 " + countPinned },
        { id: "untracked", label: "未追踪 " + countUntracked },
      ].forEach((f) => {
        const b = filterPills.createEl("button", {
          text: f.label,
          cls: "pp-pill" + (this.filter === f.id ? " is-active" : ""),
        });
        b.addEventListener("click", () => {
          this.filter = f.id;
          renderDynamic();
        });
      });

      // 快捷批量按钮
      batchBtns.empty();
      const bMin = batchBtns.createEl("button", { text: "仅留锁定", cls: "pp-mini-btn" });
      bMin.addEventListener("click", () => {
        allInstalled.forEach((pid) => {
          this.draftKnown.add(pid);
          if (p.isProtected(pid)) this.draftEnabled.add(pid);
          else this.draftEnabled.delete(pid);
        });
        renderDynamic();
      });

      const bSync = batchBtns.createEl("button", { text: "同步当前状态", cls: "pp-mini-btn" });
      bSync.addEventListener("click", () => {
        allInstalled.forEach((pid) => {
          this.draftKnown.add(pid);
          if (nowOn.has(pid)) this.draftEnabled.add(pid);
          else this.draftEnabled.delete(pid);
        });
        renderDynamic();
      });

      const bSelAll = batchBtns.createEl("button", { text: "全选当前列表", cls: "pp-mini-btn" });
      bSelAll.addEventListener("click", () => {
        getFilteredIds().forEach((pid) => {
          this.draftKnown.add(pid);
          this.draftEnabled.add(pid);
        });
        renderDynamic();
      });

      const bSelNone = batchBtns.createEl("button", { text: "取消当前列表", cls: "pp-mini-btn" });
      bSelNone.addEventListener("click", () => {
        getFilteredIds().forEach((pid) => {
          this.draftKnown.add(pid);
          if (!p.isProtected(pid)) this.draftEnabled.delete(pid);
        });
        renderDynamic();
      });

      // 列表渲染
      listEl.empty();
      const filtered = getFilteredIds();
      if (!filtered.length) {
        listEl.createDiv({ cls: "pp-empty-inline", text: "没有符合条件的插件" });
      } else {
        filtered.forEach((pid) => {
          const tracked = this.draftKnown.has(pid);
          const wantOn = tracked && this.draftEnabled.has(pid);
          const isLiveOn = nowOn.has(pid);
          const isPin = p.isProtected(pid);
          const isSelf = pid === p.manifest.id;

          const row = listEl.createDiv({
            cls:
              "pp-plugin-row" +
              (!tracked ? " is-untracked" : "") +
              (tracked && wantOn !== isLiveOn && !isPin ? " is-diff" : ""),
          });

          const main = row.createEl("label", { cls: "pp-plugin-main" });
          const cb = main.createEl("input");
          cb.type = "checkbox";
          cb.checked = isSelf ? true : wantOn;
          cb.indeterminate = !tracked;
          if (isSelf) cb.disabled = true;

          cb.addEventListener("change", () => {
            this.draftKnown.add(pid);
            if (cb.checked) this.draftEnabled.add(pid);
            else this.draftEnabled.delete(pid);
            renderDynamic();
          });

          const dot = main.createSpan({
            cls: "pp-live-dot " + (isLiveOn ? "is-on" : "is-off"),
          });
          dot.createSpan({ cls: "pp-sr-only", text: isLiveOn ? "当前运行中" : "当前已停用" });

          const textWrap = main.createDiv({ cls: "pp-plugin-text" });
          const titleRow = textWrap.createDiv({ cls: "pp-plugin-title-row" });
          titleRow.createSpan({ text: p.displayName(pid), cls: "pp-item-name" });
          if (!tracked) {
            titleRow.createSpan({ text: "未追踪", cls: "pp-tag pp-tag-extra" });
          } else if (wantOn !== isLiveOn && !isPin) {
            titleRow.createSpan({
              text: wantOn ? "切换后将开启" : "切换后将关闭",
              cls: "pp-tag " + (wantOn ? "pp-tag-on" : "pp-tag-off"),
            });
          }
          const desc = p.pluginDesc(pid);
          if (desc) {
            textWrap.createDiv({ text: desc, cls: "pp-plugin-desc" });
          }

          const right = row.createDiv({ cls: "pp-plugin-actions" });
          if (!tracked) {
            const trackBtn = right.createEl("button", { text: "纳入", cls: "pp-mini-btn" });
            trackBtn.addEventListener("click", (e) => {
              e.preventDefault();
              this.draftKnown.add(pid);
              if (isLiveOn) this.draftEnabled.add(pid);
              renderDynamic();
            });
          } else if (!isSelf) {
            const untrackBtn = right.createEl("button", { text: "忽略", cls: "pp-mini-btn pp-btn-ghost" });
            untrackBtn.addEventListener("click", (e) => {
              e.preventDefault();
              this.draftKnown.delete(pid);
              this.draftEnabled.delete(pid);
              renderDynamic();
            });
          }

          const lockBtn = right.createEl("button", {
            text: isPin ? "🔒" : "🔓",
            cls: "pp-lock-toggle" + (isPin ? " is-locked" : ""),
          });
          lockBtn.disabled = isSelf;
          lockBtn.createSpan({
            cls: "pp-sr-only",
            text: isSelf ? "本插件永久锁定" : isPin ? "已锁定" : "未锁定",
          });
          lockBtn.addEventListener("click", async (e) => {
            e.preventDefault();
            await p.togglePinned(pid);
            renderDynamic();
          });
        });
      }

      // 底部保存栏
      footerEl.empty();
      const summary = footerEl.createDiv({ cls: "pp-muted" });
      let willEnable = 0;
      let willDisable = 0;
      allInstalled.forEach((pid) => {
        if (!this.draftKnown.has(pid) || p.isProtected(pid)) return;
        const want = this.draftEnabled.has(pid);
        const isOn = nowOn.has(pid);
        if (want && !isOn) willEnable += 1;
        if (!want && isOn) willDisable += 1;
      });
      summary.setText(
        "草稿：启用 " + countProfileOn + " / 追踪 " + this.draftKnown.size +
          " · 若立即切换将 开 " + willEnable + " / 关 " + willDisable
      );

      const btnGroup = footerEl.createDiv({ cls: "pp-foot-group" });
      const cancelBtn = btnGroup.createEl("button", { text: "取消" });
      cancelBtn.addEventListener("click", () => this.close());

      const saveBtn = btnGroup.createEl("button", { text: "仅保存档案" });
      saveBtn.addEventListener("click", async () => {
        await this.commitDraft(false);
      });

      const saveApplyBtn = btnGroup.createEl("button", { text: "保存并立即切换" });
      saveApplyBtn.addClass("mod-cta");
      saveApplyBtn.addEventListener("click", async () => {
        await this.commitDraft(true);
      });
    };

    search.addEventListener("input", () => {
      this.query = search.value;
      renderDynamic();
    });

    renderDynamic();
  }

  async commitDraft(applyImmediately) {
    const p = this.plugin;
    const knownArr = Array.from(this.draftKnown);
    const enabledArr = Array.from(this.draftEnabled).filter((id) => this.draftKnown.has(id));
    if (knownArr.indexOf(p.manifest.id) !== -1 && enabledArr.indexOf(p.manifest.id) === -1) {
      enabledArr.push(p.manifest.id);
    }

    await p.updateProfilePlugins(this.profileId, enabledArr, knownArr, {
      name: this.draftName,
      icon: this.draftIcon,
      color: this.draftColor,
      note: this.draftNote,
    });

    this.close();
    if (applyImmediately) {
      await p.applyProfile(this.profileId);
    } else {
      new Notice("已保存档案「" + (this.draftName || this.profileId) + "」", 4000);
    }
    if (this.onSaved) this.onSaved();
  }

  onClose() {
    this.contentEl.empty();
  }
}

/* ======================== 差异明细 Modal ======================== */

class DetailsModal extends Modal {
  constructor(app, plugin, profileId, onChanged) {
    super(app);
    this.plugin = plugin;
    this.profileId = profileId;
    this.onChanged = onChanged;
  }

  onOpen() {
    const { contentEl, modalEl } = this;
    if (modalEl) modalEl.addClass("pp-modal-shell");
    contentEl.empty();
    contentEl.addClass("pp-modal");

    const p = this.plugin;
    const prof = p.getProfile(this.profileId);
    if (!prof || !prof.savedAt) {
      contentEl.createEl("h2", { text: "切换差异明细" });
      contentEl.createEl("p", { text: "该档案还没有保存过。" });
      return;
    }

    contentEl.createEl("h2", {
      text: "切换到「" + prof.name + "」的变更明细",
    });

    const d = p.computeDiff(this.profileId);
    const renderSection = (heading, ids, cls, actionBuilder) => {
      const secHead = contentEl.createDiv({ cls: "pp-sec-head" });
      secHead.createEl("h4", { text: heading + "（" + ids.length + "）" });
      if (actionBuilder && ids.length) actionBuilder(secHead);

      if (!ids.length) {
        contentEl.createEl("p", { cls: "pp-muted", text: "无" });
        return;
      }
      const box = contentEl.createDiv({ cls: "pp-list " + (cls || "") });
      ids
        .slice()
        .sort((a, b) => p.displayName(a).localeCompare(p.displayName(b)))
        .forEach((pid) => {
          const row = box.createDiv({ cls: "pp-item" });
          const left = row.createDiv({ cls: "pp-item-left" });
          left.createSpan({ text: p.displayName(pid), cls: "pp-item-name" });
          left.createSpan({ text: pid, cls: "pp-item-id" });

          const right = row.createDiv({ cls: "pp-item-right" });
          if (cls === "pp-on" || cls === "pp-off") {
            const lockBtn = right.createEl("button", { text: "🔒 锁定跳过", cls: "pp-mini-btn" });
            lockBtn.addEventListener("click", async () => {
              await p.togglePinned(pid, true);
              this.onOpen();
              if (this.onChanged) this.onChanged();
            });
          } else if (cls === "pp-lock" && pid !== p.manifest.id) {
            const unlockBtn = right.createEl("button", { text: "解除锁定", cls: "pp-mini-btn" });
            unlockBtn.addEventListener("click", async () => {
              await p.togglePinned(pid, false);
              this.onOpen();
              if (this.onChanged) this.onChanged();
            });
          } else if (cls === "pp-extra") {
            const addBtn = right.createEl("button", { text: "按现状纳入", cls: "pp-mini-btn" });
            addBtn.addEventListener("click", async () => {
              await p.incorporateExtra(this.profileId, [pid], "current");
              this.onOpen();
              if (this.onChanged) this.onChanged();
            });
          }
        });
    };

    renderSection("+ 将被开启", d.enable, "pp-on");
    renderSection("- 将被关闭", d.disable, "pp-off");
    renderSection("🔒 锁定跳过", d.locked, "pp-lock");
    renderSection("◌ 未追踪 · 保持原样（新装插件）", d.extra, "pp-extra", (head) => {
      const b = head.createEl("button", { text: "全部按现状纳入", cls: "pp-mini-btn" });
      b.addEventListener("click", async () => {
        await p.incorporateExtra(this.profileId, d.extra, "current");
        this.onOpen();
        if (this.onChanged) this.onChanged();
      });
    });

    if (d.missing.length) {
      renderSection("⚠ 已卸载残留", d.missing, "pp-missing", (head) => {
        const b = head.createEl("button", { text: "一键清理", cls: "pp-mini-btn" });
        b.addEventListener("click", async () => {
          await p.cleanMissing(this.profileId);
          this.onOpen();
          if (this.onChanged) this.onChanged();
        });
      });
    }

    const foot = contentEl.createDiv({ cls: "pp-foot pp-foot-split" });
    const editBtn = foot.createEl("button", { text: "编辑此档案插件" });
    editBtn.addEventListener("click", () => {
      this.close();
      new ProfileEditorModal(this.app, p, this.profileId, this.onChanged).open();
    });

    const right = foot.createDiv({ cls: "pp-foot-group" });
    const closeBtn = right.createEl("button", { text: "关闭" });
    closeBtn.addEventListener("click", () => this.close());

    const go = right.createEl("button", {
      text: d.isExactMatch ? "✓ 当前已一致" : "立即切换到「" + prof.name + "」",
    });
    go.addClass("mod-cta");
    go.disabled = d.isExactMatch;
    go.addEventListener("click", async () => {
      this.close();
      await p.applyProfile(this.profileId);
      if (this.onChanged) this.onChanged();
    });
  }

  onClose() {
    this.contentEl.empty();
  }
}

/* ======================== 覆盖确认 Modal ======================== */

class CaptureConfirmModal extends Modal {
  constructor(app, plugin, profileId, onDone) {
    super(app);
    this.plugin = plugin;
    this.profileId = profileId;
    this.onDone = onDone;
  }

  onOpen() {
    const { contentEl, modalEl } = this;
    if (modalEl) modalEl.addClass("pp-modal-shell");
    contentEl.empty();
    contentEl.addClass("pp-modal");

    const p = this.plugin;
    const prof = p.getProfile(this.profileId);
    if (!prof) return;

    const nowOn = p.enabledSet();
    const oldOn = new Set(prof.enabled);
    const added = Array.from(nowOn).filter((id) => !oldOn.has(id));
    const removed = Array.from(oldOn).filter((id) => !nowOn.has(id));

    contentEl.createEl("h2", { text: "确认用当前状态覆盖「" + prof.name + "」？" });
    contentEl.createEl("p", {
      text:
        "档案启用数将从 " + prof.enabled.length + " 个变为 " + nowOn.size + " 个" +
        "（新增启用 " + added.length + " 个，取消启用 " + removed.length + " 个）。",
    });
    contentEl.createEl("p", {
      cls: "pp-muted",
      text: "系统会自动备份当前旧快照；若覆盖有误，可随时在卡片上点「恢复修改前」一键还原。",
    });

    if (added.length) {
      contentEl.createEl("h4", { text: "档案中将新增启用（" + added.length + "）" });
      const box = contentEl.createDiv({ cls: "pp-list pp-on" });
      added.slice().sort().forEach((id) => {
        const row = box.createDiv({ cls: "pp-item" });
        row.createSpan({ text: p.displayName(id), cls: "pp-item-name" });
        row.createSpan({ text: id, cls: "pp-item-id" });
      });
    }

    if (removed.length) {
      contentEl.createEl("h4", { text: "档案中将移除启用（" + removed.length + "）" });
      const box = contentEl.createDiv({ cls: "pp-list pp-off" });
      removed.slice().sort().forEach((id) => {
        const row = box.createDiv({ cls: "pp-item" });
        row.createSpan({ text: p.displayName(id), cls: "pp-item-name" });
        row.createSpan({ text: id, cls: "pp-item-id" });
      });
    }

    const foot = contentEl.createDiv({ cls: "pp-foot pp-foot-right" });
    const cancel = foot.createEl("button", { text: "取消" });
    cancel.addEventListener("click", () => this.close());

    const ok = foot.createEl("button", { text: "确认覆盖保存" });
    ok.addClass("mod-warning");
    ok.addEventListener("click", async () => {
      this.close();
      await p.saveProfile(this.profileId);
      if (this.onDone) this.onDone();
    });
  }

  onClose() {
    this.contentEl.empty();
  }
}

/* ======================== 新建档案 Modal ======================== */

class CreateProfileModal extends Modal {
  constructor(app, plugin, onCreated) {
    super(app);
    this.plugin = plugin;
    this.onCreated = onCreated;
    const idx = plugin.settings.profileOrder.length;
    this.name = "";
    this.note = "";
    this.icon = DEFAULT_ICONS[idx % DEFAULT_ICONS.length];
    this.color = DEFAULT_COLORS[idx % DEFAULT_COLORS.length];
    this.mode = "current"; // "current" | "minimal"
  }

  onOpen() {
    const { contentEl, modalEl } = this;
    if (modalEl) modalEl.addClass("pp-modal-shell");
    contentEl.empty();
    contentEl.addClass("pp-modal");
    contentEl.createEl("h2", { text: "新建插件档案" });

    new Setting(contentEl)
      .setName("档案名称")
      .setDesc("起一个一眼能认出的名字，会直接显示在状态栏和菜单里")
      .addText((t) => {
        t.setPlaceholder("例如：写作专注 / 画布创作 / 排查模式")
          .setValue(this.name)
          .onChange((v) => {
            this.name = v;
          });
      });

    new Setting(contentEl)
      .setName("初始内容")
      .addDropdown((d) => {
        d.addOption("current", "快照当前运行中的插件（" + this.plugin.enabledIds().length + " 个启用）");
        d.addOption("minimal", "极简档案：仅保留锁定名单 + 本插件（" + (this.plugin.settings.pinned.length + 1) + " 个启用）");
        d.setValue(this.mode).onChange((v) => {
          this.mode = v;
        });
      });

    new Setting(contentEl)
      .setName("备注（可选）")
      .addText((t) => {
        t.setPlaceholder("可留空")
          .setValue(this.note)
          .onChange((v) => {
            this.note = v;
          });
      });

    const iconRow = contentEl.createDiv({ cls: "pp-picker-group pp-picker-block" });
    iconRow.createSpan({ cls: "pp-muted", text: "图标：" });
    ICON_PRESETS.forEach((ic) => {
      const b = iconRow.createEl("button", {
        text: ic,
        cls: "pp-emoji-btn" + (this.icon === ic ? " is-selected" : ""),
      });
      b.addEventListener("click", () => {
        this.icon = ic;
        iconRow.querySelectorAll(".pp-emoji-btn").forEach((el) => el.removeClass("is-selected"));
        b.addClass("is-selected");
      });
    });

    const foot = contentEl.createDiv({ cls: "pp-foot pp-foot-split" });
    const importBtn = foot.createEl("button", { text: "从 JSON 导入…" });
    importBtn.addEventListener("click", () => {
      this.close();
      new JsonTransferModal(this.app, this.plugin, "import", null, this.onCreated).open();
    });

    const right = foot.createDiv({ cls: "pp-foot-group" });
    const cancel = right.createEl("button", { text: "取消" });
    cancel.addEventListener("click", () => this.close());

    const createAndEdit = right.createEl("button", { text: "创建并编辑插件" });
    createAndEdit.addEventListener("click", async () => {
      const prof = await this.plugin.createProfile({
        name: this.name || (this.mode === "minimal" ? "极简专注" : "新档案"),
        icon: this.icon,
        color: this.color,
        note: this.note,
        mode: this.mode,
      });
      this.close();
      new ProfileEditorModal(this.app, this.plugin, prof.id, this.onCreated).open();
    });

    const ok = right.createEl("button", { text: "创建" });
    ok.addClass("mod-cta");
    ok.addEventListener("click", async () => {
      await this.plugin.createProfile({
        name: this.name || (this.mode === "minimal" ? "极简专注" : "新档案"),
        icon: this.icon,
        color: this.color,
        note: this.note,
        mode: this.mode,
      });
      this.close();
      if (this.onCreated) this.onCreated();
    });
  }

  onClose() {
    this.contentEl.empty();
  }
}

/* ======================== 新装增量插件处理 Modal ======================== */

class UntrackedTriageModal extends Modal {
  constructor(app, plugin, onDone) {
    super(app);
    this.plugin = plugin;
    this.onDone = onDone;
  }

  onOpen() {
    const { contentEl, modalEl } = this;
    if (modalEl) modalEl.addClass("pp-modal-shell");
    contentEl.empty();
    contentEl.addClass("pp-modal");

    const p = this.plugin;
    const items = p.untrackedPluginsSummary();
    contentEl.createEl("h2", { text: "管理新装未追踪插件" });
    contentEl.createEl("p", {
      cls: "pp-muted",
      text: "以下插件是在某些档案保存之后才安装的，切换档案时默认保持原样。你可以把它们批量纳入对应档案。",
    });

    if (!items.length) {
      contentEl.createEl("p", { text: "所有已安装插件都已被全部档案追踪。" });
      return;
    }

    const nowOn = p.enabledSet();
    const list = contentEl.createDiv({ cls: "pp-scroll-list" });
    items.forEach((entry) => {
      const row = list.createDiv({ cls: "pp-triage-row" });
      const info = row.createDiv({ cls: "pp-triage-info" });
      const titleRow = info.createDiv({ cls: "pp-plugin-title-row" });
      titleRow.createSpan({
        cls: "pp-live-dot " + (nowOn.has(entry.id) ? "is-on" : "is-off"),
      });
      titleRow.createSpan({ text: p.displayName(entry.id), cls: "pp-item-name" });
      titleRow.createSpan({ text: entry.id, cls: "pp-item-id" });

      const missingNames = entry.missingIn
        .map((pid) => (p.getProfile(pid) ? p.getProfile(pid).name : pid))
        .join("、");
      info.createDiv({ cls: "pp-muted", text: "未纳入：" + missingNames });

      const actions = row.createDiv({ cls: "pp-triage-actions" });
      const bCur = actions.createEl("button", { text: "按现状纳入", cls: "pp-mini-btn" });
      bCur.addEventListener("click", async () => {
        for (const profId of entry.missingIn) {
          await p.incorporateExtra(profId, [entry.id], "current");
        }
        this.onOpen();
        if (this.onDone) this.onDone();
      });

      const bOn = actions.createEl("button", { text: "全部设为开", cls: "pp-mini-btn" });
      bOn.addEventListener("click", async () => {
        for (const profId of entry.missingIn) {
          await p.incorporateExtra(profId, [entry.id], "on");
        }
        this.onOpen();
        if (this.onDone) this.onDone();
      });

      const bOff = actions.createEl("button", { text: "全部设为关", cls: "pp-mini-btn" });
      bOff.addEventListener("click", async () => {
        for (const profId of entry.missingIn) {
          await p.incorporateExtra(profId, [entry.id], "off");
        }
        this.onOpen();
        if (this.onDone) this.onDone();
      });
    });

    const foot = contentEl.createDiv({ cls: "pp-foot pp-foot-split" });
    const allBtn = foot.createEl("button", { text: "全部按现状纳入各档案" });
    allBtn.addClass("mod-cta");
    allBtn.addEventListener("click", async () => {
      for (const entry of items) {
        for (const profId of entry.missingIn) {
          await p.incorporateExtra(profId, [entry.id], "current");
        }
      }
      new Notice("已将全部新装插件按当前状态纳入各档案", 4000);
      this.close();
      if (this.onDone) this.onDone();
    });

    const closeBtn = foot.createEl("button", { text: "关闭" });
    closeBtn.addEventListener("click", () => this.close());
  }

  onClose() {
    this.contentEl.empty();
  }
}

/* ======================== JSON 导入导出 Modal ======================== */

class JsonTransferModal extends Modal {
  constructor(app, plugin, mode, singleProfileId, onImported) {
    super(app);
    this.plugin = plugin;
    this.mode = mode; // "export" | "import"
    this.singleProfileId = singleProfileId || null;
    this.onImported = onImported;
  }

  onOpen() {
    const { contentEl, modalEl } = this;
    if (modalEl) modalEl.addClass("pp-modal-shell");
    contentEl.empty();
    contentEl.addClass("pp-modal");

    if (this.mode === "export") {
      contentEl.createEl("h2", { text: "导出插件档案 JSON" });
      contentEl.createEl("p", {
        cls: "pp-muted",
        text: "只包含档案的插件 ID 开关列表与锁定名单，不包含任何插件隐私数据。",
      });
      const ta = contentEl.createEl("textarea", { cls: "pp-json-area" });
      ta.value = this.plugin.exportConfigJson(this.singleProfileId);
      ta.readOnly = true;

      const foot = contentEl.createDiv({ cls: "pp-foot pp-foot-right" });
      const copyBtn = foot.createEl("button", { text: "复制 JSON" });
      copyBtn.addClass("mod-cta");
      copyBtn.addEventListener("click", async () => {
        ta.focus();
        ta.select();
        try {
          if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
            await navigator.clipboard.writeText(ta.value);
            new Notice("已复制到剪贴板", 3000);
          } else {
            new Notice("已全选文本，请按 Cmd+C / Ctrl+C 复制", 4000);
          }
        } catch (e) {
          new Notice("已全选文本，请按 Cmd+C / Ctrl+C 复制", 4000);
        }
      });
      const closeBtn = foot.createEl("button", { text: "关闭" });
      closeBtn.addEventListener("click", () => this.close());
      return;
    }

    contentEl.createEl("h2", { text: "导入插件档案 JSON" });
    contentEl.createEl("p", {
      cls: "pp-muted",
      text: "粘贴导出的 JSON，将作为新档案添加（不会覆盖现有档案）。",
    });
    const ta = contentEl.createEl("textarea", { cls: "pp-json-area" });
    ta.placeholder = '{ "format": "obsidian-plugin-profiles", "profiles": [...] }';

    const foot = contentEl.createDiv({ cls: "pp-foot pp-foot-right" });
    const cancel = foot.createEl("button", { text: "取消" });
    cancel.addEventListener("click", () => this.close());
    const go = foot.createEl("button", { text: "导入" });
    go.addClass("mod-cta");
    go.addEventListener("click", async () => {
      try {
        const count = await this.plugin.importConfigJson(ta.value);
        new Notice("成功导入 " + count + " 个插件档案", 4000);
        this.close();
        if (this.onImported) this.onImported();
      } catch (e) {
        new Notice("导入失败：" + e.message, 6000);
      }
    });
  }

  onClose() {
    this.contentEl.empty();
  }
}

/* ======================== 通用确认 Modal ======================== */

class ConfirmModal extends Modal {
  constructor(app, opts) {
    super(app);
    this.opts = opts || {};
  }

  onOpen() {
    const { contentEl, modalEl } = this;
    if (modalEl) modalEl.addClass("pp-modal-shell");
    contentEl.empty();
    contentEl.addClass("pp-modal");
    contentEl.createEl("h2", { text: this.opts.title || "确认操作" });
    if (this.opts.message) contentEl.createEl("p", { text: this.opts.message });

    const foot = contentEl.createDiv({ cls: "pp-foot pp-foot-right" });
    const cancel = foot.createEl("button", { text: "取消" });
    cancel.addEventListener("click", () => this.close());

    const ok = foot.createEl("button", { text: this.opts.confirmText || "确认" });
    ok.addClass(this.opts.danger ? "mod-warning" : "mod-cta");
    ok.addEventListener("click", async () => {
      this.close();
      if (this.opts.onConfirm) await this.opts.onConfirm();
    });
  }

  onClose() {
    this.contentEl.empty();
  }
}

/* ======================== 模糊快速切换 Modal ======================== */

const BaseFuzzyModal = typeof FuzzySuggestModal === "function" ? FuzzySuggestModal : Modal;

class ProfileFuzzyModal extends BaseFuzzyModal {
  constructor(app, plugin) {
    super(app);
    this.plugin = plugin;
    if (typeof this.setPlaceholder === "function") {
      this.setPlaceholder("输入档案名称，回车立即切换…");
    }
  }

  getItems() {
    return this.plugin.listProfiles().filter((p) => Boolean(p.savedAt));
  }

  getItemText(prof) {
    const d = this.plugin.computeDiff(prof.id);
    const activeTag = this.plugin.settings.active === prof.id ? " [生效中]" : "";
    const diffTag = d.isExactMatch
      ? " (状态一致)"
      : " (+" + d.enable.length + " / -" + d.disable.length + ")";
    return (prof.icon ? prof.icon + " " : "") + prof.name + activeTag + diffTag + (prof.note ? " — " + prof.note : "");
  }

  onChooseItem(prof) {
    this.plugin.requestApplyProfile(prof.id);
  }
}

/* ============================== 设置页 ============================== */

class ProfilesSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    const p = this.plugin;
    containerEl.empty();
    p.settingTab = this;

    new Setting(containerEl)
      .setName("档案管理面板")
      .setDesc("只保存与恢复插件启用开关，不触碰任何插件数据或库文件。支持多档案、离线编辑、偏离检测与一键互切。")
      .addButton((b) => {
        b.setButtonText("打开完整管理面板")
          .setCta()
          .onClick(() => {
            new SwitcherModal(this.app, p).open();
          });
      })
      .addButton((b) => {
        b.setButtonText("+ 新建档案").onClick(() => {
          new CreateProfileModal(this.app, p, () => this.display()).open();
        });
      });

    const cards = containerEl.createDiv({ cls: "pp-cards" });
    p.listProfiles().forEach((prof) => {
      renderProfileCard(p, cards, prof.id, { onChanged: () => this.display() });
    });

    new Setting(containerEl).setName("交互与安全").setHeading();

    new Setting(containerEl)
      .setName("在状态栏显示当前档案")
      .setDesc("状态栏显示当前档案名；若手动改过插件开关，末尾会显示 * 提示偏离。右键状态栏可 1 秒速切。")
      .addToggle((t) => {
        t.setValue(!!p.settings.showStatusBar).onChange(async (v) => {
          p.settings.showStatusBar = v;
          await p.saveSettings();
          p.refreshUI();
        });
      });

    new Setting(containerEl)
      .setName("状态栏左键行为")
      .setDesc("右键状态栏始终弹出快速切换菜单")
      .addDropdown((d) => {
        d.addOption("panel", "打开插件档案面板")
          .addOption("menu", "弹出快速切换菜单")
          .setValue(p.settings.statusBarClickAction || "panel")
          .onChange(async (v) => {
            p.settings.statusBarClickAction = v;
            await p.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("切换前先预览差异并确认")
      .setDesc("开启后，通过快捷键或菜单切换档案时会先打开差异明细窗，确认后再执行。")
      .addToggle((t) => {
        t.setValue(!!p.settings.confirmBeforeSwitch).onChange(async (v) => {
          p.settings.confirmBeforeSwitch = v;
          await p.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("撤销上一次切换")
      .setDesc(
        p.settings.history && p.settings.history.length
          ? "上次切换于 " + fmtTime(p.settings.history[0].at) + " → 「" + p.settings.history[0].toProfileName + "」，影响 " + p.settings.history[0].touched.length + " 个插件。"
          : "暂无可撤销的切换记录。"
      )
      .addButton((b) => {
        b.setButtonText("撤销").onClick(async () => {
          await p.undoLast();
          this.display();
        });
        b.setDisabled(!(p.settings.history && p.settings.history.length));
      });

    new Setting(containerEl).setName("备份与迁移").setHeading();
    new Setting(containerEl)
      .setName("导出 / 导入档案 JSON")
      .setDesc("纯文本备份或跨库迁移你的档案配置与锁定名单。")
      .addButton((b) => {
        b.setButtonText("导出全部 JSON").onClick(() => {
          new JsonTransferModal(this.app, p, "export").open();
        });
      })
      .addButton((b) => {
        b.setButtonText("导入 JSON").onClick(() => {
          new JsonTransferModal(this.app, p, "import", null, () => this.display()).open();
        });
      });

    new Setting(containerEl).setName("锁定名单").setHeading();
    containerEl.createEl("p", {
      cls: "pp-muted",
      text: "勾选的插件永不被档案切换改动（也可在「面板 → 锁定名单」或档案编辑器里随时勾选）。",
    });

    const search = containerEl.createEl("input", { cls: "pp-search" });
    search.type = "text";
    search.placeholder = "搜索插件名或 ID…";
    const pinnedBox = containerEl.createDiv({ cls: "pp-pinned-list" });

    const renderPinned = () => {
      pinnedBox.empty();
      const kw = (search.value || "").trim().toLowerCase();
      const ids = p
        .installedIds()
        .slice()
        .sort((a, b) => p.displayName(a).localeCompare(p.displayName(b)));

      ids.forEach((id) => {
        const name = p.displayName(id);
        if (kw && name.toLowerCase().indexOf(kw) === -1 && id.toLowerCase().indexOf(kw) === -1) return;
        const row = pinnedBox.createDiv({ cls: "pp-pin-row" });
        const lab = row.createEl("label");
        const cb = lab.createEl("input");
        cb.type = "checkbox";
        cb.checked = p.isProtected(id);
        if (id === p.manifest.id) cb.disabled = true;
        cb.addEventListener("change", async () => {
          await p.togglePinned(id, cb.checked);
        });
        lab.createSpan({ text: name, cls: "pp-pin-name" });
        row.createSpan({ text: id, cls: "pp-item-id" });
      });
    };
    search.addEventListener("input", renderPinned);
    renderPinned();

    new Setting(containerEl).setName("推荐快捷键命令").setHeading();
    const cmdBox = containerEl.createDiv({ cls: "pp-cmds" });
    [
      "插件档案: 在当前与上一个档案间一键互切（只需绑 1 个快捷键）",
      "插件档案: 快速切换档案（模糊搜索）",
      "插件档案: 打开插件档案面板",
      "插件档案: 临时仅保留已锁定插件（极简模式）",
      "插件档案: 撤销上一次切换",
      "插件档案: 切换到档案 A / B（兼容旧快捷键）",
    ].forEach((t) => cmdBox.createEl("div", { text: "· " + t, cls: "pp-muted" }));

    new Setting(containerEl).setName("关于").setHeading();
    new Setting(containerEl)
      .setName(p.manifest.name + " v" + p.manifest.version)
      .setDesc("作者：" + (p.manifest.author || "Jeff-clouds") + " · 源码与问题反馈位于 GitHub 仓库")
      .addButton((b) => {
        b.setButtonText("问题反馈").onClick(() => {
          if (typeof window !== "undefined") {
            window.open("https://github.com/Jeff-clouds/obsidian-plugin-profiles/issues", "_blank");
          }
        });
      });
  }
}

module.exports = PluginProfiles;
module.exports.default = PluginProfiles;
