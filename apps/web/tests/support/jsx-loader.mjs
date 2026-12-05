import { registerHooks } from "node:module";
import fs from "node:fs";
import { transformSync } from "esbuild";
registerHooks({
  load(url, context, next) {
    if (url.endsWith(".jsx"))
      return {
        format: "module",
        source: transformSync(fs.readFileSync(new URL(url), "utf8"), {
          loader: "jsx",
          format: "esm",
          jsx: "automatic",
        }).code,
        shortCircuit: true,
      };
    if (/\.(css|svg|png)$/.test(url))
      return {
        format: "module",
        source: 'export default "";',
        shortCircuit: true,
      };
    return next(url, context);
  },
});
