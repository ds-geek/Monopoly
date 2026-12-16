/**
 * Entry point. A link with ?join=CODE opens the live-table viewer (a remote player watching a game
 * hosted elsewhere); anything else is the app itself.
 */
const join = new URLSearchParams(globalThis.location?.search || "").get("join");
const entry = join ? import("./viewer.js") : import("./app.js");
entry.catch(error => {
  console.error(error);
  const view = document.getElementById("view") || document.body;
  view.textContent = `Boardroom Chaos could not start: ${error?.message || error}. Reload the page to try again.`;
});
