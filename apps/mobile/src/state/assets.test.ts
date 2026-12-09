import {
  AuthFilesystemReadScope,
  EnvironmentId,
  ThreadId,
  type AuthSessionState,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { beforeEach, expect, it, rs } from "@rstest/core";

const state = rs.hoisted(() => ({
  session: null as Pick<AuthSessionState, "authenticated" | "scopes"> | null,
  phase: "connected" as "connected" | "offline",
  assetAtom: {},
  mint: rs.fn(),
  assetQuery: rs.fn(),
  executeQuery: rs.fn(),
  preparedConnectionAtom: null as unknown,
}));

rs.mock("react", () => ({ useCallback: <A>(callback: A) => callback }));
rs.mock("@effect/atom-react", () => ({
  useAtomMount: () => undefined,
  useAtomSubscribe: () => undefined,
  useAtomValue: (atom: unknown) =>
    atom === state.assetAtom
      ? AsyncResult.success({ relativeUrl: "/api/assets/image.png", expiresAt: 1 })
      : AsyncResult.initial(false),
}));
rs.mock("./session", () => ({
  environmentSession: {
    sessionStateAtom: () => ({}),
    preparedConnectionValueAtom: () => state.preparedConnectionAtom,
  },
  usePreparedConnection: () => ({ _tag: "Some", value: { httpBaseUrl: "https://host.test" } }),
}));
rs.mock("./presentation", () => ({
  useEnvironmentPresentation: () => ({
    isReady: true,
    presentation: { connection: { phase: state.phase, error: null } },
  }),
}));
rs.mock("./query", () => ({
  useEnvironmentQuery: () => ({ data: state.session, error: null }),
}));
rs.mock("./projectClones", () => ({ environmentProjectCloneListAtom: () => null }));
rs.mock("../connection/runtime", () => ({ connectionAtomRuntime: {} }));
rs.mock("../connection/catalog", () => ({
  environmentCatalog: { sessionGenerationAtom: () => null },
}));
const actualAssets = await rs.importActual<typeof import("@t3tools/client-runtime/state/assets")>(
  "@t3tools/client-runtime/state/assets",
);
rs.doMock("@t3tools/client-runtime/state/assets", () => ({
  ...actualAssets,
  createAssetEnvironmentAtoms: () => ({ createUrl: state.assetQuery }),
}));
const actualRuntime = await rs.importActual<typeof import("@t3tools/client-runtime/state/runtime")>(
  "@t3tools/client-runtime/state/runtime",
);
rs.doMock("@t3tools/client-runtime/state/runtime", () => ({
  ...actualRuntime,
  executeAtomQuery: state.executeQuery,
}));
rs.mock("./use-atom-query-runner", () => ({ useAtomQueryRunner: () => state.mint }));
const actualGtReactNative =
  await rs.importActual<typeof import("gt-react-native")>("gt-react-native");
rs.doMock("gt-react-native", () => {
  const gt = actualGtReactNative;
  return { ...gt, useMessages: () => gt.mFallback };
});
const { useAssetUrlState } = await import("./assets");

const environmentId = EnvironmentId.make("asset-environment");
const threadId = ThreadId.make("asset-thread");
const resource = { _tag: "media-file", threadId, path: "/repo/image.png" } as const;

beforeEach(() => {
  state.session = null;
  state.phase = "connected";
  state.assetQuery.mockReset().mockReturnValue(state.assetAtom);
  state.mint
    .mockReset()
    .mockResolvedValue(AsyncResult.success({ relativeUrl: "/api/assets/image.png", expiresAt: 1 }));
});

it.each(["workspace-file"] as const)("keeps %s loading until its file grant resolves", (_tag) => {
  expect(useAssetUrlState(environmentId, { ...resource, _tag })).toEqual({ _tag: "Loading" });
  expect(state.assetQuery).not.toHaveBeenCalled();

  state.session = { authenticated: true, scopes: [AuthFilesystemReadScope] };
  expect(useAssetUrlState(environmentId, { ...resource, _tag })).toEqual({
    _tag: "Success",
    expiresAt: 1,
    url: "https://host.test/api/assets/image.png",
  });
});

it("hides host assets with a denied grant while preserving attachments", () => {
  state.session = { authenticated: true, scopes: [] };
  expect(useAssetUrlState(environmentId, resource)).toEqual({
    _tag: "Failure",
    reason: "missing-file-access",
  });
  expect(state.assetQuery).not.toHaveBeenCalled();
  expect(useAssetUrlState(environmentId, { _tag: "attachment", attachmentId: "upload" })).toEqual({
    _tag: "Success",
    expiresAt: 1,
    url: "https://host.test/api/assets/image.png",
  });
});
