const gt = rs.hoisted(
  () =>
    process.getBuiltinModule("node:module").createRequire(import.meta.url)(
      "gt-react-native/testing",
    ) as typeof import("gt-react-native/testing"),
);
import { AuthFilesystemReadScope, EnvironmentId, type AuthSessionState } from "@t3tools/contracts";
import { beforeEach, expect, it, rs } from "@rstest/core";

const state = rs.hoisted(() => ({
  session: null as Pick<AuthSessionState, "authenticated" | "scopes"> | null,
  sessionError: null as string | null,
  phase: "connected" as "connected" | "offline",
  sessionAtom: {},
  searchAtom: {},
  searchRequests: rs.fn(),
}));

rs.mock("react", () => ({
  ...(process.getBuiltinModule("node:module").createRequire(import.meta.url)(
    "react",
  ) as typeof import("react")),
  useCallback: <A>(callback: A) => callback,
  useEffect: () => {},
  useMemo: <A>(factory: () => A) => factory(),
  useState: <A>(value: A) => [value, rs.fn()],
}));
const sourceGT = await gt.getGT();
rs.mock("gt-react-native", () => {
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mFallback };
});
rs.mock("./session", () => ({
  environmentSession: { sessionStateAtom: () => state.sessionAtom },
}));
rs.mock("./presentation", () => ({
  useEnvironmentPresentation: () => ({
    isReady: true,
    presentation: { connection: { phase: state.phase, error: null } },
  }),
}));
rs.mock("./pull-requests", () => ({ composerPullRequests: {} }));
rs.mock("./projects", () => ({
  projectEnvironment: {
    searchEntries: (target: unknown) => {
      state.searchRequests(target);
      return state.searchAtom;
    },
  },
}));
rs.mock("./atom-registry", () => ({ appAtomRegistry: {} }));
rs.mock("./orchestration", () => ({ orchestrationEnvironment: {} }));
rs.mock("./threads", () => ({ useEnvironmentThread: rs.fn() }));
rs.mock("./vcs", () => ({ vcsEnvironment: {} }));
rs.mock("./query", () => ({
  useEnvironmentQuery: (atom: unknown) => ({
    data:
      atom === state.sessionAtom
        ? state.session
        : atom === state.searchAtom
          ? { entries: [{ path: "src/index.ts", kind: "file" }] }
          : null,
    error: atom === state.sessionAtom ? state.sessionError : null,
    isPending: atom === state.sessionAtom && state.session === null && state.sessionError === null,
    refresh: rs.fn(),
  }),
}));

import { useComposerPathSearch } from "./queries";

const target = {
  environmentId: EnvironmentId.make("test-environment"),
  cwd: "/repo",
  query: "src",
};

beforeEach(() => {
  state.session = null;
  state.sessionError = null;
  state.phase = "connected";
  state.searchRequests.mockClear();
});

it("keeps a file search pending until its grant loads, then shows matches", () => {
  expect(useComposerPathSearch(target)).toMatchObject({
    entries: [],
    error: null,
    isPending: true,
  });
  state.session = { authenticated: true, scopes: [AuthFilesystemReadScope] };
  expect(useComposerPathSearch(target)).toMatchObject({
    entries: [{ path: "src/index.ts", kind: "file" }],
    error: null,
    isPending: false,
  });
});
