// @ts-check
import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/node_modules/**", "**/dist/**", "coverage/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/consistent-type-imports": "error",
      "no-console": "error",
      eqeqeq: ["error", "always"],
    },
  },
  {
    // SEC-01 : le contexte utilisateur n'est construit que par la passerelle.
    // `@pod/core/gateway` expose createUserContext ; seuls la passerelle et les tests y ont accès.
    files: ["packages/**/src/**/*.ts", "agents/**/*.ts"],
    ignores: ["agents/**/test/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@pod/core/gateway",
              message: "Seule la passerelle construit un UserContext (SEC-01).",
            },
          ],
        },
      ],
    },
  },
);
