import { useEffect, useRef } from "react";

import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";

import { renderSlide } from "./slides";

import type { Slide } from "./slides";

export const SlideThumbnail = ({
  slide,
  background,
  files,
  size = 320,
}: {
  slide: Slide;
  background: string | undefined;
  files: BinaryFiles;
  size?: number;
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef({ slide, files });
  latest.current = { slide, files };
  const fileCount = Object.keys(files).length;

  useEffect(() => {
    let current = true;
    const timer = setTimeout(async () => {
      const canvas = await renderSlide(latest.current.slide, {
        size,
        appState: { viewBackgroundColor: background } as Partial<AppState>,
        files: latest.current.files,
      }).catch(() => null);
      if (current && canvas) {
        ref.current?.replaceChildren(canvas);
      }
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [slide.key, background, fileCount, size]);

  return (
    <div
      ref={ref}
      className="slide-image"
      style={{ aspectRatio: `${slide.frame.width} / ${slide.frame.height}` }}
    />
  );
};
