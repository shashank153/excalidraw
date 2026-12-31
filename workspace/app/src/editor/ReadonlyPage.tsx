import { Excalidraw } from "@excalidraw/excalidraw";
import { useEffect, useMemo, useState } from "react";

import type {
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
} from "@excalidraw/excalidraw/types";

import { useData } from "../api";
import { loadImages } from "../sceneFiles";
import { useAppTheme } from "../session";
import { Empty, Spinner } from "../ui";

import "./editor.scss";

import { restoreRemote } from "./sync";

import type { SceneContent } from "../sceneFiles";
import type { Theme } from "../session";

/** a scene to look at, also inside other sites */
const ReadonlyPage = ({ token }: { token: string }) => {
  const { data: scene, error } = useData<
    SceneContent & { startElement: string | null; theme: Theme }
  >(`/api/public?link=${token}`);
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [ready, setReady] = useState(false);
  useAppTheme(scene?.theme ?? "light");

  const initialData = useMemo(async (): Promise<ExcalidrawInitialDataState> => {
    if (!scene) {
      return {};
    }
    const elements = restoreRemote(scene.elements);
    const files = await loadImages(scene.id, elements, {}, { link: token });
    return {
      elements,
      appState: scene.appState,
      files: Object.fromEntries(files.map((file) => [file.id, file])),
      scrollToContent: true,
    };
  }, [scene, token]);

  useEffect(() => {
    if (api && ready && scene?.startElement) {
      api.setViewport({
        target: scene.startElement,
        fit: "contain",
        animation: false,
      });
    }
    if (scene) {
      document.title = scene.name;
    }
  }, [api, ready, scene]);

  if (error) {
    return (
      <Empty title="This link is off">
        <p>Ask the person who shared it for a new one.</p>
      </Empty>
    );
  }
  if (!scene) {
    return <Spinner />;
  }
  return (
    <div className="editor">
      <div className="editor__canvas">
        <Excalidraw
          onExcalidrawAPI={setApi}
          onInitialize={() => setReady(true)}
          initialData={initialData}
          theme={scene.theme}
          name={scene.name}
          viewModeEnabled
          ui={{ enabled: { zoom: true, scrollBackToContent: true } }}
        />
      </div>
    </div>
  );
};

export default ReadonlyPage;
