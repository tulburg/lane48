export function setupConnections({ request, make, icon }) {
  const $ = (id) => document.getElementById(id);
  const dialog = $("settings");
  const list = $("mcp-list");
  const form = $("mcp-form");
  const note = $("mcp-note");
  let editing = null;
  let failedTest = null;
  let busy = false;
  let timer;

  const button = (label, action) => {
    const node = make("button", "quiet button-sm", label);
    node.type = "button";
    node.addEventListener("click", action);
    return node;
  };
  function edit(entry) {
    editing = entry?.id ?? null;
    $("mcp-name").value = entry?.name ?? "";
    $("mcp-program").value = entry?.program ?? "";
    $("mcp-args").value = entry?.args.map((arg) => JSON.stringify(arg)).join("\n") ?? "";
    note.textContent = "";
    form.hidden = false;
    $("mcp-name").focus();
  }
  function draw(entries) {
    const focused = document.activeElement?.dataset.action;
    if (!entries.length) {
      list.replaceChildren(make("li", "caption-4 muted", "No connections configured."));
      return;
    }
    const rows = entries.map((entry) => {
      const row = make("li", "connection");
      const title = make("h3", "body-5", entry.name);
      const program = make("code", "caption-5 muted", entry.program);
      const state = make("p", "connection-state caption-4 muted", entry.state);
      state.dataset.connected = String(entry.state === "Connected");
      const copy = make("div", "connection-copy");
      copy.append(title, program);
      const actions = make("div", "connection-actions");
      const test = button("Test", () => update("test", { id: entry.id }, "Testing connection…"));
      test.classList.add("connection-test");
      const toggle = button("", () => update("enable", { id: entry.id, enabled: !entry.enabled }));
      toggle.className = "connection-switch";
      toggle.setAttribute("role", "switch");
      toggle.setAttribute("aria-checked", String(entry.enabled));
      const details = make("details", "connection-detail");
      const summary = make("summary", "icon quiet");
      summary.setAttribute("aria-label", `Details for ${entry.name}`);
      summary.append(icon("info"));
      details.open = failedTest?.id === entry.id || (list.querySelector(`[data-connection="${entry.id}"] details`)?.open ?? false);
      const panel = make("div", "caption-4");
      panel.append(make("h4", "body-5", entry.name), make("p", "muted", entry.state));
      if (entry.cwd) panel.append(make("p", "muted", "Project · " + entry.cwd));
      if (entry.npm) panel.append(make("p", "mono", entry.npm));
      if (failedTest?.id === entry.id) {
        const error = failedTest.message;
        panel.append(button("Test again", () => update("test", { id: entry.id }, "Testing connection…")),
          button("Copy error", () => navigator.clipboard.writeText(error).catch(() => { note.textContent = "The error could not be copied."; })));
      }
      if (entry.tools.length) {
        const tools = make("ul", "caption-4");
        for (const name of entry.tools) tools.append(make("li", "mono", name));
        panel.append(tools);
      }
      const editButton = button("Edit", () => edit(entry));
      const remove = button("Remove", () => update("remove", { id: entry.id }));
      for (const [action, name] of [[test, "Test"], [toggle, "Enable"], [editButton, "Edit"], [remove, "Remove"]]) {
        action.setAttribute("aria-label", `${name} ${entry.name}`);
        action.dataset.action = entry.id + name;
        action.disabled = busy;
      }
      panel.append(editButton, remove);
      details.append(summary, panel);
      if (entry.tools.length) state.textContent = `${entry.tools.length} ${entry.tools.length === 1 ? "tool" : "tools"}`;
      actions.append(state, test, toggle, details);
      row.append(icon("plug"), copy, actions);
      row.dataset.connection = entry.id;
      return row;
    });
    list.replaceChildren(...rows);
    if (focused) [...list.querySelectorAll("button")].find((node) => node.dataset.action === focused)?.focus();
  }
  let current = "";
  async function refresh() {
    try {
      const entries = await request("list");
      if (!dialog.open || busy) return;
      const signature = JSON.stringify(entries);
      if (signature !== current) {
        current = signature;
        draw(entries);
      }
    } catch (e) {
      if (dialog.open && !busy) note.textContent = e.message;
    }
  }
  async function update(action, value, waiting = "") {
    if (busy) return;
    busy = true;
    note.textContent = waiting;
    list.setAttribute("aria-busy", "true");
    $("mcp-save").disabled = true;
    try {
      const entries = await request(action, value);
      if (failedTest?.id === value.id) failedTest = null;
      current = JSON.stringify(entries);
      if (action === "save") form.hidden = true;
      note.textContent = action === "test" ? "Connection test passed." : "";
      busy = false;
      if (dialog.open) draw(entries);
    } catch (e) {
      if (action === "test") failedTest = { id: value.id, message: e.message };
      note.textContent = e.message;
      current = "";
    } finally {
      busy = false;
      $("mcp-save").disabled = false;
      list.removeAttribute("aria-busy");
      refresh();
    }
  }
  $("mcp-add").addEventListener("click", () => edit());
  $("mcp-cancel").addEventListener("click", () => { form.hidden = true; $("mcp-add").focus(); });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    let args;
    try {
      args = $("mcp-args").value.split("\n").filter((line) => line.length).map((line) =>
        line.startsWith('"') ? JSON.parse(line) : line);
    } catch {
      note.textContent = "Check the quoted arguments.";
      return;
    }
    update("save", { id: editing, name: $("mcp-name").value, program: $("mcp-program").value, args });
  });
  document.querySelectorAll("[data-open-settings]").forEach((trigger) => trigger.addEventListener("click", () => {
    $("menu").hidden = true;
    form.hidden = true;
    note.textContent = "";
    dialog.showModal();
    current = "";
    refresh();
    clearInterval(timer);
    timer = setInterval(refresh, 1500);
  }));
  $("settings-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => clearInterval(timer));
}
