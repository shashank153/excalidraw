import { exportScene, getNonDeletedElements } from "@excalidraw/excalidraw";

import { isFrameLikeElement } from "@excalidraw/element";

import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";
import type {
  ExcalidrawElement,
  ExcalidrawFrameLikeElement,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";

export const SLIDE_WIDTH = 960;
export const SLIDE_HEIGHT = 540;

/** kept in a frame's `customData.slide`, so it's saved with the scene */
export type SlideData = { order?: number; notes?: string; hidden?: boolean };

export type Slide = {
  frame: ExcalidrawFrameLikeElement & { isDeleted: false };
  name: string;
  data: SlideData;
  /** the frame and what's in it */
  elements: NonDeletedExcalidrawElement[];
  /** `customData.step` values used in it, in order */
  steps: number[];
  /** changes whenever the slide looks different */
  key: string;
};

export const slideData = (element: ExcalidrawElement): SlideData =>
  element.customData?.slide ?? {};

export const stepOf = (element: ExcalidrawElement): number =>
  Number(element.customData?.step) || 0;

export const getSlides = (elements: readonly ExcalidrawElement[]): Slide[] => {
  const visible = getNonDeletedElements(elements);
  const children = new Map<string, NonDeletedExcalidrawElement[]>();
  for (const element of visible) {
    if (element.frameId) {
      const siblings = children.get(element.frameId);
      siblings
        ? siblings.push(element)
        : children.set(element.frameId, [element]);
    }
  }
  return visible
    .filter((element) => isFrameLikeElement(element))
    .map((frame, i) => {
      const inside = children.get(frame.id) ?? [];
      return {
        frame: frame as Slide["frame"],
        name: frame.name || "",
        data: slideData(frame),
        elements: [...inside, frame],
        steps: [...new Set(inside.map(stepOf))]
          .filter((step) => step > 0)
          .sort((a, b) => a - b),
        key: [frame, ...inside]
          .map(
            ({ id, version, versionNonce }) => `${id}${version}${versionNonce}`,
          )
          .join(),
        // frames which were never ordered go last, oldest first
        position: slideData(frame).order ?? 1e6 + i,
      };
    })
    .sort((a, b) => a.position - b.position)
    .map(({ position, ...slide }, i) => ({
      ...slide,
      name: slide.name || `Slide ${i + 1}`,
    }));
};

export const renderSlide = (
  slide: Slide,
  {
    size,
    appState,
    files,
  }: { size: number; appState: Partial<AppState>; files: BinaryFiles },
) =>
  exportScene({
    type: "canvas",
    data: {
      elements: slide.elements,
      appState: { viewBackgroundColor: appState.viewBackgroundColor } as any,
      files,
    },
    config: {
      exportingFrame: slide.frame as any,
      maxWidthOrHeight: size,
      padding: 0,
      theme: "light",
    },
  });

/** opacity overrides which hide what hasn't been revealed yet */
export const hiddenBefore = (slide: Slide, step: number) => {
  const revealed = new Set(slide.steps.slice(0, step));
  return new Map(
    slide.elements
      .filter((element) => stepOf(element) && !revealed.has(stepOf(element)))
      .map((element) => [element.id as string, { opacity: 0 }]),
  );
};

export const exportSlides = async (
  type: "pdf" | "pptx",
  slides: Slide[],
  name: string,
  options: { appState: Partial<AppState>; files: BinaryFiles },
) => {
  const { download, safeFileName } = await import("../sceneFiles");
  const images = [];
  for (const slide of slides) {
    const canvas = await renderSlide(slide, { size: 1920, ...options });
    images.push({
      slide,
      width: canvas.width,
      height: canvas.height,
      dataURL: canvas.toDataURL("image/png"),
    });
  }
  const fileName = `${safeFileName(name)}.${type}`;
  if (type === "pdf") {
    const { PDFDocument } = await import("pdf-lib");
    const pdf = await PDFDocument.create();
    pdf.setTitle(name);
    for (const { dataURL, width, height } of images) {
      const image = await pdf.embedPng(dataURL);
      const page = pdf.addPage([SLIDE_WIDTH, (SLIDE_WIDTH * height) / width]);
      page.drawImage(image, {
        x: 0,
        y: 0,
        width: page.getWidth(),
        height: page.getHeight(),
      });
    }
    const bytes = await pdf.save();
    download(
      new Blob([bytes as BlobPart], { type: "application/pdf" }),
      fileName,
    );
    return;
  }
  const { default: PptxGen } = await import("pptxgenjs");
  const deck = new PptxGen();
  const WIDTH = 13.333;
  // a deck has one slide size, so the first slide decides
  const HEIGHT = (WIDTH * images[0].height) / images[0].width;
  deck.defineLayout({ name: "SCENE", width: WIDTH, height: HEIGHT });
  deck.layout = "SCENE";
  deck.title = name;
  for (const { slide, dataURL, width, height } of images) {
    const page = deck.addSlide();
    const scale = Math.min(WIDTH / width, HEIGHT / height);
    page.addImage({
      data: dataURL,
      x: (WIDTH - width * scale) / 2,
      y: (HEIGHT - height * scale) / 2,
      w: width * scale,
      h: height * scale,
      altText: slide.name,
    });
    if (slide.data.notes) {
      page.addNotes(slide.data.notes);
    }
  }
  const blob = (await deck.write({ outputType: "blob" })) as Blob;
  download(blob, fileName);
};
