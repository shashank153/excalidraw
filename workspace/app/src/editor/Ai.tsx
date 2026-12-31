import {
  DiagramToCodePlugin,
  exportScene,
  getDataURL,
  getNonDeletedElements,
  getTextFromElements,
  parseSSEStream,
  THEME,
  TTDDialog,
  TTDDialogTrigger,
  TTDStreamFetch,
} from "@excalidraw/excalidraw";
import { createStore, get, set } from "idb-keyval";

import type {
  SavedChats,
  StreamChunk,
  TTDPersistenceAdapter,
} from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

const store = createStore("team-canvas-ai", "chats");

const chats: TTDPersistenceAdapter = {
  loadChats: async () =>
    (await get<SavedChats>("chats", store).catch(() => null)) ?? [],
  saveChats: (value) => set("chats", value, store),
};

/** models put code in a fence now and then, whatever they're told */
const withoutFence = (code: string) =>
  code.replace(/^\s*```\w*\n/, "").replace(/\n```\s*$/, "");

export const AiFeatures = ({
  api,
  workspaceId,
}: {
  api: ExcalidrawImperativeAPI;
  workspaceId: string;
}) => {
  const url = `/api/ai/${workspaceId}`;
  return (
    <>
      <DiagramToCodePlugin
        generate={async ({ frame, children, onPartial }) => {
          const appState = api.getAppState();
          const image = await exportScene({
            type: "jpeg",
            data: {
              elements: getNonDeletedElements(children),
              appState,
              files: api.getFiles(),
            },
            config: {
              exportingFrame: frame,
              theme: appState.exportWithDarkMode ? THEME.DARK : THEME.LIGHT,
            },
          });
          const response = await fetch(`${url}/diagram-to-code`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              texts: getTextFromElements(children),
              image: await getDataURL(image),
              theme: appState.theme,
            }),
          });
          if (!response.ok || !response.body) {
            throw new Error(await response.text());
          }
          let html = "";
          for await (const data of parseSSEStream(response.body.getReader())) {
            if (data === "[DONE]") {
              break;
            }
            const chunk = JSON.parse(data) as StreamChunk;
            if (chunk.type === "error") {
              throw new Error(chunk.error.message);
            }
            if (chunk.type === "content") {
              html += chunk.delta;
              onPartial?.(withoutFence(html));
            }
          }
          if (!html.trim()) {
            throw new Error("The AI sent an empty answer. Try again.");
          }
          return { html: withoutFence(html) };
        }}
      />
      <TTDDialogTrigger />
      <TTDDialog
        persistenceAdapter={chats}
        onTextSubmit={({ messages, onChunk, onStreamCreated, signal }) =>
          TTDStreamFetch({
            url: `${url}/text-to-diagram`,
            messages,
            onChunk,
            onStreamCreated,
            extractRateLimits: true,
            signal,
          })
        }
      />
    </>
  );
};
