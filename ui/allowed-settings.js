// Settings, Auto mode: the sites and commands you always allow, each with the folder it covers and a
// Remove button (S-33). Nothing shows while there are none.

export function setupAllowed({ request, make, icon }) {
  const box = document.getElementById("allowed");
  const list = document.getElementById("allowed-list");
  const note = document.getElementById("allowed-note");

  function show(entries) {
    box.hidden = !entries.length;
    note.hidden = true;
    list.replaceChildren(...entries.map((entry) => {
      const row = make("li", "connection");
      const copy = make("div", "connection-copy");
      const folder = make("p", "caption-5 muted", `${entry.kind === "browser" ? "Browser, in" : "in"} ${entry.folder.split("/").at(-1) || entry.folder}`);
      folder.title = entry.folder;
      copy.append(make("h3", "body-5", entry.name), folder);
      const remove = make("button", "quiet button-sm", "Remove");
      remove.type = "button";
      remove.setAttribute("aria-label", `Remove ${entry.name} in ${entry.folder}`);
      remove.addEventListener("click", async () => {
        remove.disabled = true;
        try {
          show(await request("remove", entry));
        } catch (e) {
          remove.disabled = false;
          note.textContent = `${entry.name} could not be removed. ${e.message}`;
          note.hidden = false;
        }
      });
      row.append(icon(entry.kind === "commands" ? "term" : "globe"), copy, remove);
      return row;
    }));
  }
  const refresh = () => request("list").then(show, () => (box.hidden = true));
  document.querySelector('[data-settings-tab="auto"]').addEventListener("click", refresh);
  return { refresh };
}
