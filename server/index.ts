import "dotenv/config";
import { openAI } from "./ai";
import { startWeb } from "./web";

startWeb(openAI(), Number(process.env.PORT || 3000), !process.argv.includes("--production"))
  .catch(error => {
    console.error("Could not start ViralLens", error.message);
    process.exitCode = 1;
  });
