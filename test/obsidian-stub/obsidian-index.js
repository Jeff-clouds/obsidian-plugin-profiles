class Plugin { constructor(){ this.manifest = { id: "plugin-profiles", name: "插件档案" }; } }
class PluginSettingTab { constructor(app, plugin){ this.app = app; this.plugin = plugin; this.containerEl = {}; } }
class Notice {
  constructor(m, t){ this.message = m; Notice.log.push(m); }
  setMessage(m){ this.message = m; }
  hide(){}
}
class Modal { constructor(app){ this.app = app; } }
class FuzzySuggestModal extends Modal { setPlaceholder(){} }
class Menu { addItem(){ return this; } addSeparator(){ return this; } showAtMouseEvent(){} }
Notice.log = [];
module.exports = {
  Plugin,
  PluginSettingTab,
  Setting: class {},
  Notice,
  Modal,
  FuzzySuggestModal,
  Menu,
  setIcon: () => {},
};
