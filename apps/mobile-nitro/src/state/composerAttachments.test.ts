import * as actualAttachments from "@t3tools/client-runtime/state/attachments" with {
  rstest: "importActual",
};
import { AuthOrchestrationOperateScope, EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, rs } from "@rstest/core";

const { registry, phaseAtom, configAtom, runAttachmentUploadCycle } = rs.hoisted(() => ({
  registry: { current: undefined as unknown },
  phaseAtom: { current: undefined as unknown },
  configAtom: { current: undefined as unknown },
  runAttachmentUploadCycle: rs.fn(),
}));

rs.mock("app-t3uikit", () => ({ T3UIKit: rs.fn() }));
rs.mock("../platform/native.ts", () => ({
  randomUUID: () => "id",
  t3Platform: () => ({ writeCacheFile: async () => {} }),
}));
rs.mock("../ui/uikit.ts", () => ({ showAlert: async () => {} }));
rs.mock("../i18n/messages.ts", () => ({ m: String }));
rs.mock("../connection/runtime.ts", () => ({ connectionAtomRuntime: {} }));
rs.mock("./assets.ts", () => ({ assetEnvironment: {} }));
rs.mock("./registry.ts", () => ({
  get appAtomRegistry() {
    return registry.current;
  },
}));
rs.mock("./environments.ts", () => ({
  environmentPresentations: { connectionPhaseAtom: () => phaseAtom.current },
}));
rs.mock("./server.ts", () => ({
  environmentSession: {
    sessionStateAtom: () => Atom.make({ scopes: [AuthOrchestrationOperateScope] }),
    preparedConnectionValueAtom: () => Atom.make(Option.some({ httpBaseUrl: "http://host" })),
  },
  readEnvironmentScope: () => true,
  serverEnvironment: { configValueAtom: () => configAtom.current },
  sessionHasScope: () => true,
}));
rs.mock("@t3tools/client-runtime/state/attachments", () => ({
  ...actualAttachments,
  createAttachmentEnvironmentAtoms: () => ({}),
  runAttachmentUploadCycle,
}));

it("uploads a picked attachment once, after its environment has reconnected", async () => {
  const phase = Atom.make<"reconnecting" | "connected">("reconnecting").pipe(Atom.keepAlive);
  const serverConfig = { environment: { capabilities: {} } };
  const config = Atom.make<typeof serverConfig | null>(serverConfig).pipe(Atom.keepAlive);
  const atoms = AtomRegistry.make();
  registry.current = atoms;
  phaseAtom.current = phase;
  configAtom.current = config;
  runAttachmentUploadCycle.mockReturnValue(
    Effect.succeed({ status: "uploaded", attachmentId: "uploaded" }),
  );
  const { restoreDraftAttachments } = await import("./composerAttachments.ts");

  // Android drops the socket while a system picker covers the app; the pick lands before it is back.
  restoreDraftAttachments("draft", EnvironmentId.make("env"), [
    {
      id: "attachment",
      kind: "image",
      path: "composer-attachments/photo.png",
      name: "photo.png",
      mimeType: "image/png",
      sizeBytes: 1,
      width: 1,
      height: 1,
      thumbnailPath: "",
    },
  ]);
  expect(runAttachmentUploadCycle).not.toHaveBeenCalled();

  atoms.set(phase, "connected");
  expect(runAttachmentUploadCycle).toHaveBeenCalledTimes(1);

  atoms.set(phase, "reconnecting");
  atoms.set(config, null);
  atoms.set(config, serverConfig);
  atoms.set(phase, "connected");
  expect(runAttachmentUploadCycle).toHaveBeenCalledTimes(1);
});

it("sends a folded paste as pasted text, and a picked file without a source", async () => {
  rs.resetModules();
  const serverConfig = {
    environment: { capabilities: { fileAttachments: { maxUploadBytes: 1_000_000 } } },
  };
  registry.current = AtomRegistry.make();
  phaseAtom.current = Atom.make("reconnecting").pipe(Atom.keepAlive);
  configAtom.current = Atom.make(serverConfig).pipe(Atom.keepAlive);
  runAttachmentUploadCycle.mockReturnValue(
    Effect.succeed({ status: "uploaded", attachmentId: "uploaded" }),
  );
  const { addPastedTextAttachment, readDraftAttachments, uploadAttachmentsForSend } =
    await import("./composerAttachments.ts");
  const environmentId = EnvironmentId.make("env");

  await addPastedTextAttachment({ key: "draft", environmentId, text: "a long paste" });
  const result = await uploadAttachmentsForSend(environmentId, [
    ...readDraftAttachments("draft"),
    {
      id: "picked",
      kind: "file",
      path: "composer-attachments/notes.txt",
      name: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 1,
      width: 0,
      height: 0,
      thumbnailPath: "",
    },
  ]);

  expect(result._tag === "Ready" && result.references).toEqual([
    expect.objectContaining({ type: "file", source: { _tag: "pasted-text" } }),
    expect.not.objectContaining({ source: expect.anything() }),
  ]);
});
