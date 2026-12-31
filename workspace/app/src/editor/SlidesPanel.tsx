import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
  newElementWith,
} from "@excalidraw/excalidraw";
import clsx from "clsx";
import { useEffect, useMemo, useState } from "react";

import {
  DotsHorizontalIcon,
  ExportIcon,
  eyeClosedIcon,
  eyeIcon,
  pencilIcon,
  PlusIcon,
  presentationIcon,
  TrashIcon,
} from "@excalidraw/excalidraw/components/icons";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { ExcalidrawElement } from "@excalidraw/element/types";

import { navigate } from "../router";
import { attempt, Button, IconButton, prompt, toast, useMenu } from "../ui";

import {
  exportSlides,
  getSlides,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  slideData,
  stepOf,
} from "./slides";
import { SlideThumbnail } from "./SlideThumbnail";

import type { Slide, SlideData } from "./slides";

const SLIDE_DRAG = "application/x-workspace-slide";
const GAP = 120;

const updateElements = (
  api: ExcalidrawImperativeAPI,
  change: (element: ExcalidrawElement) => Record<string, unknown> | null,
) =>
  api.updateScene({
    elements: api.getSceneElementsIncludingDeleted().map((element) => {
      const updates = element.isDeleted ? null : change(element);
      return updates ? newElementWith(element, updates as any) : element;
    }),
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });

const withSlideData = (element: ExcalidrawElement, data: SlideData) => ({
  customData: {
    ...element.customData,
    slide: { ...slideData(element), ...data },
  },
});

export const createSlide = (api: ExcalidrawImperativeAPI) => {
  const slides = getSlides(api.getSceneElements());
  const last = slides[slides.length - 1]?.frame;
  const visible = api.getSceneElements();
  const box = last
    ? {
        x: last.x + last.width + GAP,
        y: last.y,
        width: last.width,
        height: last.height,
      }
    : {
        x: visible.length
          ? Math.max(...visible.map((item) => item.x + item.width)) + GAP
          : 0,
        y: visible.length ? Math.min(...visible.map((item) => item.y)) : 0,
        width: SLIDE_WIDTH,
        height: SLIDE_HEIGHT,
      };
  const [frame] = convertToExcalidrawElements([
    { type: "frame", children: [], ...box },
  ]);
  const placed = newElementWith(frame, {
    ...box,
    ...withSlideData(frame, { order: slides.length }),
  });
  api.updateScene({
    elements: [
      // everything gets a number, so that new frames don't jump around
      ...api.getSceneElementsIncludingDeleted().map((element) => {
        const at = slides.findIndex((slide) => slide.frame.id === element.id);
        return at >= 0 && slideData(element).order !== at
          ? newElementWith(element, withSlideData(element, { order: at }))
          : element;
      }),
      placed,
    ],
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
  api.setViewport({
    target: { ...box },
    fit: "scale-down",
    animation: true,
    offsets: { ui: true },
  });
};

/** the elements as they are now, refreshed when they change */
const useElements = (api: ExcalidrawImperativeAPI) => {
  const [state, setState] = useState(() => ({
    elements: api.getSceneElements(),
    selected: api.getAppState().selectedElementIds,
    background: api.getAppState().viewBackgroundColor,
    files: api.getFiles(),
  }));
  useEffect(() => {
    let timer = 0;
    const off = api.onChange(() => {
      timer ||= window.setTimeout(() => {
        timer = 0;
        setState({
          elements: api.getSceneElements(),
          selected: api.getAppState().selectedElementIds,
          background: api.getAppState().viewBackgroundColor,
          files: api.getFiles(),
        });
      }, 120);
    });
    return () => {
      off();
      window.clearTimeout(timer);
    };
  }, [api]);
  return state;
};

const RevealControl = ({
  api,
  elements,
  selected,
}: {
  api: ExcalidrawImperativeAPI;
  elements: readonly ExcalidrawElement[];
  selected: Readonly<Record<string, true>>;
}) => {
  const chosen = elements.filter(
    (element) =>
      element.frameId &&
      (selected[element.id] ||
        // a label appears together with its shape
        ("containerId" in element &&
          element.containerId &&
          selected[element.containerId])),
  );
  if (!chosen.length) {
    return null;
  }
  const step = Math.max(...chosen.map(stepOf));
  const set = (next: number) => {
    const ids = new Set(chosen.map((element) => element.id));
    updateElements(api, (element) =>
      ids.has(element.id)
        ? { customData: { ...element.customData, step: next || undefined } }
        : null,
    );
  };
  return (
    <div className="reveal">
      <span>{step ? `Appears at step ${step}` : "Visible from the start"}</span>
      <Button size="small" disabled={!step} onClick={() => set(step - 1)}>
        −
      </Button>
      <Button size="small" onClick={() => set(step + 1)}>
        +
      </Button>
    </div>
  );
};

export const SlidesPanel = ({
  api,
  sceneId,
  sceneName,
  canEdit,
  canPresent,
}: {
  api: ExcalidrawImperativeAPI;
  sceneId: string;
  sceneName: string;
  canEdit: boolean;
  canPresent: boolean;
}) => {
  const { elements, selected, background, files } = useElements(api);
  const slides = useMemo(() => getSlides(elements), [elements]);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const [notesFor, setNotesFor] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const { open, menu } = useMenu();

  const change = (slide: Slide, data: SlideData) =>
    updateElements(api, (element) =>
      element.id === slide.frame.id ? withSlideData(element, data) : null,
    );

  const move = (from: string, to: number) => {
    const order = slides.map((slide) => slide.frame.id as string);
    const at = order.indexOf(from);
    order.splice(at, 1);
    order.splice(to > at ? to - 1 : to, 0, from);
    updateElements(api, (element) => {
      const position = order.indexOf(element.id);
      return position >= 0 && slideData(element).order !== position
        ? withSlideData(element, { order: position })
        : null;
    });
  };

  const runExport = async (type: "pdf" | "pptx") => {
    const shown = slides.filter((slide) => !slide.data.hidden);
    if (!shown.length) {
      toast("Create a slide first");
      return;
    }
    setExporting(true);
    await attempt(() =>
      exportSlides(type, shown, sceneName, {
        appState: { viewBackgroundColor: background },
        files,
      }),
    );
    setExporting(false);
  };

  const options = (slide: Slide, event: React.MouseEvent) =>
    open(event, [
      {
        label: "Rename",
        icon: pencilIcon,
        onSelect: async () => {
          const name = await prompt({
            title: "Rename slide",
            value: slide.name,
            confirm: "Rename",
          });
          if (name) {
            updateElements(api, (element) =>
              element.id === slide.frame.id ? { name } : null,
            );
          }
        },
      },
      {
        label: slide.data.hidden ? "Show in presentation" : "Hide",
        icon: slide.data.hidden ? eyeIcon : eyeClosedIcon,
        onSelect: () => change(slide, { hidden: !slide.data.hidden }),
      },
      {
        label: "Delete slide",
        icon: TrashIcon,
        danger: true,
        onSelect: () => {
          const ids = new Set(slide.elements.map((element) => element.id));
          updateElements(api, (element) =>
            ids.has(element.id) ? { isDeleted: true } : null,
          );
        },
      },
    ]);

  return (
    <div className="panel slides">
      <div className="slides__bar">
        <b>Presentation</b>
        <IconButton
          label="Export slides"
          disabled={exporting}
          onClick={(event) =>
            open(event, [
              {
                label: "Export as PDF",
                icon: ExportIcon,
                onSelect: () => void runExport("pdf"),
              },
              {
                label: "Export as PowerPoint",
                icon: ExportIcon,
                onSelect: () => void runExport("pptx"),
              },
            ])
          }
        >
          {DotsHorizontalIcon}
        </IconButton>
      </div>
      {canEdit && (
        <Button icon={PlusIcon} onClick={() => createSlide(api)}>
          Create slide
        </Button>
      )}
      {exporting && <p className="muted">Exporting…</p>}
      {canEdit && (
        <RevealControl api={api} elements={elements} selected={selected} />
      )}
      <ol
        className="slides__list"
        onDragOver={(event) =>
          event.dataTransfer.types.includes(SLIDE_DRAG) &&
          event.preventDefault()
        }
        onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
          const id = event.dataTransfer.getData(SLIDE_DRAG);
          if (id && dropAt !== null) {
            move(id, dropAt);
          }
          setDropAt(null);
        }}
      >
        {slides.map((slide, i) => (
          <li
            key={slide.frame.id}
            draggable={canEdit && notesFor !== slide.frame.id}
            className={clsx(
              slide.data.hidden && "is-hidden",
              dropAt === i && "is-drop-before",
              dropAt === i + 1 && i === slides.length - 1 && "is-drop-after",
            )}
            onDragStart={(event) =>
              event.dataTransfer.setData(SLIDE_DRAG, slide.frame.id)
            }
            onDragOver={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              setDropAt(event.clientY < box.top + box.height / 2 ? i : i + 1);
            }}
            onDragEnd={() => setDropAt(null)}
          >
            <button
              type="button"
              className="slides__image"
              aria-label={`Go to ${slide.name}`}
              onClick={() =>
                api.setViewport({
                  target: slide.frame,
                  fit: "scale-down",
                  animation: true,
                  offsets: { ui: true },
                })
              }
            >
              <SlideThumbnail
                slide={slide}
                background={background}
                files={files}
              />
            </button>
            <div className="slides__name">
              <span>
                {i + 1}. {slide.name}
              </span>
              {canEdit && (
                <>
                  <IconButton
                    label="Presenter notes"
                    active={!!slide.data.notes || notesFor === slide.frame.id}
                    onClick={() =>
                      setNotesFor(
                        notesFor === slide.frame.id ? null : slide.frame.id,
                      )
                    }
                  >
                    {pencilIcon}
                  </IconButton>
                  <IconButton
                    label={`Options for ${slide.name}`}
                    onClick={(event) => options(slide, event)}
                  >
                    {DotsHorizontalIcon}
                  </IconButton>
                </>
              )}
            </div>
            {notesFor === slide.frame.id && (
              <textarea
                rows={4}
                autoFocus
                placeholder="Notes only presenters see"
                aria-label="Presenter notes"
                defaultValue={slide.data.notes}
                onKeyDown={(event) => event.stopPropagation()}
                onBlur={(event) => {
                  if (event.target.value !== (slide.data.notes ?? "")) {
                    change(slide, { notes: event.target.value });
                  }
                }}
              />
            )}
          </li>
        ))}
      </ol>
      {!slides.length && (
        <p className="muted">
          Every frame on the canvas is a slide. Create one, or draw a frame
          around something you have.
        </p>
      )}
      {canPresent && (
        <Button
          variant="primary"
          icon={presentationIcon}
          disabled={!slides.length}
          onClick={() => navigate(`/present/${sceneId}`)}
        >
          Start presentation
        </Button>
      )}
      {menu}
    </div>
  );
};
