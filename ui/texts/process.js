// Lane48's texting process (S-13 v3): started, watched and restarted by the app while a session has
// texting on, and for a moment while its dialog is open, to say what is missing. One JSON object a line.
//
//   in   {type:"hello"}   {type:"set", codes?, handles?}   {type:"send", id, code, words}   {type:"free", code}
//   out  {type:"ready", handles}   {type:"state", missing}   {type:"taken", id}   {type:"free", code, free}
//        {type:"problem", code, said}
//
// `missing` is the one thing in the way: "imsg", "access" (Full Disk Access), "messages" (permission
// to use Messages), "handle", or null.
import { createInterface } from "node:readline";
import { imsgCommand, startImsg } from "./imsg.js";
import { bridgeHas, createPhone } from "./phone.js";

const out = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const ready = () => out({ type: "ready", handles: phone.handles() });
const phone = createPhone({ folder: process.env.LANE48_DATA_DIR, out });
let client = null;
let watching = false;
let looking = false;
let lookAgain = false;
let retry = null;

// imsg ended, or a message could not be judged: the app starts this process again, from where it left off.
function again() {
  client?.close();
  process.exit(1);
}
const events = { onMessage: (m) => phone.message(m, again), onOverflow: () => phone.watch().catch(again), onExit: again };

async function look() {
  if (looking) return void (lookAgain = true);
  looking = true;
  clearTimeout(retry);
  let missing = null;
  try {
    const command = imsgCommand();
    if (!command) missing = "imsg";
    else {
      client ??= startImsg(command, events);
      const { database } = await client.call("status", {}, 20);
      if (!database?.ready) missing = "access";
      else if (!phone.handles().length) missing = "handle";
      else if (phone.on() && !watching) {
        watching = true;
        await phone.start(client);
      }
    }
  } catch {
    return again();
  } finally {
    looking = false;
  }
  if (lookAgain) {
    lookAgain = false;
    return look(); // something changed meanwhile, so this answer is old
  }
  out({ type: "state", missing });
  if (missing === "imsg" || missing === "access") retry = setTimeout(look, 5000); // seen as soon as you fix it
}

createInterface({ input: process.stdin })
  .on("line", (line) => {
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (m.type === "hello") ready();
    else if (m.type === "free") bridgeHas(m.code).then((has) => out({ type: "free", code: m.code, free: !has }));
    else if (m.type === "set") {
      phone.set(m);
      look();
    } else if (m.type === "send") phone.text(m);
  })
  .on("close", () => {
    phone.stop();
    client?.close();
    process.exit(0);
  });
ready();
