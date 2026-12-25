// Runs a merge off the page's thread, where one that never ends can be stopped.
import { run } from "./run.js";

addEventListener("message", async (event) => {
  postMessage(await run(event.data.code, event.data.tests));
});
