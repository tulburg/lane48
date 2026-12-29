export function setupSkills({ request, make, chooseFolder, onChange, icon }) {
  const tabs = [...document.querySelectorAll("[data-settings-tab]")];
  const list = document.getElementById("skills-list");
  const note = document.getElementById("skills-note");
  const add = document.getElementById("skills-add");
  let entries = [];
  let loading = null;
  let busy = false;
  const result = document.getElementById("skills-result");
  function status(text, error = false) {
    note.textContent = text;
    result.hidden = !text;
    result.dataset.error = String(error);
  }
  document.getElementById("skills-dismiss").addEventListener("click", () => status(""));

  function action(label, entry, run) {
    const button = make("button", "quiet button-sm", label);
    button.type = "button";
    button.setAttribute("aria-label", `${label} ${entry.name}`);
    button.addEventListener("click", run);
    return button;
  }
  function show(skills) {
    entries = skills;
    list.replaceChildren(...skills.map((entry) => {
      const row = make("li", "connection");
      const title = make("h3", "body-5", entry.name);
      const copy = make("div", "connection-copy");
      const description = make("p", "caption-5 muted", `${entry.description} · from ${entry.source}`);
      description.title = description.textContent;
      copy.append(title, description);
      const toggle = action("Enable", entry, () => update("enable", { name: entry.name, enabled: !entry.enabled }));
      toggle.textContent = "";
      toggle.className = "connection-switch";
      toggle.setAttribute("role", "switch");
      toggle.setAttribute("aria-checked", String(entry.enabled));
      const details = make("details", "connection-detail");
      const summary = make("summary", "icon quiet");
      summary.setAttribute("aria-label", `Actions for ${entry.name}`);
      summary.append(icon("more"));
      const panel = make("div", "caption-4");
      panel.append(action("Remove", entry, () => update("remove", { name: entry.name })));
      details.append(summary, panel);
      row.append(icon("book"), copy, toggle, details);
      return row;
    }));
    if (!skills.length) list.append(make("li", "caption-4 muted", "No skills installed."));
    onChange();
  }
  async function update(method, entry) {
    if (busy) return;
    busy = add.disabled = true;
    status("");
    list.setAttribute("aria-busy", "true");
    try {
      show(await request(method, entry));
      status(method === "install" ? "Skill installed." : "");
    } catch (e) {
      status(e.message, true);
    } finally {
      busy = add.disabled = false;
      list.removeAttribute("aria-busy");
    }
  }
  function refresh(quiet = false) {
    if (busy) return Promise.resolve();
    return loading ??= request("list").then(show, (e) => {
      if (!quiet) status(e.message, true);
    }).finally(() => { loading = null; });
  }
  for (const tab of tabs) tab.addEventListener("click", () => {
    for (const control of tabs) {
      const active = control === tab;
      control.setAttribute("aria-pressed", String(active));
      document.getElementById(control.getAttribute("aria-controls")).hidden = !active;
    }
    if (tab.dataset.settingsTab === "skills") {
      status("");
      refresh();
    }
  });
  add.addEventListener("click", async () => {
    if (busy) return;
    try {
      const path = await chooseFolder();
      if (typeof path === "string") await update("install", { path });
    } catch (e) {
      status(e.message, true);
    }
  });
  return { refresh, get enabled() { return entries.filter((entry) => entry.enabled); } };
}
