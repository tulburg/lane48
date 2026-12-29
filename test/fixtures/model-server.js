// A stand-in model server for test/server.test.js: answers /v1/models on the port it is given.
// "fail" as the second argument makes it print a line and stop before answering.
const [port, mode] = process.argv.slice(2);
if (mode === "fail") {
  console.log("Not enough memory to load the model.");
  process.exit(1);
}
Bun.serve({ port: Number(port), hostname: "127.0.0.1", fetch: () => Response.json({ data: [{ id: "m" }] }) });
