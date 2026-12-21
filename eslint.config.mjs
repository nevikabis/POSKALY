import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const relaxedNextVitals = nextVitals.map((config) => {
  if (!config.plugins?.["react-hooks"]) return config;

  return {
    ...config,
    rules: {
      ...config.rules,
      "react-hooks/immutability": "warn",
      // Only asks whether the React Compiler could keep a component's own
      // useMemo/useCallback. The compiler is off (next.config.ts), so there
      // is nothing for it to check; turn it back on with the compiler.
      "react-hooks/preserve-manual-memoization": "off",
      "react-hooks/set-state-in-effect": "warn",
      "react/no-unescaped-entities": "warn",
    },
  };
});

const relaxedNextTs = nextTs.map((config) => {
  if (!config.rules?.["@typescript-eslint/no-explicit-any"]) return config;

  return {
    ...config,
    rules: {
      ...config.rules,
      "@typescript-eslint/no-explicit-any": "warn",
      // An underscore prefix is the codebase's convention for "deliberately
      // unused": rest-destructuring a field away (`const { _bn, ...rest }`),
      // a callback parameter kept for its position, an ignored catch binding.
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
          ignoreRestSiblings: true,
        },
      ],
    },
  };
});

/**
 * The locale boundary, enforced rather than remembered.
 *
 * The business's default language is served without a URL prefix
 * (lib/i18n/locale-prefix.ts), which only holds if every link and every
 * router push goes through the two modules that translate between the app's
 * `/${locale}/…` spelling and the address bar's. Code written straight
 * against `next/link` prints the prefix verbatim and spends a 308 getting
 * rid of it; worse, a locale-less href on a page in another language
 * navigates into the wrong one.
 *
 * It is an error, not a convention: `pnpm lint` is `eslint --quiet`, which
 * reports errors only.
 */
const LOCALE_BOUNDARY_PATHS = [
  {
    name: "next/link",
    message:
      "Import Link from @/components/language/link — it resolves the locale prefix. See lib/i18n/locale-prefix.ts.",
  },
  {
    name: "next/navigation",
    importNames: ["useRouter", "usePathname"],
    message:
      "Import useRouter/usePathname from @/hooks/use-locale-navigation — they translate between the app's path spelling and the address bar's. The rest of next/navigation is fine.",
  },
];

/**
 * Next's data cache is infrastructure: a cached read must live beside the
 * writers that expire its tag (lib/cache-invalidation.ts), or a screen keeps
 * showing what a route changed a minute ago. Pages, components and routes
 * never reach for `next/cache` themselves — they call a `lib/` getter that
 * does, and a service in `lib/` that writes expires the tag.
 */
const NEXT_CACHE_PATH = {
  name: "next/cache",
  message:
    "next/cache is used inside lib/ only: put the cached getter (and the tag its writers expire) in the domain's lib folder and call that.",
};

/**
 * `@/lib/pg` is the database. A component that imports it pulls the driver
 * towards the browser bundle and ties a screen to a table; components get
 * their data as props or through a route and share types from `lib/` or
 * `types/`.
 */
const DATABASE_FROM_COMPONENTS = {
  group: ["@/lib/pg", "@/lib/pg/*"],
  message:
    "components/ never imports @/lib/pg: take the data as props or call a route, and share the type from lib/ or types/.",
};

/**
 * The v1.1 port (docs/port-v1.1/PLAN.md): every icon comes from the kit's
 * Tabler modules, and the restaurant domain stays free of UI. Both are errors
 * so a file that slips fails `pnpm lint` and names the fix. The icon ban covers
 * the whole app (the lucide codemod, W3-T1).
 */
const LUCIDE_MESSAGE =
  "lucide-react is banned: import the icon from @/components/icons/i/<name> (the Tabler kit icons, docs/port-v1.1/CONTEXT.md).";
const LUCIDE_PATH = { name: "lucide-react", message: LUCIDE_MESSAGE };
const LUCIDE_SUBPATHS = { group: ["lucide-react/*"], message: LUCIDE_MESSAGE };
const DOMAIN_FREE_OF_UI = {
  group: ["@/components", "@/components/**", "../**/components", "../**/components/**"],
  message:
    "lib/restaurant is the domain layer and never imports components: pass the data to the component, and keep shared types in lib/ (PLAN.md A-2).",
};

const eslintConfig = defineConfig([
  ...relaxedNextVitals,
  ...relaxedNextTs,
  {
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: [...LOCALE_BOUNDARY_PATHS, NEXT_CACHE_PATH, LUCIDE_PATH], patterns: [LUCIDE_SUBPATHS] },
      ],
      // Turbopack cannot see which members of zod's `z` object a module uses,
      // so `import { z }` (or the default import) puts all of zod — every
      // error-message locale, the JSON Schema converters — into each page with
      // a form. A namespace import is shaken.
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "ImportDeclaration[source.value='zod'] > ImportSpecifier[imported.name='z'], ImportDeclaration[source.value='zod'] > ImportDefaultSpecifier",
          message:
            'Import zod as a namespace: `import * as z from "zod"`. `import { z }` ships every zod locale to the browser.',
        },
        // The Button's disabled look and hidden content key on aria-busy="true"; React prints `aria-busy={false}` as
        // "false" and a hand-made spinner would be hidden with the label. `loading` sets it correctly.
        {
          selector:
            "JSXOpeningElement[name.name=/^(Button|IconButton)$/] > JSXAttribute[name.name='aria-busy']",
          message:
            "Do not write aria-busy on a Button: pass `loading` (it disables the button, draws the spinner over the label and sets aria-busy itself).",
        },
      ],
    },
  },
  // In a flat config a later `no-restricted-imports` REPLACES the earlier
  // one's options for the files it matches, so every block below restates
  // the base list it keeps.
  //
  // lib/ is where next/cache belongs.
  {
    files: ["lib/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: [...LOCALE_BOUNDARY_PATHS, LUCIDE_PATH], patterns: [LUCIDE_SUBPATHS] },
      ],
    },
  },
  // components/ never reaches the database.
  {
    files: ["components/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [...LOCALE_BOUNDARY_PATHS, NEXT_CACHE_PATH, LUCIDE_PATH],
          patterns: [DATABASE_FROM_COMPONENTS, LUCIDE_SUBPATHS],
        },
      ],
    },
  },
  // The restaurant domain: the lib/ rules plus the icon ban and no UI imports.
  {
    files: ["lib/restaurant/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [...LOCALE_BOUNDARY_PATHS, LUCIDE_PATH],
          patterns: [DOMAIN_FREE_OF_UI, LUCIDE_SUBPATHS],
        },
      ],
    },
  },
  // The two modules that ARE the locale boundary, and so are the only ones
  // that may reach through it.
  {
    files: ["components/language/link.tsx", "hooks/use-locale-navigation.ts"],
    rules: { "no-restricted-imports": "off" },
  },
  // A `.cjs` file is CommonJS on purpose: `scripts/lib/*.cjs` are loaded with
  // `node --require` before any ESM loader exists, so `require()` is the only
  // import they can use.
  {
    files: ["**/*.cjs"],
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    ".next/**",
    // `next.config.ts` lets NEXT_DIST_DIR move the build output (a second
    // dev server, a screenshot run); a build into `.next-x` must not put its
    // generated chunks in front of `pnpm lint`.
    ".next*/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // The entries above are root-relative, so a linked worktree's own build
    // output (`.worktrees/<name>/.next/**`) would slip past them and its
    // compiled chunks be linted as source.
    "**/.worktrees/**",
    "**/.rig/**",
  ]),
]);

export default eslintConfig;
