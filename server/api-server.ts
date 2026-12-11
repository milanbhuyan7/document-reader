import "dotenv/config";
import { createExpressApp } from "./express-app";
import { initializeStore } from "./store";

const port = Number(process.env.PORT || 3001);

initializeStore().then(() => {
  createExpressApp().listen(port, "0.0.0.0", () => {
    console.log(`ViralLens API listening on port ${port}`);
  });
}).catch(error => {
  console.error("Could not start ViralLens API", error instanceof Error ? error.message : "unknown error");
  process.exitCode = 1;
});
